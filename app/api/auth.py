"""Authentication and first-run setup API."""

import base64
import binascii
import os
import secrets
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from http import HTTPStatus
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status

from app.config import get_settings
from app.constants.security import AUTH_COOKIE_PATH, BROWSER_AUTH_HEADER, REFRESH_COOKIE
from app.constants.security import (
    AVATAR_DATA_URL_PREFIXES as AVATAR_DATA_URL_PREFIXES,
)
from app.constants.security import (
    DEV_AUTH_DISPLAY_NAME_ENV as DEV_AUTH_DISPLAY_NAME_ENV,
)
from app.constants.security import (
    DEV_AUTH_ENV as DEV_AUTH_ENV,
)
from app.constants.security import (
    DEV_AUTH_USERNAME_ENV as DEV_AUTH_USERNAME_ENV,
)
from app.constants.security import (
    MAX_AVATAR_BYTES as MAX_AVATAR_BYTES,
)
from app.core.app_store import PERMISSION_DESCRIPTIONS, get_app_store
from app.core.orm.repositories.identity import SetupAlreadyCompletedError
from app.core.security import (
    ACCESS_TOKEN_MINUTES,
    LOGIN_SESSION_DAYS,
    REFRESH_TOKEN_DAYS,
    AuthError,
    authenticate_user,
    create_access_token,
    create_login_session,
    create_refresh_token,
    get_current_user,
    hash_password,
    hash_refresh_token,
    public_user,
    refresh_tokens,
    request_ip,
    resolve_device_id,
)
from app.core.two_factor.service import TwoFactorError, TwoFactorService
from app.schemas.auth import (
    AuthTokenResponse,
    ChangePasswordRequest,
    DeleteDeviceResponse,
    DeleteLoginRecordResponse,
    DeviceHeartbeatRequest,
    DeviceHeartbeatResponse,
    LoginRecordResponse,
    LoginRequest,
    LoginSessionListResponse,
    LoginSessionResponse,
    LogoutRequest,
    RefreshRequest,
    RevokeOtherSessionsResponse,
    RevokeSessionResponse,
    SetupRequest,
    SetupStatusResponse,
    TwoFactorEnabledResponse,
    TwoFactorPasswordRequest,
    TwoFactorSetupResponse,
    TwoFactorVerifyRequest,
    UserProfileUpdateRequest,
    UserPublic,
)
from app.schemas.common import StatusResponse

router = APIRouter()


@contextmanager
def _two_factor_errors() -> Iterator[None]:
    try:
        yield
    except TwoFactorError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


