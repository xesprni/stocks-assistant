from decimal import Decimal
from http import HTTPStatus
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import dashboard
from app.core.dashboard.service import DashboardService, clear_dashboard_cache
from app.core.market.service import MarketService
from app.core.security import CurrentUser, get_current_user


@pytest.fixture
def metrics(tmp_path, monkeypatch):
    clear_dashboard_cache()
    settings = SimpleNamespace(longbridge_app_key="test")
    user = CurrentUser("u", "u", "u", (), frozenset({"market:read", "watchlist:read"}), True)
    ctx = Mock()
    ctx.quote.return_value = [
        SimpleNamespace(
            symbol="00700.HK",
            last_done=Decimal("12.345"),
            prev_close=Decimal("12"),
            turnover=Decimal("123456789012345.6700"),
            volume=100,
            timestamp=1780000000,
            post_market_quote=SimpleNamespace(last_done=Decimal("30")),
        )
    ]
    ctx.static_info.return_value = [
        SimpleNamespace(
            symbol="700.HK",
            currency="HKD",
            lot_size=100,
            total_shares=2000000000,
            circulating_shares=1000000001,
            eps_ttm=Decimal("-0.23456"),
            bps=Decimal("12.30"),
            dividend_yield=Decimal("0.13"),
        )
    ]
    ctx.calc_indexes.return_value = [
        SimpleNamespace(symbol="MSFT.US", pe_ttm_ratio=99),
        SimpleNamespace(
            symbol="00700.HK",
            pe_ttm_ratio=Decimal("-52.63"),
            turnover_rate=Decimal("0.12"),
            dividend_ratio_ttm=Decimal("1.05"),
            amplitude=Decimal("0"),
            capital_flow=-123,
            total_market_value=Decimal("24690000000.00"),
            five_day_change_rate=Decimal("-1.23"),
            turnover=Decimal("11"),
            last_done=Decimal("11"),
            implied_volatility=100,
        ),
    ]
    market = MarketService(str(tmp_path))
    context = Mock(return_value=ctx)
    monkeypatch.setattr(market, "_quote_context", context)
    service = DashboardService(market, Mock(), Mock())
    monkeypatch.setattr(dashboard, "_service", lambda: service)
    effective = Mock(return_value=settings)
    monkeypatch.setattr(dashboard, "get_effective_settings", effective)
    api = FastAPI()
    api.include_router(dashboard.router, prefix="/api/v1/dashboard")
    api.dependency_overrides[get_current_user] = lambda: user
    with TestClient(api) as client:
        yield SimpleNamespace(
            client=client,
            api=api,
            ctx=ctx,
            context=context,
            settings=settings,
            user=user,
            effective=effective,
            service=service,
        )
    clear_dashboard_cache()


def test_selected_stock_uses_cached_regular_quote_and_exact_longbridge_fields(metrics):
    response = metrics.client.get(
        "/api/v1/dashboard/symbol-metrics", params={"symbol": " 00700.hk "}
    )
    assert response.status_code == HTTPStatus.OK
    data = response.json()
    assert data["symbol"] == "700.HK" and data["time_zone"] == "Asia/Hong_Kong"
    assert data["source"] == "longbridge" and data["fetched_at"] and not data["partial"]
    assert data["quote"]["turnover"] == "123456789012345.6700"
    assert data["quote"]["last_done"] == "12.345"
    assert data["quote"]["timestamp"] == 1780000000
    assert data["estimated_float_value"] == "12345000012.345"
    assert data["static_info"]["eps_ttm"] == "-0.23456"
    assert data["static_info"]["dividend_per_share"] == "0.13"
    assert data["static_info"]["lot_size"] == "100"
    indicators = data["indicators"]
    assert indicators["pe_ttm_ratio"] == "-52.63"
    assert indicators["pb_ratio"] is None
    assert indicators["turnover_rate"] == "0.12" and indicators["amplitude"] == "0"
    assert indicators["dividend_ratio_ttm"] == "1.05"
    assert indicators["total_market_value"] == "24690000000.00"
    assert indicators["five_day_change_rate"] == "-1.23"
    assert "implied_volatility" not in indicators
    metrics.effective.assert_called_once_with("u")
    assert all(c.kwargs["settings"] is metrics.settings for c in metrics.context.call_args_list)
    symbols, indexes = metrics.ctx.calc_indexes.call_args.args
    assert symbols == ["700.HK"]
    assert {"CalcIndex.PeTtmRatio", "CalcIndex.TurnoverRate", "CalcIndex.DividendRatioTtm"} <= {
        str(index) for index in indexes
    }
    metrics.service.watchlist_service.list_items.return_value = [
        {"id": 1, "category": "H", "symbol": "700.HK", "created_at": "", "updated_at": ""}
    ]
    rows = metrics.service.watchlist(user=metrics.user, settings=metrics.settings).items
    assert rows[0].currency == "HKD" and rows[0].last_done == "12.345"
    metrics.ctx.quote.assert_called_once_with(["700.HK"])
    metrics.ctx.static_info.assert_called_once_with(["700.HK"])
    metrics.ctx.calc_indexes.assert_called_once()


def test_stock_metrics_can_survive_missing_quotes_or_missing_indicators(metrics):
    metrics.ctx.quote.side_effect = RuntimeError("no quotes")
    data = metrics.client.get("/api/v1/dashboard/symbol-metrics?symbol=700.HK").json()
    assert data["partial"] and data["quote"]["turnover"] == "11"
    assert data["indicators"]["turnover_rate"] == "0.12"
    clear_dashboard_cache()
    metrics.ctx.quote.side_effect = None
    metrics.ctx.static_info.return_value = []
    metrics.ctx.calc_indexes.side_effect = RuntimeError("no indicators")
    data = metrics.client.get("/api/v1/dashboard/symbol-metrics?symbol=700.HK").json()
    assert data["partial"] and data["indicators"] is None and data["estimated_float_value"] is None
    assert data["quote"]["volume"] == "100"
    response = metrics.client.get("/api/v1/dashboard/symbol-metrics?symbol=OTHER.US")
    assert response.status_code == HTTPStatus.SERVICE_UNAVAILABLE
    assert "no indicators" not in response.text


def test_stock_metrics_requires_market_permission_and_a_symbol(metrics):
    path = "/api/v1/dashboard/symbol-metrics"
    for symbol in ("", " ", "x" * 100):
        assert metrics.client.get(path, params={"symbol": symbol}).status_code in (
            HTTPStatus.BAD_REQUEST,
            HTTPStatus.UNPROCESSABLE_ENTITY,
        )
    metrics.api.dependency_overrides[get_current_user] = lambda: CurrentUser(
        "u", "u", "u", (), frozenset({"watchlist:read"}), True
    )
    assert metrics.client.get(path + "?symbol=700.HK").status_code == HTTPStatus.FORBIDDEN
    metrics.context.assert_not_called()
