"""Service-to-service auth. Only Express (holding AI_SERVICE_TOKEN) can call this service; end-user identity arrives
as an HMAC-signed context so a compromised network peer cannot forge a role. Browsers never reach this service."""
import base64
import hashlib
import hmac
import json
import time
from dataclasses import dataclass

from fastapi import Depends, Header, HTTPException

from app.config import Settings, get_settings

ROLES = {"CUSTOMER", "SELLER", "WAREHOUSE", "SUPPORT", "ADMIN", "ANONYMOUS"}


@dataclass(frozen=True)
class UserContext:
    id: str | None
    role: str
    seller_id: str | None
    token: str | None  # user's own API token: agent tools call Express with it -> same RBAC as the UI

    @property
    def is_staff(self) -> bool:
        return self.role in {"SUPPORT", "ADMIN", "WAREHOUSE"}


def require_service(authorization: str = Header(default=""), settings: Settings = Depends(get_settings)) -> None:
    expected = f"Bearer {settings.service_token.get_secret_value()}"
    if not hmac.compare_digest(authorization.encode(), expected.encode()):
        raise HTTPException(status_code=401, detail={"code": "UNAUTHORIZED", "message": "Service authentication required"})


def sign_context(ctx_b64: str, secret: str) -> str:
    return hmac.new(secret.encode(), ctx_b64.encode(), hashlib.sha256).hexdigest()


def user_context(
    _: None = Depends(require_service),
    x_user_context: str = Header(default=""),
    x_context_signature: str = Header(default=""),
    x_user_token: str | None = Header(default=None),
    settings: Settings = Depends(get_settings),
) -> UserContext:
    secret = settings.service_token.get_secret_value()
    if not x_user_context or not hmac.compare_digest(sign_context(x_user_context, secret), x_context_signature):
        raise HTTPException(status_code=401, detail={"code": "BAD_CONTEXT", "message": "Missing or forged user context"})
    try:
        data = json.loads(base64.urlsafe_b64decode(x_user_context + "=" * (-len(x_user_context) % 4)))
    except (ValueError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=400, detail={"code": "BAD_CONTEXT", "message": "Malformed user context"}) from exc
    if data.get("role") not in ROLES or abs(time.time() * 1000 - float(data.get("ts", 0))) > 5 * 60_000:
        raise HTTPException(status_code=401, detail={"code": "BAD_CONTEXT", "message": "Expired or invalid user context"})
    return UserContext(id=data.get("id"), role=data["role"], seller_id=data.get("sellerId"), token=x_user_token)


def require_user(ctx: UserContext = Depends(user_context)) -> UserContext:
    if not ctx.id:
        raise HTTPException(status_code=401, detail={"code": "UNAUTHORIZED", "message": "User authentication required"})
    return ctx
