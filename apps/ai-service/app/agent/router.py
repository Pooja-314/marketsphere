from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.agent.workflow import AgentError, decide, get_run, resume, start_run
from app.db import pool
from app.security import UserContext, require_user
from app.tools import ExpressClient

router = APIRouter(prefix="/v1/agent", tags=["agent"])


def _err(e: AgentError):
    return HTTPException(e.status, detail={"code": e.code, "message": e.message})


class RunIn(BaseModel):
    goal: str = Field(min_length=5, max_length=500)
    orderNumber: str | None = Field(None, pattern=r"^MS-\d{6}$")


@router.post("/runs")
async def create(body: RunIn, ctx: UserContext = Depends(require_user)) -> dict:
    api = ExpressClient(ctx)
    try:
        return {"data": await start_run(ctx, body.goal, body.orderNumber, api)}
    finally:
        await api.aclose()


@router.get("/runs/{run_id}")
async def read(run_id: str, ctx: UserContext = Depends(require_user)) -> dict:
    try:
        return {"data": await get_run(run_id, ctx)}
    except AgentError as e:
        raise _err(e) from e


@router.post("/runs/{run_id}/resume")
async def resume_run(run_id: str, ctx: UserContext = Depends(require_user)) -> dict:
    api = ExpressClient(ctx)
    try:
        return {"data": await resume(run_id, ctx, api)}
    except AgentError as e:
        raise _err(e) from e
    finally:
        await api.aclose()


class DecisionIn(BaseModel):
    approvalId: str = Field(pattern=r"^[0-9a-f-]{36}$")
    decision: Literal["APPROVE", "REJECT"]
    note: str | None = Field(None, max_length=300)


@router.post("/runs/{run_id}/decision")
async def decision(run_id: str, body: DecisionIn, ctx: UserContext = Depends(require_user)) -> dict:
    api = ExpressClient(ctx)
    try:
        return {"data": await decide(run_id, body.approvalId, body.decision, body.note, ctx, api)}
    except AgentError as e:
        raise _err(e) from e
    finally:
        await api.aclose()


@router.get("/approvals")
async def approvals(status: str = Query("PENDING", pattern="^(PENDING|APPROVED|REJECTED|EXECUTED|FAILED)$"), ctx: UserContext = Depends(require_user)) -> dict:
    if ctx.role not in {"SUPPORT", "ADMIN"}:
        raise HTTPException(403, detail={"code": "FORBIDDEN", "message": "Approver role required"})
    async with pool().connection() as c:
        rows = await (await c.execute("""SELECT a.id, a.execution_id, a.action, a.proposed_args, a.rationale, a.status, a.risk_level, a.created_at, e.goal, e.user_role
            FROM human_approvals a JOIN agent_executions e ON e.id = a.execution_id WHERE a.status = %s AND a.risk_level = 'FINANCIAL' ORDER BY a.created_at LIMIT 50""", (status,))).fetchall()
    return {"data": rows}
