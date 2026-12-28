"""Code Review 安全整改回归测试（SEC-C1 ~ C4, H3, H5, M4）。"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient

from app import config, deps
from app.constants.security import Permission
from app.core import app_store
from app.core.memory.config import MemoryConfig
from app.core.memory.manager import MemoryManager
from app.core.quant.ibkr import IBKRAdapter, IBKROrderResult
from app.core.quant.runner import QuantAutoRunner
from app.core.quant.service import QuantRiskError, QuantService
from app.core.security import hash_password
from app.core.tools.memory_get import MemoryGetTool
from app.core.tools.permissions import require_tool_access
from app.core.tools.quant import QuantTool
from app.core.tools.scheduler.service import SchedulerService
from app.main import app
from app.schemas.quant import QuantOrderRequest


@pytest.fixture
def isolated_env(tmp_path, monkeypatch):
    db_path = tmp_path / "stocks-assistant.db"
    workspace = tmp_path / "workspace"
    workspace.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("STOCKS_ASSISTANT_DB_PATH", str(db_path))
    store = app_store.AppStore(db_path)
    monkeypatch.setattr(app_store, "_app_store", store)
    store.set_config_values({"workspace_dir": str(workspace), "memory_enabled": True})
    config.reset_settings_cache()
    deps.get_session_store.cache_clear()
    deps.get_trace_store.cache_clear()
    deps.clear_user_memory_managers()
    yield store, workspace
    deps.clear_user_memory_managers()
    config.reset_settings_cache()
    deps.get_session_store.cache_clear()
    deps.get_trace_store.cache_clear()


def _login(client: TestClient, username: str, password: str = "Password123!") -> dict[str, str]:
    resp = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def test_sec_c1_memory_get_blocks_traversal_and_symlinks(tmp_path):
    workspace = tmp_path / "ws"
    user_dir = workspace / "memory" / "users" / "alice"
    other_dir = workspace / "memory" / "users" / "bob"
    user_dir.mkdir(parents=True)
    other_dir.mkdir(parents=True)

    (workspace / "stocks-assistant.db.key").write_text("TOP_SECRET_KEY", encoding="utf-8")
    (other_dir / "MEMORY.md").write_text("bob secret", encoding="utf-8")
    (user_dir / "MEMORY.md").write_text("alice own note", encoding="utf-8")
    (user_dir / "escape.md").symlink_to(workspace / "stocks-assistant.db.key")
    (user_dir / "peer.md").symlink_to(other_dir / "MEMORY.md")

    mgr = MemoryManager(
        config=MemoryConfig(
            workspace_root=str(workspace),
            index_db_path=str(user_dir / "long-term" / "index.db"),
            owner_user_id="alice",
        )
    )
    try:
        tool = MemoryGetTool(memory_manager=mgr, user_id="alice")
        ok = tool.execute({"path": "memory/users/alice/MEMORY.md"})
        assert ok.status == "success"
        assert "alice own note" in ok.result

        for attack in (
            "memory/users/alice/../../../stocks-assistant.db.key",
            "memory/users/alice/../bob/MEMORY.md",
            "memory/users/alice/escape.md",
            "memory/users/alice/peer.md",
            "MEMORY.md",
            "../stocks-assistant.db.key",
        ):
            res = tool.execute({"path": attack})
            assert res.status == "error", f"Attack unexpectedly succeeded: {attack} -> {res.result}"
            assert "TOP_SECRET_KEY" not in str(res.result)
            assert "bob secret" not in str(res.result)
    finally:
        mgr.close()


def test_sec_c2_and_h3_memory_api_enforces_user_boundary_and_blocks_symlinks(isolated_env):
    store, workspace = isolated_env
    store.create_user("admin", hash_password("Password123!"), role_names=["admin"])
    alice = store.create_user("alice", hash_password("Password123!"), role_names=["user"])
    bob = store.create_user("bob", hash_password("Password123!"), role_names=["user"])

    alice_dir = workspace / "memory" / "users" / alice["id"]
    bob_dir = workspace / "memory" / "users" / bob["id"]
    skills_dir = workspace / "skills" / "evil"
    alice_dir.mkdir(parents=True)
    bob_dir.mkdir(parents=True)
    skills_dir.mkdir(parents=True)

    (workspace / "MEMORY.md").write_text("global secret", encoding="utf-8")
    (bob_dir / "MEMORY.md").write_text("bob private note", encoding="utf-8")
    (alice_dir / "link_to_bob.md").symlink_to(bob_dir / "MEMORY.md")

    with TestClient(app) as client:
        headers = _login(client, "alice")

        # SEC-C2: 不能通过 /memory/add 写入全局 MEMORY.md、skills/ 或其他用户目录。
        for bad_path in (
            "MEMORY.md",
            "skills/evil/SKILL.md",
            f"memory/users/{bob['id']}/MEMORY.md",
            f"memory/users/{alice['id']}/../{bob['id']}/MEMORY.md",
            f"memory/users/{alice['id']}/link_to_bob.md",
            f"memory/users/{alice['id']}/script.py",
        ):
            resp = client.post(
                "/api/v1/memory/add",
                json={"content": "injected", "path": bad_path, "source": "knowledge"},
                headers=headers,
            )
            assert resp.status_code in {400, 403}, f"Expected block for {bad_path}, got {resp.text}"

        # 正常写入自己目录成功，且强制 source="memory"。
        ok = client.post(
            "/api/v1/memory/add",
            json={"content": "alice valid note", "source": "knowledge"},
            headers=headers,
        )
        assert ok.status_code == 200, ok.text

        # SEC-H3: 删除接口必须按解析后的真实路径拦住 ../ 与符号链接。
        for bad_delete in (
            f"memory/users/{alice['id']}/../{bob['id']}/MEMORY.md",
            f"memory/users/{alice['id']}/link_to_bob.md",
            "MEMORY.md",
        ):
            r_file = client.delete(f"/api/v1/memory/files/{bad_delete}", headers=headers)
            assert r_file.status_code in {400, 403, 404}
            r_idx = client.delete(f"/api/v1/memory/index/{bad_delete}", headers=headers)
            assert r_idx.status_code in {400, 403, 404}

        assert (bob_dir / "MEMORY.md").read_text(encoding="utf-8") == "bob private note"
        assert (workspace / "MEMORY.md").read_text(encoding="utf-8") == "global secret"


def test_sec_c3_users_and_roles_manage_cannot_escalate_to_admin(isolated_env):
    store, _ = isolated_env
    admin = store.create_user("admin", hash_password("Password123!"), role_names=["admin"])
    store.upsert_role(
        "delegated",
        "Delegated manager",
        [
            Permission.USERS_MANAGE.value,
            Permission.ROLES_MANAGE.value,
            Permission.CONFIG_READ.value,
        ],
    )
    store.create_user("delegated_mgr", hash_password("Password123!"), role_names=["delegated"])

    with TestClient(app) as client:
        headers = _login(client, "delegated_mgr")

        # 不能创建 admin 账号或分配超出自身权限的 user 角色。
        assert (
            client.post(
                "/api/v1/users",
                json={"username": "evil_admin", "password": "Password123!", "roles": ["admin"]},
                headers=headers,
            ).status_code
            == 403
        )
        assert (
            client.post(
                "/api/v1/users",
                json={"username": "evil_trader", "password": "Password123!", "roles": ["user"]},
                headers=headers,
            ).status_code
            == 403
        )

        # 不能修改、重置密码或停用管理员账号。
        assert (
            client.patch(
                f"/api/v1/users/{admin['id']}",
                json={"is_active": False},
                headers=headers,
            ).status_code
            == 403
        )

        # 不能授予 "*" 或自身未持有的权限，也不能修改内置角色。
        assert (
            client.put(
                "/api/v1/roles/super",
                json={"name": "super", "description": "Escalate", "permissions": ["*"]},
                headers=headers,
            ).status_code
            == 403
        )
        assert (
            client.put(
                "/api/v1/roles/trader_plus",
                json={
                    "name": "trader_plus",
                    "description": "Escalate",
                    "permissions": [Permission.QUANT_TRADE.value],
                },
                headers=headers,
            ).status_code
            == 403
        )
        assert (
            client.put(
                "/api/v1/roles/readonly",
                json={
                    "name": "readonly",
                    "description": "Hijack builtin",
                    "permissions": [Permission.CONFIG_READ.value],
                },
                headers=headers,
            ).status_code
            == 403
        )

        # 重复路由 /api/v1/users/roles 已被移除。
        assert client.get("/api/v1/users/roles", headers=headers).status_code in {404, 405}


def test_sec_c4_quant_risk_guards_limit_order_paper_port_deviation_and_daily_limits(isolated_env):
    store, _ = isolated_env
    user = store.create_user("trader", hash_password("Password123!"), role_names=["user"])

    class FakeMarket:
        def get_realtime_quotes(self, symbols, settings=None):
            return {"AAPL.US": SimpleNamespace(last_done="200.00")}

    class FakeAdapter(IBKRAdapter):
        def __init__(self, port=7497, account="DU12345"):
            super().__init__("127.0.0.1", port, 1001, account)
            self.limit_orders = []

        def connect(self, timeout: float = 5.0) -> bool:
            self._connected = True
            return True

        def place_limit_order(
            self, symbol: str, action: str, quantity: int, limit_price: Decimal | float
        ) -> IBKROrderResult:
            self.limit_orders.append((symbol, action, quantity, Decimal(str(limit_price))))
            return IBKROrderResult(order_id="101", status="Submitted")

        def disconnect(self) -> None:
            self._connected = False

    base_settings = SimpleNamespace(
        quant_enabled=True,
        quant_auto_trading_enabled=True,
        ibkr_enabled=True,
        ibkr_paper_trading=True,
        quant_initial_capital=100_000.0,
        quant_max_position_pct=0.20,  # $20,000 max position
        quant_max_daily_loss_pct=0.02,  # $2,000 max daily loss
        ibkr_host="127.0.0.1",
        ibkr_port=7497,
        ibkr_client_id=1001,
        ibkr_account="DU123456",
    )

    service = QuantService(FakeMarket())

    # 1) 偏离实时市价超过 20% 的极低限价单必须被拒（防止绕过名义金额风控）。
    with pytest.raises(QuantRiskError, match="deviates"):
        service.place_order(
            QuantOrderRequest(
                symbol="AAPL.US",
                action="buy",
                quantity=100,
                limit_price=Decimal("10"),
                confirm=True,
            ),
            base_settings,
            adapter=FakeAdapter(),
            user_id=user["id"],
        )

    # 2) 模拟盘模式下实盘端口 (7496/4001) 与非纸盘账户 (U...) 必须被拒。
    live_port_settings = SimpleNamespace(**{**base_settings.__dict__, "ibkr_port": 7496})
    with pytest.raises(QuantRiskError, match="live trading port"):
        service.place_order(
            QuantOrderRequest(
                symbol="AAPL.US",
                action="buy",
                quantity=10,
                limit_price=Decimal("200"),
                confirm=True,
            ),
            live_port_settings,
            adapter=FakeAdapter(port=7496),
            user_id=user["id"],
        )

    live_acct_settings = SimpleNamespace(**{**base_settings.__dict__, "ibkr_account": "U999999"})
    with pytest.raises(QuantRiskError, match="paper account"):
        service.place_order(
            QuantOrderRequest(
                symbol="AAPL.US",
                action="buy",
                quantity=10,
                limit_price=Decimal("200"),
                confirm=True,
            ),
            live_acct_settings,
            adapter=FakeAdapter(account="U999999"),
            user_id=user["id"],
        )

    # 3) 正常限价单提交 LimitOrder，且当日累计仓位叠加超过 $20,000 时拦截第二笔。
    adapter = FakeAdapter()
    first = service.place_order(
        QuantOrderRequest(
            symbol="AAPL.US", action="buy", quantity=60, limit_price=Decimal("200"), confirm=True
        ),
        base_settings,
        adapter=adapter,
        user_id=user["id"],
    )
    assert first.accepted is True
    assert adapter.limit_orders == [("AAPL.US", "buy", 60, Decimal("200"))]

    with pytest.raises(QuantRiskError, match="Cumulative position notional"):
        service.place_order(
            QuantOrderRequest(
                symbol="AAPL.US",
                action="buy",
                quantity=50,
                limit_price=Decimal("200"),
                confirm=True,
            ),
            base_settings,
            adapter=FakeAdapter(),
            user_id=user["id"],
        )

    # 4) 当日已实现亏损超过 $2,000 后禁止继续下单。
    store.record_quant_trade(
        {
            "id": "loss-sell-1",
            "user_id": user["id"],
            "symbol": "AAPL.US",
            "action": "sell",
            "quantity": 60,
            "requested_price": "150",
            "filled_price": "150",
            "filled_quantity": 60,
            "order_id": "102",
            "status": "Filled",
            "detail": "ok",
            "broker": "ibkr",
            "paper_trading": 1,
            "model_version": "adaptive_momentum_v1",
            "signal_action": "sell",
            "auto_triggered": 0,
            "created_at": datetime.now(UTC).isoformat(),
        }
    )
    with pytest.raises(QuantRiskError, match="Daily realized loss"):
        service.place_order(
            QuantOrderRequest(
                symbol="AAPL.US", action="buy", quantity=1, limit_price=Decimal("200"), confirm=True
            ),
            base_settings,
            adapter=FakeAdapter(),
            user_id=user["id"],
        )


def test_sec_h5_deactivated_user_stops_quant_runner_and_scheduler(isolated_env):
    store, _ = isolated_env
    user = store.create_user("worker", hash_password("Password123!"), role_names=["user"])
    assert QuantAutoRunner._has_trade_permission(user["id"]) is True

    # 停用账号后，QuantAutoRunner 与 SchedulerService 均必须拒绝执行。
    store.update_user(user["id"], is_active=False)
    assert QuantAutoRunner._has_trade_permission(user["id"]) is False

    called = False

    def callback(_task):
        nonlocal called
        called = True
        return "should not run"

    task_store = MagicMock()
    scheduler = SchedulerService(task_store=task_store, execute_callback=callback)
    result = asyncio.run(
        scheduler._execute_task(
            {"id": "t1", "name": "Daily brief", "user_id": user["id"]},
            datetime.now(),
            trigger="schedule",
            update_schedule=True,
        )
    )
    assert called is False
    assert result.status == "error"
    assert "inactive" in (result.error or "").lower()
    task_store.update_task.assert_called_once()


def test_sec_m4_quant_tool_permissions_and_unowned_session_guard(isolated_env):
    store, _ = isolated_env
    store.create_user("admin", hash_password("Password123!"), role_names=["admin"])
    store.upsert_role(
        "tool_only",
        "Has tools:execute and quant:read only",
        [Permission.TOOLS_EXECUTE.value, Permission.QUANT_READ.value, Permission.CHAT_READ.value],
    )
    user = store.create_user("analyst", hash_password("Password123!"), role_names=["tool_only"])

    tool = QuantTool()
    # 允许只读研究信号，但无 quant:trade 权限禁止下单。
    require_tool_access(tool, {"action": "signal", "symbol": "AAPL.US"}, user["id"])
    with pytest.raises(PermissionError, match=Permission.QUANT_TRADE.value):
        require_tool_access(tool, {"action": "order", "symbol": "AAPL.US"}, user["id"])

    # 无主旧会话普通用户不可读取，管理员可读取。
    unowned = deps.get_session_store().create_session(user_id=None, title="Legacy orphan")
    with TestClient(app) as client:
        analyst_headers = _login(client, "analyst")
        admin_headers = _login(client, "admin")
        assert (
            client.get(f"/api/v1/agent/sessions/{unowned.id}", headers=analyst_headers).status_code
            == 404
        )
        assert (
            client.get(f"/api/v1/agent/sessions/{unowned.id}", headers=admin_headers).status_code
            == 200
        )


def test_sec_h1_h2_m1_m2_m6_ssrf_readonly_jwt_encryption_and_session_revocation(isolated_env):
    import sqlite3

    from app.constants.security import JWT_SECRET_ENCRYPTED_PREFIX, JWT_SECRET_KEY
    from app.core.public_http import validate_oauth_authorize_url

    store, _ = isolated_env

    # SEC-M1: jwt_secret 落库必须经过 Fernet 加密，且数据库文件权限为 0600。
    with sqlite3.connect(store.db_path) as conn:
        raw_jwt = conn.execute(
            "SELECT value FROM system_kv WHERE key = ?", (JWT_SECRET_KEY,)
        ).fetchone()[0]
    assert raw_jwt.startswith(JWT_SECRET_ENCRYPTED_PREFIX)
    assert store.jwt_secret not in raw_jwt
    assert store.db_path.stat().st_mode & 0o077 == 0

    # SEC-H1: OAuth 授权跳转 URL 拒绝 javascript:/data: 等非法协议。
    with pytest.raises(ValueError):
        validate_oauth_authorize_url("javascript:alert(1)")
    with pytest.raises(ValueError):
        validate_oauth_authorize_url("data:text/html,<script>alert(1)</script>")
    assert validate_oauth_authorize_url("https://auth.example.com/authorize?state=abc").startswith(
        "https://"
    )

    store.create_user("admin", hash_password("Password123!"), role_names=["admin"])
    store.create_user("viewer", hash_password("Password123!"), role_names=["readonly"])
    trader = store.create_user("trader", hash_password("Password123!"), role_names=["user"])

    with TestClient(app) as client:
        # SEC-M5: 非 debug 模式下隐藏 /docs 与 /openapi.json。
        assert client.get("/docs").status_code == 404
        assert client.get("/openapi.json").status_code == 404

        # SEC-M6: 超长密码登录被 Pydantic 拦截为 422（避免 Argon2id DoS）。
        assert (
            client.post(
                "/api/v1/auth/login",
                json={"username": "trader", "password": "A" * 300},
            ).status_code
            == 422
        )

        # SEC-H2: readonly 角色禁止修改个人配置或触发出站测试；普通用户禁止写入内网/元数据 SSRF 端点。
        viewer_headers = _login(client, "viewer")
        assert (
            client.patch(
                "/api/v1/config", json={"app_language": "en"}, headers=viewer_headers
            ).status_code
            == 403
        )
        assert (
            client.post(
                "/api/v1/config/telegram/test", json={"message": "hi"}, headers=viewer_headers
            ).status_code
            == 403
        )
        assert (
            client.post("/api/v1/config/connections/llm/test", headers=viewer_headers).status_code
            == 403
        )

        trader_headers = _login(client, "trader")
        for ssrf_payload in (
            {"llm_api_base": "http://169.254.169.254/latest/meta-data"},
            {"telegram_api_base": "http://127.0.0.1:8000"},
            {"search_api_url": "http://localhost:6379"},
            {"ibkr_host": "10.0.0.5"},
        ):
            r = client.patch("/api/v1/config", json=ssrf_payload, headers=trader_headers)
            assert r.status_code == 400, (
                f"Expected 400 for {ssrf_payload}, got {r.status_code}: {r.text}"
            )

        # SEC-M2: 用户在设备 A 修改密码时，设备 B 会话必须被撤销，设备 A 保持登录。
        dev_a = client.post(
            "/api/v1/auth/login",
            json={"username": "trader", "password": "Password123!", "device_id": "dev-a"},
        ).json()
        dev_b = client.post(
            "/api/v1/auth/login",
            json={"username": "trader", "password": "Password123!", "device_id": "dev-b"},
        ).json()
        resp = client.patch(
            "/api/v1/auth/me/password",
            json={"current_password": "Password123!", "new_password": "NewPassword456!"},
            headers={"Authorization": f"Bearer {dev_a['access_token']}"},
        )
        assert resp.status_code == 200, resp.text
        assert (
            client.get(
                "/api/v1/auth/me", headers={"Authorization": f"Bearer {dev_a['access_token']}"}
            ).status_code
            == 200
        )
        assert (
            client.get(
                "/api/v1/auth/me", headers={"Authorization": f"Bearer {dev_b['access_token']}"}
            ).status_code
            == 401
        )

        # SEC-M2: 管理员重置密码或停用账号必须撤销该用户的全部会话。
        admin_headers = _login(client, "admin")
        assert (
            client.patch(
                f"/api/v1/users/{trader['id']}",
                json={"is_active": False},
                headers=admin_headers,
            ).status_code
            == 200
        )
        assert (
            client.get(
                "/api/v1/auth/me", headers={"Authorization": f"Bearer {dev_a['access_token']}"}
            ).status_code
            == 401
        )


def test_sec_h6_and_m10_clawhub_zip_limits_and_hashed_llm_signature(tmp_path, monkeypatch):
    import io
    from zipfile import ZipFile

    from app.config import Settings
    from app.core.skills import clawhub as clawhub_mod
    from app.core.skills.clawhub import ClawHubArchiveError, ClawHubService
    from app.core.skills.manager import SkillManager

    # SEC-M10: LLM provider 缓存键不能包含明文 API Key。
    secret_key = "sk-super-secret-plaintext-key-999"
    sig = deps._llm_provider_signature(Settings(llm_api_key=secret_key))
    assert secret_key not in sig
    assert len(sig) == 64

    # SEC-H6: 超过最大文件数或实际解压字节上限的 ZIP 包必须被拦截。
    builtin_dir = tmp_path / "builtin"
    custom_dir = tmp_path / "skills"
    builtin_dir.mkdir()
    custom_dir.mkdir()
    mgr = SkillManager(builtin_dir=str(builtin_dir), custom_dir=str(custom_dir))
    svc = ClawHubService("https://clawhub.example", custom_dir, mgr)

    monkeypatch.setattr(clawhub_mod, "MAX_ARCHIVE_FILES", 2)
    buf = io.BytesIO()
    with ZipFile(buf, "w") as zf:
        zf.writestr("SKILL.md", "---\nname: x\ndescription: x\n---\n")
        zf.writestr("a.txt", "a")
        zf.writestr("b.txt", "b")
    with pytest.raises(ClawHubArchiveError, match="too many files"):
        svc._extract_archive(buf.getvalue(), custom_dir / "too-many")

    monkeypatch.setattr(clawhub_mod, "MAX_ARCHIVE_FILES", 500)
    monkeypatch.setattr(clawhub_mod, "MAX_UNCOMPRESSED_BYTES", 64)
    buf2 = io.BytesIO()
    with ZipFile(buf2, "w") as zf:
        zf.writestr("SKILL.md", "---\nname: big\ndescription: big\n---\n" + "X" * 200)
    with pytest.raises(ClawHubArchiveError, match="too much data"):
        svc._extract_archive(buf2.getvalue(), custom_dir / "too-big")
