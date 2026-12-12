"""MCP-compatible adapter (JSON-RPC 2.0 over HTTP, 'tools' capability). Exposes READ-ONLY tools only; write actions are
reachable exclusively through the agent approval workflow. Identity/authorization = the same signed user context."""
from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.security import UserContext, require_user
from app.tools import TOOLS, ExpressClient, ToolError, run_tool

router = APIRouter(tags=["mcp"])
PROTOCOL = "2025-03-26"


class RpcIn(BaseModel):
    jsonrpc: str = "2.0"
    id: int | str | None = None
    method: str
    params: dict = {}


def _ok(i, result):
    return {"jsonrpc": "2.0", "id": i, "result": result}


def _err(i, code, msg, data=None):
    return {"jsonrpc": "2.0", "id": i, "error": {"code": code, "message": msg, **({"data": data} if data else {})}}


@router.post("/mcp")
async def mcp(rpc: RpcIn, ctx: UserContext = Depends(require_user)) -> dict:
    read_tools = {n: t for n, t in TOOLS.items() if t.kind == "read"}
    if rpc.method == "initialize":
        return _ok(rpc.id, {"protocolVersion": PROTOCOL, "serverInfo": {"name": "marketsphere-tools", "version": "1.0.0"}, "capabilities": {"tools": {"listChanged": False}}})
    if rpc.method == "tools/list":
        return _ok(rpc.id, {"tools": [{"name": t.name, "description": t.description, "inputSchema": t.input_model.model_json_schema(),
                                       "annotations": {"readOnlyHint": True, "openWorldHint": False}} for t in read_tools.values()]})
    if rpc.method == "tools/call":
        name = rpc.params.get("name", "")
        if name not in read_tools:
            return _err(rpc.id, -32602, f"Unknown or non-read-only tool: {name}")
        api = ExpressClient(ctx)
        try:
            out = await run_tool(name, rpc.params.get("arguments", {}), ctx, api)
            import json
            return _ok(rpc.id, {"content": [{"type": "text", "text": json.dumps(out, default=str)}], "structuredContent": out, "isError": False})
        except ToolError as e:
            return _ok(rpc.id, {"content": [{"type": "text", "text": f"{e.code}: {e.message}"}], "isError": True})
        finally:
            await api.aclose()
    return _err(rpc.id, -32601, f"Method not found: {rpc.method}")
