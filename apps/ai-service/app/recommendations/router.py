from fastapi import APIRouter, Depends, Query

from app.recommendations.service import index_all, index_product, recommend
from app.security import require_service

router = APIRouter(tags=["recommendations"], dependencies=[Depends(require_service)])


@router.get("/v1/recommendations")
async def get_recommendations(product_id: str | None = Query(None, pattern=r"^[0-9a-f-]{36}$"), user_id: str | None = Query(None, pattern=r"^[0-9a-f-]{36}$"),
                              category: str | None = Query(None, max_length=80), limit: int = Query(8, ge=1, le=24)) -> dict:
    return await recommend(product_id, user_id, category, limit)


@router.post("/v1/index/products")
async def reindex_all() -> dict:
    return await index_all()


@router.post("/v1/index/products/{product_id}")
async def reindex_one(product_id: str) -> dict:
    return await index_product(product_id)
