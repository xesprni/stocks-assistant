"""股价规则、会话设备和可恢复的推送队列共享应用数据库。"""

import hashlib
from collections.abc import Mapping
from dataclasses import dataclass
from decimal import Decimal

from cryptography.fernet import Fernet
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session, sessionmaker

from app.constants.price_alerts import (
    MAX_ALERT_RULES,
    MAX_PUSH_DEVICES,
    PUSH_LEASE_SECONDS,
    PUSH_MAX_ATTEMPTS,
    PUSH_TEST_INTERVAL_SECONDS,
    PUSH_TTL_SECONDS,
    VAPID_KEY_NAME,
    AlertKind,
    PushState,
)
from app.core.app_store_defs import utc_now
from app.core.notifications.web_push import new_vapid_key
from app.core.orm.database import session_scope
from app.core.orm.models.app import LoginSession, SystemKV
from app.core.orm.models.price_alerts import AlertRule, PushDelivery, PushDevice
from app.schemas.price_alerts import PriceAlert, PriceAlertWrite, PricePushMessage, PushDeviceWrite


@dataclass(frozen=True)
class DeliveryClaim:
    id: int
    attempt: int
    subscription: PushDeviceWrite
    origin: str
    message: PricePushMessage
    ttl: int


@dataclass(frozen=True)
class DeviceDestination:
    id: int
    subscription: PushDeviceWrite
    origin: str


class PushTestThrottled(ValueError):
    """设备在测试通知冷却期内。"""


