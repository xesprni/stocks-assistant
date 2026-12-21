"""Persistence for quant trade records and model run metrics."""

from __future__ import annotations

import json
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from app.core.orm.database import session_scope
from app.core.orm.models.app import QuantModelRun, QuantTradeRecord


class QuantRepository:
    """Store user-scoped quant execution and model metrics in the app database."""

    def __init__(self, session_factory: sessionmaker[Session]):
        self.session_factory = session_factory

    def record_trade(self, payload: dict[str, Any]) -> dict[str, Any]:
        values = {"id": str(payload.get("id") or uuid.uuid4()), **payload}
        with session_scope(self.session_factory) as session:
            row = QuantTradeRecord(**values)
            session.add(row)
            session.flush()
            return self._trade_dict(row)

    def list_trades(
        self, user_id: str, *, limit: int = 100, symbol: str | None = None
    ) -> list[dict[str, Any]]:
        with session_scope(self.session_factory) as session:
            stmt = (
                select(QuantTradeRecord)
                .where(QuantTradeRecord.user_id == user_id)
                .order_by(QuantTradeRecord.created_at.desc(), QuantTradeRecord.id.desc())
                .limit(limit)
            )
            if symbol:
                stmt = stmt.where(QuantTradeRecord.symbol == symbol)
            return [self._trade_dict(row) for row in session.scalars(stmt).all()]

    def record_model_run(self, payload: dict[str, Any]) -> dict[str, Any]:
        values = {"id": str(payload.get("id") or uuid.uuid4()), **payload}
        metrics = values.get("metrics_json")
        if isinstance(metrics, dict):
            values["metrics_json"] = json.dumps(metrics, ensure_ascii=False, separators=(",", ":"))
        elif not metrics:
            values["metrics_json"] = "{}"
        with session_scope(self.session_factory) as session:
            row = QuantModelRun(**values)
            session.add(row)
            session.flush()
            return self._run_dict(row)

    def list_model_runs(
        self, user_id: str, *, limit: int = 100, symbol: str | None = None
    ) -> list[dict[str, Any]]:
        with session_scope(self.session_factory) as session:
            stmt = (
                select(QuantModelRun)
                .where(QuantModelRun.user_id == user_id)
                .order_by(QuantModelRun.created_at.desc(), QuantModelRun.id.desc())
                .limit(limit)
            )
            if symbol:
                stmt = stmt.where(QuantModelRun.symbol == symbol)
            return [self._run_dict(row) for row in session.scalars(stmt).all()]

    @staticmethod
    def _trade_dict(row: QuantTradeRecord) -> dict[str, Any]:
        return {
            "id": row.id,
            "user_id": row.user_id,
            "symbol": row.symbol,
            "action": row.action,
            "quantity": row.quantity,
            "requested_price": row.requested_price,
            "filled_price": row.filled_price,
            "filled_quantity": row.filled_quantity,
            "order_id": row.order_id,
            "status": row.status,
            "detail": row.detail,
            "broker": row.broker,
            "paper_trading": bool(row.paper_trading),
            "model_version": row.model_version,
            "signal_action": row.signal_action,
            "signal_score": row.signal_score,
            "signal_confidence": row.signal_confidence,
            "auto_triggered": bool(row.auto_triggered),
            "created_at": row.created_at,
        }

    @staticmethod
    def _run_dict(row: QuantModelRun) -> dict[str, Any]:
        try:
            metrics = json.loads(row.metrics_json or "{}")
        except (TypeError, ValueError):
            metrics = {}
        if not isinstance(metrics, dict):
            metrics = {}
        return {
            "id": row.id,
            "user_id": row.user_id,
            "kind": row.kind,
            "symbol": row.symbol,
            "period": row.period,
            "bars": row.bars,
            "model_version": row.model_version,
            "action": row.action,
            "score": row.score,
            "confidence": row.confidence,
            "total_return_pct": row.total_return_pct,
            "annualized_return_pct": row.annualized_return_pct,
            "max_drawdown_pct": row.max_drawdown_pct,
            "win_rate_pct": row.win_rate_pct,
            "trades": row.trades,
            "created_at": row.created_at,
            "metrics": metrics,
        }
