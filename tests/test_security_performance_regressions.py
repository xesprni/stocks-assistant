"""在临时数据库、工作区与替身传输上验证审计修复。"""

import asyncio
import json
import logging
import socket
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from http import HTTPStatus
from threading import Barrier
from unittest.mock import Mock

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from app import config, deps
from app.api import mcp
from app.constants.security import CONFIG_ENCRYPTION_KEY, PASSWORD_ACCOUNT_ATTEMPTS, Permission
from app.core import app_store, public_http
from app.core.configuration.service import ConfigPermissionError, persist_config_update
from app.core.knowledge.service import KnowledgeService
from app.core.logging import OAuthAccessFilter
from app.core.orm.repositories.identity import SetupAlreadyCompletedError
from app.core.security import (
    AuthError,
    create_login_session,
    create_refresh_token,
    hash_password,
    refresh_tokens,
    to_current_user,
)
from app.core.session.store import ChatSessionStore
from app.core.tools.permissions import require_tool_access
from app.core.tools.portfolio import PortfolioTool
from app.core.two_factor.service import TwoFactorError, TwoFactorService
from app.main import app
from app.schemas.config import ConfigUpdate


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("STOCKS_ASSISTANT_DB_PATH", str(tmp_path / "app.db"))
    result = app_store.AppStore(tmp_path / "app.db")
    monkeypatch.setattr(app_store, "_app_store", result)
    result.set_config_values({"workspace_dir": str(tmp_path / "work")})
    config.reset_settings_cache()
    yield result
    config.reset_settings_cache()


def test_provider_credentials_follow_the_final_destination(store):
    user = store.create_user("reader", "unused")
    store.set_config_values(
        {"llm_api_key": "system-llm", "embedding_api_key": "system-embed", "embedding_api_base": ""}
    )
    store.set_user_config_values(user["id"], {"llm_api_base": "https://research.example/v1"})
    settings = config.get_effective_settings(user["id"])
    assert not settings.llm_api_key and not settings.effective_embedding_key
    store.set_user_config_values(
        user["id"], {"embedding_api_base": "https://own.example", "llm_api_key": "personal"}
    )
    config.reset_settings_cache(user["id"])
    settings = config.get_effective_settings(user["id"])
    assert settings.llm_api_key == "personal" and not settings.effective_embedding_key
    assert config.get_settings().llm_api_key == "system-llm"


def test_personal_mcp_and_tool_changes_require_live_permissions(store):
    row = store.create_user("reader", "unused", role_names=["readonly"])
    user = to_current_user(row)
    remote = {"demo": {"transport": "sse", "url": "https://research.example/events"}}
    with pytest.raises(ConfigPermissionError):
        asyncio.run(persist_config_update(ConfigUpdate(mcp_servers=remote), user))
    store.set_user_config_values(
        user.id, {"mcp_servers": {"legacy": {"command": "fixture", "transport": "stdio"}}}
    )
    assert not config.get_effective_settings(user.id).mcp_servers
    tool = PortfolioTool()
    require_tool_access(tool, {"action": "list"}, user.id)
    with pytest.raises(PermissionError, match=Permission.PORTFOLIO_WRITE):
        require_tool_access(tool, {"action": "add"}, user.id)
    row = store.update_user(user.id, role_names=["user"])
    current = to_current_user(row)
    with pytest.raises(ConfigPermissionError):
        asyncio.run(
            persist_config_update(
                ConfigUpdate(mcp_servers={"local": {"command": "fixture"}}), current
            )
        )
    require_tool_access(tool, {"action": "add"}, user.id)
    store.update_user(user.id, is_active=False)
    with pytest.raises(PermissionError):
        require_tool_access(tool, {"action": "list"}, user.id)


def test_first_setup_and_refresh_have_one_winner(store):
    gate = Barrier(2)

    def claim(name):
        gate.wait()
        try:
            return store.create_user(name, "unused", role_names=["admin"], first_only=True)["id"]
        except SetupAlreadyCompletedError:
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        owners = [owner for owner in pool.map(claim, ("first", "second")) if owner]
    assert len(owners) == 1 and len(store.list_users()) == 1
    session = create_login_session(owners[0])
    token, _ = create_refresh_token(owners[0], session_id=session["id"])

    def rotate(_):
        gate.wait()
        try:
            return refresh_tokens(token)[1]
        except AuthError:
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        successors = [value for value in pool.map(rotate, range(2)) if value]
    assert len(successors) == 1
    assert refresh_tokens(successors[0])[2]["id"] == owners[0]

    old_device = create_login_session(owners[0], device_id="same-browser")
    old_token, _ = create_refresh_token(owners[0], session_id=old_device["id"])
    legacy, _ = create_refresh_token(owners[0])
    replacement = refresh_tokens(legacy, device_id="same-browser")[1]
    assert refresh_tokens(replacement)[2]["id"] == owners[0]
    with pytest.raises(AuthError):
        refresh_tokens(old_token)


