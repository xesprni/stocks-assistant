"""按用户行情权限采样常规时段成交价，触发独立的一次性提醒。"""

import logging
import time
from collections.abc import Callable
from decimal import Decimal, InvalidOperation
from http import HTTPStatus
from itertools import batched
from threading import Event

from app.config import get_effective_settings
from app.constants.price_alerts import (
    ALERT_POLL_SECONDS,
    ALERT_QUOTE_BATCH_SIZE,
    ALERT_QUOTE_MAX_AGE_SECONDS,
    PUSH_MAX_ATTEMPTS,
    PUSH_TTL_SECONDS,
    AlertKind,
    PushState,
)
from app.constants.security import PRICE_ALERT_WRITE_PERMISSIONS
from app.core.app_store import get_app_store
from app.core.market.service import MarketService
from app.core.market.utils import canonical_symbol
from app.core.notifications.web_push import public_key, send_push, validate_subscription
from app.core.orm.repositories.price_alerts import PriceAlertRepository
from app.core.security import CurrentUser, to_current_user
from app.schemas.price_alerts import (
    PriceAlert,
    PriceAlertsResponse,
    PriceAlertSummary,
    PriceAlertWrite,
    PushDeviceWrite,
    TestPushMessage,
)

logger = logging.getLogger("stocks-assistant.price_alerts")


def _can_monitor(user_id: str) -> bool:
    record = get_app_store().identity.get_auth_identity(user_id)
    if not record:
        return False
    user = to_current_user(record)
    return user.is_active and all(user.can(perm) for perm in PRICE_ALERT_WRITE_PERMISSIONS)


