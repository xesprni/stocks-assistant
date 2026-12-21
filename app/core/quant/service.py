"""量化研究服务、风控门禁和 IBKR 下单编排。"""

from __future__ import annotations

import logging
from decimal import Decimal
from typing import Any

from app.constants.quant import (
    DEFAULT_IBKR_CLIENT_ID,
    DEFAULT_IBKR_HOST,
    DEFAULT_IBKR_PORT,
    DEFAULT_QUANT_INITIAL_CAPITAL,
    DEFAULT_QUANT_MAX_DAILY_LOSS_PCT,
    DEFAULT_QUANT_MAX_POSITION_PCT,
    QUANT_MODEL_VERSION,
)
from app.core.quant.ibkr import IBKRAdapter, IBKROrderResult, IBKRUnavailableError
from app.core.quant.model import AdaptiveMomentumModel, SignalDecision
from app.schemas.quant import (
    QuantBacktestResponse,
    QuantEquityPoint,
    QuantOrderRequest,
    QuantOrderResponse,
    QuantSignalResponse,
    QuantStatusResponse,
)

logger = logging.getLogger("stocks-assistant.quant")


class QuantTradingDisabledError(RuntimeError):
    """量化研究或自动交易开关未开启。"""


class QuantRiskError(RuntimeError):
    """订单未通过量化风控。"""