def test_password_attempts_are_shared_across_service_instances(store):
    row = store.create_user("reader", hash_password("test-password"))
    for _ in range(PASSWORD_ACCOUNT_ATTEMPTS):
        assert TwoFactorService().authenticate("reader", "incorrect", None, "test-client") is None
    with pytest.raises(TwoFactorError) as limited:
        TwoFactorService().authenticate("reader", "test-password", None, "another-client")
    assert limited.value.status_code == HTTPStatus.TOO_MANY_REQUESTS
    assert not store.two_factor.is_enabled(row["id"])


def test_browser_cookie_rotation_csrf_and_logout(store):
    headers = {"X-Auth-Mode": "cookie", "Origin": "https://console.test"}
    with TestClient(app, base_url="https://console.test") as client:
        setup = client.post(
            "/api/v1/auth/setup",
            json={"username": "admin", "password": "FixturePassword123!"},
            headers=headers,
        )
        assert setup.status_code == 200 and setup.json()["refresh_token"] == ""
        cookie = setup.headers["set-cookie"].lower()
        assert all(
            part in cookie
            for part in ("httponly", "secure", "samesite=strict", "path=/api/v1/auth")
        )
        token = client.cookies.get("stocks_refresh")
        assert client.post("/api/v1/auth/refresh", json={}).status_code == 401
        assert (
            client.post(
                "/api/v1/auth/refresh", json={}, headers={**headers, "Origin": "https://other.test"}
            ).status_code
            == 403
        )
        rotated = client.post("/api/v1/auth/refresh", json={}, headers=headers)
        assert rotated.status_code == 200 and rotated.json()["refresh_token"] == ""
        assert client.cookies.get("stocks_refresh") != token
        assert client.post("/api/v1/auth/logout", json={}, headers=headers).status_code == 200
        assert client.post("/api/v1/auth/refresh", json={}, headers=headers).status_code == 401


def test_legacy_key_and_both_search_secrets_migrate(store):
    path = store.db_path
    owner = store.create_user("owner", "unused")["id"]
    store.set_config_values({"llm_api_key": "kept"})
    keyfile = path.with_suffix(".db.key")
    key = keyfile.read_text()
    with sqlite3.connect(path) as db:
        db.execute("delete from system_kv where key='config_encryption_key_id'")
        db.execute("insert into system_kv values (?, ?, '')", (CONFIG_ENCRYPTION_KEY, key))
        db.execute(
            "insert into app_config values ('search_api_key', ?, '')",
            (json.dumps("system-search"),),
        )
        db.execute(
            "insert into user_config values (?, 'search_api_key', ?, '')",
            (owner, json.dumps("user-search")),
        )
    keyfile.unlink()
    migrated = app_store.AppStore(path)
    assert migrated.get_config()["llm_api_key"] == "kept"
    assert migrated.get_config()["search_api_key"] == "system-search"
    assert migrated.get_user_config(owner)["search_api_key"] == "user-search"
    assert not migrated.get_system_value(CONFIG_ENCRYPTION_KEY)
    assert keyfile.read_text() == key and keyfile.stat().st_mode & 0o077 == 0
    with sqlite3.connect(path) as db:
        for table in ("app_config", "user_config"):
            raw = db.execute(
                f"select value_json from {table} where key='search_api_key'"
            ).fetchone()[0]
            assert "search" not in raw
    keyfile.unlink()
    with pytest.raises(RuntimeError, match="Restore"):
        app_store.AppStore(path)


def test_knowledge_uses_one_file_boundary_for_reads_listing_and_graph(tmp_path):
    service = KnowledgeService(str(tmp_path))
    saved = service.save_text_file("valid.md", "fixture")
    root = tmp_path / "knowledge"
    (root / "linked.md").symlink_to(root / saved.path)
    (root / "linked-dir").symlink_to(root, target_is_directory=True)
    with pytest.raises(ValueError):
        service.read_file("linked.md")
    assert service.list_tree().stats.pages == 1
    assert [node.id for node in service.build_graph().nodes] == [saved.path]
    with ThreadPoolExecutor(2) as pool:
        copies = list(pool.map(lambda _: service.save_text_file("valid.md", "new").path, range(2)))
    assert len(set(copies)) == 2 and saved.path not in copies


