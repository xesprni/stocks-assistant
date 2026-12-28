"""Watchlist API Schema."""

from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from app.constants.watchlist import (
    MAX_ITEM_IDS_LENGTH,
    MAX_WATCHLIST_GROUP_NAME_LENGTH,
)
from app.schemas.base import AppModel as BaseModel
from app.schemas.market import QuoteFieldsBase

WatchlistCategory = Literal["US", "A", "H"]
WatchlistOverviewSource = Literal["local", "cache", "live"]
WatchlistQuoteView = Literal["movers", "gainers", "losers", "active"]


class WatchlistGroupWrite(BaseModel):
    name: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=MAX_WATCHLIST_GROUP_NAME_LENGTH
        ),
    ]


class WatchlistGroupMembersWrite(BaseModel):
    item_ids: list[Annotated[int, Field(gt=0)]] = Field(max_length=MAX_ITEM_IDS_LENGTH)


class WatchlistGroup(BaseModel):
    id: int
    name: str
    item_ids: list[int] = Field(default_factory=list)


class WatchlistGroupsResponse(BaseModel):
    groups: list[WatchlistGroup]


class WatchlistItem(BaseModel):
    """本地 watchlist 条目。"""

    id: int
    category: WatchlistCategory
    symbol: str
    name: str = ""
    name_cn: str = ""
    name_en: str = ""
    name_hk: str = ""
    exchange: str = ""
    currency: str = ""
    last_done: str | None = None
    change_value: str | None = None
    change_rate: str | None = None
    note: str = ""
    created_at: str
    updated_at: str


class WatchlistItemCreate(BaseModel):
    """新增 watchlist 条目请求。"""

    category: WatchlistCategory
    symbol: str = Field(min_length=1)
    name: str = ""
    name_cn: str = ""
    name_en: str = ""
    name_hk: str = ""
    exchange: str = ""
    currency: str = ""
    last_done: str | None = None
    change_value: str | None = None
    change_rate: str | None = None
    note: str = ""


class WatchlistListResponse(BaseModel):
    """Watchlist 列表响应。"""

    items: list[WatchlistItem]
    total: int


class WatchlistSearchResult(BaseModel):
    """Longbridge 搜索结果。"""

    category: WatchlistCategory
    symbol: str
    name: str = ""
    name_cn: str = ""
    name_en: str = ""
    name_hk: str = ""
    exchange: str = ""
    currency: str = ""
    last_done: str | None = None
    change_value: str | None = None
    change_rate: str | None = None


class WatchlistSearchResponse(BaseModel):
    """Longbridge 搜索响应。"""

    results: list[WatchlistSearchResult]
    total: int


class WatchlistReorderRequest(BaseModel):
    """Watchlist 排序请求：按新顺序传入 id 列表。"""

    ids: list[int]


class WatchlistOverviewRow(QuoteFieldsBase):
    """带本地管理字段的 Watchlist 行情行。"""

    id: int
    category: WatchlistCategory
    name_cn: str = ""
    name_en: str = ""
    name_hk: str = ""
    exchange: str = ""
    currency: str = ""
    note: str = ""
    created_at: str
    updated_at: str


class WatchlistOverviewViews(BaseModel):
    """按行情维度预排序的 Watchlist 视图。"""

    movers: list[WatchlistOverviewRow] = Field(default_factory=list)
    gainers: list[WatchlistOverviewRow] = Field(default_factory=list)
    losers: list[WatchlistOverviewRow] = Field(default_factory=list)
    active: list[WatchlistOverviewRow] = Field(default_factory=list)


class WatchlistOverviewResponse(BaseModel):
    """Watchlist 手动行情概览响应。"""

    available: bool = True
    error: str | None = None
    fetched_at: str | None = None
    stale: bool = False
    source: WatchlistOverviewSource | None = None
    items: list[WatchlistOverviewRow] = Field(default_factory=list)
    views: WatchlistOverviewViews = Field(default_factory=WatchlistOverviewViews)
    counts_by_category: dict[str, int] = Field(default_factory=dict)
    total: int = 0
    quote_error: str | None = None
