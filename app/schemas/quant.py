"""量化研究、回测和 IBKR 交易边界模型。"""

from decimal import Decimal
from typing import Literal

from pydantic import Field, field_validator

from app.constants.quant import (
    DEFAULT_QUANT_INITIAL_CAPITAL,
    DEFAULT_QUANT_MAX_DAILY_LOSS_PCT,
    DEFAULT_QUANT_MAX_POSITION_PCT,
    MAX_QUANT_AUTO_SYMBOLS,
    MAX_QUANT_INITIAL_CAPITAL,
    MAX_QUANT_MAX_DAILY_LOSS_PCT,
    MAX_QUANT_MAX_POSITION_PCT,
    MAX_QUANT_SYMBOL_LENGTH,
    MIN_QUANT_INITIAL_CAPITAL,
    MIN_QUANT_MAX_DAILY_LOSS_PCT,
    MIN_QUANT_MAX_POSITION_PCT,
    MIN_QUANT_SYMBOL_LENGTH,
    QUANT_DEFAULT_BARS,
    QUANT_DEFAULT_RECORD_LIMIT,
    QUANT_MAX_BARS,
    QUANT_MAX_ORDER_QUANTITY,
    QUANT_MAX_RECORD_LIMIT,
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


class QuantTradeRecord(AppModel):
    """已提交或被风控拒绝的量化订单记录。

    ``requested_price`` 和 ``filled_price`` 保留券商返回的字符串精度。
    ``price``、``submitted_at`` 是详情页使用的兼容投影字段，始终由 API
    从上述审计字段计算，不作为持久化真相。
    """

    id: str
    symbol: str
    action: Literal["buy", "sell"]
    quantity: int = Field(gt=0)
    price: float | None = None
    amount: float | None = None
    requested_price: str | None = None
    filled_price: str | None = None
    filled_quantity: int | None = Field(default=None, ge=0)
    order_id: str = ""
    status: str
    detail: str = ""
    broker: str = "ibkr"
    paper_trading: bool = True
    model_version: str = ""
    signal_action: Literal["buy", "hold", "sell", ""] | None = None
    signal_score: float | None = None
    signal_confidence: float | None = Field(default=None, ge=0.0, le=1.0)
    auto_triggered: bool = False
    created_at: str
    submitted_at: str | None = None
    realized_pnl: float | None = None


class QuantTradeListResponse(AppModel):
    trades: list[QuantTradeRecord] = Field(default_factory=list)
    total: int = Field(ge=0)


# 保留早期 API 客户端导入名，实际类型只维护一份。
QuantTradeRecordListResponse = QuantTradeListResponse


class QuantModelRunRecord(AppModel):
    """一次信号或回测运行的指标快照。"""

    id: str
    kind: Literal["signal", "backtest", "auto_run"]
    symbol: str
    period: str = "1D"
    bars: int = Field(ge=0)
    model_version: str
    action: Literal["buy", "hold", "sell"] = "hold"
    score: float | None = Field(default=None, ge=-1.0, le=1.0)
    confidence: float | None = Field(default=None, ge=0.0, le=1.0)
    total_return_pct: float | None = None
    annualized_return_pct: float | None = None
    max_drawdown_pct: float | None = Field(default=None, ge=0.0)
    win_rate_pct: float | None = Field(default=None, ge=0.0, le=QUANT_PERCENT_MAX)
    trades: int | None = Field(default=None, ge=0)
    created_at: str
    metrics: dict[str, float | int | str | None] = Field(default_factory=dict)


class QuantModelRunListResponse(AppModel):
    runs: list[QuantModelRunRecord] = Field(default_factory=list)
    total: int = Field(ge=0)


class QuantMetricsResponse(AppModel):
    """量化详情页的固定指标投影。"""

    model_version: str = ""
    signal_count: int = Field(default=0, ge=0)
    trade_count: int = Field(default=0, ge=0)
    win_rate_pct: float = Field(default=0.0, ge=0.0, le=QUANT_PERCENT_MAX)
    total_return_pct: float = 0.0
    max_drawdown_pct: float = Field(default=0.0, ge=0.0)
    sharpe_ratio: float | None = None
    last_signal_at: str | None = None
    updated_at: str = ""
    total_trades: int = Field(default=0, ge=0)
    submitted_trades: int = Field(default=0, ge=0)
    rejected_trades: int = Field(default=0, ge=0)
    buy_trades: int = Field(default=0, ge=0)
    sell_trades: int = Field(default=0, ge=0)
    auto_trades: int = Field(default=0, ge=0)
    average_signal_score: float | None = None
    average_confidence: float | None = None
    last_trade_at: str | None = None


class QuantAutoRunResponse(AppModel):
    scanned: int = Field(ge=0)
    submitted: int = Field(ge=0)
    skipped: int = Field(ge=0)
    signals: list[QuantSignalResponse] = Field(default_factory=list)
    trades: list[QuantTradeRecord] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)
    ran_at: str


class QuantAutoRunRequest(AppModel):
    """手动触发一次自动扫描，可覆盖默认自选标的集合。"""

    symbols: list[str] | None = Field(default=None, max_length=MAX_QUANT_AUTO_SYMBOLS)
    period: Literal["1D", "1W", "1M"] = "1D"
    count: int = Field(default=QUANT_DEFAULT_BARS, ge=QUANT_MIN_BARS, le=QUANT_MAX_BARS)

    @field_validator("symbols")
    @classmethod
    def normalize_symbols(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        normalized = [item.strip().upper() for item in value if item.strip()]
        return list(dict.fromkeys(normalized))


class QuantAutoRunnerStatusResponse(AppModel):
    user_id: str = ""
    running: bool = False
    interval_seconds: int = Field(ge=0)
    symbols: list[str] = Field(default_factory=list, max_length=MAX_QUANT_AUTO_SYMBOLS)
    last_run_at: str | None = None
    last_error: str | None = None


class QuantOverviewResponse(AppModel):
    status: QuantStatusResponse
    metrics: QuantMetricsResponse
    latest_signal: QuantSignalResponse | None = None
    latest_backtest: QuantBacktestResponse | None = None
    trades: list[QuantTradeRecord] = Field(default_factory=list)


class QuantRecordQuery(AppModel):
    limit: int = Field(default=QUANT_DEFAULT_RECORD_LIMIT, ge=1, le=QUANT_MAX_RECORD_LIMIT)
    symbol: str | None = Field(
        default=None, min_length=MIN_QUANT_SYMBOL_LENGTH, max_length=MAX_QUANT_SYMBOL_LENGTH
    )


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
