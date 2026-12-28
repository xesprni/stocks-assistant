"""查询量化交易审计记录和模型运行指标。"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from app.constants.quant import (
    MAX_QUANT_TRADE_RECORDS,
    QUANT_DEFAULT_RECORD_LIMIT,
    QUANT_MAX_RECORD_LIMIT,
)
from app.core.orm.repositories.app_store import AppStoreRepository
from app.schemas.quant import (
    QuantBacktestResponse,
    QuantMetricsResponse,
    QuantModelRunListResponse,
    QuantModelRunRecord,
    QuantOverviewResponse,
    QuantSignalResponse,
    QuantStatusResponse,
    QuantTradeListResponse,
    QuantTradeRecord,
)


class QuantRecordService:
    """将 ORM 仓储的行投影为稳定的 Pydantic 响应结构。

    仓储字典只存在于数据库适配边界，路由和其他业务调用方始终收到具名模型。
    """

    def __init__(self, store: AppStoreRepository) -> None:
        self.store = store

    def list_trades(
        self, user_id: str, *, limit: int, symbol: str | None = None
    ) -> QuantTradeListResponse:
        rows = self.store.list_quant_trades(user_id, limit=limit, symbol=_normalize_symbol(symbol))
        trades = [self._trade(row) for row in rows]
        return QuantTradeListResponse(trades=trades, total=len(trades))

    def list_model_runs(
        self, user_id: str, *, limit: int, symbol: str | None = None
    ) -> QuantModelRunListResponse:
        rows = self.store.list_quant_model_runs(
            user_id, limit=limit, symbol=_normalize_symbol(symbol)
        )
        runs = [QuantModelRunRecord.model_validate(row) for row in rows]
        return QuantModelRunListResponse(runs=runs, total=len(runs))

    def metrics(self, user_id: str) -> QuantMetricsResponse:
        # 详情指标读取完整保留窗口，不受列表接口的分页上限影响。
        trades = self.store.list_quant_trades(user_id, limit=MAX_QUANT_TRADE_RECORDS)
        runs = self.store.list_quant_model_runs(user_id, limit=MAX_QUANT_TRADE_RECORDS)
        typed_trades = [self._trade(row) for row in trades]
        typed_runs = [QuantModelRunRecord.model_validate(row) for row in runs]
        latest_backtest = next((run for run in typed_runs if run.kind == "backtest"), None)
        latest_signal = next(
            (run for run in typed_runs if run.kind in {"signal", "auto_run"}), None
        )
        scores = [item.signal_score for item in typed_trades if item.signal_score is not None]
        confidences = [
            item.signal_confidence for item in typed_trades if item.signal_confidence is not None
        ]
        submitted_statuses = {"submitted", "filled", "accepted", "success"}
        submitted = [
            item
            for item in typed_trades
            if item.order_id or item.status.lower() in submitted_statuses
        ]
        timestamps = [item.created_at for item in typed_trades] + [
            item.created_at for item in typed_runs
        ]
        model_version = (
            latest_signal.model_version
            if latest_signal is not None
            else latest_backtest.model_version
            if latest_backtest is not None
            else ""
        )
        updated_at = max(timestamps, default=datetime.now(UTC).isoformat())
        return QuantMetricsResponse(
            model_version=model_version,
            signal_count=sum(run.kind in {"signal", "auto_run"} for run in typed_runs),
            trade_count=len(typed_trades),
            win_rate_pct=float(latest_backtest.win_rate_pct or 0.0) if latest_backtest else 0.0,
            total_return_pct=float(latest_backtest.total_return_pct or 0.0)
            if latest_backtest
            else 0.0,
            max_drawdown_pct=float(latest_backtest.max_drawdown_pct or 0.0)
            if latest_backtest
            else 0.0,
            sharpe_ratio=_metric_float(latest_backtest, "sharpe_ratio"),
            last_signal_at=latest_signal.created_at if latest_signal else None,
            updated_at=updated_at,
            total_trades=len(typed_trades),
            submitted_trades=len(submitted),
            rejected_trades=len(typed_trades) - len(submitted),
            buy_trades=sum(item.action == "buy" for item in typed_trades),
            sell_trades=sum(item.action == "sell" for item in typed_trades),
            auto_trades=sum(item.auto_triggered for item in typed_trades),
            average_signal_score=sum(scores) / len(scores) if scores else None,
            average_confidence=sum(confidences) / len(confidences) if confidences else None,
            last_trade_at=typed_trades[0].created_at if typed_trades else None,
        )

    def overview(
        self,
        user_id: str,
        *,
        status: QuantStatusResponse,
        initial_capital: float,
    ) -> QuantOverviewResponse:
        """组装量化详情页所需的状态、指标、最新信号、最新回测与交易记录。"""
        metrics = self.metrics(user_id)
        trades = self.list_trades(user_id, limit=QUANT_DEFAULT_RECORD_LIMIT).trades
        runs = self.list_model_runs(user_id, limit=QUANT_MAX_RECORD_LIMIT).runs
        latest_signal = next((run for run in runs if run.kind in {"signal", "auto_run"}), None)
        signal = (
            QuantSignalResponse(
                symbol=latest_signal.symbol,
                action=latest_signal.action,
                score=float(latest_signal.score or 0.0),
                confidence=float(latest_signal.confidence or 0.0),
                rationale=[],
                as_of=None,
                model_version=latest_signal.model_version,
            )
            if latest_signal
            else None
        )
        latest_backtest_run = next((run for run in runs if run.kind == "backtest"), None)
        latest_backtest = None
        if latest_backtest_run is not None:
            final_equity = float(
                latest_backtest_run.metrics.get("final_equity")
                or initial_capital * (1 + float(latest_backtest_run.total_return_pct or 0) / 100)
            )
            latest_backtest = QuantBacktestResponse(
                symbol=latest_backtest_run.symbol,
                period=latest_backtest_run.period,
                bars=latest_backtest_run.bars,
                initial_capital=initial_capital,
                final_equity=max(0.0, final_equity),
                total_return_pct=float(latest_backtest_run.total_return_pct or 0.0),
                annualized_return_pct=float(latest_backtest_run.annualized_return_pct or 0.0),
                max_drawdown_pct=float(latest_backtest_run.max_drawdown_pct or 0.0),
                win_rate_pct=float(latest_backtest_run.win_rate_pct or 0.0),
                trades=int(latest_backtest_run.trades or 0),
                model_version=latest_backtest_run.model_version,
                equity_curve=[],
            )
        return QuantOverviewResponse(
            status=status,
            metrics=metrics,
            latest_signal=signal,
            latest_backtest=latest_backtest,
            trades=trades,
        )

    @staticmethod
    def _trade(row: dict[str, Any]) -> QuantTradeRecord:
        payload = dict(row)
        payload.pop("user_id", None)
        payload["submitted_at"] = payload.get("created_at")
        price_value = payload.get("filled_price") or payload.get("requested_price")
        price = _float_or_none(price_value)
        payload["price"] = price
        payload["amount"] = price * int(payload["quantity"]) if price is not None else None
        return QuantTradeRecord.model_validate(payload)


def _normalize_symbol(symbol: str | None) -> str | None:
    clean = symbol.strip().upper() if symbol else ""
    return clean or None


def _float_or_none(value: object) -> float | None:
    try:
        return float(str(value)) if value is not None and str(value).strip() else None
    except (TypeError, ValueError):
        return None


def _metric_float(run: QuantModelRunRecord | None, name: str) -> float | None:
    if run is None:
        return None
    value = run.metrics.get(name)
    return _float_or_none(value)
