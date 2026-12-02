"""Watchlist storage and Longbridge search service."""

from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

from app.core.market.errors import LongbridgeTokenExpiredError
from app.core.market.errors import LongbridgeUnavailableError as LongbridgeUnavailableError
from app.core.market.longbridge_context import credential_signature
from app.core.market.utils import canonical_symbol, normalize_symbols
from app.core.market.utils import change_rate as _change_rate
from app.core.market.utils import change_value as _change_value
from app.core.market.utils import stringify as _decimal_to_str
from app.core.orm.repositories.watchlist import WatchlistRepository
from app.core.portfolio.symbols import canonical_portfolio_symbol, symbol_market
from app.core.watchlist.directory import matching_symbols, search_text
from app.schemas.watchlist import (
    WatchlistCategory,
    WatchlistGroup,
    WatchlistGroupWrite,
    WatchlistItem,
    WatchlistItemCreate,
    WatchlistSearchResult,
)

if TYPE_CHECKING:
    from app.core.market.quote_client import LongbridgeQuoteClient


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _name_from_static(info: Any) -> str:
    for attr in ("name_cn", "name_hk", "name_en"):
        value = getattr(info, attr, "")
        if value:
            return str(value)
    return getattr(info, "symbol", "")


class LongbridgeSearchClient:
    """Small adapter around Longbridge SDK quote APIs."""

    def search(
        self, query: str, category: WatchlistCategory | None, limit: int, settings: Any = None
    ) -> list[WatchlistSearchResult]:
        text = search_text(query)
        if not text or limit <= 0:
            return []
        ctx = self._quote_context(settings=settings)
        if symbol_market(text) is not None:
            return self._lookup(ctx, [text], limit)
        direct = self._candidate_symbols(text, category)
        if text.isdecimal():
            return self._lookup(ctx, direct, limit)

        # 英文名称和裸代码可能相同，先按目录匹配，保留正式名称及其他上市地。
        try:
            symbols = matching_symbols(ctx, credential_signature(settings), text, category, limit)
        except LongbridgeTokenExpiredError:
            raise
        except LongbridgeUnavailableError:
            # 目录单独故障时，仍允许用已知代码查基础资料。
            if direct and (results := self._lookup(ctx, direct, limit)):
                return results
            raise
        return self._lookup(ctx, symbols or direct, limit)

    def _lookup(
        self, ctx: LongbridgeQuoteClient, symbols: list[str], limit: int
    ) -> list[WatchlistSearchResult]:
        symbols = normalize_symbols(symbols)
        if not symbols:
            return []
        try:
            infos = {canonical_symbol(info.symbol): info for info in ctx.static_info(symbols)}
        except Exception as exc:  # SDK wraps auth/network/API errors.
            raise LongbridgeUnavailableError(str(exc)) from exc

        # 批量基础资料的返回顺序可能不同，按搜索排名展示，只为最终命中补行情。
        matched = [symbol for symbol in symbols if symbol in infos][:limit]
        if not matched:
            return []

        quote_by_symbol: dict[str, Any] = {}
        try:
            quote_by_symbol = {canonical_symbol(item.symbol): item for item in ctx.quote(matched)}
        except Exception:
            quote_by_symbol = {}

        results: list[WatchlistSearchResult] = []
        for symbol in matched:
            info = infos[symbol]
            quote = quote_by_symbol.get(symbol)
            last_done = getattr(quote, "last_done", None) if quote else None
            prev_close = getattr(quote, "prev_close", None) if quote else None
            change_value = _change_value(last_done, prev_close)

            results.append(
                WatchlistSearchResult(
                    category=symbol_market(symbol) or "A",
                    symbol=symbol,
                    name=_name_from_static(info),
                    name_cn=str(getattr(info, "name_cn", "") or ""),
                    name_en=str(getattr(info, "name_en", "") or ""),
                    name_hk=str(getattr(info, "name_hk", "") or ""),
                    exchange=str(getattr(info, "exchange", "") or ""),
                    currency=str(getattr(info, "currency", "") or ""),
                    last_done=_decimal_to_str(last_done),
                    change_value=change_value,
                    change_rate=_change_rate(last_done, prev_close),
                )
            )

        return results

    def _quote_context(self, settings: Any = None) -> LongbridgeQuoteClient:
        from app.core.market.longbridge_context import get_cached_context

        return get_cached_context("QuoteContext", settings=settings)

    def _candidate_symbols(self, query: str, category: WatchlistCategory | None) -> list[str]:
        normalized = query.upper()
        if not re.fullmatch(r"[A-Z0-9._-]+", normalized):
            return []
        if "." in normalized:
            return [normalized]
        if category is None and normalized.isdecimal():
            return [canonical_portfolio_symbol(normalized, market) for market in ("H", "A")]
        if category == "H" and not normalized.isdecimal():
            return [f"{normalized}.HK"]
        return [canonical_portfolio_symbol(normalized, category or "US")]