def _env_truthy(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in {"1", "true", "yes", "on"}


def _dev_auth_enabled() -> bool:
    return _env_truthy(DEV_AUTH_ENV)


def _current_device_id(http_request: Request) -> str:
    return resolve_device_id(request=http_request)


def _normalize_avatar_base64(value: str | None) -> str | None:
    if value is None:
        return None
    clean = value.strip()
    if not clean:
        return ""
    if not clean.startswith(AVATAR_DATA_URL_PREFIXES):
        raise HTTPException(
            status_code=HTTPStatus.BAD_REQUEST,
            detail="Avatar must be a PNG, JPEG, WebP or GIF data URL",
        )
    _, _, encoded = clean.partition(",")
    try:
        decoded = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise HTTPException(
            status_code=HTTPStatus.BAD_REQUEST, detail="Avatar data is not valid base64"
        ) from exc
    if len(decoded) > MAX_AVATAR_BYTES:
        raise HTTPException(
            status_code=HTTPStatus.BAD_REQUEST, detail="Avatar image must be 512KB or smaller"
        )
    return clean


def _token_response(
    user: dict, refresh_token: str, *, session_id: str | None = None
) -> AuthTokenResponse:
    return AuthTokenResponse(
        access_token=create_access_token(user, session_id=session_id),
        refresh_token=refresh_token,
        expires_in=ACCESS_TOKEN_MINUTES * 60,
        user=UserPublic.model_validate(public_user(user)),
    )


def _browser_mode(request: Request) -> bool:
    if request.headers.get(BROWSER_AUTH_HEADER) != "cookie":
        return False
    origin = request.headers.get("origin")
    if origin and (
        urlsplit(origin).netloc.lower() != request.headers.get("host", "").lower()
        or urlsplit(origin).scheme
        not in ({"https"} if request.scope["scheme"] == "https" else {"http", "https"})
    ):
        raise HTTPException(status_code=HTTPStatus.FORBIDDEN, detail="Invalid request origin")
    return True


def _deliver_tokens(
    tokens: AuthTokenResponse, request: Request, response: Response
) -> AuthTokenResponse:
    response.headers["Cache-Control"] = "no-store"
    if _browser_mode(request):
        # 本地 HTTP 调试使用回环地址；其他主机上的刷新凭据仅随 HTTPS 传输。
        secure = (
            request.scope["scheme"] == "https"
            or request.headers.get("origin", "").startswith("https://")
            or request.url.hostname
            not in {
                "localhost",
                "127.0.0.1",
                "::1",
            }
        )
        response.set_cookie(
            REFRESH_COOKIE,
            tokens.refresh_token,
            httponly=True,
            secure=secure,
            samesite="strict",
            path=AUTH_COOKIE_PATH,
            max_age=REFRESH_TOKEN_DAYS * 86400,
        )
        return tokens.model_copy(update={"refresh_token": ""})
    return tokens


def _refresh_credential(request: Request, body_token: str) -> str:
    if _browser_mode(request):
        return request.cookies.get(REFRESH_COOKIE) or body_token
    return body_token


def _issue_login_tokens(
    user: dict,
    http_request: Request,
    response: Response,
    *,
    device_id: str | None = None,
    audit_action: str,
    audit_details: dict | None = None,
) -> AuthTokenResponse:
    """认证成功后的签发顺序统一，设备上限在返回令牌前执行。"""
    metadata = {
        "user_agent": http_request.headers.get("user-agent", ""),
        "ip_address": request_ip(http_request),
    }
    session = create_login_session(
        user["id"],
        device_id=resolve_device_id(device_id, request=http_request),
        **metadata,
    )
    refresh_token, _ = create_refresh_token(
        user["id"],
        session_id=session["id"],
        user_agent=metadata["user_agent"],
        ip_address=metadata["ip_address"],
    )
    _enforce_device_limit(user["id"], session["id"])
    get_app_store().audit(user["id"], audit_action, "users", audit_details)
    return _deliver_tokens(
        _token_response(user, refresh_token, session_id=session["id"]), http_request, response
    )


def _record_response(record: dict, *, current_session_id: str | None = None) -> LoginRecordResponse:
    revoked_at = record.get("revoked_at")
    expires_at = datetime.fromisoformat(record["expires_at"])
    is_online = bool(record.get("is_online"))
    default_active = (
        not revoked_at
        and expires_at > datetime.now(UTC)
        and (record.get("active_refresh_tokens", 0) > 0 or is_online)
    )
    is_active = bool(record.get("is_active", default_active))
    return LoginRecordResponse(
        id=record["id"],
        device_id=record.get("device_id") or record["id"],
        user_id=record.get("user_id") or "",
        username=record.get("username") or "",
        display_name=record.get("display_name") or "",
        created_at=record["created_at"],
        last_seen_at=record["last_seen_at"],
        expires_at=record["expires_at"],
        revoked_at=revoked_at,
        user_agent=record.get("user_agent") or "",
        ip_address=record.get("ip_address") or "",
        last_ip_address=record.get("last_ip_address") or "",
        session_count=int(record.get("session_count") or 1),
        active_refresh_tokens=int(record.get("active_refresh_tokens") or 0),
        is_current=bool(current_session_id and current_session_id == record["id"]),
        is_active=is_active,
        is_online=is_online,
    )


def _session_response(
    session: dict,
    *,
    current_session_id: str | None = None,
    current_device_id: str | None = None,
    current_user_id: str | None = None,
) -> LoginSessionResponse:
    base = _record_response(session, current_session_id=current_session_id)
    raw_session_ids = session.get("session_ids")
    session_ids = raw_session_ids if isinstance(raw_session_ids, list) else [session["id"]]
    records = [
        _record_response(record, current_session_id=current_session_id)
        for record in session.get("records", [])
        if isinstance(record, dict)
    ]
    is_current = bool(current_session_id and current_session_id in session_ids)
    if not is_current and not current_session_id and current_device_id:
        is_current = (
            session.get("user_id") == current_user_id
            and (session.get("device_id") or session["id"]) == current_device_id
        )
    return LoginSessionResponse(
        **base.model_dump(exclude={"is_current"}), is_current=is_current, records=records
    )


def _device_matches_current(session: dict, current_user, http_request: Request) -> bool:
    raw_session_ids = session.get("session_ids")
    session_ids = raw_session_ids if isinstance(raw_session_ids, list) else [session.get("id")]
    if current_user.session_id and current_user.session_id in session_ids:
        return True
    if current_user.session_id:
        return False
    return session.get("user_id") == current_user.id and (
        session.get("device_id") or session.get("id")
    ) == _current_device_id(http_request)


def _record_matches_current(
    record_id: str, device: dict, current_user, http_request: Request
) -> bool:
    if current_user.session_id:
        return current_user.session_id == record_id
    return _device_matches_current(device, current_user, http_request)


def _enforce_device_limit(user_id: str, session_id: str) -> None:
    max_devices = get_settings().auth_max_devices_per_user
    revoked = get_app_store().enforce_login_session_limit(
        user_id, max_devices, keep_session_id=session_id
    )
    if revoked:
        get_app_store().audit(
            user_id,
            "auth.session_limit_enforced",
            "login_sessions",
            {"max_devices": max_devices, "revoked_session_ids": revoked},
        )


@router.get("/setup/status", response_model=SetupStatusResponse)
def setup_status(request: Request, response: Response) -> SetupStatusResponse:
    response.headers["Cache-Control"] = "no-store"
    return SetupStatusResponse(
        setup_required=not get_app_store().has_users(),
        browser_session=bool(request.cookies.get(REFRESH_COOKIE)),
        # 启动时提供这个公开的外观值，登录页和无配置权限的用户也能应用全站设置。
        app_glass_intensity=get_settings().app_glass_intensity,
    )


@router.post("/setup", response_model=AuthTokenResponse)
def setup(request: SetupRequest, http_request: Request, response: Response) -> AuthTokenResponse:
    _browser_mode(http_request)
    store = get_app_store()
    if store.has_users():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="Setup has already been completed"
        )

    store.migrate_config_json_once()
    try:
        user = store.create_user(
            username=request.username,
            password_hash=hash_password(request.password),
            display_name=request.display_name,
            role_names=["admin"],
            first_only=True,
        )
    except SetupAlreadyCompletedError as exc:
        raise HTTPException(status_code=HTTPStatus.CONFLICT, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc

    settings = get_settings()
    store.migrate_legacy_user_data(user["id"], settings.workspace_dir)
    return _issue_login_tokens(
        user,
        http_request,
        response,
        device_id=request.device_id,
        audit_action="auth.setup",
        audit_details={"permissions": list(PERMISSION_DESCRIPTIONS)},
    )


@router.post("/dev-login", response_model=AuthTokenResponse)
def dev_login(http_request: Request, response: Response) -> AuthTokenResponse:
    _browser_mode(http_request)
    if not _dev_auth_enabled():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Development auth is disabled"
        )

    store = get_app_store()
    store.migrate_config_json_once()
    username = os.environ.get(DEV_AUTH_USERNAME_ENV, "dev_admin").strip() or "dev_admin"
    display_name = os.environ.get(DEV_AUTH_DISPLAY_NAME_ENV, "Dev Admin").strip() or "Dev Admin"
    if len(username) < 3:
        raise HTTPException(
            status_code=HTTPStatus.BAD_REQUEST,
            detail=f"{DEV_AUTH_USERNAME_ENV} must be at least 3 characters",
        )

    user = store.get_user_by_username(username)
    if user:
        if store.two_factor.is_enabled(user["id"]):
            raise HTTPException(
                status_code=HTTPStatus.FORBIDDEN,
                detail="Two-factor authentication requires a normal login",
            )
        user = store.update_user(
            user["id"], display_name=display_name, is_active=True, role_names=["admin"]
        )
    else:
        # 仅在显式开发开关打开时创建本地管理员，方便沙箱验证页面而不暴露生产登录入口。
        user = store.create_user(
            username=username,
            password_hash=hash_password(secrets.token_urlsafe(32)),
            display_name=display_name,
            role_names=["admin"],
        )
        settings = get_settings()
        store.migrate_legacy_user_data(user["id"], settings.workspace_dir)

    store.touch_login(user["id"])
    user = store.get_user_by_id(user["id"]) or user
    return _issue_login_tokens(user, http_request, response, audit_action="auth.dev_login")


