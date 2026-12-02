"""股价监控与设备订阅的公开协议。"""

import re
from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import Field, StringConstraints, model_validator

from app.constants.price_alerts import (
    ALERT_POLL_SECONDS,
    ALERT_SYMBOL_PATTERN,
    MAX_ALERT_SYMBOL_LENGTH,
    MAX_PUSH_ENDPOINT_LENGTH,
    MAX_PUSH_KEY_LENGTH,
    PRICE_DECIMALS,
    PRICE_DIGITS,
    AlertKind,
    PushState,
)
from app.schemas.base import AppModel

AlertPrice = Annotated[
    Decimal,
    Field(gt=0, allow_inf_nan=False, max_digits=PRICE_DIGITS, decimal_places=PRICE_DECIMALS),
]
PushKey = Annotated[str, Field(min_length=1, max_length=MAX_PUSH_KEY_LENGTH)]


class PriceAlertWrite(AppModel):
    symbol: Annotated[
        str, StringConstraints(strip_whitespace=True, max_length=MAX_ALERT_SYMBOL_LENGTH)
    ]
    target_price: AlertPrice | None = None
    stop_loss_price: AlertPrice | None = None

    @model_validator(mode="after")
    def validate_rule(self) -> Self:
        self.symbol = self.symbol.upper()
        if not re.fullmatch(ALERT_SYMBOL_PATTERN, self.symbol):
            raise ValueError("Use a stock symbol with a .US, .HK, .SH or .SZ suffix")
        if self.target_price is None and self.stop_loss_price is None:
            raise ValueError("Set a target price or stop-loss price")
        if (
            self.target_price is not None
            and self.stop_loss_price is not None
            and self.target_price <= self.stop_loss_price
        ):
            raise ValueError("Target price must be higher than stop-loss price")
        return self


class PriceAlert(AppModel):
    id: int
    symbol: str
    kind: AlertKind
    price: str
    armed_at: int
    quote_at: int | None
    triggered_price: str | None
    quote_error: bool
    push_state: PushState | None = None


class PriceAlertsResponse(AppModel):
    rules: list[PriceAlert]
    device_count: int
    device_fingerprint: str | None
    public_key: str
    poll_seconds: int = ALERT_POLL_SECONDS


class PushKeys(AppModel):
    p256dh: PushKey
    auth: PushKey


class PushDeviceWrite(AppModel):
    endpoint: str = Field(min_length=1, max_length=MAX_PUSH_ENDPOINT_LENGTH)
    keys: PushKeys


class PricePushMessage(AppModel):
    symbol: str
    kind: AlertKind
    price: str
    triggered_price: str
    quote_at: int
    tag: str


class TestPushMessage(AppModel):
    kind: Literal["test"] = "test"
    tag: Literal["price-test"] = "price-test"