class QuantService:
    """研究和交易的统一入口。

    市场服务通过构造函数注入，便于使用历史数据替身测试，不在模块导入时创建外部连接。
    """

    def __init__(self, market_service: Any, *, model: AdaptiveMomentumModel | None = None) -> None:
        self.market_service = market_service
        self.model = model or AdaptiveMomentumModel()

    @staticmethod
    def _setting(settings: Any, name: str, default: Any) -> Any:
        return getattr(settings, name, default)

    def _ensure_enabled(self, settings: Any) -> None:
        if not bool(self._setting(settings, "quant_enabled", False)):
            raise QuantTradingDisabledError("Quant research is disabled in settings")

    def get_status(self, settings: Any) -> QuantStatusResponse:
        quant_enabled = bool(self._setting(settings, "quant_enabled", False))
        auto_enabled = bool(self._setting(settings, "quant_auto_trading_enabled", False))
        ibkr_enabled = bool(self._setting(settings, "ibkr_enabled", False))
        risk_checks: list[str] = []
        if not quant_enabled:
            risk_checks.append("quant_enabled=false")
        if not auto_enabled:
            risk_checks.append("quant_auto_trading_enabled=false")
        if not ibkr_enabled:
            risk_checks.append("ibkr_enabled=false")
        if bool(self._setting(settings, "ibkr_paper_trading", True)):
            risk_checks.append("ibkr_paper_trading=true")
        return QuantStatusResponse(
            enabled=quant_enabled,
            auto_trading_enabled=auto_enabled,
            ibkr_enabled=ibkr_enabled,
            ibkr_paper_trading=bool(self._setting(settings, "ibkr_paper_trading", True)),
            ibkr_connected=False,
            ibkr_host=str(self._setting(settings, "ibkr_host", DEFAULT_IBKR_HOST)),
            ibkr_port=int(self._setting(settings, "ibkr_port", DEFAULT_IBKR_PORT)),
            model_version=QUANT_MODEL_VERSION,
            max_position_pct=float(
                self._setting(settings, "quant_max_position_pct", DEFAULT_QUANT_MAX_POSITION_PCT)
            ),
            max_daily_loss_pct=float(
                self._setting(
                    settings, "quant_max_daily_loss_pct", DEFAULT_QUANT_MAX_DAILY_LOSS_PCT
                )
            ),
            risk_checks=risk_checks,
        )

    def _bars(self, symbol: str, period: str, count: int, settings: Any) -> Any:
        return self.market_service.get_candlesticks(symbol, period, count, settings=settings).bars

    def signal(self, symbol: str, period: str, count: int, settings: Any) -> QuantSignalResponse:
        self._ensure_enabled(settings)
        decision = self.model.predict(self._bars(symbol, period, count, settings))
        return self._signal_response(symbol, decision)

    def backtest(
        self,
        symbol: str,
        period: str,
        count: int,
        initial_capital: float,
        settings: Any,
    ) -> QuantBacktestResponse:
        self._ensure_enabled(settings)
        result = self.model.backtest(self._bars(symbol, period, count, settings), initial_capital)
        return QuantBacktestResponse(
            symbol=symbol.strip().upper(),
            period=period,
            bars=len(result.equity_curve),
            initial_capital=initial_capital,
            final_equity=result.final_equity,
            total_return_pct=result.total_return_pct,
            annualized_return_pct=result.annualized_return_pct,
            max_drawdown_pct=result.max_drawdown_pct,
            win_rate_pct=result.win_rate_pct,
            trades=result.trades,
            model_version=QUANT_MODEL_VERSION,
            equity_curve=[
                QuantEquityPoint(timestamp=timestamp, equity=equity)
                for timestamp, equity in result.equity_curve
            ],
        )

    def place_order(
        self,
        request: QuantOrderRequest,
        settings: Any,
        *,
        adapter: IBKRAdapter | None = None,
        user_id: str | None = None,
    ) -> QuantOrderResponse:
        self._ensure_enabled(settings)
        if not bool(self._setting(settings, "quant_auto_trading_enabled", False)):
            raise QuantTradingDisabledError("Automatic trading is disabled in settings")
        if not bool(self._setting(settings, "ibkr_enabled", False)):
            raise QuantTradingDisabledError("IBKR trading is disabled in settings")
        if not request.confirm:
            raise QuantRiskError("Order confirmation is required")
        if request.limit_price is None:
            raise QuantRiskError("limit_price is required for the configured position guard")

        initial_capital = float(
            self._setting(settings, "quant_initial_capital", DEFAULT_QUANT_INITIAL_CAPITAL)
        )
        max_position_pct = float(
            self._setting(settings, "quant_max_position_pct", DEFAULT_QUANT_MAX_POSITION_PCT)
        )
        notional = Decimal(request.quantity) * request.limit_price
        limit = Decimal(str(initial_capital * max_position_pct))
        if notional > limit:
            raise QuantRiskError(f"Order notional {notional} exceeds max position limit {limit}")
        max_daily_loss_pct = float(
            self._setting(settings, "quant_max_daily_loss_pct", DEFAULT_QUANT_MAX_DAILY_LOSS_PCT)
        )
        if max_daily_loss_pct <= 0:
            raise QuantRiskError("quant_max_daily_loss_pct must be positive")

        selected = adapter or IBKRAdapter(
            str(self._setting(settings, "ibkr_host", DEFAULT_IBKR_HOST)),
            int(self._setting(settings, "ibkr_port", DEFAULT_IBKR_PORT)),
            int(self._setting(settings, "ibkr_client_id", DEFAULT_IBKR_CLIENT_ID)),
            str(self._setting(settings, "ibkr_account", "")),
        )
        try:
            selected.connect()
            result = selected.place_market_order(request.symbol, request.action, request.quantity)
        except (IBKRUnavailableError, ValueError):
            raise
        finally:
            selected.disconnect()

        if user_id:
            try:
                from app.core.app_store import get_app_store

                get_app_store().audit(
                    user_id,
                    "quant.order.submit",
                    request.symbol,
                    {
                        "action": request.action,
                        "quantity": request.quantity,
                        "limit_price": str(request.limit_price),
                        "order_id": result.order_id,
                        "paper_trading": bool(self._setting(settings, "ibkr_paper_trading", True)),
                    },
                )
            except Exception:
                logger.warning("Quant order succeeded but audit write failed", exc_info=True)
        return self._order_response(
            request,
            result,
            paper_trading=bool(self._setting(settings, "ibkr_paper_trading", True)),
        )

    @staticmethod
    def _signal_response(symbol: str, decision: SignalDecision) -> QuantSignalResponse:
        return QuantSignalResponse(
            symbol=symbol.strip().upper(),
            action=decision.action,
            score=decision.score,
            confidence=decision.confidence,
            rationale=list(decision.rationale),
            as_of=decision.as_of,
            model_version=QUANT_MODEL_VERSION,
        )

    @staticmethod
    def _order_response(
        request: QuantOrderRequest,
        result: IBKROrderResult,
        *,
        paper_trading: bool,
    ) -> QuantOrderResponse:
        return QuantOrderResponse(
            accepted=True,
            dry_run=False,
            paper_trading=paper_trading,
            order_id=result.order_id,
            status=result.status,
            detail="IBKR order submitted",
            symbol=request.symbol,
            action=request.action,
            quantity=request.quantity,
        )