@router.post("/login", response_model=AuthTokenResponse)
def login(request: LoginRequest, http_request: Request, response: Response) -> AuthTokenResponse:
    _browser_mode(http_request)
    with _two_factor_errors():
        user = authenticate_user(
            request.username,
            request.password,
            request.two_factor_code,
            source=request_ip(http_request),
        )
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid username or password"
        )
    return _issue_login_tokens(
        user, http_request, response, device_id=request.device_id, audit_action="auth.login"
    )


@router.post("/refresh", response_model=AuthTokenResponse)
def refresh(
    request: RefreshRequest, http_request: Request, response: Response
) -> AuthTokenResponse:
    try:
        access_token, refresh_token, user = refresh_tokens(
            _refresh_credential(http_request, request.refresh_token),
            user_agent=http_request.headers.get("user-agent", ""),
            ip_address=request_ip(http_request),
            device_id=resolve_device_id(request.device_id, request=http_request),
        )
    except AuthError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc)) from exc
    tokens = AuthTokenResponse(
        access_token=access_token,
        refresh_token=refresh_token,
        expires_in=ACCESS_TOKEN_MINUTES * 60,
        user=UserPublic.model_validate(public_user(user)),
    )

    return _deliver_tokens(tokens, http_request, response)


@router.post("/logout")
def logout(request: LogoutRequest, http_request: Request, response: Response) -> StatusResponse:
    token = _refresh_credential(http_request, request.refresh_token)
    if _browser_mode(http_request):
        response.delete_cookie(
            REFRESH_COOKIE, path=AUTH_COOKIE_PATH, httponly=True, samesite="strict"
        )
    record = get_app_store().get_refresh_token(hash_refresh_token(token))
    if record and not record.get("revoked_at"):
        if record.get("session_id"):
            get_app_store().revoke_login_session(record["session_id"])
        else:
            get_app_store().revoke_refresh_token(record["id"])
    return StatusResponse()


