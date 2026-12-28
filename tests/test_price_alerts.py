import asyncio
import base64
import json
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from http import HTTPStatus
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock

import http_ece
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from app import deps
from app.api import price_alerts as api
from app.config import Settings
from app.constants.price_alerts import (
    ALERT_POLL_SECONDS,
    ALERT_QUOTE_MAX_AGE_SECONDS,
    VAPID_KEY_NAME,
    AlertKind,
)
from app.constants.security import Permission
from app.core.notifications import web_push
from app.core.orm.database import session_scope
from app.core.orm.models.app import SystemKV
from app.core.orm.models.price_alerts import PushDevice
from app.core.orm.repositories.price_alerts import PriceAlertRepository
from app.core.price_alerts import service as alerts
from app.core.security import create_login_session, get_current_user, to_current_user
from app.core.tools.call_context import ToolCallContext
from app.core.tools.permissions import filter_agent_tools
from app.core.tools.tool_manager import ToolManager
from app.schemas.market import SessionQuote
from app.schemas.market_data import RealtimeQuote, RealtimeQuotes
from app.schemas.price_alerts import PricePushMessage, PushDeviceWrite


def b64(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def device_info(path="device-token"):
    key = ec.generate_private_key(ec.SECP256R1())
    pub = key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    secret = b"0123456789abcdef"
    payload = {
        "endpoint": f"https://web.push.apple.com/{path}",
        "keys": {"p256dh": b64(pub), "auth": b64(secret)},
    }
    return payload, key, secret


@pytest.fixture
def rig(authorized_test_users, monkeypatch):
    store = authorized_test_users
    session = create_login_session("alice")
    user = to_current_user(store.identity.get_auth_identity("alice"), session_id=session["id"])
    repo = PriceAlertRepository(store.session_factory, store.config.cipher)
    market = Mock()
    settings = Mock(side_effect=lambda uid: uid)
    send = Mock(return_value=HTTPStatus.CREATED)
    service = alerts.PriceAlertService(repo, lambda: market)
    fixture = SimpleNamespace(
        store=store,
        service=service,
        repo=repo,
        user=user,
        market=market,
        now=int(time.time()),
        send=send,
        settings=settings,
    )
    monkeypatch.setattr(alerts, "time", SimpleNamespace(time=lambda: fixture.now))
    monkeypatch.setattr(alerts, "get_effective_settings", settings)
    monkeypatch.setattr(alerts, "send_push", send)
    monkeypatch.setattr(api, "get_price_alert_service", lambda: service)
    app = FastAPI()
    app.include_router(api.router, prefix="/api/v1/price-alerts")
    app.dependency_overrides[get_current_user] = lambda: fixture.user
    with TestClient(app, base_url="https://stocks.example/api/v1/price-alerts/") as client:
        fixture.client = client
        yield fixture


def poll_service(service):
    stop = Event()
    service.monitor_prices(stop)
    service.deliver_pending(stop)


def quote(rig, price, *, stamp=None, symbol="700.HK", extended=None):
    row = RealtimeQuote(
        symbol=symbol,
        last_done=price,
        timestamp=rig.now if stamp is None else stamp,
        open=None,
        trade_status="Normal",
        pre_market_quote=extended,
        post_market_quote=None,
        overnight_quote=None,
    )
    rig.market.get_realtime_quotes.return_value = RealtimeQuotes(
        source="fixture", quotes=[row], total=1
    )


def save(rig, target: str | None = "10.00000001", stop: str | None = "8.25"):
    response = rig.client.put(
        "/rules", json={"symbol": " 00700.hk ", "target_price": target, "stop_loss_price": stop}
    )
    assert response.status_code == 200, response.text
    return response.json()["rules"]


def subscribe(rig, device=None):
    device = device or device_info()[0]
    response = rig.client.put("/device", json=device, headers={"Origin": "https://stocks.example"})
    assert response.status_code == 200, response.text
    return response.json()


@pytest.fixture
def alert_tool(rig, monkeypatch):
    monkeypatch.setattr(deps, "get_price_alert_service", lambda: rig.service)
    manager = ToolManager(user_id=rig.user.id)
    manager.load_builtin_tools(settings=Settings())
    tool = manager.get_tool("price_alerts")
    assert tool is not None
    assert filter_agent_tools([tool], manager.settings, rig.user.id) == [tool]
    return tool


def test_model_manages_the_same_alerts_as_the_drawer(rig, alert_tool):
    subscribe(rig)
    initial = save(rig)
    listed = alert_tool.execute_tool({"action": "list"})
    assert listed.result == {
        "rules": initial,
        "device_count": 1,
        "poll_seconds": ALERT_POLL_SECONDS,
    }
    assert alert_tool.is_read_only({"action": "list"})
    assert not alert_tool.is_read_only({"action": "set"})
    request = {"action": "set", "symbol": "00700.hk", "stop_loss_price": "9.00000001"}
    saved = alert_tool.execute_tool(request)
    assert saved.status == "success"
    rules = saved.result["rules"]
    target = next(rule for rule in rules if rule["kind"] == "target")
    assert target in initial
    assert {r["price"] for r in rules} == {"10.00000001", "9.00000001"}
    assert alert_tool.execute_tool(request).result["rules"] == rules
    assert rig.client.get("").json()["rules"] == rules
    rig.repo.trigger("alice", target["id"], "11", rig.now, rig.now)
    rearmed = alert_tool.execute_tool({"action": "rearm", "rule_id": target["id"]})
    new = next(rule for rule in rearmed.result["rules"] if rule["kind"] == "target")
    assert new["id"] != target["id"] and new["quote_at"] is None
    deleted = alert_tool.execute_tool({"action": "delete", "rule_id": new["id"]})
    assert [r["kind"] for r in deleted.result["rules"]] == ["stop_loss"]
    assert deleted.result["rules"] == rig.client.get("").json()["rules"]


def test_model_alerts_scope_and_live_permissions(rig, alert_tool, monkeypatch):
    rule = save(rig)[0]
    other = ToolCallContext(user_id="other-user")
    assert alert_tool.execute_tool({"action": "list"}, other).result["rules"] == []
    for action in ("delete", "rearm"):
        denied = alert_tool.execute_tool({"action": action, "rule_id": rule["id"]}, other)
        assert denied.status == "error" and denied.result == "Price alert not found"
    assert alert_tool.execute_tool({"action": "list"}, ToolCallContext()).status == "error"
    rig.store.update_user("alice", role_names=["readonly"])
    assert alert_tool.execute_tool({"action": "list"}).status == "success"
    for action in ("set", "delete", "rearm"):
        assert "watchlist:write" in alert_tool.execute_tool({"action": action}).result
    for missing in (Permission.MARKET_READ, Permission.WATCHLIST_READ):
        grants = [p for p in Permission if p != missing]
        monkeypatch.setattr(
            rig.store.identity,
            "get_auth_identity",
            lambda _uid, g=grants: {"permissions": g, "roles": []},
        )
        assert filter_agent_tools([alert_tool], Settings(), "alice") == []
        assert missing in alert_tool.execute_tool({"action": "list"}).result
    assert rule in rig.client.get("").json()["rules"]


@pytest.mark.parametrize(
    "args",
    [
        {"action": "list", "user_id": "other-user"},
        {"action": "device"},
        {"action": "set", "symbol": "700.HK"},
        {"action": "set", "symbol": "700", "stop_loss_price": "1"},
        {"action": "set", "symbol": "700.HK", "target_price": "-1"},
        {"action": "set", "symbol": "700.HK", "target_price": "7"},
        {"action": "delete"},
        {"action": "delete", "rule_id": True},
        {"action": "rearm", "rule_id": 1.5},
        {"action": "list", "rule_id": 1},
    ],
)
def test_invalid_model_alerts_leave_rules_intact(rig, alert_tool, args):
    initial = save(rig)
    assert alert_tool.execute_tool(args).status == "error"
    assert rig.client.get("").json()["rules"] == initial


def test_model_concurrent_threshold_edits_preserve_both_rules(rig, alert_tool):
    def set_price(price):
        return alert_tool.execute_tool({"action": "set", "symbol": "AAPL.US", **price}).status

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert list(pool.map(set_price, [{"target_price": "120"}, {"stop_loss_price": "98"}])) == [
            "success",
            "success",
        ]
    assert {r["price"] for r in rig.client.get("").json()["rules"]} == {"120", "98"}


@pytest.mark.parametrize(
    ("symbol", "target", "stop"),
    [
        ("AAPL", "10", None),
        ("AAPL.US", None, None),
        ("AAPL.US", "0", None),
        ("AAPL.US", None, "-1"),
        ("AAPL.US", "10", "10"),
        ("AAPL.US", "9", "10"),
        ("AAPL.US", "NaN", None),
        ("AAPL.US", "Infinity", None),
        ("AAPL.US", "1e99", None),
    ],
)
def test_invalid_rules(rig, symbol, target, stop):
    response = rig.client.put(
        "/rules", json={"symbol": symbol, "target_price": target, "stop_loss_price": stop}
    )
    assert response.status_code == 422
    assert rig.repo.list_rules("alice") == []


def test_two_independent_thresholds_and_rearming(rig):
    original = save(rig)
    assert {r["symbol"] for r in original} == {"700.HK"}
    assert {r["price"] for r in original} == {"10.00000001", "8.25"}
    subscribe(rig)

    def poll():
        poll_service(rig.service)

    quote(rig, "10.00000000", extended=SessionQuote(last_done="100", timestamp=rig.now))
    poll()
    rig.market.get_realtime_quotes.assert_called_once_with(["700.HK"], settings="alice")
    rig.send.assert_not_called()
    quote(rig, "10.00000001")
    poll()
    poll()
    assert rig.send.call_count == 1
    record = next(r for r in save(rig) if r["kind"] == "target")
    assert record["push_state"] == "sent" and record["quote_at"] == rig.now
    assert record["triggered_price"] == "10.00000001"
    assert set(record).isdisjoint({"user_id", "session_id", "endpoint"})
    quote(rig, "8.25")
    poll()
    assert rig.send.call_count == 2
    assert rig.send.call_args.args[3].kind == "stop_loss"
    assert rig.client.post(f"/rules/{record['id']}/rearm").is_success
    after_edit = save(rig, "10.50", None)
    assert len(after_edit) == 1 and after_edit[0]["quote_at"] is None
    assert after_edit[0]["id"] != record["id"]
    rig.repo.trigger("alice", record["id"], "11", rig.now, rig.now)
    poll()
    assert rig.send.call_count == 2
    assert rig.client.delete(f"/rules/{after_edit[0]['id']}").json()["rules"] == []


def test_missing_stale_or_invalid_quotes_and_recovery(rig):
    save(rig, "10", None)
    quote(rig, "11", stamp=rig.now - 1)
    poll_service(rig.service)
    rig.now += ALERT_QUOTE_MAX_AGE_SECONDS + 2
    for price, stamp in (
        ("11", rig.now - ALERT_QUOTE_MAX_AGE_SECONDS - 1),
        ("11", rig.now + 5),
        ("NaN", rig.now),
        ("0", rig.now),
        (None, rig.now),
        ("unavailable", rig.now),
    ):
        quote(rig, price, stamp=stamp)
        poll_service(rig.service)
        assert rig.repo.list_rules("alice")[0].quote_at is None
    rig.market.get_realtime_quotes.side_effect = RuntimeError("offline")
    poll_service(rig.service)
    assert rig.repo.list_rules("alice")[0].quote_error
    rig.market.get_realtime_quotes.side_effect = None
    quote(rig, "10.50", stamp=rig.now - 900)
    poll_service(rig.service)
    result = rig.repo.list_rules("alice")[0]
    assert result.triggered_price == "10.50" and result.quote_at == rig.now - 900
    assert not result.quote_error and result.push_state is None
    rig.send.assert_not_called()


def test_scoping_and_revoked_permissions(rig):
    rules = save(rig)
    subscriber = subscribe(rig)
    old_user = rig.user
    rig.user = to_current_user(rig.store.identity.get_auth_identity("other-user"))
    other = rig.client.get("").json()
    assert other["rules"] == [] and other["device_count"] == 0
    assert other["public_key"] == subscriber["public_key"]
    assert rig.client.delete(f"/rules/{rules[0]['id']}").status_code == 404
    assert rig.client.post(f"/rules/{rules[0]['id']}/rearm").status_code == 404
    assert rig.client.post("/device/test").status_code == 404
    rig.user = replace(
        old_user,
        roles=(),
        permissions=frozenset({Permission.WATCHLIST_READ, Permission.MARKET_READ}),
    )
    assert rig.client.get("").is_success
    assert (
        rig.client.put("/rules", json={"symbol": "AAPL.US", "target_price": "1"}).status_code == 403
    )
    rig.user = replace(rig.user, permissions=frozenset({Permission.WATCHLIST_READ}))
    assert rig.client.get("").status_code == 403
    rig.store.update_user("alice", role_names=["readonly"])
    poll_service(rig.service)
    rig.market.get_realtime_quotes.assert_not_called()
    rig.send.assert_not_called()


def test_delivery_retries_per_device_across_restart_and_discards_gone_devices(rig):
    device, _, _ = device_info("first")
    subscribe(rig, device)
    session = create_login_session("alice")
    rig.user = replace(rig.user, session_id=session["id"])
    second = subscribe(rig, device_info("second")[0])
    assert second["device_count"] == 2
    save(rig, "10", None)
    quote(rig, "11")
    rig.send.side_effect = [HTTPStatus.CREATED, HTTPStatus.SERVICE_UNAVAILABLE, HTTPStatus.GONE]
    poll_service(rig.service)
    assert rig.send.call_count == 2
    rig.now += ALERT_POLL_SECONDS - 1
    poll_service(rig.service)
    assert rig.send.call_count == 2
    rig.now += 1
    repo = PriceAlertRepository(rig.store.session_factory, rig.store.config.cipher)
    restarted = alerts.PriceAlertService(repo, lambda: rig.market)
    poll_service(restarted)
    assert rig.send.call_count == 3
    assert rig.send.call_args_list[1].args[0] == rig.send.call_args_list[2].args[0]
    assert rig.send.call_args_list[1].args[3].tag == rig.send.call_args_list[2].args[3].tag
    assert restarted.overview(rig.user).public_key == second["public_key"]
    assert restarted.overview(rig.user).device_count == 1
    assert rig.market.get_realtime_quotes.call_count == 1


def test_concurrent_claim_and_session_revocation(rig):
    subscribe(rig)
    rule = save(rig, "11", None)[0]

    def trigger(_):
        rig.repo.trigger("alice", rule["id"], "11", rig.now, rig.now)

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(trigger, range(4)))
        claims = list(pool.map(lambda _: rig.repo.claim("alice", rig.now), range(4)))
    assert sum(c is not None for c in claims) == 1
    rig.store.revoke_login_session(rig.user.session_id)
    rig.now += 100
    poll_service(rig.service)
    rig.send.assert_not_called()
    assert rig.repo.list_rules("alice")[0].push_state == "failed"


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://web.push.apple.com/token",
        "https://localhost/token",
        "https://web.push.apple.com.example.org/token",
        "https://web.push.apple.com:444/token",
        "https://user@web.push.apple.com/token",
    ],
)
def test_device_endpoint_validation(rig, endpoint):
    device = device_info()[0] | {"endpoint": endpoint}
    assert (
        rig.client.put(
            "/device", json=device, headers={"Origin": "https://stocks.example"}
        ).status_code
        == 400
    )
    assert rig.client.get("").json()["device_count"] == 0


