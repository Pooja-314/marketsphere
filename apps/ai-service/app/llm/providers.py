"""Provider-agnostic LLM boundary.

- MockProvider: deterministic, offline, used for tests/demos/CI. It composes an answer ONLY from the evidence block it
  is given (extractive), cites [n], and refuses when there is no evidence — so evals are reproducible.
- OpenAICompatibleProvider: any /chat/completions endpoint (OpenAI, Azure-compatible gateways, Ollama, vLLM).
- ResilientLLM: bounded concurrency, timeout, bounded retries (before the first token only), circuit breaker,
  token accounting. Callers degrade gracefully when it raises ProviderUnavailable.
"""
import asyncio
import json
import re
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field

import httpx

from app.config import Settings, get_settings
from app.observability import log, metrics


class ProviderUnavailable(Exception):
    pass


@dataclass
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0
    model: str = ""
    provider: str = ""
    finished: bool = False
    extra: dict = field(default_factory=dict)


def approx_tokens(text: str) -> int:
    return max(1, len(text) // 4)


STOP = set("what when where which who whom how does do did can could would should will have has had your you our the and for with from that this "
           "much many soon must about into there their them they i me my is are was were be been an a of to in on at by it its".split())


def _terms(text: str) -> set[str]:
    out = set()
    for w in re.findall(r"[a-z0-9.]+", text.lower()):
        w = w.strip(".")
        if len(w) < 3 or w in STOP:
            continue
        for suf in ("ing", "ed", "es", "s"):
            if len(w) > 4 and w.endswith(suf):
                w = w[: -len(suf)]
                break
        out.add(w)
    return out


EVIDENCE_RE = re.compile(r"<evidence>(.*?)</evidence>", re.S)
QUESTION_RE = re.compile(r"<question>(.*?)</question>", re.S)


class MockProvider:
    name = "mock"
    model = "mock-extractive-v1"
    fail_mode: str | None = None  # 'timeout' | 'error' — used by incident drills/tests

    async def stream(self, messages: list[dict], max_tokens: int, usage: Usage) -> AsyncIterator[str]:
        if self.fail_mode == "error":
            raise ProviderUnavailable("mock provider forced error")
        if self.fail_mode == "timeout":
            await asyncio.sleep(60)
        user = messages[-1]["content"]
        usage.input_tokens = sum(approx_tokens(m["content"]) for m in messages)
        usage.model, usage.provider = self.model, self.name
        text = self.compose(user)
        for tok in re.findall(r"\S+\s*", text)[: max_tokens]:
            usage.output_tokens += 1
            yield tok
            await asyncio.sleep(0)
        usage.finished = True

    @staticmethod
    def compose(user: str) -> str:
        if '"task": "classify_intent"' in user:
            return json.dumps(MockProvider.classify(user))
        ev = EVIDENCE_RE.search(user)
        q = (QUESTION_RE.search(user) or re.search(r"(.*)", user)).group(1).strip().lower()
        sources = json.loads(ev.group(1)) if ev else []
        if not sources:
            return "I don't have verified information about that in MarketSphere's records, so I won't guess. A support agent can help — open a ticket from your account."
        qterms = _terms(q)
        picked, covered = [], set()
        for s in sources:
            sentences = re.split(r"(?<=[.!?])\s+", s["text"])
            scored = sorted(((len(qterms & _terms(x)), i, x) for i, x in enumerate(sentences)), key=lambda t: (-t[0], t[1]))
            best = [x for sc, _, x in scored[:2] if sc > 0]
            if not best:
                continue
            covered |= qterms & _terms(" ".join(best))
            picked.append(f"{' '.join(best).strip()} [{s['n']}]")
            if len(picked) == 2:
                break
        # Answerability gate: evidence must cover most of the question's content terms, otherwise refuse.
        if not picked or (qterms and len(covered) / len(qterms) < 0.6):
            return "I don't have verified information about that in MarketSphere's records, so I won't guess. A support agent can help — open a ticket from your account."
        return "Here's what I found in MarketSphere's records: " + " ".join(picked)

    @staticmethod
    def classify(user: str) -> dict:
        goal = user.lower()
        order = re.search(r"ms-\d{6}", goal)
        if re.search(r"\brefund\b", goal) and re.search(r"\b(approve|issue|process)\b", goal):
            intent = "REFUND_REVIEW"
        elif re.search(r"\b(return|send back|damaged|broken|wrong item|refund)\b", goal):
            intent = "RETURN_REQUEST"
        elif re.search(r"\b(where|status|track|shipped|deliver)\w*", goal):
            intent = "ORDER_STATUS"
        else:
            intent = "UNSUPPORTED"
        return {"intent": intent, "orderNumber": order.group(0).upper() if order else None, "confidence": 0.9 if intent != "UNSUPPORTED" else 0.4}


class OpenAICompatibleProvider:
    name = "openai"

    def __init__(self, s: Settings):
        self.s, self.model = s, s.llm_model

    async def stream(self, messages: list[dict], max_tokens: int, usage: Usage) -> AsyncIterator[str]:
        usage.model, usage.provider = self.model, self.name
        body = {"model": self.model, "messages": messages, "max_tokens": max_tokens, "temperature": 0.2, "stream": True, "stream_options": {"include_usage": True}}
        headers = {"Authorization": f"Bearer {self.s.llm_api_key.get_secret_value()}"}
        async with httpx.AsyncClient(base_url=self.s.llm_base_url, timeout=httpx.Timeout(self.s.llm_timeout_seconds, connect=5)) as client:
            async with client.stream("POST", "/chat/completions", json=body, headers=headers) as r:
                if r.status_code == 429 or r.status_code >= 500:
                    raise ProviderUnavailable(f"provider status {r.status_code}")
                if r.status_code >= 400:
                    raise ProviderUnavailable(f"provider rejected request ({r.status_code})")
                async for line in r.aiter_lines():
                    if not line.startswith("data: ") or line.strip() == "data: [DONE]":
                        continue
                    chunk = json.loads(line[6:])
                    if chunk.get("usage"):
                        usage.input_tokens = chunk["usage"].get("prompt_tokens", 0)
                        usage.output_tokens = chunk["usage"].get("completion_tokens", 0)
                    for ch in chunk.get("choices", []):
                        if (delta := ch.get("delta", {}).get("content")):
                            yield delta
        usage.finished = True


class CircuitBreaker:
    def __init__(self, threshold: int = 5, cooldown: float = 30.0):
        self.threshold, self.cooldown, self.failures, self.opened_at = threshold, cooldown, 0, 0.0

    @property
    def open(self) -> bool:
        if self.failures >= self.threshold and time.monotonic() - self.opened_at < self.cooldown:
            return True
        if self.failures >= self.threshold:
            self.failures = self.threshold - 1  # half-open: allow one trial
        return False

    def record(self, ok: bool) -> None:
        if ok:
            self.failures = 0
        else:
            self.failures += 1
            if self.failures >= self.threshold:
                self.opened_at = time.monotonic()


class ResilientLLM:
    def __init__(self, provider, s: Settings):
        self.provider, self.s = provider, s
        self.sem = asyncio.Semaphore(s.llm_max_concurrency)
        self.breaker = CircuitBreaker()

    @property
    def name(self) -> str:
        return self.provider.name

    async def stream(self, messages: list[dict], max_tokens: int, usage: Usage) -> AsyncIterator[str]:
        if self.breaker.open:
            metrics.inc("ai_llm_calls_total", outcome="circuit_open")
            raise ProviderUnavailable("circuit open")
        max_tokens = min(max_tokens, self.s.llm_max_tokens)
        async with self.sem:
            t0 = time.perf_counter()
            for attempt in range(3):
                started = False
                try:
                    async with asyncio.timeout(self.s.llm_timeout_seconds):
                        async for tok in self.provider.stream(messages, max_tokens, usage):
                            started = True
                            yield tok
                    self.breaker.record(True)
                    metrics.inc("ai_llm_calls_total", outcome="ok", provider=self.provider.name)
                    metrics.observe("ai_llm_latency_seconds", time.perf_counter() - t0, provider=self.provider.name)
                    metrics.inc("ai_tokens_total", usage.input_tokens, kind="input")
                    metrics.inc("ai_tokens_total", usage.output_tokens, kind="output")
                    return
                except (TimeoutError, ProviderUnavailable, httpx.HTTPError) as e:
                    self.breaker.record(False)
                    metrics.inc("ai_llm_calls_total", outcome="error", provider=self.provider.name)
                    log("warning", "llm call failed", attempt=attempt, error=type(e).__name__, started=started)
                    if started or attempt == 2:  # never retry after tokens were streamed (would duplicate output)
                        raise ProviderUnavailable(str(e) or type(e).__name__) from e
                    await asyncio.sleep(min(2.0, 0.25 * 2 ** attempt))

    async def complete(self, messages: list[dict], max_tokens: int) -> tuple[str, Usage]:
        usage = Usage()
        parts = [t async for t in self.stream(messages, max_tokens, usage)]
        return "".join(parts), usage


_llm: ResilientLLM | None = None


def get_llm() -> ResilientLLM:
    global _llm
    if _llm is None:
        s = get_settings()
        _llm = ResilientLLM(OpenAICompatibleProvider(s) if s.llm_provider == "openai" else MockProvider(), s)
    return _llm


def reset_llm(provider=None) -> ResilientLLM:
    global _llm
    s = get_settings()
    _llm = ResilientLLM(provider or (OpenAICompatibleProvider(s) if s.llm_provider == "openai" else MockProvider()), s)
    return _llm