@router.get("/sessions", response_model=LoginSessionListResponse)
def list_login_sessions(
    http_request: Request, current_user=Depends(get_current_user)
) -> LoginSessionListResponse:
    sessions = [
        _session_response(
            session,
            current_session_id=current_user.session_id,
            current_device_id=_current_device_id(http_request),
            current_user_id=current_user.id,
        )
        for session in get_app_store().list_login_sessions(
            None if current_user.is_admin else current_user.id
        )
    ]
    return LoginSessionListResponse(
        sessions=sessions,
        max_lifetime_days=LOGIN_SESSION_DAYS,
        max_devices_per_user=get_settings().auth_max_devices_per_user,
        refresh_token_days=REFRESH_TOKEN_DAYS,
    )


@router.post("/device/heartbeat", response_model=DeviceHeartbeatResponse)
def heartbeat_login_device(
    http_request: Request,
    payload: DeviceHeartbeatRequest | None = None,
    current_user=Depends(get_current_user),
) -> DeviceHeartbeatResponse:
    device_id = resolve_device_id(payload.device_id if payload else None, request=http_request)
    device = get_app_store().heartbeat_login_device(
        current_user.id,
        session_id=current_user.session_id,
        expires_at=(datetime.now(UTC) + timedelta(days=LOGIN_SESSION_DAYS))
        .replace(microsecond=0)
        .isoformat(),
        user_agent=http_request.headers.get("user-agent", ""),
        ip_address=request_ip(http_request),
        device_id=device_id,
    )
    return DeviceHeartbeatResponse(
        device_id=device.get("device_id") or device_id,
        last_seen_at=device["last_seen_at"],
        is_online=bool(device.get("is_online")),
    )