def test_wire_encryption_vapid_and_test_push(rig, monkeypatch):
    device, key, secret = device_info()
    result = subscribe(rig, device)
    with session_scope(rig.store.session_factory) as db:
        encrypted = db.scalar(select(PushDevice.encrypted_subscription))
        assert (
            device["endpoint"].encode() not in encrypted
            and device["keys"]["auth"].encode() not in encrypted
        )
        vapid_row = db.get(SystemKV, VAPID_KEY_NAME)
        assert vapid_row is not None
        assert "PRIVATE KEY" not in vapid_row.value
    connection = Mock()
    connection.getresponse.return_value.status = HTTPStatus.CREATED
    connect = Mock(return_value=connection)
    monkeypatch.setattr(web_push, "HTTPSConnection", connect)
    monkeypatch.setattr(alerts, "send_push", web_push.send_push)
    assert rig.client.post("/device/test").is_success
    assert rig.client.post("/device/test").status_code == 429
    args, options = connection.request.call_args
    assert args == ("POST", "/device-token")
    assert connect.call_args.args == ("web.push.apple.com",)
    assert options["headers"]["Content-Encoding"] == "aes128gcm"
    assert b'"kind":"test"' in http_ece.decrypt(
        options["body"], private_key=key, auth_secret=secret
    )
    token, encoded = options["headers"]["Authorization"].removeprefix("vapid t=").split(", k=")
    assert encoded == result["public_key"]
    public = ec.EllipticCurvePublicKey.from_encoded_point(
        ec.SECP256R1(), base64.urlsafe_b64decode(encoded + "==")
    )
    claims = jwt.decode(token, public, algorithms=["ES256"], audience="https://web.push.apple.com")
    assert claims["sub"] == "https://stocks.example" and claims["exp"] <= time.time() + 86400
    # 行情通知使用与测试通知相同的设备密钥，查看真实密文的解密结果。
    message = PricePushMessage(
        symbol="AAPL.US",
        kind=AlertKind.TARGET,
        price="200",
        triggered_price="201.25",
        quote_at=rig.now,
        tag="price-1",
    )
    web_push.send_push(
        PushDeviceWrite.model_validate(device), claims["sub"], rig.repo.vapid_key(), message, 60
    )
    wire = connection.request.call_args.kwargs["body"]
    assert b"AAPL.US" not in wire
    assert (
        PricePushMessage.model_validate_json(
            http_ece.decrypt(wire, private_key=key, auth_secret=secret)
        )
        == message
    )
    assert rig.client.delete("/device").json()["device_count"] == 0


