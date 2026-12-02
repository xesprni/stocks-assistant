"""Keep test defaults away from application data and legacy local configuration."""

from collections.abc import Iterator
from functools import lru_cache
from unittest.mock import Mock

import pytest


@pytest.fixture(autouse=True)
def isolated_portfolio_snapshot_scheduler(monkeypatch: pytest.MonkeyPatch) -> None:
    from app import deps
    from app.core.portfolio.snapshot_scheduler import PortfolioSnapshotScheduler

    @lru_cache
    def factory() -> PortfolioSnapshotScheduler:
        # lifespan 测试不能启动真实行情采集；收盘采集测试显式注入行情替身。
        return PortfolioSnapshotScheduler(lambda stop: None)

    monkeypatch.setattr(deps, "get_portfolio_snapshot_scheduler", factory)


@pytest.fixture(autouse=True)
def isolated_price_alert_monitor(monkeypatch: pytest.MonkeyPatch) -> None:
    from app import deps

    # 常规 lifespan 测试不连接长桥和手机推送，提醒用例显式注入替身。
    monkeypatch.setattr(deps, "_poll_price_alerts", lambda stop: None)
    monkeypatch.setattr(deps, "_dispatch_price_alerts", lambda stop: None)


@pytest.fixture(scope="session", autouse=True)
def isolated_application_defaults(tmp_path_factory: pytest.TempPathFactory) -> Iterator[None]:
    sandbox = tmp_path_factory.mktemp("application")
    with pytest.MonkeyPatch.context() as patch:
        # 测试自身可以继续覆盖配置；默认值始终指向临时工作区。
        patch.chdir(sandbox)
        patch.setenv("STOCKS_ASSISTANT_DB_PATH", str(sandbox / "app.db"))
        from app import config
        from app.core import app_store

        patch.setattr(app_store, "_app_store", None)
        patch.setattr(config, "_config_instance", None)
        config.clear_effective_settings_cache()
        store = app_store.get_app_store()
        store.set_config_values({"workspace_dir": str(sandbox / "workspace")})
        yield
        config.clear_effective_settings_cache()


@pytest.fixture(autouse=True)
def isolated_mcp_transports(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    from app.deps import close_mcp_managers

    # 配置接口会后台重连。默认阻止网络和子进程；协议测试显式提供自己的传输替身。
    for transport in (
        "mcp.client.streamable_http.streamablehttp_client",
        "mcp.client.sse.sse_client",
        "mcp.client.stdio.stdio_client",
    ):
        monkeypatch.setattr(
            transport, Mock(side_effect=RuntimeError("Tests must provide a fake MCP transport"))
        )
    try:
        yield
    finally:
        # 测试不启动 lifespan，也必须等连接线程退出，避免影响后续测试。
        close_mcp_managers()


@pytest.fixture
def authorized_test_users(tmp_path, monkeypatch):
    """使用真实测试角色，显式为工具/资源生命周期用例提供可授权的身份。"""
    from sqlalchemy import select

    from app.core import app_store
    from app.core.orm.database import session_scope
    from app.core.orm.models.app import Role, User, UserRole

    store = app_store.AppStore(tmp_path / "principals.db")
    monkeypatch.setattr(app_store, "_app_store", store)
    with session_scope(store.session_factory) as db:
        admin = db.scalar(select(Role.id).where(Role.name == "admin"))
        for uid in ("alice", "user-1", "reconnecting-user", "other-user"):
            db.add(User(id=uid, username=uid, password_hash="unused", created_at="", updated_at=""))
            db.flush()
            db.add(UserRole(user_id=uid, role_id=admin))
    return store
