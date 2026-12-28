"""Authentication, JWT, password hashing, and RBAC helpers."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi import Depends, Header, HTTPException, Request, status
from starlette.concurrency import run_in_threadpool

from app.constants.security import (
    ACCESS_TOKEN_MINUTES as ACCESS_TOKEN_MINUTES,
)
from app.constants.security import (
    DEVICE_ID_HEADER as DEVICE_ID_HEADER,
)
from app.constants.security import (
    JWT_ALGORITHM as JWT_ALGORITHM,
)
from app.constants.security import (
    LOGIN_SESSION_DAYS as LOGIN_SESSION_DAYS,
)
from app.constants.security import (
    REFRESH_TOKEN_DAYS as REFRESH_TOKEN_DAYS,
)
from app.core.app_store import get_app_store
from app.schemas.auth import UserPublic

try:  # pragma: no cover - exercised when dependency is installed.
    import jwt as pyjwt
except Exception:  # pragma: no cover - stdlib fallback keeps local tests runnable.
    pyjwt = None

try:  # pragma: no cover - exercised when dependency is installed.
    from pwdlib import PasswordHash

    _password_hash = PasswordHash.recommended()
except Exception:  # pragma: no cover - stdlib fallback keeps local tests runnable.
    _password_hash = None


class AuthError(RuntimeError):
    """Raised for authentication failures."""


@dataclass(frozen=True)
class CurrentUser:
    id: str
    username: str
    display_name: str
    roles: tuple[str, ...]
    permissions: frozenset[str]
    is_active: bool
    session_id: str | None = None
    token_iat: int | None = None

    @property
    def is_admin(self) -> bool:
        return "*" in self.permissions or "admin" in self.roles

    def can(self, permission: str) -> bool:
        return self.is_admin or permission in self.permissions


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode((data + padding).encode("ascii"))


def _jwt_encode(payload: dict[str, Any], secret: str) -> str:
    if pyjwt is not None:
        return pyjwt.encode(payload, secret, algorithm=JWT_ALGORITHM)
    header = {"alg": JWT_ALGORITHM, "typ": "JWT"}
    signing_input = f"{_b64url(json.dumps(header, separators=(',', ':')).encode())}.{_b64url(json.dumps(payload, separators=(',', ':')).encode())}"
    signature = hmac.new(secret.encode(), signing_input.encode(), hashlib.sha256).digest()
    return f"{signing_input}.{_b64url(signature)}"


def _jwt_decode(token: str, secret: str) -> dict[str, Any]:
    if pyjwt is not None:
        return pyjwt.decode(token, secret, algorithms=[JWT_ALGORITHM])
    parts = token.split(".")
    if len(parts) != 3:
        raise AuthError("Invalid token")
    signing_input = ".".join(parts[:2])
    expected = _b64url(hmac.new(secret.encode(), signing_input.encode(), hashlib.sha256).digest())
    if not hmac.compare_digest(expected, parts[2]):
        raise AuthError("Invalid token signature")
    payload = json.loads(_b64url_decode(parts[1]).decode())
    exp = payload.get("exp")
    if exp is not None and datetime.now(UTC).timestamp() > float(exp):
        raise AuthError("Token expired")
    return payload


def hash_password(password: str) -> str:
    if _password_hash is not None:
        return _password_hash.hash(password)
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 260_000)
    return f"pbkdf2_sha256${salt}${digest.hex()}"


def verify_password(password: str, password_hash: str) -> bool:
    if _password_hash is not None and not password_hash.startswith("pbkdf2_sha256$"):
        try:
            return bool(_password_hash.verify(password, password_hash))
        except Exception:
            return False
    try:
        _, salt, digest_hex = password_hash.split("$", 2)
    except ValueError:
        return False
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 260_000)
    return hmac.compare_digest(digest.hex(), digest_hex)


def hash_refresh_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def get_jwt_secret() -> str:
    secret = get_app_store().jwt_secret
    if not secret:
        raise RuntimeError("JWT secret is not initialized")
    return secret


def _session_expires_at() -> datetime:
    return datetime.now(UTC) + timedelta(days=LOGIN_SESSION_DAYS)


def _refresh_expires_at(session: dict[str, Any] | None = None) -> datetime:
    expires = datetime.now(UTC) + timedelta(days=REFRESH_TOKEN_DAYS)
    if session:
        session_expires = datetime.fromisoformat(session["expires_at"])
        expires = min(expires, session_expires)
    return expires


def normalize_device_id(value: str | None) -> str:
    """Normalize a client-provided stable device identifier."""
    return "".join(
        ch for ch in (value or "").strip() if ch.isalnum() or ch in {"-", "_", ".", ":"}
    )[:128]


def resolve_device_id(
    provided: str | None = None,
    *,
    request: Request | None = None,
    user_agent: str = "",
    ip_address: str = "",
) -> str:
    """Resolve a stable device id, falling back to a coarse UA/IP fingerprint for non-browser clients."""
    header_value = request.headers.get(DEVICE_ID_HEADER) if request else ""
    device_id = normalize_device_id(provided) or normalize_device_id(header_value)
    if device_id:
        return device_id
    source_user_agent = user_agent or (request.headers.get("user-agent", "") if request else "")
    source_ip = ip_address or (request_ip(request) if request else "")
    fingerprint = hashlib.sha256(f"{source_user_agent}\0{source_ip}".encode()).hexdigest()[:32]
    return f"fp_{fingerprint}"


def create_login_session(
    user_id: str,
    *,
    user_agent: str = "",
    ip_address: str = "",
    device_id: str = "",
) -> dict[str, Any]:
    return get_app_store().create_login_session(
        user_id=user_id,
        expires_at=_session_expires_at().replace(microsecond=0).isoformat(),
        user_agent=user_agent,
        ip_address=ip_address,
        device_id=device_id,
    )


def create_access_token(user: dict[str, Any], *, session_id: str | None = None) -> str:
    now = datetime.now(UTC)
    payload = {
        "sub": user["id"],
        "username": user["username"],
        "roles": user.get("roles", []),
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=ACCESS_TOKEN_MINUTES)).timestamp()),
        "typ": "access",
    }
    if session_id:
        payload["sid"] = session_id
    return _jwt_encode(payload, get_jwt_secret())


def create_refresh_token(
    user_id: str,
    *,
    session_id: str | None = None,
    expires_at: datetime | None = None,
    user_agent: str = "",
    ip_address: str = "",
) -> tuple[str, str]:
    token = secrets.token_urlsafe(48)
    expires = expires_at or _refresh_expires_at()
    token_id = get_app_store().create_refresh_token(
        user_id=user_id,
        session_id=session_id,
        token_hash=hash_refresh_token(token),
        expires_at=expires.replace(microsecond=0).isoformat(),
        user_agent=user_agent,
        ip_address=ip_address,
    )
    return token, token_id


def public_user(
    user: dict[str, Any], *, page_permissions: dict[str, str] | None = None
) -> UserPublic:
    store = get_app_store()
    two_factor = (
        bool(user["two_factor_enabled"])
        if "two_factor_enabled" in user
        else store.two_factor.is_enabled(user["id"])
    )
    return UserPublic(
        id=user["id"],
        username=user["username"],
        display_name=user.get("display_name") or "",
        avatar_base64=user.get("avatar_base64") or "",
        roles=user.get("roles", []),
        permissions=user.get("permissions", []),
        page_permissions=page_permissions
        if page_permissions is not None
        else store.list_page_permissions(),
        is_active=bool(user.get("is_active")),
        two_factor_enabled=two_factor,
        created_at=user.get("created_at"),
        updated_at=user.get("updated_at"),
        last_login_at=user.get("last_login_at"),
    )


def to_current_user(
    user: dict[str, Any], *, session_id: str | None = None, token_iat: int | None = None
) -> CurrentUser:
    return CurrentUser(
        id=user["id"],
        username=user["username"],
        display_name=user.get("display_name") or "",
        roles=tuple(user.get("roles") or []),
        permissions=frozenset(user.get("permissions") or []),
        is_active=bool(user.get("is_active")),
        session_id=session_id,
        token_iat=token_iat,
    )


def authenticate_user(
    username: str, password: str, two_factor_code: str | None = None, *, source: str = ""
) -> dict[str, Any] | None:
    from app.core.two_factor.service import TwoFactorService

    user_id = TwoFactorService().authenticate(username, password, two_factor_code, source)
    return get_app_store().get_user_by_id(user_id) if user_id else None


def decode_access_token(token: str) -> CurrentUser:
    try:
        payload = _jwt_decode(token, get_jwt_secret())
    except Exception as exc:
        raise AuthError(str(exc)) from exc
    if payload.get("typ") != "access" or not payload.get("sub"):
        raise AuthError("Invalid token type")
    session_id = str(payload["sid"]) if payload.get("sid") else None
    user, two_factor_enabled, session_active = get_app_store().identity.get_auth_identity_for_token(
        str(payload["sub"]), session_id
    )
    if not user or not user.get("is_active"):
        raise AuthError("User is inactive or missing")
    if not session_id and two_factor_enabled:
        raise AuthError("Two-factor authentication requires a new login")
    if session_id and not session_active:
        raise AuthError("Login session is no longer active")
    raw_iat = payload.get("iat")
    token_iat = int(raw_iat) if isinstance(raw_iat, (int, float)) else None
    return to_current_user(user, session_id=session_id, token_iat=token_iat)


def refresh_tokens(
    refresh_token: str,
    *,
    user_agent: str = "",
    ip_address: str = "",
    device_id: str = "",
) -> tuple[str, str, dict[str, Any]]:
    next_refresh = secrets.token_urlsafe(48)
    store = get_app_store()
    try:
        user_id, session_id = store.login_sessions.rotate_refresh(
            hash_refresh_token(refresh_token),
            hash_refresh_token(next_refresh),
            expires=_refresh_expires_at(),
            session_expires=_session_expires_at(),
            device_id=normalize_device_id(device_id),
            user_agent=user_agent,
            ip_address=ip_address,
        )
    except ValueError as exc:
        raise AuthError(str(exc)) from exc
    user = store.get_user_by_id(user_id)
    if not user:
        raise AuthError("User is inactive or missing")
    return create_access_token(user, session_id=session_id), next_refresh, user


def bearer_from_header(authorization: str | None) -> str | None:
    if not authorization:
        return None
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        return None
    return token.strip()


def ensure_legacy_device_active(request: Request, user: CurrentUser) -> None:
    if user.session_id:
        return
    store = get_app_store()
    # 无 sid 旧令牌一旦在签发后发生任意会话撤销，即禁止通过伪造 X-Device-Id 绕过登出。
    if user.token_iat is not None:
        issued_iso = (
            datetime.fromtimestamp(user.token_iat, tz=UTC).replace(microsecond=0).isoformat()
        )
        if store.login_sessions.has_revoked_session_since(user.id, issued_iso):
            raise AuthError("Login device has been signed out")
    device_id = resolve_device_id(request=request)
    device = store.get_login_device(device_id, user_id=user.id)
    if device and device.get("revoked_at"):
        raise AuthError("Login device has been signed out")


async def get_current_user(
    request: Request,
    authorization: str | None = Header(default=None),
) -> CurrentUser:
    cached = getattr(request.state, "current_user", None)
    if isinstance(cached, CurrentUser):
        return cached
    token = bearer_from_header(authorization)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
            headers={"WWW-Authenticate": "Bearer"},
        )
    try:
        user = await run_in_threadpool(decode_access_token, token)
    except AuthError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(exc) or "Invalid token",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    try:
        await run_in_threadpool(ensure_legacy_device_active, request, user)
    except AuthError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(exc) or "Invalid token",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    request.state.current_user = user
    return user


def require_permissions(*permissions: str) -> Callable:
    async def dependency(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
        missing = [permission for permission in permissions if not user.can(permission)]
        if missing:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Missing permission: {', '.join(missing)}",
            )
        return user

    return dependency


def _ensure_workspace_layout(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    for name in ("memory", "knowledge", "skills"):
        (path / name).mkdir(parents=True, exist_ok=True)
    memory_file = path / "MEMORY.md"
    if not memory_file.exists():
        memory_file.write_text("", encoding="utf-8")
    return path


def user_workspace_dir(workspace_dir: str, user_id: str) -> str:
    safe_user_id = str(user_id).strip()
    if not safe_user_id or safe_user_id in {".", ".."} or Path(safe_user_id).name != safe_user_id:
        raise ValueError("invalid user id")
    root = Path(workspace_dir).expanduser()
    user_root = root / "users" / safe_user_id
    return str(_ensure_workspace_layout(user_root))


def request_ip(request: Request) -> str:
    # 仅信任 ASGI 服务器按可信代理列表解析后的客户端地址。
    return request.client.host if request.client else ""
