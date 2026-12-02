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


class PriceAlertSummary(AppModel):
    rules: list[PriceAlert]
    device_count: int
    poll_seconds: int = ALERT_POLL_SECONDS


class PriceAlertsResponse(PriceAlertSummary):
    device_fingerprint: str | None
    public_key: str


class PriceAlertToolRequest(AppModel, extra="forbid"):
    action: Literal["list", "set", "rearm", "delete"]
    symbol: str | None = Field(default=None, description="For set, e.g. AAPL.US or 700.HK.")
    target_price: AlertPrice | None = Field(
        default=None, description="For set, alert at or above this price in the quote currency."
    )
    stop_loss_price: AlertPrice | None = Field(
        default=None, description="For set, alert at or below this price in the quote currency."
    )
    rule_id: Annotated[int, Field(strict=True, gt=0)] | None = Field(
        default=None, description="For rearm or delete, use the current rule ID returned by list."
    )

    @model_validator(mode="after")
    def validate_action(self) -> Self:
        if (self.action in {"rearm", "delete"}) != (self.rule_id is not None):
            raise ValueError("A rule_id is required for rearm and delete only")
        if self.action != "set" and any(
            value is not None for value in (self.symbol, self.target_price, self.stop_loss_price)
        ):
            raise ValueError("Only set accepts a symbol or price")
        return self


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
