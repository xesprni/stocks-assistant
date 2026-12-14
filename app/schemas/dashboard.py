"""Dashboard aggregate API schemas."""

from typing import Any, Literal

from pydantic import Field

from app.schemas.base import AppModel as BaseModel
from app.schemas.market import QuoteItem, SessionQuote
from app.schemas.market_data import SecurityStaticInfo
from app.schemas.portfolio import PortfolioItem, PortfolioMarket

WatchlistViewKey = Literal["movers", "gainers", "losers", "active"]


class DashboardModule(BaseModel):
    """Common module availability metadata."""

    available: bool = True
    error: str | None = None
    fetched_at: str | None = None
    stale: bool = False
    source: Literal["local", "cache", "live"] | None = None


class DashboardMarketModule(DashboardModule):
    """Market index snapshot for Dashboard."""

    indices: list[QuoteItem] = Field(default_factory=list)


class DashboardWatchlistRow(QuoteItem):
    """Dashboard watchlist quote row."""

    id: int | None = None
    name_cn: str = ""
    name_en: str = ""
    name_hk: str = ""
    exchange: str = ""
    currency: str = ""
    lot_size: str = ""
    board: str = ""
    security_type: str = ""
    note: str = ""
    created_at: str = ""
    updated_at: str = ""


class DashboardWatchlistViews(BaseModel):
    """Pre-sorted watchlist views."""

    movers: list[DashboardWatchlistRow] = Field(default_factory=list)
    gainers: list[DashboardWatchlistRow] = Field(default_factory=list)
    losers: list[DashboardWatchlistRow] = Field(default_factory=list)
    active: list[DashboardWatchlistRow] = Field(default_factory=list)


class DashboardWatchlistModule(DashboardModule):
    """Complete watchlist data for Dashboard paging."""

    items: list[DashboardWatchlistRow] = Field(default_factory=list)
    views: DashboardWatchlistViews = Field(default_factory=DashboardWatchlistViews)
    counts_by_category: dict[str, int] = Field(default_factory=dict)
    total: int = 0
    quote_error: str | None = None


class DashboardPortfolioPosition(PortfolioItem):
    """Top portfolio position shown on Dashboard."""


class DashboardPortfolioMarket(BaseModel):
    """Per-market portfolio summary."""

    market: PortfolioMarket
    total_assets: str = "0"
    market_value: str = "0"
    cash_amount: str = "0"
    cash_ratio: str | None = None
    cost_value: str = "0"
    unrealized_pnl_value: str | None = None
    unrealized_pnl_ratio: str | None = None
    day_change_value: str | None = None
    day_change_rate: str | None = None
    position_count: int = 0
    quote_error: str | None = None
    top_positions: list[DashboardPortfolioPosition] = Field(default_factory=list)


class DashboardPortfolioModule(DashboardModule):
    """Portfolio summary grouped by market."""

    markets: list[DashboardPortfolioMarket] = Field(default_factory=list)


class StockMetricsQuote(SessionQuote):
    """常规时段的报价。计算指标也可提供部分报价字段。"""

    open: str | None = None


class StockIndicators(BaseModel):
    """长桥计算指标中的百分数沿用上游数值，不含百分号。"""

    pe_ttm_ratio: str | None = None
    pb_ratio: str | None = None
    dividend_ratio_ttm: str | None = None
    total_market_value: str | None = None
    turnover_rate: str | None = None
    volume_ratio: str | None = None
    amplitude: str | None = None
    capital_flow: str | None = None
    five_minutes_change_rate: str | None = None
    five_day_change_rate: str | None = None
    ten_day_change_rate: str | None = None
    half_year_change_rate: str | None = None
    ytd_change_rate: str | None = None


class StockMetricsResponse(BaseModel):
    symbol: str
    source: Literal["longbridge"] = "longbridge"
    fetched_at: str
    time_zone: str
    quote: StockMetricsQuote
    indicators: StockIndicators | None = None
    static_info: SecurityStaticInfo | None = None
    estimated_float_value: str | None = None
    partial: bool = False


class DashboardSymbolInsightSection(BaseModel):
    """One Longbridge detail section for a Dashboard symbol."""

    available: bool = True
    error: str | None = None
    data: dict[str, Any] = Field(default_factory=dict)
    items: list[Any] = Field(default_factory=list)
    total: int = 0


class DashboardSymbolInsightsResponse(BaseModel):
    """Longbridge detail payload used by the selected Dashboard symbol panel."""

    symbol: str
    source: str = ""
    fetched_at: str = ""
    filings: DashboardSymbolInsightSection = Field(default_factory=DashboardSymbolInsightSection)
    company: DashboardSymbolInsightSection = Field(default_factory=DashboardSymbolInsightSection)
    dividends: DashboardSymbolInsightSection = Field(default_factory=DashboardSymbolInsightSection)
    institution_rating: DashboardSymbolInsightSection = Field(
        default_factory=DashboardSymbolInsightSection
    )
    corporate_actions: DashboardSymbolInsightSection = Field(
        default_factory=DashboardSymbolInsightSection
    )


class DashboardResponse(BaseModel):
    """Aggregated Dashboard payload."""

    market: DashboardMarketModule
    watchlist: DashboardWatchlistModule
    portfolio: DashboardPortfolioModule


class MarketLoadContext(BaseModel):
    available: bool
    error: str | None
    rows: list[QuoteItem]


class WatchlistLoadContext(BaseModel):
    available: bool
    error: str | None
    rows: list[DashboardWatchlistRow]
    counts: dict[str, int]


class DashboardPortfolioSnapshot(BaseModel):
    market: PortfolioMarket
    total_capital: str
    total_assets: str | None = None
    cash_ratio: str | None = None
    items: list[PortfolioItem]
    total: int
    quote_error: str | None = None


class PortfolioLoadContext(BaseModel):
    available: bool
    error: str | None
    payloads: list[DashboardPortfolioSnapshot]


class DashboardLoadContext(BaseModel):
    market: MarketLoadContext
    watchlist: WatchlistLoadContext
    portfolio: PortfolioLoadContext
    symbols: list[str]
    name_map: dict[str, str]
    category_map: dict[str, str]
