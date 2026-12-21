"""量化研究、回测和 IBKR 交易边界模型。"""

from decimal import Decimal
from typing import Literal

from pydantic import Field, field_validator

from app.constants.quant import (
    DEFAULT_QUANT_INITIAL_CAPITAL,
    DEFAULT_QUANT_MAX_DAILY_LOSS_PCT,
    DEFAULT_QUANT_MAX_POSITION_PCT,
    MAX_QUANT_INITIAL_CAPITAL,
    MAX_QUANT_MAX_DAILY_LOSS_PCT,
    MAX_QUANT_MAX_POSITION_PCT,
    MAX_QUANT_SYMBOL_LENGTH,
    MIN_QUANT_INITIAL_CAPITAL,
    MIN_QUANT_MAX_DAILY_LOSS_PCT,
    MIN_QUANT_MAX_POSITION_PCT,
    MIN_QUANT_SYMBOL_LENGTH,
    QUANT_DEFAULT_BARS,
    QUANT_MAX_BARS,
    QUANT_MAX_ORDER_QUANTITY,
    QUANT_MIN_BARS,
    QUANT_PERCENT_MAX,
)
from app.schemas.base import AppModel


class QuantStatusResponse(AppModel):
    """量化模块的开关、连接和风险状态。"""

    enabled: bool
    auto_trading_enabled: bool
    ibkr_enabled: bool
    ibkr_paper_trading: bool
    ibkr_connected: bool
    ibkr_host: str
    ibkr_port: int
    model_version: str
    max_position_pct: float = Field(ge=0.0, le=1.0)
    max_daily_loss_pct: float = Field(ge=0.0, le=1.0)
    risk_checks: list[str] = Field(default_factory=list)


class QuantBacktestRequest(AppModel):
    symbol: str = Field(min_length=MIN_QUANT_SYMBOL_LENGTH, max_length=MAX_QUANT_SYMBOL_LENGTH)
    period: Literal["1D", "1W", "1M"] = "1D"
    count: int = Field(default=QUANT_DEFAULT_BARS, ge=QUANT_MIN_BARS, le=QUANT_MAX_BARS)
    initial_capital: float = Field(
        default=DEFAULT_QUANT_INITIAL_CAPITAL,
        ge=MIN_QUANT_INITIAL_CAPITAL,
        le=MAX_QUANT_INITIAL_CAPITAL,
    )


class QuantSignalRequest(AppModel):
    symbol: str = Field(min_length=MIN_QUANT_SYMBOL_LENGTH, max_length=MAX_QUANT_SYMBOL_LENGTH)
    period: Literal["1D", "1W", "1M"] = "1D"
    count: int = Field(default=QUANT_DEFAULT_BARS, ge=QUANT_MIN_BARS, le=QUANT_MAX_BARS)


class QuantOrderRequest(AppModel):
    """下单请求必须携带确认标记，防止分析调用意外触发交易。"""

    symbol: str = Field(min_length=MIN_QUANT_SYMBOL_LENGTH, max_length=MAX_QUANT_SYMBOL_LENGTH)
    action: Literal["buy", "sell"]
    quantity: int = Field(gt=0, le=QUANT_MAX_ORDER_QUANTITY)
    limit_price: Decimal | None = Field(default=None, gt=0)
    confirm: bool = False

    @field_validator("symbol")
    @classmethod
    def normalize_symbol(cls, value: str) -> str:
        return value.strip().upper()


class QuantSignalResponse(AppModel):
    symbol: str
    action: Literal["buy", "hold", "sell"]
    score: float = Field(ge=-1.0, le=1.0)
    confidence: float = Field(ge=0.0, le=1.0)
    rationale: list[str] = Field(default_factory=list)
    as_of: int | None = None
    model_version: str


class QuantEquityPoint(AppModel):
    timestamp: int
    equity: float = Field(ge=0)


class QuantBacktestResponse(AppModel):
    symbol: str
    period: str
    bars: int
    initial_capital: float = Field(ge=0)
    final_equity: float = Field(ge=0)
    total_return_pct: float
    annualized_return_pct: float
    max_drawdown_pct: float = Field(ge=0)
    win_rate_pct: float = Field(ge=0, le=QUANT_PERCENT_MAX)
    trades: int = Field(ge=0)
    model_version: str
    equity_curve: list[QuantEquityPoint] = Field(default_factory=list)


class QuantOrderResponse(AppModel):
    accepted: bool
    dry_run: bool
    paper_trading: bool
    order_id: str = ""
    status: str
    detail: str
    symbol: str
    action: Literal["buy", "sell"]
    quantity: int


class QuantConfigurationDefaults(AppModel):
    """供前端设置页展示的风险默认值，避免重复硬编码。"""

    initial_capital: float = DEFAULT_QUANT_INITIAL_CAPITAL
    max_position_pct: float = Field(
        DEFAULT_QUANT_MAX_POSITION_PCT,
        ge=MIN_QUANT_MAX_POSITION_PCT,
        le=MAX_QUANT_MAX_POSITION_PCT,
    )
    max_daily_loss_pct: float = Field(
        DEFAULT_QUANT_MAX_DAILY_LOSS_PCT,
        ge=MIN_QUANT_MAX_DAILY_LOSS_PCT,
        le=MAX_QUANT_MAX_DAILY_LOSS_PCT,
    )
