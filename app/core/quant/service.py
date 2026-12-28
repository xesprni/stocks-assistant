"""量化研究服务、风控门禁和 IBKR 下单编排。"""

from __future__ import annotations

import logging
import math
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from app.constants.quant import (
    DEFAULT_IBKR_CLIENT_ID,
    DEFAULT_IBKR_HOST,
    DEFAULT_IBKR_PORT,
    DEFAULT_QUANT_AUTO_COOLDOWN_SECONDS,
    DEFAULT_QUANT_AUTO_MIN_CONFIDENCE,
    DEFAULT_QUANT_AUTO_ORDER_QUANTITY,
    DEFAULT_QUANT_INITIAL_CAPITAL,
    DEFAULT_QUANT_MAX_DAILY_LOSS_PCT,
    DEFAULT_QUANT_MAX_POSITION_PCT,
    QUANT_MODEL_VERSION,
    QUANT_TRADING_DAYS_PER_YEAR,
)
from app.core.quant.ibkr import IBKRAdapter, IBKROrderResult, IBKRUnavailableError
from app.core.quant.model import AdaptiveMomentumModel, SignalDecision
from app.schemas.quant import (
    QuantAutoRunResponse,
    QuantBacktestResponse,
    QuantEquityPoint,
    QuantMetricsResponse,
    QuantOrderRequest,
    QuantOrderResponse,
    QuantOverviewResponse,
    QuantSignalResponse,
    QuantStatusResponse,
    QuantTradeRecord,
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

    def signal(
        self,
        symbol: str,
        period: str,
        count: int,
        settings: Any,
        *,
        user_id: str | None = None,
    ) -> QuantSignalResponse:
        self._ensure_enabled(settings)
        decision = self.model.predict(self._bars(symbol, period, count, settings))
        response = self._signal_response(symbol, decision)
        if user_id:
            try:
                self._record_model_run(
                    user_id,
                    {
                        "kind": "signal",
                        "symbol": response.symbol,
                        "period": period,
                        "bars": count,
                        "model_version": response.model_version,
                        "action": response.action,
                        "score": response.score,
                        "confidence": response.confidence,
                        "created_at": datetime.now(UTC).isoformat(),
                    },
                )
            except Exception:
                logger.warning("Unable to persist quant signal run", exc_info=True)
        return response

    def backtest(
        self,
        symbol: str,
        period: str,
        count: int,
        initial_capital: float,
        settings: Any,
        *,
        user_id: str | None = None,
    ) -> QuantBacktestResponse:
        self._ensure_enabled(settings)
        result = self.model.backtest(self._bars(symbol, period, count, settings), initial_capital)
        response = QuantBacktestResponse(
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
        if user_id:
            try:
                self._record_model_run(
                    user_id,
                    {
                        "kind": "backtest",
                        "symbol": response.symbol,
                        "period": period,
                        "bars": response.bars,
                        "model_version": response.model_version,
                        "action": "hold",
                        "total_return_pct": response.total_return_pct,
                        "annualized_return_pct": response.annualized_return_pct,
                        "max_drawdown_pct": response.max_drawdown_pct,
                        "win_rate_pct": response.win_rate_pct,
                        "trades": response.trades,
                        "metrics_json": {
                            "final_equity": response.final_equity,
                            "sharpe_ratio": self._sharpe_ratio(result.equity_curve),
                        },
                        "created_at": datetime.now(UTC).isoformat(),
                    },
                )
            except Exception:
                logger.warning("Unable to persist quant backtest run", exc_info=True)
        return response

    def place_order(
        self,
        request: QuantOrderRequest,
        settings: Any,
        *,
        adapter: IBKRAdapter | None = None,
        user_id: str | None = None,
        auto_triggered: bool = False,
        signal: QuantSignalResponse | None = None,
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
        response = self._order_response(
            request,
            result,
            paper_trading=bool(self._setting(settings, "ibkr_paper_trading", True)),
        )
        if user_id:
            try:
                self._record_trade(
                    user_id,
                    request,
                    response,
                    settings,
                    auto_triggered=auto_triggered,
                    signal=signal,
                )
            except Exception:
                logger.warning("Quant order succeeded but trade record write failed", exc_info=True)
        return response

    def list_trades(
        self,
        user_id: str,
        *,
        limit: int = 100,
        symbol: str | None = None,
    ) -> list[QuantTradeRecord]:
        """读取当前用户的交易审计记录，结果由 schema 在边界处校验。"""
        from app.core.app_store import get_app_store

        payloads = get_app_store().list_quant_trades(user_id, limit=limit, symbol=symbol)
        return [QuantTradeRecord.model_validate(payload) for payload in payloads]

    def metrics(self, user_id: str, settings: Any) -> QuantMetricsResponse:
        """汇总交易和模型运行指标，缺少历史记录时返回安全的空指标。"""
        trades = self.list_trades(user_id, limit=1_000)
        runs = self._list_model_runs(user_id, limit=1_000)
        scores = [item.signal_score for item in trades if item.signal_score is not None]
        confidences = [
            item.signal_confidence for item in trades if item.signal_confidence is not None
        ]
        submitted = [
            item
            for item in trades
            if item.order_id or item.status.lower() in {"submitted", "filled"}
        ]
        signal_runs = [item for item in runs if item.get("kind") == "signal"]
        latest_signal = signal_runs[0] if signal_runs else None
        backtest_runs = [item for item in runs if item.get("kind") == "backtest"]
        latest_backtest = backtest_runs[0] if backtest_runs else None
        return QuantMetricsResponse(
            model_version=QUANT_MODEL_VERSION,
            signal_count=len(signal_runs),
            trade_count=len(trades),
            win_rate_pct=float(latest_backtest.get("win_rate_pct", 0.0))
            if latest_backtest
            else 0.0,
            total_return_pct=float(latest_backtest.get("total_return_pct", 0.0))
            if latest_backtest
            else 0.0,
            max_drawdown_pct=float(latest_backtest.get("max_drawdown_pct", 0.0))
            if latest_backtest
            else 0.0,
            sharpe_ratio=(
                float(latest_backtest.get("metrics", {}).get("sharpe_ratio"))
                if latest_backtest
                and latest_backtest.get("metrics", {}).get("sharpe_ratio") is not None
                else None
            ),
            last_signal_at=str(latest_signal.get("created_at")) if latest_signal else None,
            updated_at=datetime.now(UTC).isoformat(),
            total_trades=len(trades),
            submitted_trades=len(submitted),
            rejected_trades=len(trades) - len(submitted),
            buy_trades=sum(item.action == "buy" for item in trades),
            sell_trades=sum(item.action == "sell" for item in trades),
            auto_trades=sum(item.auto_triggered for item in trades),
            average_signal_score=sum(scores) / len(scores) if scores else None,
            average_confidence=sum(confidences) / len(confidences) if confidences else None,
            last_trade_at=trades[0].created_at if trades else None,
        )

    def overview(self, user_id: str, settings: Any, *, limit: int = 50) -> QuantOverviewResponse:
        runs = self._list_model_runs(user_id, limit=limit)
        latest_signal = next(
            (row for row in runs if row.get("kind") in {"signal", "auto_run"}), None
        )
        latest_backtest = next((row for row in runs if row.get("kind") == "backtest"), None)
        signal = (
            QuantSignalResponse(
                symbol=str(latest_signal.get("symbol", "")),
                action=latest_signal.get("action", "hold"),
                score=float(latest_signal.get("score", 0.0) or 0.0),
                confidence=float(latest_signal.get("confidence", 0.0) or 0.0),
                rationale=[],
                as_of=None,
                model_version=str(latest_signal.get("model_version", QUANT_MODEL_VERSION)),
            )
            if latest_signal
            else None
        )
        backtest = (
            QuantBacktestResponse(
                symbol=str(latest_backtest.get("symbol", "")),
                period=str(latest_backtest.get("period", "1D")),
                bars=int(latest_backtest.get("bars", 0) or 0),
                initial_capital=float(
                    self._setting(settings, "quant_initial_capital", DEFAULT_QUANT_INITIAL_CAPITAL)
                ),
                final_equity=float(
                    self._setting(settings, "quant_initial_capital", DEFAULT_QUANT_INITIAL_CAPITAL)
                )
                * (1.0 + float(latest_backtest.get("total_return_pct", 0.0) or 0.0) / 100.0),
                total_return_pct=float(latest_backtest.get("total_return_pct", 0.0) or 0.0),
                annualized_return_pct=float(
                    latest_backtest.get("annualized_return_pct", 0.0) or 0.0
                ),
                max_drawdown_pct=float(latest_backtest.get("max_drawdown_pct", 0.0) or 0.0),
                win_rate_pct=float(latest_backtest.get("win_rate_pct", 0.0) or 0.0),
                trades=int(latest_backtest.get("trades", 0) or 0),
                model_version=str(latest_backtest.get("model_version", QUANT_MODEL_VERSION)),
                equity_curve=[],
            )
            if latest_backtest
            else None
        )
        return QuantOverviewResponse(
            status=self.get_status(settings),
            metrics=self.metrics(user_id, settings),
            latest_signal=signal,
            latest_backtest=backtest,
            trades=self.list_trades(user_id, limit=limit),
        )

    def run_auto_once(
        self,
        user_id: str,
        settings: Any,
        *,
        symbols: list[str] | None = None,
        period: str = "1D",
        count: int = 250,
    ) -> QuantAutoRunResponse:
        """扫描配置标的并按同一风控入口逐个执行，单个标的失败不会中断整轮。"""
        self._ensure_enabled(settings)
        if not bool(self._setting(settings, "quant_auto_trading_enabled", False)):
            raise QuantTradingDisabledError("Automatic trading is disabled in settings")
        if not bool(self._setting(settings, "ibkr_enabled", False)):
            raise QuantTradingDisabledError("IBKR trading is disabled in settings")
        configured = (
            symbols if symbols is not None else self._setting(settings, "quant_auto_symbols", [])
        )
        normalized: list[str] = []
        for symbol in configured or []:
            value = str(symbol).strip().upper()
            if value and value not in normalized:
                normalized.append(value)
        min_confidence = float(
            self._setting(settings, "quant_auto_min_confidence", DEFAULT_QUANT_AUTO_MIN_CONFIDENCE)
        )
        quantity = int(
            self._setting(settings, "quant_auto_order_quantity", DEFAULT_QUANT_AUTO_ORDER_QUANTITY)
        )
        cooldown_seconds = int(
            self._setting(
                settings, "quant_auto_cooldown_seconds", DEFAULT_QUANT_AUTO_COOLDOWN_SECONDS
            )
        )
        signals: list[QuantSignalResponse] = []
        trades: list[QuantTradeRecord] = []
        errors: list[str] = []
        skipped = 0
        for symbol in normalized:
            try:
                bars = self._bars(symbol, period, count, settings)
                signal = self._signal_response(symbol, self.model.predict(bars))
                signals.append(signal)
                self._record_model_run(
                    user_id,
                    {
                        "kind": "auto_run",
                        "symbol": signal.symbol,
                        "period": period,
                        "bars": len(bars),
                        "model_version": signal.model_version,
                        "action": signal.action,
                        "score": signal.score,
                        "confidence": signal.confidence,
                        "created_at": datetime.now(UTC).isoformat(),
                    },
                )
                if signal.action == "hold" or signal.confidence < min_confidence:
                    skipped += 1
                    continue
                latest = self._latest_trade(user_id, symbol)
                if latest and latest.signal_action == signal.action:
                    try:
                        created = datetime.fromisoformat(latest.created_at)
                    except ValueError:
                        created = None
                    if created and datetime.now(UTC) - created < timedelta(
                        seconds=cooldown_seconds
                    ):
                        skipped += 1
                        continue
                close = getattr(bars[-1], "close", None)
                if close is None:
                    raise ValueError("latest candle has no close price")
                request = QuantOrderRequest(
                    symbol=signal.symbol,
                    action=signal.action,
                    quantity=quantity,
                    limit_price=Decimal(str(close)),
                    confirm=True,
                )
                try:
                    self.place_order(
                        request,
                        settings,
                        user_id=user_id,
                        auto_triggered=True,
                        signal=signal,
                    )
                except Exception as exc:
                    self.record_order_rejection(
                        request,
                        settings,
                        user_id=user_id,
                        detail=str(exc),
                        auto_triggered=True,
                        signal=signal,
                    )
                    raise
                submitted = self._latest_trade(user_id, symbol)
                if submitted:
                    trades.append(submitted)
            except Exception as exc:
                errors.append(f"{symbol}: {exc}")
        return QuantAutoRunResponse(
            scanned=len(normalized),
            submitted=len(trades),
            skipped=skipped,
            signals=signals,
            trades=trades,
            errors=errors,
            ran_at=datetime.now(UTC).isoformat(),
        )

    def _record_trade(
        self,
        user_id: str,
        request: QuantOrderRequest,
        response: QuantOrderResponse,
        settings: Any,
        *,
        auto_triggered: bool,
        signal: QuantSignalResponse | None,
    ) -> QuantTradeRecord:
        from app.core.app_store import get_app_store

        payload = {
            "id": uuid.uuid4().hex,
            "user_id": user_id,
            "symbol": response.symbol,
            "action": response.action,
            "quantity": response.quantity,
            "requested_price": str(request.limit_price)
            if request.limit_price is not None
            else None,
            "filled_price": None,
            "filled_quantity": None,
            "order_id": response.order_id,
            "status": response.status,
            "detail": response.detail,
            "broker": "ibkr",
            "paper_trading": bool(self._setting(settings, "ibkr_paper_trading", True)),
            "model_version": signal.model_version if signal else QUANT_MODEL_VERSION,
            "signal_action": signal.action if signal else response.action,
            "signal_score": signal.score if signal else None,
            "signal_confidence": signal.confidence if signal else None,
            "auto_triggered": auto_triggered,
            "created_at": datetime.now(UTC).isoformat(),
        }
        return QuantTradeRecord.model_validate(get_app_store().record_quant_trade(payload))

    def record_order_rejection(
        self,
        request: QuantOrderRequest,
        settings: Any,
        *,
        user_id: str,
        detail: str,
        auto_triggered: bool = False,
        signal: QuantSignalResponse | None = None,
    ) -> QuantTradeRecord | None:
        """记录风控或券商拒绝的订单尝试，不影响原始异常向调用方传播。"""
        from app.core.app_store import get_app_store

        payload = {
            "id": uuid.uuid4().hex,
            "user_id": user_id,
            "symbol": request.symbol,
            "action": request.action,
            "quantity": request.quantity,
            "requested_price": str(request.limit_price)
            if request.limit_price is not None
            else None,
            "filled_price": None,
            "filled_quantity": None,
            "order_id": "",
            "status": "rejected",
            "detail": detail,
            "broker": "ibkr",
            "paper_trading": bool(self._setting(settings, "ibkr_paper_trading", True)),
            "model_version": signal.model_version if signal else QUANT_MODEL_VERSION,
            "signal_action": signal.action if signal else request.action,
            "signal_score": signal.score if signal else None,
            "signal_confidence": signal.confidence if signal else None,
            "auto_triggered": auto_triggered,
            "created_at": datetime.now(UTC).isoformat(),
        }
        try:
            return QuantTradeRecord.model_validate(get_app_store().record_quant_trade(payload))
        except Exception:
            logger.warning("Unable to persist rejected quant order", exc_info=True)
            return None

    @staticmethod
    def _list_model_runs(user_id: str, *, limit: int) -> list[dict[str, Any]]:
        from app.core.app_store import get_app_store

        return get_app_store().list_quant_model_runs(user_id, limit=limit)

    @staticmethod
    def _latest_trade(user_id: str, symbol: str) -> QuantTradeRecord | None:
        from app.core.app_store import get_app_store

        payloads = get_app_store().list_quant_trades(user_id, limit=1, symbol=symbol)
        return QuantTradeRecord.model_validate(payloads[0]) if payloads else None

    @staticmethod
    def _record_model_run(user_id: str, payload: dict[str, Any]) -> None:
        from app.core.app_store import get_app_store

        get_app_store().record_quant_model_run(
            {"id": uuid.uuid4().hex, "user_id": user_id, **payload}
        )

    @staticmethod
    def _sharpe_ratio(equity_curve: Sequence[tuple[int, float]]) -> float | None:
        returns = [
            current / previous - 1.0
            for (_, previous), (_, current) in zip(equity_curve, equity_curve[1:], strict=False)
            if previous > 0
        ]
        if len(returns) < 2:
            return None
        mean = sum(returns) / len(returns)
        variance = sum((value - mean) ** 2 for value in returns) / len(returns)
        deviation = math.sqrt(variance)
        return mean / deviation * math.sqrt(QUANT_TRADING_DAYS_PER_YEAR) if deviation else None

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
