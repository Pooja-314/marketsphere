"""Controlled tool layer shared by the assistant, the agent and the MCP adapter.

Every tool has: name, description, JSON-schema'd input (Pydantic), output schema (validated BEFORE it reaches the model
or agent state), kind (read|write), risk level, allowed roles, timeout and error contract. Tools call fixed Express
endpoints with the END USER's token, so Express re-applies RBAC and ownership checks — the AI can never do more than
the user could do in the UI. No tool accepts URLs, SQL or shell input.
"""
import asyncio
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Literal

import httpx
from pydantic import BaseModel, Field, ValidationError

from app.config import get_settings
from app.guardrails import TOOL_ALLOWLIST
from app.observability import correlation_id, metrics
from app.rag.retriever import retrieve
from app.security import UserContext


class ToolError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = False):
        super().__init__(message)
        self.code, self.message, self.retryable = code, message, retryable


class FindOrderIn(BaseModel):
    orderNumber: str = Field(pattern=r"^MS-\d{6}$")


class OrderIdIn(BaseModel):
    orderId: str = Field(pattern=r"^[0-9a-f-]{36}$")


class SearchIn(BaseModel):
    query: str = Field(min_length=3, max_length=300)


class CreateReturnIn(BaseModel):
    orderId: str = Field(pattern=r"^[0-9a-f-]{36}$")
    items: list[dict] = Field(min_length=1, max_length=50)
    reason: str = Field(min_length=5, max_length=500)


class ReturnIdIn(BaseModel):
    returnId: str = Field(pattern=r"^[0-9a-f-]{36}$")


class OrderSummary(BaseModel):
    id: str
    orderNumber: str
    status: str
    totalMinor: int | None = None
    items: list[dict] = []
    shipments: list[dict] = []
    returns: list[dict] = []


class Eligibility(BaseModel):
    orderId: str
    orderNumber: str
    eligible: bool
    reasons: list[str]
    deadline: str | None
    lines: list[dict]
    policy: str


class PolicyHits(BaseModel):
    hits: list[dict]


class ReturnRef(BaseModel):
    id: str
    status: str


class RefundRef(BaseModel):
    id: str
    amount_minor: int
    status: str


@dataclass(frozen=True)
class Tool:
    name: str
    description: str
    kind: Literal["read", "write"]
    risk: Literal["NONE", "SELF_SERVICE", "FINANCIAL"]
    input_model: type[BaseModel]
    output_model: type[BaseModel]
    fn: Callable[[BaseModel, UserContext, "ExpressClient"], Awaitable[Any]]
    timeout_s: float = 8.0

    def json_schema(self) -> dict:
        roles = sorted(r for r, tools in TOOL_ALLOWLIST.items() if self.name in tools)
        return {"name": self.name, "description": self.description, "kind": self.kind, "riskLevel": self.risk, "allowedRoles": roles,
                "requiresApproval": self.kind == "write", "timeoutSeconds": self.timeout_s, "inputSchema": self.input_model.model_json_schema(),
                "outputSchema": self.output_model.model_json_schema(),
                "errors": ["TOOL_NOT_ALLOWED", "INVALID_ARGUMENTS", "NOT_FOUND", "FORBIDDEN", "UPSTREAM_ERROR", "TIMEOUT", "INVALID_OUTPUT"]}


TEST_TRANSPORT: httpx.AsyncBaseTransport | None = None  # tests inject a fake Express here


class ExpressClient:
    """The ONLY egress for tools: fixed base URL, fixed paths, user token, correlation id, idempotency keys."""

    def __init__(self, ctx: UserContext, transport: httpx.AsyncBaseTransport | None = None, base_url: str | None = None):
        self.ctx = ctx
        self.client = httpx.AsyncClient(base_url=base_url or get_settings().api_base_url, transport=transport or TEST_TRANSPORT, timeout=8.0)

    async def call(self, method: str, path: str, *, json: dict | None = None, params: dict | None = None, idempotency_key: str | None = None) -> Any:
        if not re.fullmatch(r"/[a-z0-9/_-]+", path):
            raise ToolError("INVALID_ARGUMENTS", "illegal path")
        if not self.ctx.token:
            raise ToolError("FORBIDDEN", "no user credential available for tool call")
        headers = {"Authorization": f"Bearer {self.ctx.token}", "X-Request-Id": correlation_id.get()}
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        try:
            r = await self.client.request(method, path, json=json, params=params, headers=headers)
        except httpx.TimeoutException as e:
            raise ToolError("TIMEOUT", "business API timed out", retryable=True) from e
        except httpx.HTTPError as e:
            raise ToolError("UPSTREAM_ERROR", "business API unreachable", retryable=True) from e
        body = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
        if r.status_code in (401, 403):
            raise ToolError("FORBIDDEN", body.get("error", {}).get("message", "not permitted"))
        if r.status_code == 404:
            raise ToolError("NOT_FOUND", body.get("error", {}).get("message", "not found"))
        if r.status_code >= 400:
            raise ToolError(body.get("error", {}).get("code", "UPSTREAM_ERROR"), body.get("error", {}).get("message", f"status {r.status_code}"), retryable=r.status_code >= 500)
        return body.get("data")

    async def aclose(self) -> None:
        await self.client.aclose()