@router.post("/sessions/revoke-others", response_model=RevokeOtherSessionsResponse)
def revoke_other_login_sessions(
    current_user=Depends(get_current_user),
) -> RevokeOtherSessionsResponse:
    try:
        # 用户范围和保留设备均来自已验证的登录会话，管理员也不能借此批量操作其他用户。
        result = get_app_store().revoke_other_login_devices(
            current_user.id,
            current_session_id=current_user.session_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    return RevokeOtherSessionsResponse.model_validate(result)


@router.delete("/sessions/{session_id}")
def revoke_login_session(
    session_id: str,
    http_request: Request,
    user_id: str | None = Query(default=None),
    current_user=Depends(get_current_user),
) -> RevokeSessionResponse:
    store = get_app_store()
    target_user_id = user_id if current_user.is_admin else current_user.id
    session = store.get_login_device(session_id, user_id=target_user_id)
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Login session not found")
    store.revoke_login_device(session_id, user_id=target_user_id)
    store.audit(
        current_user.id,
        "auth.session_revoke",
        "login_sessions",
        {"device_id": session.get("device_id") or session_id, "user_id": session.get("user_id")},
    )
    return RevokeSessionResponse(
        revoked_current=_device_matches_current(session, current_user, http_request)
    )


@router.delete("/sessions/{device_id}/device")
def delete_login_device(
    device_id: str,
    http_request: Request,
    user_id: str | None = Query(default=None),
    current_user=Depends(get_current_user),
) -> DeleteDeviceResponse:
    store = get_app_store()
    target_user_id = user_id if current_user.is_admin else current_user.id
    device = store.get_login_device(device_id, user_id=target_user_id)
    if not device:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Login device not found")
    deleted_current = _device_matches_current(device, current_user, http_request)
    deleted_ids = store.delete_login_device(device_id, user_id=target_user_id)
    store.audit(
        current_user.id,
        "auth.device_delete",
        "login_sessions",
        {
            "device_id": device.get("device_id") or device_id,
            "user_id": device.get("user_id"),
            "deleted_session_ids": deleted_ids,
        },
    )
    return DeleteDeviceResponse(deleted=len(deleted_ids), deleted_current=deleted_current)


@router.delete("/sessions/{device_id}/records/{record_id}")
def delete_login_record(
    device_id: str,
    record_id: str,
    http_request: Request,
    user_id: str | None = Query(default=None),
    current_user=Depends(get_current_user),
) -> DeleteLoginRecordResponse:
    store = get_app_store()
    target_user_id = user_id if current_user.is_admin else current_user.id
    device = store.get_login_device(device_id, user_id=target_user_id)
    raw_session_ids = device.get("session_ids") if device else None
    session_ids = raw_session_ids if isinstance(raw_session_ids, list) else []
    if not device or record_id not in session_ids:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Login record not found")
    deleted_current = _record_matches_current(record_id, device, current_user, http_request)
    if not store.delete_login_session_record(record_id, user_id=target_user_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Login record not found")
    store.audit(
        current_user.id,
        "auth.record_delete",
        "login_sessions",
        {
            "device_id": device.get("device_id") or device_id,
            "record_id": record_id,
            "user_id": device.get("user_id"),
        },
    )
    return DeleteLoginRecordResponse(deleted_current=deleted_current)


@router.get("/me", response_model=UserPublic)
def me(user=Depends(get_current_user)) -> UserPublic:
    record = get_app_store().get_user_by_id(user.id)
    if not record:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    return UserPublic.model_validate(public_user(record))


@router.patch("/me/profile", response_model=UserPublic)
def update_profile(
    request: UserProfileUpdateRequest, current_user=Depends(get_current_user)
) -> UserPublic:
    avatar_base64 = _normalize_avatar_base64(request.avatar_base64)
    try:
        user = get_app_store().update_user(
            current_user.id,
            display_name=request.display_name,
            avatar_base64=avatar_base64,
        )
    except KeyError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found") from exc
    get_app_store().audit(
        current_user.id, "auth.profile_update", "users", {"avatar": avatar_base64 is not None}
    )
    return UserPublic.model_validate(public_user(user))


@router.patch("/me/password")
def change_password(
    request: ChangePasswordRequest, current_user=Depends(get_current_user)
) -> StatusResponse:
    with _two_factor_errors():
        TwoFactorService().change_password(
            current_user.id,
            request.current_password,
            request.new_password,
            request.two_factor_code,
            session_id=current_user.session_id,
        )
    return StatusResponse()


@router.post("/me/two-factor/setup", response_model=TwoFactorSetupResponse)
def start_two_factor_setup(
    request: TwoFactorPasswordRequest, response: Response, current_user=Depends(get_current_user)
) -> TwoFactorSetupResponse:
    response.headers["Cache-Control"] = "no-store"
    with _two_factor_errors():
        return TwoFactorService().start_setup(current_user.id, request.current_password)


@router.post("/me/two-factor/enable", response_model=TwoFactorEnabledResponse)
def enable_two_factor(
    request: TwoFactorVerifyRequest, response: Response, current_user=Depends(get_current_user)
) -> TwoFactorEnabledResponse:
    response.headers["Cache-Control"] = "no-store"
    with _two_factor_errors():
        return TwoFactorService().enable(
            current_user.id, request.current_password, request.code, current_user.session_id
        )


@router.post("/me/two-factor/disable")
def disable_two_factor(
    request: TwoFactorVerifyRequest, current_user=Depends(get_current_user)
) -> StatusResponse:
    with _two_factor_errors():
        TwoFactorService().disable(current_user.id, request.current_password, request.code)
    return StatusResponse()
