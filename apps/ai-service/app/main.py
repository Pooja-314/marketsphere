import time
import uuid
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, PlainTextResponse

from app.agent.router import router as agent_router
from app.assistant.router import router as assistant_router
from app.config import get_settings
from app.db import close_pool, open_pool, pool
from app.feeds.router import router as feeds_router
from app.llm.prompts import registry
from app.llm.providers import get_llm
from app.mcp import router as mcp_router
from app.observability import correlation_id, log, metrics
from app.pricing.router import router as pricing_router
from app.recommendations.router import router as rec_router
from app.security import require_service
from app.tools import TOOLS

STATE = {"shutting_down": False}


@asynccontextmanager
async def lifespan(app: FastAPI):
    s = get_settings()
    registry()  # fail fast on malformed prompt files
    try:
        await open_pool(s.database_url)
    except Exception as e:  # noqa: BLE001 — start degraded; readiness reports it
        log("error", "database unavailable at startup", error=type(e).__name__)
    log("info", "ai-service started", llmProvider=s.llm_provider, embeddingProvider=s.embedding_provider, promptVersion=s.prompt_version)
    yield
    STATE["shutting_down"] = True
    await close_pool()
    log("info", "ai-service stopped")


app = FastAPI(title="MarketSphere AI & Pricing Service", version="1.0.0", lifespan=lifespan,
              description="Internal service (called only by the Express API with a service token): pricing engine, feed processing, "
                          "recommendations, grounded assistant, bounded agent workflow and MCP-compatible read-only tools.")


@app.middleware("http")
async def context(request: Request, call_next):
    rid = request.headers.get("x-request-id") or str(uuid.uuid4())
    token = correlation_id.set(rid[:64])
    t0 = time.perf_counter()
    try:
        response = await call_next(request)
    finally:
        route = request.scope.get("route")
        metrics.observe("ai_http_request_duration_seconds", time.perf_counter() - t0, path=getattr(route, "path", "unmatched"), method=request.method)
        correlation_id.reset(token)
    response.headers["X-Request-Id"] = rid
    return response


@app.exception_handler(HTTPException)
async def http_error(request: Request, exc: HTTPException):
    d = exc.detail if isinstance(exc.detail, dict) else {"code": "ERROR", "message": str(exc.detail)}
    return JSONResponse(status_code=exc.status_code, content={"error": {**d, "requestId": correlation_id.get()}})


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    details = [{"path": ".".join(str(p) for p in e["loc"][1:]), "message": e["msg"]} for e in exc.errors()]
    return JSONResponse(status_code=422, content={"error": {"code": "VALIDATION_FAILED", "message": "Request validation failed", "details": details, "requestId": correlation_id.get()}})


@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception):
    log("error", "unhandled error", error=type(exc).__name__, path=request.url.path)
    return JSONResponse(status_code=500, content={"error": {"code": "INTERNAL_ERROR", "message": "Something went wrong", "requestId": correlation_id.get()}})


@app.get("/health/live")
async def live() -> dict:
    return {"status": "ok"}


@app.get("/health/ready")
async def ready() -> JSONResponse:
    checks = {}
    try:
        async with pool().connection() as c:
            await c.execute("SELECT 1")
        checks["database"] = {"ok": True}
    except Exception as e:  # noqa: BLE001
        checks["database"] = {"ok": False, "detail": type(e).__name__}
    llm = get_llm()
    checks["llm"] = {"ok": not llm.breaker.open, "provider": llm.name, "circuitOpen": llm.breaker.open}
    ok = checks["database"]["ok"] and not STATE["shutting_down"]
    return JSONResponse(status_code=200 if ok else 503, content={"status": "ready" if ok else "not_ready", "checks": checks})


@app.get("/metrics", response_class=PlainTextResponse)
async def prom() -> str:
    return metrics.render()


@app.get("/v1/tools/schemas", dependencies=[Depends(require_service)])
async def tool_schemas() -> dict:
    return {"tools": [t.json_schema() for t in TOOLS.values()]}


@app.get("/v1/prompts", dependencies=[Depends(require_service)])
async def prompts() -> dict:
    s = get_settings()
    return {"active": {"assistant": s.prompt_version, "agent": s.agent_prompt_version},
            "available": [{"id": p.id, "status": p.status, "owner": p.owner} for p in registry().values()]}


for r in (pricing_router, feeds_router, rec_router, assistant_router, agent_router, mcp_router):
    app.include_router(r)