class PriceAlertService:
    def __init__(self, repository: PriceAlertRepository, market: Callable[[], MarketService]):
        self.repository = repository
        self.market = market

    def overview(self, user: CurrentUser) -> PriceAlertsResponse:
        devices = self.repository.devices(user.id)
        return PriceAlertsResponse(
            rules=self.repository.list_rules(user.id),
            device_count=len(devices),
            device_fingerprint=devices.get(user.session_id or ""),
            public_key=public_key(self.repository.vapid_key()),
        )

    def summary(self, user_id: str) -> PriceAlertSummary:
        # 模型只需知道规则和可通知设备数，不需要浏览器会话指纹或推送密钥。
        return PriceAlertSummary(
            rules=self.repository.list_rules(user_id),
            device_count=len(self.repository.devices(user_id)),
        )

    def save(self, user_id: str, data: PriceAlertWrite, *, partial: bool = False) -> None:
        prices = {AlertKind.TARGET: data.target_price, AlertKind.STOP_LOSS: data.stop_loss_price}
        if partial:
            prices = {kind: price for kind, price in prices.items() if price is not None}
        self.repository.save_rules(user_id, canonical_symbol(data.symbol), prices, int(time.time()))

    def change(self, user_id: str, rule_id: int, *, rearm: bool) -> None:
        self.repository.change_rule(user_id, rule_id, rearm=rearm, now=int(time.time()))

    def bind(self, user: CurrentUser, device: PushDeviceWrite, origin: str) -> None:
        validate_subscription(device, origin)
        self.repository.bind_device(user.id, user.session_id or "", device, origin)

    def unbind(self, user: CurrentUser) -> None:
        self.repository.unbind_device(user.id, user.session_id or "")

    def send_test(self, user: CurrentUser) -> None:
        device = self.repository.test_destination(user.id, user.session_id or "", int(time.time()))
        status = send_push(
            device.subscription,
            device.origin,
            self.repository.vapid_key(),
            TestPushMessage(),
            PUSH_TTL_SECONDS,
        )
        if status in (HTTPStatus.GONE, HTTPStatus.NOT_FOUND):
            self.repository.expire_device(device.id)
            raise ValueError("Subscription expired. Enable notifications again on this device.")
        if not HTTPStatus.OK <= status < HTTPStatus.MULTIPLE_CHOICES:
            raise ConnectionError(f"Push service could not accept the notification (HTTP {status})")

    def monitor_prices(self, stop: Event) -> None:
        self._run_for_users(self.repository.armed_users(), self._sample, stop)

    def deliver_pending(self, stop: Event) -> None:
        # 推送与行情在独立工作线程运行，网络重试不会拉长下一次行情采样间隔。
        self._run_for_users(self.repository.delivery_users(int(time.time())), self._deliver, stop)

    @staticmethod
    def _run_for_users(users: list[str], work: Callable[[str, Event], None], stop: Event) -> None:
        for user_id in users:
            if stop.is_set():
                return
            try:
                if _can_monitor(user_id):
                    work(user_id, stop)
            except Exception:
                logger.exception("Price alert poll failed for user %s", user_id)

    def _sample(self, user_id: str, stop: Event) -> None:
        rules = self.repository.armed_rules(user_id)
        if not rules:
            return
        by_symbol: dict[str, list[PriceAlert]] = {}
        for rule in rules:
            by_symbol.setdefault(rule.symbol, []).append(rule)
        settings = get_effective_settings(user_id)
        for symbols in batched(by_symbol, ALERT_QUOTE_BATCH_SIZE):
            if stop.is_set():
                return
            try:
                quotes = self.market().get_realtime_quotes(list(symbols), settings=settings).quotes
            except Exception as exc:
                # 凭据错误或上游不可用不影响已入队的消息，也不暴露 SDK 异常中的凭据。
                logger.warning(
                    "Price alert quotes unavailable for user %s (%s)", user_id, type(exc).__name__
                )
                quotes = []
            if stop.is_set():
                return
            now = int(time.time())
            received = set()
            for quote in quotes:
                symbol = canonical_symbol(quote.symbol)
                if symbol not in symbols or not quote.timestamp or not quote.last_done:
                    continue
                try:
                    price = Decimal(quote.last_done)
                except InvalidOperation:
                    continue
                if not price.is_finite() or price <= 0:
                    continue
                received.add(symbol)
                # 收盘旧价、未来时间以及设定条件前的成交都不能触发新提醒。
                if not 0 <= now - quote.timestamp <= ALERT_QUOTE_MAX_AGE_SECONDS:
                    continue
                for rule in by_symbol[symbol]:
                    if quote.timestamp < rule.armed_at:
                        continue
                    threshold = Decimal(rule.price)
                    hit = (
                        price >= threshold if rule.kind == AlertKind.TARGET else price <= threshold
                    )
                    if hit:
                        self.repository.trigger(
                            user_id, rule.id, quote.last_done, quote.timestamp, now
                        )
            for failed in (True, False):
                changed = [
                    r.id
                    for s in symbols
                    if (s not in received) == failed
                    for r in by_symbol[s]
                    if r.quote_error != failed
                ]
                self.repository.quote_errors(changed, failed)

    def _deliver(self, user_id: str, stop: Event) -> None:
        while not stop.is_set() and _can_monitor(user_id):
            now = int(time.time())
            claim = self.repository.claim(user_id, now)
            if claim is None:
                return
            try:
                status = send_push(
                    claim.subscription,
                    claim.origin,
                    self.repository.vapid_key(),
                    claim.message,
                    claim.ttl,
                )
            except (OSError, ValueError) as exc:
                logger.warning("Price alert delivery %s failed (%s)", claim.id, type(exc).__name__)
                status = HTTPStatus.SERVICE_UNAVAILABLE
            expired = status in (HTTPStatus.GONE, HTTPStatus.NOT_FOUND)
            state = PushState.FAILED
            if HTTPStatus.OK <= status < HTTPStatus.MULTIPLE_CHOICES:
                state = PushState.SENT
            elif (
                status in (HTTPStatus.TOO_MANY_REQUESTS, HTTPStatus.REQUEST_TIMEOUT)
                or status >= HTTPStatus.INTERNAL_SERVER_ERROR
            ) and claim.attempt < PUSH_MAX_ATTEMPTS:
                state = PushState.PENDING
            retry_at = now + ALERT_POLL_SECONDS * 2 ** (claim.attempt - 1)
            self.repository.finish(claim, state, retry_at, expired=expired)