class WatchlistService:
    """SQLite-backed watchlist service."""

    def __init__(self, workspace_dir: str, repository: WatchlistRepository | None = None):
        root = Path(workspace_dir).expanduser()
        self.db_path = root / "watchlist" / "watchlist.db"
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.repository = repository or WatchlistRepository(self.db_path)
        self.longbridge = LongbridgeSearchClient()

    def list_items(
        self, category: WatchlistCategory | None = None, user_id: str | None = None
    ) -> list[WatchlistItem]:
        return [
            WatchlistItem.model_validate(row)
            for row in self.repository.list_items(category=category, user_id=user_id)
        ]

    def list_groups(self, user_id: str) -> list[WatchlistGroup]:
        return [WatchlistGroup.model_validate(row) for row in self.repository.list_groups(user_id)]

    def save_group(self, name: str, user_id: str, group_id: int | None = None) -> None:
        # Service 入口也验证名称，保证 API 外的调用遵守同样约束。
        name = WatchlistGroupWrite(name=name).name
        self.repository.save_group(name, user_id, group_id)

    def delete_group(self, group_id: int, user_id: str) -> None:
        self.repository.delete_group(group_id, user_id)

    def set_group_members(self, group_id: int, item_ids: list[int], user_id: str) -> None:
        self.repository.set_group_members(group_id, item_ids, user_id)

    def reorder_items(self, ordered_ids: list[int], user_id: str | None = None) -> None:
        """Update sort_order for each item according to the provided ID sequence."""
        self.repository.reorder_items(ordered_ids, user_id=user_id)

    def add_item(self, item: WatchlistItemCreate, user_id: str | None = None) -> WatchlistItem:
        now = _now()
        payload = item.model_dump()
        payload["user_id"] = user_id or ""
        payload["symbol"] = canonical_portfolio_symbol(item.symbol, item.category)
        payload["updated_at"] = now
        payload["created_at"] = now
        return WatchlistItem.model_validate(self.repository.add_item(payload))

    def seed_sample_items(self, user_id: str) -> list[WatchlistItem]:
        """仅为空自选创建可删除的示例，避免污染用户已有研究列表。"""
        if self.list_items(user_id=user_id):
            return []
        samples = [
            WatchlistItemCreate(
                category="US",
                symbol="AAPL.US",
                name="Apple",
                currency="USD",
                note="[Sample] Company deep dive",
            ),
            WatchlistItemCreate(
                category="H",
                symbol="700.HK",
                name="Tencent",
                currency="HKD",
                note="[Sample] Earnings review",
            ),
        ]
        return [self.add_item(item, user_id=user_id) for item in samples]

    def delete_item(self, item_id: int, user_id: str | None = None) -> None:
        if not self.repository.delete_item(item_id, user_id=user_id):
            raise KeyError(item_id)

    def search(
        self, query: str, category: WatchlistCategory | None, limit: int, settings: Any = None
    ) -> list[WatchlistSearchResult]:
        return self.longbridge.search(
            query=query, category=category, limit=limit, settings=settings
        )
