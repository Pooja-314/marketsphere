from fastapi import APIRouter, Depends, File, HTTPException, UploadFile

from app.feeds.parser import FeedError, process_feed
from app.observability import metrics
from app.security import require_service

router = APIRouter(prefix="/v1/feeds", tags=["feeds"], dependencies=[Depends(require_service)])


@router.post("/validate")
async def validate_feed(file: UploadFile = File(...)) -> dict:
    content = await file.read(2 * 1024 * 1024 + 1)
    if len(content) > 2 * 1024 * 1024:
        raise HTTPException(413, detail={"code": "FEED_TOO_LARGE", "message": "Feed exceeds 2 MB"})
    try:
        report = process_feed(content, file.filename or "feed.csv")
    except FeedError as e:
        metrics.inc("ai_feed_batches_total", outcome="rejected")
        raise HTTPException(422, detail={"code": e.code, "message": e.message}) from e
    metrics.inc("ai_feed_batches_total", outcome="processed")
    metrics.inc("ai_feed_rows_total", report["validRows"], status="valid")
    metrics.inc("ai_feed_rows_total", report["invalidRows"], status="invalid")
    return report
