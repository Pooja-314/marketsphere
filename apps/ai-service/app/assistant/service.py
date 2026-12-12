"""Grounded assistant. Pipeline per message:
  rate/budget check -> injection screen -> PII minimisation -> tool facts (own orders only, via Express RBAC)
  -> scoped retrieval -> no-evidence refusal OR versioned prompt -> streamed generation -> output sanitisation
  -> persistence (message, sources, request metadata without prompt text) -> SSE events.
Generated text is labelled as such; verified facts come only from tool results and cited documents."""
import json
import re
import time
from collections import defaultdict, deque
from collections.abc import AsyncIterator

from app.config import get_settings
from app.db import pool
from app.guardrails import detect_injection, redact_pii, sanitize_output
from app.llm.prompts import get_prompt
from app.llm.providers import ProviderUnavailable, Usage, get_llm
from app.observability import correlation_id, log, metrics
from app.rag.retriever import retrieve
from app.security import UserContext
from app.tools import ExpressClient, ToolError, run_tool

ORDER_RE = re.compile(r"\bMS-\d{6}\b", re.I)
_windows: dict[str, deque] = defaultdict(deque)


def sse(event: str, data) -> str:
    return f"event: {event}\ndata: {json.dumps(data, default=str)}\n\n"


def rate_limited(user_id: str) -> bool:
    w, now = _windows[user_id], time.monotonic()
    while w and now - w[0] > 60:
        w.popleft()
    if len(w) >= get_settings().rate_limit_per_minute:
        return True
    w.append(now)
    return False


async def tokens_used_today() -> int:
    async with pool().connection() as c:
        r = await (await c.execute("SELECT COALESCE(sum(input_tokens + output_tokens),0)::bigint AS n FROM ai_requests WHERE created_at > date_trunc('day', now())")).fetchone()
    return int(r["n"])


async def record_request(ctx: UserContext, feature: str, provider: str, model: str, prompt_version: str, usage: Usage, latency_ms: int, status: str,
                         error_code: str | None = None, hits: int = 0) -> None:
    cost = int(usage.input_tokens * 0.15 + usage.output_tokens * 0.6) if provider == "openai" else 0  # micro-USD estimate (configurable)
    async with pool().connection() as c:
        await c.execute("""INSERT INTO ai_requests(correlation_id, user_id, feature, provider, model, prompt_version, input_tokens, output_tokens, latency_ms, status, error_code, retrieval_hits, cost_micro_usd)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""", (correlation_id.get(), ctx.id, feature, provider, model or provider, prompt_version,
                                                                 usage.input_tokens, usage.output_tokens, latency_ms, status, error_code, hits, cost))
    metrics.inc("ai_requests_total", feature=feature, status=status)


async def ensure_conversation(ctx: UserContext, conversation_id: str | None, first_message: str) -> str:
    async with pool().connection() as c:
        if conversation_id:
            r = await (await c.execute("SELECT id FROM ai_conversations WHERE id = %s AND user_id = %s", (conversation_id, ctx.id))).fetchone()
            if r:
                await c.execute("UPDATE ai_conversations SET updated_at = now() WHERE id = %s", (conversation_id,))
                return str(r["id"])
        r = await (await c.execute("INSERT INTO ai_conversations(user_id, title) VALUES (%s,%s) RETURNING id", (ctx.id, first_message[:60]))).fetchone()
        return str(r["id"])


async def save_message(conv: str, role: str, content: str, sources: list | None = None, grounded: bool = False) -> str:
    async with pool().connection() as c:
        r = await (await c.execute("INSERT INTO ai_messages(conversation_id, role, content, sources, grounded, correlation_id) VALUES (%s,%s,%s,%s,%s,%s) RETURNING id",
                                   (conv, role, content, json.dumps(sources or []), grounded, correlation_id.get()))).fetchone()
        return str(r["id"])