async def _find_order(a: FindOrderIn, ctx: UserContext, api: ExpressClient):
    rows = await api.call("GET", "/orders", params={"q": a.orderNumber, "pageSize": 5})
    match = next((o for o in rows or [] if o["order_number"] == a.orderNumber), None)
    if not match:
        raise ToolError("NOT_FOUND", f"Order {a.orderNumber} was not found on this account")
    d = await api.call("GET", f"/orders/{match['id']}")
    return {"id": d["id"], "orderNumber": d["orderNumber"], "status": d["status"], "totalMinor": d.get("totalMinor"),
            "items": [{"orderItemId": i["id"], "sku": i["sku"], "title": i["product_title"], "quantity": i["quantity"]} for i in d["items"]],
            "shipments": [{"carrier": s["carrier"], "trackingNumber": s["tracking_number"], "status": s["status"]} for s in d["shipments"]],
            "returns": [{"id": r["id"], "status": r["status"]} for r in d["returns"]]}


async def _eligibility(a: OrderIdIn, ctx: UserContext, api: ExpressClient):
    return await api.call("GET", f"/orders/{a.orderId}/return-eligibility")


async def _search(a: SearchIn, ctx: UserContext, api: ExpressClient):
    hits = await retrieve(a.query, ctx, k=3)
    return {"hits": [{"title": h.title, "sourceId": h.source_id, "text": h.content[:600], "score": round(h.score, 3)} for h in hits]}


async def _find_open_return(a: OrderIdIn, ctx: UserContext, api: ExpressClient):
    rows = await api.call("GET", "/returns", params={"pageSize": 100})
    r = next((x for x in rows or [] if x["order_id"] == a.orderId and x["status"] in ("REQUESTED", "APPROVED", "RECEIVED")), None)
    if not r:
        raise ToolError("NOT_FOUND", "No open return for this order")
    return {"id": r["id"], "status": r["status"]}


async def _create_return(a: CreateReturnIn, ctx: UserContext, api: ExpressClient, idempotency_key: str | None = None):
    r = await api.call("POST", "/returns", json=a.model_dump())
    return {"id": r["id"], "status": r["status"]}


async def _refund_return(a: ReturnIdIn, ctx: UserContext, api: ExpressClient, idempotency_key: str | None = None):
    r = await api.call("POST", f"/returns/{a.returnId}/refund", idempotency_key=idempotency_key)
    return {"id": r["id"], "amount_minor": r["amount_minor"], "status": r["status"]}


TOOLS: dict[str, Tool] = {t.name: t for t in [
    Tool("find_order", "Look up one of the caller's orders by order number (MS-######): status, items, shipments, returns.", "read", "NONE", FindOrderIn, OrderSummary, _find_order),
    Tool("check_return_eligibility", "Deterministic return eligibility for an order (30-day window, status, remaining quantities).", "read", "NONE", OrderIdIn, Eligibility, _eligibility),
    Tool("search_policies", "Search MarketSphere help/policy documents the caller is authorised to read.", "read", "NONE", SearchIn, PolicyHits, _search),
    Tool("find_open_return", "Find the open return request for an order (staff only).", "read", "NONE", OrderIdIn, ReturnRef, _find_open_return),
    Tool("create_return_request", "Create a return request for the caller's own order. Requires the caller's explicit confirmation.", "write", "SELF_SERVICE", CreateReturnIn, ReturnRef, _create_return),
    Tool("issue_return_refund", "Refund an approved return to the original payment method. Requires approval by a second staff member.", "write", "FINANCIAL", ReturnIdIn, RefundRef, _refund_return, timeout_s=15),
]}


async def run_tool(name: str, args: dict, ctx: UserContext, api: ExpressClient, idempotency_key: str | None = None) -> dict:
    """Allowlist -> argument validation -> timed execution -> output validation. Returns a JSON-safe dict."""
    t0 = time.perf_counter()
    tool = TOOLS.get(name)
    if not tool or name not in TOOL_ALLOWLIST.get(ctx.role, set()):
        metrics.inc("ai_tool_calls_total", tool=name, outcome="denied")
        raise ToolError("TOOL_NOT_ALLOWED", f"Tool '{name}' is not available for role {ctx.role}")
    try:
        parsed = tool.input_model.model_validate(args)
    except ValidationError as e:
        metrics.inc("ai_tool_calls_total", tool=name, outcome="invalid_args")
        raise ToolError("INVALID_ARGUMENTS", e.errors()[0]["msg"]) from e
    try:
        async with asyncio.timeout(tool.timeout_s):
            raw = await (tool.fn(parsed, ctx, api, idempotency_key) if tool.kind == "write" else tool.fn(parsed, ctx, api))
    except TimeoutError as e:
        metrics.inc("ai_tool_calls_total", tool=name, outcome="timeout")
        raise ToolError("TIMEOUT", f"{name} timed out", retryable=True) from e
    except ToolError:
        metrics.inc("ai_tool_calls_total", tool=name, outcome="error")
        raise
    try:
        out = tool.output_model.model_validate(raw).model_dump()
    except ValidationError as e:
        metrics.inc("ai_tool_calls_total", tool=name, outcome="invalid_output")
        raise ToolError("INVALID_OUTPUT", "tool returned data that failed schema validation") from e
    metrics.inc("ai_tool_calls_total", tool=name, outcome="ok")
    metrics.observe("ai_tool_latency_seconds", time.perf_counter() - t0, tool=name)
    return out
