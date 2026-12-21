"""量化交易和模型指标持久化契约。"""

from sqlalchemy import select

from app.core.app_store import AppStore
from app.core.orm.database import session_scope
from app.core.orm.models.app import Role, User, UserRole
from app.core.quant.records import QuantRecordService


def _user(store: AppStore, user_id: str) -> None:
    with session_scope(store.session_factory) as session:
        role_id = session.scalar(select(Role.id).where(Role.name == "user"))
        session.add(
            User(
                id=user_id,
                username=user_id,
                password_hash="unused",
                created_at="",
                updated_at="",
            )
        )
        session.flush()
        session.add(UserRole(user_id=user_id, role_id=role_id))


def test_quant_records_are_user_scoped_and_metrics_are_typed(tmp_path):
    store = AppStore(tmp_path / "quant.db")
    _user(store, "alice")
    _user(store, "bob")
    store.record_quant_trade(
        {
            "id": "trade-1",
            "user_id": "alice",
            "symbol": "AAPL.US",
            "action": "buy",
            "quantity": 2,
            "requested_price": "100.25",
            "order_id": "order-1",
            "status": "Submitted",
            "detail": "ok",
            "broker": "ibkr",
            "paper_trading": 1,
            "model_version": "adaptive-momentum-v1",
            "signal_action": "buy",
            "signal_score": 0.8,
            "signal_confidence": 0.9,
            "auto_triggered": 1,
            "created_at": "2025-01-01T00:00:00+00:00",
        }
    )
    store.record_quant_model_run(
        {
            "id": "run-1",
            "user_id": "alice",
            "kind": "signal",
            "symbol": "AAPL.US",
            "period": "1D",
            "bars": 250,
            "model_version": "adaptive-momentum-v1",
            "action": "buy",
            "score": 0.8,
            "confidence": 0.9,
            "created_at": "2025-01-01T00:00:00+00:00",
        }
    )

    service = QuantRecordService(store)
    trades = service.list_trades("alice", limit=10)
    metrics = service.metrics("alice")
    assert trades.total == 1
    assert trades.trades[0].price == 100.25
    assert trades.trades[0].submitted_at == "2025-01-01T00:00:00+00:00"
    assert metrics.signal_count == 1
    assert metrics.trade_count == 1
    assert metrics.submitted_trades == 1
    assert metrics.auto_trades == 1
    assert service.list_trades("bob", limit=10).total == 0