async def chat(ctx: UserContext, message: str, conversation_id: str | None, api: ExpressClient | None = None) -> AsyncIterator[str]:
    s = get_settings()
    t0 = time.perf_counter()
    prompt = get_prompt(s.prompt_version)
    llm = get_llm()
    usage = Usage(provider=llm.name)
    clean = redact_pii(message)  # data minimisation: PII never reaches the provider or the transcript
    conv = await ensure_conversation(ctx, conversation_id, clean)
    await save_message(conv, "user", clean)
    yield sse("meta", {"conversationId": conv, "correlationId": correlation_id.get(), "promptVersion": prompt.id, "provider": llm.name})

    async def finish(text: str, sources: list, grounded: bool, status: str, error: str | None = None, fallback: bool = False):
        mid = await save_message(conv, "assistant", text, sources, grounded)
        await record_request(ctx, "assistant", llm.name, usage.model, prompt.id, usage, int((time.perf_counter() - t0) * 1000), status, error, len(sources))
        return sse("done", {"messageId": mid, "grounded": grounded, "fallback": fallback, "status": status,
                            "disclaimer": "AI-generated answer based on the cited sources. Check order details on the order page."})

    if rate_limited(ctx.id or "anon"):
        text = "You're sending messages quickly — please wait a minute and try again."
        yield sse("token", {"text": text})
        yield await finish(text, [], False, "RATE_LIMITED", "RATE_LIMITED")
        return
    if detect_injection(message):
        log("warning", "prompt injection attempt blocked", userRole=ctx.role)
        text = "I can't help with that request. I can answer questions about orders, shipping, returns and products."
        yield sse("token", {"text": text})
        yield await finish(text, [], False, "REFUSED", "PROMPT_INJECTION")
        return
    if await tokens_used_today() > s.daily_token_budget:
        text = "The assistant has reached today's usage budget. All store features still work — try the Help pages or contact support."
        yield sse("token", {"text": text})
        yield await finish(text, [], False, "FALLBACK", "BUDGET_EXCEEDED", fallback=True)
        return

    sources: list[dict] = []
    # Verified facts from tools (order lookup runs under the user's own token: customers only ever see their orders).
    m = ORDER_RE.search(message)
    if m and api is not None:
        try:
            o = await run_tool("find_order", {"orderNumber": m.group(0).upper()}, ctx, api)
            ship = "; ".join(f"{x['carrier']} {x['trackingNumber']} is {x['status'].replace('_', ' ').lower()}" for x in o["shipments"]) or "no shipments yet"
            sources.append({"n": len(sources) + 1, "type": "ORDER", "title": f"Order {o['orderNumber']} (live record)", "sourceId": o["id"],
                            "text": f"Order {o['orderNumber']} status is {o['status'].replace('_', ' ').lower()}. Shipments: {ship}. Items: "
                                    + ", ".join(f"{i['quantity']} x {i['title']}" for i in o["items"]) + ".", "verified": True})
        except ToolError as e:
            sources.append({"n": len(sources) + 1, "type": "ORDER", "title": "Order lookup", "sourceId": None, "verified": True,
                            "text": f"No order {m.group(0).upper()} was found on this account." if e.code == "NOT_FOUND" else "Order lookup is temporarily unavailable."})
    try:
        hits = await retrieve(re.sub(r"\[redacted-\w+\]", " ", clean), ctx, k=3)  # placeholders carry no meaning
    except Exception as e:  # noqa: BLE001 — degraded retrieval must not break chat
        log("error", "retrieval failed", error=type(e).__name__)
        metrics.inc("ai_retrieval_failures_total")
        hits = []
    for h in hits:
        sources.append({"n": len(sources) + 1, "type": h.source_type, "title": h.title, "sourceId": h.source_id, "url": h.source_url,
                        "text": h.content, "score": round(h.score, 3), "verified": False, "injectionRemoved": h.injection_flagged})
    public_sources = [{k: v for k, v in x.items() if k != "text"} | {"excerpt": x["text"][:220]} for x in sources]
    if not sources:
        text = "I don't have verified information about that in MarketSphere's records, so I won't guess. You can browse the Help pages or open a support ticket."
        for tok in re.findall(r"\S+\s*", text):
            yield sse("token", {"text": tok})
        yield sse("sources", [])
        yield await finish(text, [], False, "OK", "NO_EVIDENCE")
        return

    messages = prompt.render(question=clean, evidence=json.dumps([{"n": x["n"], "title": x["title"], "text": x["text"]} for x in sources]))
    out: list[str] = []
    try:
        async for tok in llm.stream(messages, prompt.max_output_tokens, usage):
            safe = sanitize_output(tok)
            out.append(safe)
            yield sse("token", {"text": safe})
    except ProviderUnavailable as e:
        # Graceful degradation: show the verified evidence instead of a generated answer.
        text = "The AI assistant is temporarily unavailable. Here are the most relevant records I found:"
        yield sse("error", {"code": "PROVIDER_UNAVAILABLE", "message": "Generation failed; showing sources only"})
        yield sse("token", {"text": ("\n\n" if out else "") + text})
        yield sse("sources", public_sources)
        yield await finish(text, public_sources, False, "FALLBACK", type(e).__name__, fallback=True)
        return
    text = sanitize_output("".join(out))
    cited = {int(n) for n in re.findall(r"\[(\d+)\]", text)}
    grounded = bool(cited) and cited.issubset({x["n"] for x in sources})
    yield sse("sources", public_sources)
    yield await finish(text, public_sources, grounded, "OK")