class PriceAlertRepository:
    def __init__(self, factory: sessionmaker[Session], cipher: Fernet):
        self.factory = factory
        self.cipher = cipher

    def vapid_key(self) -> bytes:
        with session_scope(self.factory) as db:
            row = db.get(SystemKV, VAPID_KEY_NAME)
            if row is None:
                # 多个服务实例首次启用时只能发布一把签名密钥。
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
                row = db.get(SystemKV, VAPID_KEY_NAME)
                if row is None:
                    private = new_vapid_key()
                    db.add(
                        SystemKV(
                            key=VAPID_KEY_NAME,
                            value=self.cipher.encrypt(private).decode(),
                            updated_at=utc_now(),
                        )
                    )
                    return private
            return self.cipher.decrypt(row.value)

    def list_rules(self, user_id: str) -> list[PriceAlert]:
        with session_scope(self.factory) as db:
            states: dict[int, set[str]] = {}
            for rule_id, state, device_id in db.execute(
                select(PushDelivery.rule_id, PushDelivery.state, PushDelivery.device_id)
                .join(AlertRule)
                .where(AlertRule.user_id == user_id)
            ):
                if device_id is None and state == PushState.PENDING:
                    state = PushState.FAILED
                states.setdefault(rule_id, set()).add(state)
            results = []
            for rule in db.scalars(
                select(AlertRule)
                .where(AlertRule.user_id == user_id)
                .order_by(AlertRule.symbol, AlertRule.kind)
            ):
                view = PriceAlert.model_validate(rule)
                view.push_state = next(
                    (
                        s
                        for s in (PushState.SENT, PushState.PENDING, PushState.FAILED)
                        if s in states.get(rule.id, ())
                    ),
                    None,
                )
                results.append(view)
            return results

    def save_rules(
        self, user_id: str, symbol: str, prices: Mapping[AlertKind, Decimal | None], now: int
    ) -> None:
        with session_scope(self.factory) as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            existing = {
                r.kind: r
                for r in db.scalars(
                    select(AlertRule).where(
                        AlertRule.user_id == user_id, AlertRule.symbol == symbol
                    )
                )
            }
            resolved_prices: dict[AlertKind, Decimal | None] = dict(prices)
            if len(resolved_prices) < len(AlertKind):
                # 单边编辑在写锁内合并另一侧，避免并发覆盖，也按最终两侧校验价格和配额。
                merged: dict[AlertKind, Decimal | None] = {
                    AlertKind(r.kind): Decimal(r.price) for r in existing.values()
                }
                merged.update(resolved_prices)
                resolved_prices = merged
                PriceAlertWrite(
                    symbol=symbol,
                    target_price=resolved_prices.get(AlertKind.TARGET),
                    stop_loss_price=resolved_prices.get(AlertKind.STOP_LOSS),
                )
            count = (
                db.scalar(
                    select(func.count()).select_from(AlertRule).where(AlertRule.user_id == user_id)
                )
                or 0
            )
            if (
                count - len(existing) + sum(p is not None for p in resolved_prices.values())
                > MAX_ALERT_RULES
            ):
                raise ValueError("Price alert limit reached")
            for kind, price in resolved_prices.items():
                old = existing.get(kind)
                if old is not None:
                    if price == Decimal(old.price):
                        continue
                    # 替换时分配新 ID，使旧行情回包及未完成的投递不能覆盖新条件。
                    db.delete(old)
                    db.flush()
                if price is not None:
                    db.add(
                        AlertRule(
                            user_id=user_id,
                            symbol=symbol,
                            kind=kind,
                            price=format(price, "f"),
                            armed_at=now,
                        )
                    )

    def change_rule(self, user_id: str, rule_id: int, *, rearm: bool, now: int) -> None:
        with session_scope(self.factory) as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            row = db.get(AlertRule, rule_id)
            if row is None or row.user_id != user_id:
                raise KeyError(rule_id)
            if rearm and row.quote_at is None:
                return
            db.delete(row)
            if rearm:
                db.flush()
                db.add(
                    AlertRule(
                        user_id=user_id,
                        symbol=row.symbol,
                        kind=row.kind,
                        price=row.price,
                        armed_at=now,
                    )
                )

    @staticmethod
    def _devices(user_id: str):
        return (
            select(PushDevice)
            .join(LoginSession)
            .where(
                LoginSession.user_id == user_id,
                LoginSession.revoked_at.is_(None),
                LoginSession.expires_at > utc_now(),
            )
        )

    def devices(self, user_id: str) -> dict[str, str]:
        with session_scope(self.factory) as db:
            return {d.session_id: d.fingerprint for d in db.scalars(self._devices(user_id))}

    def bind_device(
        self, user_id: str, session_id: str, device: PushDeviceWrite, origin: str
    ) -> None:
        fingerprint = hashlib.sha256(device.endpoint.encode()).hexdigest()
        with session_scope(self.factory) as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            login = db.get(LoginSession, session_id)
            if (
                login is None
                or login.user_id != user_id
                or login.revoked_at
                or login.expires_at <= utc_now()
            ):
                raise ValueError("Sign in again to register this device")
            current = db.scalar(select(PushDevice).where(PushDevice.session_id == session_id))
            other = db.scalar(select(PushDevice).where(PushDevice.fingerprint == fingerprint))
            if other is not None and other != current:
                # 换账号/重新登录时，必须持有原订阅的加密密钥才能接管同一设备。
                previous = PushDeviceWrite.model_validate_json(
                    self.cipher.decrypt(other.encrypted_subscription)
                )
                if previous.keys != device.keys:
                    raise ValueError("Push subscription keys do not match")
                db.delete(other)
                db.flush()
            if current is not None and current.fingerprint != fingerprint:
                db.delete(current)
                db.flush()
                current = None
            if current is None:
                if len(db.scalars(self._devices(user_id)).all()) >= MAX_PUSH_DEVICES:
                    raise ValueError("Push device limit reached")
                current = PushDevice(session_id=session_id, fingerprint=fingerprint)
                db.add(current)
            current.origin = origin
            current.encrypted_subscription = self.cipher.encrypt(device.model_dump_json().encode())

    def unbind_device(self, user_id: str, session_id: str) -> None:
        with session_scope(self.factory) as db:
            db.execute(
                delete(PushDevice).where(
                    PushDevice.session_id == session_id,
                    PushDevice.session_id.in_(
                        select(LoginSession.id).where(LoginSession.user_id == user_id)
                    ),
                )
            )

    def test_destination(self, user_id: str, session_id: str, now: int) -> DeviceDestination:
        with session_scope(self.factory) as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            device = db.scalar(self._devices(user_id).where(PushDevice.session_id == session_id))
            if device is None:
                raise KeyError("Enable notifications on this device first")
            if device.last_test_at and now - device.last_test_at < PUSH_TEST_INTERVAL_SECONDS:
                raise PushTestThrottled("Please wait before sending another test notification")
            device.last_test_at = now
            return DeviceDestination(
                id=device.id,
                origin=device.origin,
                subscription=PushDeviceWrite.model_validate_json(
                    self.cipher.decrypt(device.encrypted_subscription)
                ),
            )

    def expire_device(self, device_id: int) -> None:
        with session_scope(self.factory) as db:
            db.execute(delete(PushDevice).where(PushDevice.id == device_id))

    def armed_users(self) -> list[str]:
        with session_scope(self.factory) as db:
            return list(
                db.scalars(select(AlertRule.user_id).where(AlertRule.quote_at.is_(None)).distinct())
            )

    def delivery_users(self, now: int) -> list[str]:
        due = (
            select(AlertRule.user_id)
            .join(PushDelivery)
            .where(PushDelivery.state == PushState.PENDING, PushDelivery.next_attempt_at <= now)
            .distinct()
        )
        with session_scope(self.factory) as db:
            return list(db.scalars(due))

    def armed_rules(self, user_id: str) -> list[PriceAlert]:
        with session_scope(self.factory) as db:
            return [
                PriceAlert.model_validate(r)
                for r in db.scalars(
                    select(AlertRule).where(
                        AlertRule.user_id == user_id, AlertRule.quote_at.is_(None)
                    )
                )
            ]

    def quote_errors(self, ids: list[int], failed: bool) -> None:
        if ids:
            with session_scope(self.factory) as db:
                db.execute(
                    update(AlertRule)
                    .where(
                        AlertRule.id.in_(ids),
                        AlertRule.quote_at.is_(None),
                        AlertRule.quote_error != failed,
                    )
                    .values(quote_error=failed)
                )

    def trigger(self, user_id: str, rule_id: int, price: str, quote_at: int, now: int) -> None:
        with session_scope(self.factory) as db:
            # 命中记录与每台设备的待发消息同时提交；并行轮询最多创建一组投递。
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            row = db.get(AlertRule, rule_id)
            if row is None or row.user_id != user_id or row.quote_at is not None:
                return
            row.triggered_price, row.quote_at, row.quote_error = price, quote_at, False
            row.triggered_at = now
            for device in db.scalars(self._devices(user_id)):
                db.add(
                    PushDelivery(
                        rule_id=row.id,
                        device_id=device.id,
                        state=PushState.PENDING,
                        next_attempt_at=now,
                    )
                )

    def claim(self, user_id: str, now: int) -> DeliveryClaim | None:
        with session_scope(self.factory) as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            due = (
                select(PushDelivery, AlertRule)
                .join(AlertRule)
                .where(
                    AlertRule.user_id == user_id,
                    PushDelivery.state == PushState.PENDING,
                    PushDelivery.next_attempt_at <= now,
                )
                .order_by(PushDelivery.next_attempt_at, PushDelivery.id)
                .limit(1)
            )
            while (row := db.execute(due).first()) is not None:
                job, rule = row
                device = db.scalar(self._devices(user_id).where(PushDevice.id == job.device_id))
                ttl = (rule.triggered_at or 0) + PUSH_TTL_SECONDS - now
                if device is None or ttl <= 0 or job.attempts >= PUSH_MAX_ATTEMPTS:
                    job.state = PushState.FAILED
                    db.flush()
                    continue
                job.attempts += 1
                job.next_attempt_at = now + PUSH_LEASE_SECONDS
                return DeliveryClaim(
                    id=job.id,
                    attempt=job.attempts,
                    origin=device.origin,
                    ttl=ttl,
                    subscription=PushDeviceWrite.model_validate_json(
                        self.cipher.decrypt(device.encrypted_subscription)
                    ),
                    message=PricePushMessage(
                        symbol=rule.symbol,
                        kind=AlertKind(rule.kind),
                        price=rule.price,
                        triggered_price=rule.triggered_price,
                        quote_at=rule.quote_at,
                        tag=f"price-{job.id}",
                    ),
                )
            return None

    def finish(
        self, claim: DeliveryClaim, state: PushState, next_attempt: int, *, expired: bool
    ) -> None:
        with session_scope(self.factory) as db:
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            row = db.get(PushDelivery, claim.id)
            if row is None or row.attempts != claim.attempt or row.state != PushState.PENDING:
                return
            row.state, row.next_attempt_at = state, next_attempt
            if expired and row.device_id is not None:
                db.execute(delete(PushDevice).where(PushDevice.id == row.device_id))
