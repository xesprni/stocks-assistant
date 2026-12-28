"""量化模块的安全边界和固定协议回归测试。"""

from decimal import Decimal

import pytest
from pydantic import ValidationError

from app.schemas.quant import QuantBacktestRequest, QuantOrderRequest, QuantSignalRequest


def test_quant_research_requests_have_bounded_history_window():
    request = QuantBacktestRequest(symbol=" aapl.us ")
    # Backtest/signal symbol normalization is performed by the service at the SDK boundary.
    assert request.symbol == " aapl.us "
    assert request.count == 250
    with pytest.raises(ValidationError):
        QuantBacktestRequest(symbol="AAPL.US", count=29)
    with pytest.raises(ValidationError):
        QuantBacktestRequest(symbol="AAPL.US", count=2_001)
    with pytest.raises(ValidationError):
        QuantSignalRequest(symbol="AAPL.US", count=29)


def test_settings_disable_quant_and_ibkr_by_default_and_bound_risk_values(tmp_path):
    from app.config import Settings

    settings = Settings(workspace_dir=str(tmp_path))
    assert settings.quant_enabled is False
    assert settings.quant_auto_trading_enabled is False
    assert settings.ibkr_enabled is False
    assert settings.ibkr_paper_trading is True
    with pytest.raises(ValidationError):
        Settings(workspace_dir=str(tmp_path), quant_max_position_pct=0)
    with pytest.raises(ValidationError):
        Settings(workspace_dir=str(tmp_path), quant_max_daily_loss_pct=0.5)
    with pytest.raises(ValidationError):
        Settings(workspace_dir=str(tmp_path), ibkr_port=65_536)


def test_ibkr_account_is_masked_in_config_response():
    from app.api.config import _settings_to_response
    from app.config import Settings

    response = _settings_to_response(Settings(ibkr_account="DU1234567"))
    assert response.ibkr_account_masked == "DU12********4567"
    assert response.has_ibkr_account is True


def test_order_request_requires_positive_bounded_quantity_and_explicit_confirmation():
    request = QuantOrderRequest(symbol=" aapl.us ", action="buy", quantity=2)
    assert request.symbol == "AAPL.US"
    assert request.confirm is False
    with pytest.raises(ValidationError):
        QuantOrderRequest(symbol="AAPL.US", action="buy", quantity=0)
    with pytest.raises(ValidationError):
        QuantOrderRequest(symbol="AAPL.US", action="buy", quantity=1_000_001)
    with pytest.raises(ValidationError):
        QuantOrderRequest(symbol="AAPL.US", action="buy", quantity=1, limit_price=Decimal(0))
    with pytest.raises(ValidationError):
        QuantOrderRequest.model_validate({"symbol": "AAPL.US", "action": "short", "quantity": 1})


def _bars(count: int = 30):
    from types import SimpleNamespace

    return [
        SimpleNamespace(timestamp=index + 1, close=str(100 + index * 0.5), volume="1000")
        for index in range(count)
    ]


def test_adaptive_momentum_model_filters_invalid_bars_and_is_deterministic():
    from types import SimpleNamespace

    from app.core.quant.model import AdaptiveMomentumModel, normalize_bars

    bars = _bars()
    normalized = normalize_bars(
        [bars[0], SimpleNamespace(timestamp="invalid", close="99"), *bars[1:]]
    )
    assert len(normalized) == 30
    model = AdaptiveMomentumModel()
    first = model.predict(bars)
    second = model.predict(bars)
    assert first == second
    assert first.action in {"buy", "hold", "sell"}
    assert -1 <= first.score <= 1
    assert 0 <= first.confidence <= 1


def test_adaptive_momentum_model_backtest_has_complete_equity_curve():
    from app.core.quant.model import AdaptiveMomentumModel

    result = AdaptiveMomentumModel().backtest(_bars(45), initial_capital=100_000)
    assert len(result.equity_curve) == 45
    assert result.final_equity >= 0
    assert result.max_drawdown_pct >= 0
    with pytest.raises(ValueError):
        AdaptiveMomentumModel().backtest(_bars(29), initial_capital=100_000)
    with pytest.raises(ValueError):
        AdaptiveMomentumModel().backtest(_bars(), initial_capital=0)


