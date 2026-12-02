"""应用数据库中的股价提醒和设备投递队列。"""

from sqlalchemy import ForeignKey, Index, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.orm.base import AppBase


class AlertRule(AppBase):
    __tablename__ = "price_alert_rules"
    __table_args__ = (
        UniqueConstraint("user_id", "symbol", "kind"),
        Index("idx_price_alert_armed", "quote_at", "user_id"),
        {"sqlite_autoincrement": True},
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    symbol: Mapped[str]
    kind: Mapped[str]
    price: Mapped[str]
    armed_at: Mapped[int]
    quote_at: Mapped[int | None]
    triggered_price: Mapped[str | None]
    triggered_at: Mapped[int | None]
    quote_error: Mapped[bool] = mapped_column(default=False)


class PushDevice(AppBase):
    __tablename__ = "price_push_devices"
    __table_args__ = ({"sqlite_autoincrement": True},)
    id: Mapped[int] = mapped_column(primary_key=True)
    session_id: Mapped[str] = mapped_column(
        ForeignKey("login_sessions.id", ondelete="CASCADE"), unique=True
    )
    fingerprint: Mapped[str] = mapped_column(unique=True)
    encrypted_subscription: Mapped[bytes]
    origin: Mapped[str] = mapped_column(Text)
    last_test_at: Mapped[int | None]


class PushDelivery(AppBase):
    __tablename__ = "price_push_deliveries"
    __table_args__ = (
        UniqueConstraint("rule_id", "device_id"),
        Index("idx_price_push_due", "state", "next_attempt_at"),
        {"sqlite_autoincrement": True},
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    rule_id: Mapped[int] = mapped_column(ForeignKey("price_alert_rules.id", ondelete="CASCADE"))
    device_id: Mapped[int | None] = mapped_column(
        ForeignKey("price_push_devices.id", ondelete="SET NULL")
    )
    state: Mapped[str]
    attempts: Mapped[int] = mapped_column(default=0)
    next_attempt_at: Mapped[int]
