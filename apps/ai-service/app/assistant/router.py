from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.assistant.service import chat
from app.db import pool
from app.observability import correlation_id
from app.security import UserContext, require_user
from app.tools import ExpressClient

router = APIRouter(prefix="/v1/assistant", tags=["assistant"])


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    conversationId: str | None = Field(None, pattern=r"^[0-9a-f-]{36}$")


@router.post("/chat")
async def chat_endpoint(body: ChatIn, ctx: UserContext = Depends(require_user)) -> StreamingResponse:
    cid = correlation_id.get()  # middleware resets the contextvar before the streamed body runs

    async def gen():
        token = correlation_id.set(cid)
        api = ExpressClient(ctx)
        try:
            async for chunk in chat(ctx, body.message, body.conversationId, api):
                yield chunk
        finally:
            await api.aclose()
            correlation_id.reset(token)
    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get("/conversations")
async def conversations(ctx: UserContext = Depends(require_user)) -> dict:
    async with pool().connection() as c:
        rows = await (await c.execute("SELECT id, title, updated_at FROM ai_conversations WHERE user_id = %s ORDER BY updated_at DESC LIMIT 30", (ctx.id,))).fetchall()
    return {"data": rows}


@router.get("/conversations/{cid}")
async def conversation(cid: str, ctx: UserContext = Depends(require_user)) -> dict:
    async with pool().connection() as c:
        conv = await (await c.execute("SELECT id, title FROM ai_conversations WHERE id = %s AND user_id = %s", (cid, ctx.id))).fetchone()
        if not conv:
            raise HTTPException(404, detail={"code": "NOT_FOUND", "message": "Conversation not found"})
        msgs = await (await c.execute("SELECT id, role, content, sources, grounded, feedback, correction, created_at FROM ai_messages WHERE conversation_id = %s ORDER BY created_at", (cid,))).fetchall()
    return {"data": {**conv, "messages": msgs}}


class FeedbackIn(BaseModel):
    rating: int = Field(ge=-1, le=1)
    correction: str | None = Field(None, max_length=1000)


@router.post("/messages/{mid}/feedback")
async def feedback(mid: str, body: FeedbackIn, ctx: UserContext = Depends(require_user)) -> dict:
    if body.rating == 0:
        raise HTTPException(422, detail={"code": "VALIDATION_FAILED", "message": "rating must be 1 or -1"})
    async with pool().connection() as c:
        r = await (await c.execute("""UPDATE ai_messages m SET feedback = %s, correction = %s FROM ai_conversations c
            WHERE m.id = %s AND m.conversation_id = c.id AND c.user_id = %s AND m.role = 'assistant' RETURNING m.id""", (body.rating, body.correction, mid, ctx.id))).fetchone()
    if not r:
        raise HTTPException(404, detail={"code": "NOT_FOUND", "message": "Message not found"})
    return {"data": {"messageId": mid, "rating": body.rating, "correctionRecorded": bool(body.correction)}}