def test_ibkr_adapter_requires_connection_before_orders():
    from app.core.quant.ibkr import IBKRAdapter, IBKRUnavailableError

    adapter = IBKRAdapter("127.0.0.1", 7497, 1001)
    with pytest.raises(IBKRUnavailableError):
        adapter.place_market_order("AAPL.US", "buy", 1)


def test_ibkr_adapter_connects_with_injected_client_without_network():
    from app.core.quant.ibkr import IBKRAdapter

    class FakeIB:
        def __init__(self):
            self.calls = []
            self.connected = False

        def isConnected(self):
            return self.connected

        def connect(self, host, port, clientId, timeout):
            self.calls.append((host, port, clientId, timeout))
            self.connected = True

        def disconnect(self):
            self.connected = False

    fake = FakeIB()
    adapter = IBKRAdapter("localhost", 4002, 7, ib=fake)
    assert adapter.connect(timeout=1.5) is True
    assert fake.calls == [("localhost", 4002, 7, 1.5)]
    assert adapter.connected
    adapter.disconnect()
    assert not adapter.connected


def _settings(**overrides):
    from types import SimpleNamespace

    values = {
        "quant_enabled": False,
        "quant_auto_trading_enabled": False,
        "ibkr_enabled": False,
        "ibkr_paper_trading": True,
        "quant_initial_capital": 100_000,
        "quant_max_position_pct": 0.2,
        "quant_max_daily_loss_pct": 0.02,
        "ibkr_host": "127.0.0.1",
        "ibkr_port": 7497,
        "ibkr_client_id": 1001,
        "ibkr_account": "",
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def test_quant_service_requires_research_and_trading_switches():
    from types import SimpleNamespace

    from app.core.quant.service import QuantService, QuantTradingDisabledError

    market = SimpleNamespace(get_candlesticks=lambda *args, **kwargs: SimpleNamespace(bars=[]))
    service = QuantService(market)
    with pytest.raises(QuantTradingDisabledError):
        service.signal("AAPL.US", "1D", 30, _settings())
    status = service.get_status(_settings())
    assert status.enabled is False
    assert status.auto_trading_enabled is False
    assert status.ibkr_enabled is False
    assert "quant_enabled=false" in status.risk_checks


def test_quant_service_order_guard_requires_confirmation_and_position_limit():
    from app.core.quant.service import QuantRiskError, QuantService
    from app.schemas.quant import QuantOrderRequest

    service = QuantService(object())
    settings = _settings(quant_enabled=True, quant_auto_trading_enabled=True, ibkr_enabled=True)
    with pytest.raises(QuantRiskError, match="confirmation"):
        service.place_order(
            QuantOrderRequest(symbol="AAPL.US", action="buy", quantity=1, limit_price=Decimal(100)),
            settings,
        )
    with pytest.raises(QuantRiskError, match="position limit"):
        service.place_order(
            QuantOrderRequest(
                symbol="AAPL.US", action="buy", quantity=201, limit_price=Decimal(100), confirm=True
            ),
            settings,
        )


def test_quant_service_submits_only_after_all_guards_pass():
    from app.core.quant.ibkr import IBKRAdapter, IBKROrderResult
    from app.core.quant.service import QuantService
    from app.schemas.quant import QuantOrderRequest

    class FakeAdapter(IBKRAdapter):
        def __init__(self):
            super().__init__("127.0.0.1", 7497, 1001)
            self.calls = []

        def connect(self, timeout: float = 5.0) -> bool:
            self.calls.append("connect")
            return True

        def place_limit_order(
            self, symbol: str, action: str, quantity: int, limit_price: Decimal | float
        ) -> IBKROrderResult:
            self.calls.append((symbol, action, quantity, Decimal(str(limit_price))))
            return IBKROrderResult(order_id="42", status="Submitted")

        def disconnect(self) -> None:
            self.calls.append("disconnect")

    adapter = FakeAdapter()
    result = QuantService(object()).place_order(
        QuantOrderRequest(
            symbol=" aapl.us ", action="buy", quantity=2, limit_price=Decimal(100), confirm=True
        ),
        _settings(quant_enabled=True, quant_auto_trading_enabled=True, ibkr_enabled=True),
        adapter=adapter,
    )
    assert result.accepted is True
    assert result.order_id == "42"
    assert adapter.calls == ["connect", ("AAPL.US", "buy", 2, Decimal(100)), "disconnect"]
