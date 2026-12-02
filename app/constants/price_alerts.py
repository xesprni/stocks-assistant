"""到价提醒、行情轮询与 Web Push 投递策略。"""

from enum import StrEnum


class AlertKind(StrEnum):
    TARGET = "target"
    STOP_LOSS = "stop_loss"


class PushState(StrEnum):
    PENDING = "pending"
    SENT = "sent"
    FAILED = "failed"


ALERT_POLL_SECONDS = 30
ALERT_QUOTE_MAX_AGE_SECONDS = 20 * 60
ALERT_QUOTE_BATCH_SIZE = 50
MAX_ALERT_RULES = 100
MAX_ALERT_SYMBOL_LENGTH = 32
ALERT_SYMBOL_PATTERN = r"^\.?[A-Z0-9]+(?:[.-][A-Z0-9]+)*\.(?:US|HK|SH|SZ)$"
PRICE_DIGITS = 20
PRICE_DECIMALS = 8
MAX_PUSH_ENDPOINT_LENGTH = 2048
MAX_PUSH_KEY_LENGTH = 128
MAX_PUSH_DEVICES = 12
PUSH_AUTH_BYTES = 16
PUSH_PUBLIC_KEY_BYTES = 65
PUSH_TIMEOUT_SECONDS = 10
PUSH_DISPATCH_INTERVAL_SECONDS = 5
PUSH_TEST_INTERVAL_SECONDS = 30
PUSH_LEASE_SECONDS = 60
PUSH_MAX_ATTEMPTS = 5
PUSH_TTL_SECONDS = 15 * 60
VAPID_KEY_NAME = "price_alerts.vapid_private_key"
VAPID_TOKEN_HOURS = 12
VAPID_CACHE_SIZE = 32
APPLE_PUSH_DOMAIN = "push.apple.com"
PUSH_HOSTS = frozenset({"fcm.googleapis.com", "updates.push.services.mozilla.com"})