def test_changing_device_owner_drops_previous_accounts_queued_delivery(rig):
    device = device_info()[0]
    subscribe(rig, device)
    save(rig, "10", None)
    quote(rig, "11")
    rig.service.monitor_prices(Event())
    old = rig.user
    login = create_login_session("other-user")
    rig.user = to_current_user(
        rig.store.identity.get_auth_identity("other-user"), session_id=login["id"]
    )
    assert subscribe(rig, device)["rules"] == []
    rig.service.deliver_pending(Event())
    rig.send.assert_not_called()
    assert rig.service.overview(old).device_count == 0
    assert rig.repo.list_rules(old.id)[0].push_state == "failed"


def test_lifespan_starts_and_stops_both_workers_with_agent_scheduler_disabled(
    tmp_path, monkeypatch
):
    from app import main
    from app.config import Settings
    from app.core.agent import run_service

    calls = [Event(), Event()]
    stops = []

    def capture(called, stop):
        stops.append(stop)
        called.set()
        stop.wait(2)

    monkeypatch.setattr(deps, "_poll_price_alerts", lambda stop: capture(calls[0], stop))
    monkeypatch.setattr(deps, "_dispatch_price_alerts", lambda stop: capture(calls[1], stop))
    monkeypatch.setattr(run_service, "chat_runs", run_service.ChatRunManager())
    monkeypatch.setattr(
        main,
        "get_settings",
        lambda: Settings(workspace_dir=str(tmp_path), scheduler_enabled=False, mcp_servers={}),
    )

    async def run():
        async with main.lifespan(FastAPI()):
            for called in calls:
                assert await asyncio.to_thread(called.wait, 2)
        assert all(stop.is_set() for stop in stops)
        assert deps.get_price_alert_monitor.cache_info().currsize == 0
        assert deps.get_price_alert_dispatcher.cache_info().currsize == 0

    asyncio.run(run())