def test_public_requests_pin_each_destination_and_stream_with_a_limit(monkeypatch):
    resolved = []

    def resolve(host, *args, **kwargs):
        resolved.append(host)
        return [(socket.AF_INET, socket.SOCK_STREAM, 0, "", ("8.8.8.8", 443))]

    monkeypatch.setattr(public_http.socket, "getaddrinfo", resolve)
    observations = []

    def serve(request):
        observations.append(
            (request.url.host, request.headers["host"], request.extensions["sni_hostname"])
        )
        if request.url.path == "/first":
            return httpx.Response(302, headers={"location": "https://second.example/data"})
        return httpx.Response(200, stream=httpx.ByteStream(b"hello"))

    client = httpx.Client
    monkeypatch.setattr(
        public_http.httpx,
        "Client",
        lambda **kwargs: client(transport=httpx.MockTransport(serve), **kwargs),
    )
    response = public_http.fetch_public("https://first.example/first", max_bytes=5, timeout=5)
    assert response.text == "hello" and response.url.host == "second.example"
    assert resolved == ["first.example", "second.example"]
    assert observations == [("8.8.8.8", host, host) for host in resolved]
    with pytest.raises(ValueError, match="too large"):
        public_http.fetch_public("https://second.example/data", max_bytes=4, timeout=5)
    monkeypatch.setattr(
        public_http.socket, "getaddrinfo", lambda *_, **__: [(0, 0, 0, "", ("127.0.0.1", 0))]
    )
    with pytest.raises(ValueError, match="public"):
        public_http.fetch_public("https://fixture.example/data", max_bytes=5, timeout=5)


def test_session_pages_have_constant_select_count_and_stable_cursors(tmp_path):
    sessions = ChatSessionStore(str(tmp_path))
    last_chat = None
    for index in range(5):
        last_chat = sessions.create_session("owner", str(index))
        for content in ("one", "two", "three"):
            sessions.append_message(last_chat.id, "user", content)
    assert last_chat is not None
    selects = []

    @event.listens_for(sessions.repository.engine, "before_cursor_execute")
    def count(_conn, _cursor, sql, *_args):
        if sql.lstrip().upper().startswith("SELECT"):
            selects.append(sql)

    summaries = sessions.list_sessions("owner")
    assert len(selects) == 1 and len(summaries) == 5
    assert all(item.message_count == 3 and item.last_message == "three" for item in summaries)
    last = sessions.get_detail(last_chat.id, limit=2)
    first = sessions.get_detail(last_chat.id, limit=2, before_seq=last.next_before_seq)
    assert first.next_before_seq is None
    assert [item.content for item in first.messages + last.messages] == ["one", "two", "three"]


def test_mcp_callback_binds_one_state_to_its_requester(monkeypatch):
    manager = Mock()
    lease = Mock(return_value=nullcontext(manager))
    monkeypatch.setattr(deps, "lease_mcp_manager_for_user", lease)
    monkeypatch.setattr(mcp, "_PENDING_OAUTH_USERS", {})
    mcp._remember_oauth_user("demo", "https://auth.example/?state=first", "user-a")
    mcp._remember_oauth_user("demo", "https://auth.example/?state=second", "user-b")
    with pytest.raises(ValueError):
        mcp._remember_oauth_user("demo", "https://auth.example/?state=first", "user-b")
    with pytest.raises(ValueError):
        mcp._remember_oauth_user("demo", "https://auth.example/", "user-c")
    assert asyncio.run(mcp.mcp_oauth_callback("demo")).status_code == 400
    lease.assert_not_called()
    assert asyncio.run(mcp.mcp_oauth_callback("demo", "code", "first")).status_code == 200
    lease.assert_called_once_with("user-a")
    assert asyncio.run(mcp.mcp_oauth_callback("demo", "code", "first")).status_code == 400
    mcp._PENDING_OAUTH_USERS[("demo", "second")] = ("user-b", 0)
    assert asyncio.run(mcp.mcp_oauth_callback("demo", "code", "second")).status_code == 400
    manager.complete_oauth_callback_sync.assert_called_once_with("demo", "code", "first", None)


def test_uvicorn_access_filter_removes_callback_query():
    args = ("localhost", "GET", "/api/v1/mcp/oauth/callback/demo?state=fixture", "1.1", 200)
    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 1, "%s %s %s %s %s", args, None)
    assert OAuthAccessFilter().filter(record)
    assert "fixture" not in record.getMessage()
