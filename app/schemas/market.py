"""Market dashboard API schemas."""

from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import AliasChoices, AwareDatetime, Field

from app.constants.market import (
    DEFAULT_REFRESH_INTERVAL,
    MAX_REFRESH_INTERVAL,
    TEMPERATURE_MAX,
    MarketCurrency,
    QuoteSession,
    VolumeMarket,
)
from app.schemas.base import AppModel as BaseModel


class IndexConfig(BaseModel):
    """单个指数监控配置。"""

    symbol: str
    name: str
    enabled: bool = True


class MarketDashboardConfig(BaseModel):
    """行情监控仪表盘配置。"""

    indices: list[IndexConfig] = Field(default_factory=list)
    refresh_interval: int = Field(default=DEFAULT_REFRESH_INTERVAL, ge=1, le=MAX_REFRESH_INTERVAL)


class SessionQuote(BaseModel):
    timestamp: int | None = None
    last_done: str | None = None
    prev_close: str | None = None
    high: str | None = None
    low: str | None = None
    volume: str | None = None
    turnover: str | None = None
    change_value: str | None = None
    change_rate: str | None = None


class IntradayPeriod(BaseModel):
    opens_at: int
    closes_at: int
    trade_session: QuoteSession = QuoteSession.REGULAR


class QuoteFieldsBase(SessionQuote):
    """不含 category 的行情公共字段，供 QuoteItem 与 WatchlistOverviewRow 复用。"""

    symbol: str
    name: str = ""
    open: str | None = None
    pre_market_quote: SessionQuote | None = None
    post_market_quote: SessionQuote | None = None
    overnight_quote: SessionQuote | None = None
    active_session: IntradayPeriod | None = None


class QuoteItem(QuoteFieldsBase):
    """单条行情数据。"""

    category: str = ""


class MarketQuotesResponse(BaseModel):
    """行情数据响应。"""

    quotes: list[QuoteItem]
    total: int


class MarketVolumePoint(BaseModel):
    trade_date: date
    volume: Decimal = Field(ge=0, allow_inf_nan=False)


class MarketTurnoverPoint(BaseModel):
    trade_date: date
    turnover: Decimal = Field(ge=0, allow_inf_nan=False)


class MarketTradingPoint(MarketTurnoverPoint):
    volume: Decimal = Field(ge=0, allow_inf_nan=False)


class MarketHistoryBase(BaseModel):
    market: VolumeMarket
    source: str
    source_url: str
    stale: bool = False


class MarketVolumeResponse(MarketHistoryBase):
    unit: Literal["shares"] = "shares"
    points: list[MarketVolumePoint]


class MarketTurnoverResponse(MarketHistoryBase):
    currency: MarketCurrency
    points: list[MarketTurnoverPoint]
    preliminary_as_of: AwareDatetime | None = None


class MarketTradingHistory(MarketHistoryBase):
    """同一份行情同时包含成交股数与金额，分别投影给对应接口。"""

    currency: MarketCurrency
    points: list[MarketTradingPoint]


class CandlestickItem(BaseModel):
    """单根 K 线数据。"""

    timestamp: int
    open: str
    high: str
    low: str
    close: str
    volume: str
    turnover: str


class CandlesticksResponse(BaseModel):
    """K 线数据响应。"""

    symbol: str
    period: str
    time_zone: str | None = None
    bars: list[CandlestickItem]


class IntradayItem(BaseModel):
    """单条分时数据。"""

    timestamp: int
    price: str
    volume: str
    turnover: str
    avg_price: str
    trade_session: QuoteSession | None = QuoteSession.REGULAR


class IntradaySession(BaseModel):
    time_zone: str
    periods: list[IntradayPeriod]


class IntradayResponse(BaseModel):
    """分时数据响应。"""

    symbol: str
    prev_close: str | None = None
    quote: QuoteItem | None = None
    trading_date: date | None = None
    session: IntradaySession | None = None
    bars: list[IntradayItem]


class CapitalFlowItem(BaseModel):
    """单条资金流向时序数据。"""

    timestamp: int
    inflow: str


class CapitalFlowResponse(BaseModel):
    """资金流向时序响应。"""

    source: str = ""
    symbol: str
    lines: list[CapitalFlowItem]
    total: int = 0


class LongbridgeTemperatureReading(BaseModel):
    """长桥 HTTP 数据，Unix 秒数可为整数或数字字符串。"""

    temperature: int | None = Field(default=None, ge=0, le=TEMPERATURE_MAX)
    description: str | None = None
    valuation: int | None = Field(default=None, ge=0, le=TEMPERATURE_MAX)
    sentiment: int | None = Field(default=None, ge=0, le=TEMPERATURE_MAX)
    updated_at: int | None = Field(
        default=None, validation_alias=AliasChoices("updated_at", "timestamp")
    )


class MarketTemperatureResponse(BaseModel):
    """市场温度响应。"""

    market: str
    source: Literal["longbridge"] = "longbridge"
    temperature: int | None = None
    description: str = ""
    valuation: int | None = None
    sentiment: int | None = None
    updated_at: int | None = None
