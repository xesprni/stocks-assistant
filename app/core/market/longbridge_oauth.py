"""Longbridge 原生 OAuth：按配置作用域注册客户端并管理授权生命周期。

Python SDK 未暴露自定义 TokenStorage，Token 按 SDK 格式在用户目录持久化。
独立注册的 client_id 隔离账户，目录 0700 / 文件 0600 防止其他系统用户读取。
不接受外部 client_id，避免复用本机其他应用或其他用户的 SDK Token。
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import os
import secrets
import socket
import threading
import time
from concurrent.futures import Future
from concurrent.futures import TimeoutError as FutureTimeoutError
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlencode, urlsplit

import httpx

from app.constants.longbridge import (
    _CLIENT_ID as _CLIENT_ID,
)
from app.constants.longbridge import (
    AUTH_TIMEOUT as AUTH_TIMEOUT,
)
from app.constants.longbridge import (
    AUTHORIZE_URL,
    LOOPBACK_HOSTS,
    OAUTH_HTTP_TIMEOUT,
    OAUTH_SECRET_BYTES,
    TOKEN_URL,
    WEB_CALLBACK_PATH,
)
from app.constants.longbridge import (
    REGISTER_URL as REGISTER_URL,
)
from app.constants.security import Permission
from app.core.app_store import AppStore, get_app_store
from app.core.market.errors import LongbridgeUnavailableError
from app.core.security import CurrentUser, to_current_user
from app.schemas.longbridge_oauth import (
    LongbridgeOAuthCallback,
    LongbridgeOAuthStatus,
    LongbridgeTokenGrant,
)

logger = logging.getLogger("stocks-assistant.longbridge-oauth")
_handles: dict[str, Any] = {}
_handles_lock = threading.RLock()
_restorations: dict[str, Future] = {}
_revoked_clients: set[str] = set()


def _token_path(client_id: str) -> Path:
    if not _CLIENT_ID.fullmatch(client_id):
        raise LongbridgeUnavailableError("长桥 OAuth 客户端无效，请重新授权")
    return Path.home() / ".longbridge" / "openapi" / "tokens" / client_id


def _safe_token_path(path: Path) -> bool:
    return not any(
        item.is_symlink()
        for item in (path, path.parent, path.parent.parent, path.parent.parent.parent)
    )


def _read_token(client_id: str) -> dict[str, Any]:
    if not client_id:
        return {}
    with _handles_lock:
        if client_id in _revoked_clients:
            return {}
    try:
        path = _token_path(client_id)
        if not _safe_token_path(path) or not path.is_file():
            return {}
        if path.stat().st_size > 64 * 1024:
            return {}
        token = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(token, dict) or token.get("client_id") != client_id:
            return {}
        return token
    except (OSError, ValueError, LongbridgeUnavailableError):
        return {}


def oauth_connected(settings: Any) -> bool:
    token = _read_token(str(getattr(settings, "longbridge_oauth_client_id", "") or ""))
    try:
        return bool(token.get("access_token")) and (
            float(token.get("expires_at") or 0) > time.time() or bool(token.get("refresh_token"))
        )
    except (ValueError, TypeError):
        return False


def _reserve_token(client_id: str) -> None:
    path = _token_path(client_id)
    with _handles_lock:
        if client_id in _revoked_clients:
            raise LongbridgeUnavailableError("长桥返回了已断开的客户端，请重试")
    # 不跟随缓存目录符号链接，也不覆盖已存在的凭据（包括其他应用的授权）。
    for directory in (path.parent.parent.parent, path.parent.parent, path.parent):
        if directory.is_symlink():
            raise LongbridgeUnavailableError("长桥 OAuth 缓存目录不能是符号链接")
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    path.parent.chmod(0o700)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    os.close(fd)


def _forget_client(client_id: str) -> None:
    if not client_id:
        return
    with _handles_lock:
        _revoked_clients.add(client_id)
        _handles.pop(client_id, None)
        _restorations.pop(client_id, None)
    try:
        path = _token_path(client_id)
        if _safe_token_path(path):
            path.unlink(missing_ok=True)
    except (OSError, LongbridgeUnavailableError):
        logger.warning("Could not remove a Longbridge OAuth cache file")


async def _restore_oauth(client_id: str):
    from longbridge.openapi import OAuthBuilder

    loop = asyncio.get_running_loop()
    port = _available_port()
    callback_url = f"http://localhost:{port}/callback"

    def refuse_authorization(url):
        loop.call_soon_threadsafe(lambda: asyncio.create_task(_abort_callback(callback_url, url)))

    future = asyncio.ensure_future(
        OAuthBuilder(client_id, callback_port=port).build_async(refuse_authorization)
    )
    # 普通行情请求只能恢复/刷新已授权 Token，不能隐式启动浏览器授权。
    try:
        return await future
    except Exception as exc:
        raise LongbridgeUnavailableError("长桥 OAuth 已失效，请在配置页面重新授权") from exc


def _available_port() -> int:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


async def _abort_callback(callback_url: str | None, authorization_url: str | None) -> None:
    if not callback_url or not authorization_url:
        return
    # SDK 连拒绝回调也校验 state，只向本次 SDK 监听器回送它自己生成的值。
    state = parse_qs(urlsplit(authorization_url).query).get("state", [""])[0]
    async with httpx.AsyncClient(timeout=1, trust_env=False) as client:
        for attempt in range(3):
            try:
                await client.get(
                    callback_url.replace("localhost", "127.0.0.1"),
                    params={"error": "access_denied", "state": state},
                )
                return
            except httpx.HTTPError:
                if attempt < 2:
                    await asyncio.sleep(0.05)


def get_oauth(settings: Any):
    client_id = str(getattr(settings, "longbridge_oauth_client_id", "") or "")
    if not oauth_connected(settings):
        raise LongbridgeUnavailableError("请在配置页面完成长桥 OAuth 授权")
    with _handles_lock:
        if client_id in _revoked_clients:
            raise LongbridgeUnavailableError("长桥 OAuth 已断开，请重新授权")
        if client_id in _handles:
            return _handles[client_id]
        future = _restorations.get(client_id)
        if future is None:
            future = Future()
            _restorations[client_id] = future

            def restore():
                try:
                    oauth = asyncio.run(_restore_oauth(client_id))
                    # SDK 刷新可能在断开之后重新写入文件，失效标记防止旧授权复活。
                    with _handles_lock:
                        revoked = client_id in _revoked_clients
                    if revoked:
                        _forget_client(client_id)
                        raise LongbridgeUnavailableError("长桥 OAuth 已断开，请重新授权")
                    future.set_result(oauth)
                except Exception as exc:
                    future.set_exception(exc)

            # SDK 网络等待不能拖住请求线程；后台继续正常结束，避免 cancel 遗留监听器。
            threading.Thread(target=restore, daemon=True, name="longbridge-oauth-restore").start()
    try:
        oauth = future.result(timeout=25)
    except FutureTimeoutError as exc:
        raise LongbridgeUnavailableError("长桥 OAuth 刷新超时，请稍后重试") from exc
    except Exception:
        with _handles_lock:
            _restorations.pop(client_id, None)
        raise
    with _handles_lock:
        _restorations.pop(client_id, None)
        # 断开期间完成的旧凭据恢复不能重新进入共享缓存。
        if client_id in _revoked_clients or not oauth_connected(settings):
            _forget_client(client_id)
            raise LongbridgeUnavailableError("长桥 OAuth 已断开，请重新授权")
        _handles[client_id] = oauth
    return oauth


class LongbridgeOAuthOriginError(ValueError):
    """工作台的 HTTPS 来源无法与本次请求的域名对应。"""


def _browser_callback(origin: str | None, request_host: str | None = None) -> str | None:
    """使用已发布的工作台端口；远程回调只接受当前请求域名的 HTTPS 源。"""
    if not origin or "\\" in origin or any(char.isspace() for char in origin):
        return None
    try:
        parts = urlsplit(origin)
        host = parts.hostname
        if (
            parts.scheme not in {"http", "https"}
            or not host
            or parts.username is not None
            or parts.password is not None
            or parts.path
            or "?" in origin
            or "#" in origin
        ):
            return None
        if host not in LOOPBACK_HOSTS:
            # TLS 可在反向代理终止。浏览器提供协议，Host 约束目标，不采信转发域名。
            if parts.scheme != "https" or not request_host:
                return None
            if parts.netloc.lower().removesuffix(":443") != request_host.lower().removesuffix(
                ":443"
            ):
                return None
        authority = f"[{host}]" if ":" in host else host
        port = f":{parts.port}" if parts.port is not None else ""
        return f"{parts.scheme}://{authority}{port}{WEB_CALLBACK_PATH}"
    except ValueError:
        return None


@dataclass
class _BrowserGrant:
    redirect_uri: str
    state: str = field(default_factory=lambda: secrets.token_urlsafe(OAUTH_SECRET_BYTES))
    verifier: str = field(default_factory=lambda: secrets.token_urlsafe(OAUTH_SECRET_BYTES))
    reply: asyncio.Future[LongbridgeOAuthCallback | None] = field(
        default_factory=lambda: asyncio.get_running_loop().create_future()
    )

    def authorization_url(self, client_id: str) -> str:
        digest = hashlib.sha256(self.verifier.encode("ascii")).digest()
        query = urlencode(
            {
                "client_id": client_id,
                "redirect_uri": self.redirect_uri,
                "response_type": "code",
                "state": self.state,
                "code_challenge_method": "S256",
                "code_challenge": base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii"),
            }
        )
        return f"{AUTHORIZE_URL}?{query}"

    async def exchange(self, client_id: str, expires_at: float) -> None:
        # 浏览器仅提交一次性 code。verifier 和 Token 始终留在后端。
        reply = await asyncio.wait_for(self.reply, timeout=max(0, expires_at - time.time()))
        if reply is None or reply.error or not reply.code:
            raise LongbridgeUnavailableError("长桥授权已取消")
        async with httpx.AsyncClient(timeout=OAUTH_HTTP_TIMEOUT) as client:
            response = await client.post(
                TOKEN_URL,
                data={
                    "grant_type": "authorization_code",
                    "client_id": client_id,
                    "redirect_uri": self.redirect_uri,
                    "code": reply.code.get_secret_value(),
                    "code_verifier": self.verifier,
                },
            )
            response.raise_for_status()
            grant = LongbridgeTokenGrant.model_validate(response.json())
        # 只写本次注册时独占创建的私有文件，保持 SDK 恢复和自动续期的缓存格式。
        path = _token_path(client_id)
        if not _safe_token_path(path):
            raise LongbridgeUnavailableError("长桥 OAuth 缓存路径无效")
        fd = os.open(path, os.O_WRONLY | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0))
        with os.fdopen(fd, "w", encoding="utf-8") as target:
            json.dump(
                {
                    "client_id": client_id,
                    "access_token": grant.access_token.get_secret_value(),
                    "refresh_token": grant.refresh_token.get_secret_value()
                    if grant.refresh_token
                    else None,
                    "expires_at": int(time.time()) + grant.expires_in,
                },
                target,
            )


@dataclass
class _Authorization:
    actor: CurrentUser
    store: AppStore
    client_id: str = ""
    callback_url: str | None = None
    authorization_url: str | None = None
    error: str | None = None
    expires_at: float = field(default_factory=lambda: time.time() + AUTH_TIMEOUT)
    ready: asyncio.Event = field(default_factory=asyncio.Event)
    task: asyncio.Task | None = None
    cancelled: bool = False
    oauth_future: asyncio.Future | None = None
    browser: _BrowserGrant | None = None

    async def abort(self) -> None:
        self.cancelled = True
        if self.browser:
            if not self.browser.reply.done():
                self.browser.reply.set_result(None)
        else:
            await _abort_callback(self.callback_url, self.authorization_url)


class LongbridgeOAuthService:
    def __init__(self):
        self._sessions: dict[tuple[str, str], _Authorization] = {}

    @staticmethod
    def _key(current: CurrentUser) -> tuple[str, str]:
        return (
            str(get_app_store().db_path),
            "system" if current.can(Permission.CONFIG_WRITE) else current.id,
        )

    @staticmethod
    def _stored(current: CurrentUser) -> dict[str, Any]:
        store = get_app_store()
        return (
            store.get_config()
            if current.can(Permission.CONFIG_WRITE)
            else store.get_user_config(current.id)
        )

    def status(self, current: CurrentUser) -> LongbridgeOAuthStatus:
        stored = self._stored(current)
        from app.config import get_effective_settings

        effective = get_effective_settings(current.id)
        client_id = str(stored.get("longbridge_oauth_client_id") or "")
        token = _read_token(client_id)
        from types import SimpleNamespace

        connected = oauth_connected(SimpleNamespace(longbridge_oauth_client_id=client_id))
        session = self._sessions.get(self._key(current))
        pending_session = (
            session
            if session is not None
            and session.error is None
            and session.task is not None
            and not session.task.done()
            else None
        )
        expires_at = (
            pending_session.expires_at if pending_session is not None else token.get("expires_at")
        )
        try:
            expiry = (
                datetime.fromtimestamp(float(expires_at), UTC).isoformat() if expires_at else None
            )
        except (ValueError, TypeError, OverflowError):
            expiry = None
        return LongbridgeOAuthStatus(
            status="pending"
            if pending_session is not None
            else "error"
            if session and session.error
            else "connected"
            if connected
            else "disconnected",
            auth_mode=effective.longbridge_auth_mode,
            client_id=client_id,
            authorization_url=pending_session.authorization_url
            if pending_session is not None
            else None,
            callback_url=pending_session.callback_url if pending_session is not None else None,
            expires_at=expiry,
            error=session.error if session else None,
            scope="system" if current.can(Permission.CONFIG_WRITE) else "personal",
        )

    async def start(
        self, current: CurrentUser, origin: str | None = None, *, request_host: str | None = None
    ) -> LongbridgeOAuthStatus:
        redirect_uri = _browser_callback(origin, request_host)
        if request_host and origin and origin.lower().startswith("https://") and not redirect_uri:
            raise LongbridgeOAuthOriginError(
                "无法确认工作台的 HTTPS 回调地址，请检查代理是否保留了 Host"
            )
        key = self._key(current)
        previous = self._sessions.get(key)
        if previous and previous.task and not previous.task.done():
            await asyncio.wait_for(previous.ready.wait(), timeout=25)
            return self.status(current)
        # 先写入会话再开始网络请求，重复点击只能创建一个客户端/回调监听器。
        session = _Authorization(
            actor=current,
            store=get_app_store(),
            browser=_BrowserGrant(redirect_uri) if redirect_uri else None,
        )
        self._sessions[key] = session
        session.task = asyncio.create_task(self._authorize(key, session))
        try:
            await asyncio.wait_for(session.ready.wait(), timeout=25)
        except TimeoutError:
            session.error = "长桥授权启动超时，请稍后重试"
            await session.abort()
        return self.status(current)

    async def complete(self, reply: LongbridgeOAuthCallback) -> None:
        # 回调页可在 Safari 独立标签页打开。state 绑定发起者和配置作用域，无需浏览器 Cookie。
        state = reply.state.encode()
        session = next(
            (
                item
                for item in self._sessions.values()
                if item.browser and secrets.compare_digest(state, item.browser.state.encode())
            ),
            None,
        )
        if (
            not session
            or not session.browser
            or not session.task
            or session.cancelled
            or session.task.done()
            or time.time() >= session.expires_at
            or session.browser.reply.done()
        ):
            raise ValueError("长桥授权已失效，请返回设置重新连接")
        # 无 await 地核对并领取本次授权，避免重复提交同一 code。
        session.browser.reply.set_result(reply)
        await asyncio.shield(session.task)
        if session.error:
            raise ValueError(session.error)
        if session.cancelled:
            raise ValueError("长桥授权已取消")

    async def _authorize(self, key: tuple[str, str], session: _Authorization) -> None:
        committed = False
        stage = "注册客户端"
        try:
            from longbridge.openapi import OAuthBuilder

            port = None if session.browser else _available_port()
            session.callback_url = (
                session.browser.redirect_uri
                if session.browser
                else f"http://localhost:{port}/callback"
            )
            async with httpx.AsyncClient(
                timeout=OAUTH_HTTP_TIMEOUT, follow_redirects=False
            ) as client:
                response = await client.post(
                    REGISTER_URL,
                    json={
                        "redirect_uris": [session.callback_url],
                        "token_endpoint_auth_method": "none",
                        "grant_types": ["authorization_code", "refresh_token"],
                        "response_types": ["code"],
                        "client_name": "Stocks Assistant",
                    },
                )
                response.raise_for_status()
                client_id = str(response.json().get("client_id") or "")
            if session.cancelled:
                return
            _reserve_token(client_id)
            session.client_id = client_id
            loop = asyncio.get_running_loop()

            def on_open_url(url: str) -> None:
                def publish():
                    session.authorization_url = str(url)
                    session.ready.set()
                    if session.cancelled:
                        asyncio.create_task(session.abort())

                loop.call_soon_threadsafe(publish)

            if session.browser:
                session.authorization_url = session.browser.authorization_url(client_id)
                session.ready.set()
                stage = "交换授权码"
                await session.browser.exchange(client_id, session.expires_at)
                stage = "读取 SDK 凭据"
                oauth = await _restore_oauth(client_id)
            else:
                stage = "等待 SDK 授权"
                # 远程 SSH 转发和无浏览器 Origin 的调用保留 SDK 原生流程。
                session.oauth_future = asyncio.ensure_future(
                    OAuthBuilder(client_id, callback_port=port).build_async(on_open_url)
                )
                oauth = await asyncio.shield(session.oauth_future)
            if self._sessions.get(key) is not session or session.cancelled:
                return
            # 授权期间管理员可能停用账号/修改权限；只在原权限仍然成立时提交。
            stage = "核对工作台账号权限"
            user = session.store.get_user_by_id(session.actor.id)
            if not user or not user.get("is_active"):
                raise LongbridgeUnavailableError("授权用户不可用")
            current = to_current_user(user)
            if not current.can(Permission.CONFIG_READ) or (
                key[1] == "system" and not current.can(Permission.CONFIG_WRITE)
            ):
                raise LongbridgeUnavailableError("配置权限已改变")
            stage = "保存长桥连接"
            old = (
                session.store.get_config()
                if key[1] == "system"
                else session.store.get_user_config(session.actor.id)
            )
            patch = {"longbridge_auth_mode": "oauth", "longbridge_oauth_client_id": client_id}
            if key[1] == "system":
                session.store.set_config_values(patch)
            else:
                session.store.set_user_config_values(session.actor.id, patch)
            session.store.audit(
                session.actor.id,
                "longbridge.oauth_connect",
                "config",
                {"scope": "system" if key[1] == "system" else "personal"},
            )
            with _handles_lock:
                _handles[client_id] = oauth
            committed = True
            _refresh_caches()
            _forget_client(str(old.get("longbridge_oauth_client_id") or ""))
        except asyncio.CancelledError:
            await session.abort()
            if session.oauth_future:
                await asyncio.gather(session.oauth_future, return_exceptions=True)
            raise
        except Exception as exc:
            # SDK/HTTP 异常可能包含 code/token/URL，不写完整异常或回传原文。
            logger.warning("Longbridge OAuth failed at %s (%s)", stage, type(exc).__name__)
            session.error = f"长桥授权在{stage}时未完成，请返回设置重新连接"
        finally:
            if not committed and session.client_id:
                _forget_client(session.client_id)
            session.browser = None
            session.authorization_url = None
            session.ready.set()

    async def disconnect(self, current: CurrentUser) -> LongbridgeOAuthStatus:
        session = self._sessions.pop(self._key(current), None)
        if session and session.task and not session.task.done():
            await session.abort()
            await asyncio.wait({session.task}, timeout=5)
            # 取消尚未完成的新授权不修改先前有效的 API Key / OAuth 连接。
            return self.status(current)
        stored = self._stored(current)
        if not stored.get("longbridge_oauth_client_id"):
            return self.status(current)
        patch = {
            "longbridge_oauth_client_id": "",
            "longbridge_auth_mode": stored.get("longbridge_auth_mode", "apikey"),
        }
        store = get_app_store()
        if current.can(Permission.CONFIG_WRITE):
            store.set_config_values(patch)
        else:
            store.set_user_config_values(current.id, patch)
        store.audit(
            current.id,
            "longbridge.oauth_disconnect",
            "config",
            {"scope": "system" if current.can(Permission.CONFIG_WRITE) else "personal"},
        )
        _refresh_caches()
        _forget_client(str(stored.get("longbridge_oauth_client_id") or ""))
        return self.status(current)

    async def shutdown(self) -> None:
        """应用退出时中止所有进行中的长桥 OAuth 会话并清理句柄。"""
        sessions = list(self._sessions.values())
        self._sessions.clear()
        for session in sessions:
            try:
                await session.abort()
            except Exception:
                logger.warning("Failed to abort pending Longbridge OAuth session", exc_info=True)
            if session.task and not session.task.done():
                await asyncio.wait({session.task}, timeout=3)
        with _handles_lock:
            for future in list(_restorations.values()):
                future.cancel()
            _restorations.clear()
            _handles.clear()
            if len(_revoked_clients) > 256:
                _revoked_clients.clear()


def _refresh_caches() -> None:
    from app.config import reset_settings_cache
    from app.core.configuration.runtime import invalidate_runtime

    reset_settings_cache()
    invalidate_runtime({"longbridge_oauth_client_id": ""})


longbridge_oauth_service = LongbridgeOAuthService()