def test_existing_application_database_adds_empty_alert_tables(tmp_path, monkeypatch):
    from sqlalchemy import inspect

    from app.core.app_store import AppStore
    from app.core.orm.base import AppBase
    from app.core.orm.database import create_sqlite_engine
    from app.core.orm.models.price_alerts import AlertRule, PushDelivery

    db_path = tmp_path / "existing.db"
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("STOCKS_ASSISTANT_DB_PATH", str(db_path))
    engine = create_sqlite_engine(db_path)
    added = {AlertRule.__tablename__, PushDevice.__tablename__, PushDelivery.__tablename__}
    AppBase.metadata.create_all(
        engine,
        tables=[table for table in AppBase.metadata.sorted_tables if table.name not in added],
    )
    engine.dispose()
    config = tmp_path / "config.json"
    config.write_text(json.dumps({"workspace_dir": str(tmp_path / "original")}))
    store = AppStore()
    store.migrate_config_json_once()
    assert added.issubset(inspect(store.engine).get_table_names())
    assert PriceAlertRepository(store.session_factory, store.config.cipher).armed_users() == []
    config.write_text(json.dumps({"workspace_dir": str(tmp_path / "different")}))
    reopened = AppStore()
    reopened.migrate_config_json_once()
    assert reopened.get_config()["workspace_dir"] == str(tmp_path / "original")
