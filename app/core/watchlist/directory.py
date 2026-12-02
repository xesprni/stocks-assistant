"""在长桥各市场的证券目录中匹配股票简称和多语言公司名。"""

from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache
from threading import Lock
from time import monotonic
from typing import TYPE_CHECKING
from unicodedata import normalize

from app.constants.watchlist import SECURITY_DIRECTORY_CACHE_SIZE, SECURITY_DIRECTORY_TTL_SECONDS
from app.core.market.errors import LongbridgeUnavailableError, raise_if_token_expired
from app.core.market.utils import canonical_symbol
from app.core.portfolio.symbols import symbol_market
from app.schemas.watchlist import WatchlistCategory

if TYPE_CHECKING:
    from longbridge.openapi import Market

    from app.core.market.quote_client import LongbridgeQuoteClient


def search_text(value: str) -> str:
    return " ".join(normalize("NFKC", value).casefold().split())


@dataclass(frozen=True, slots=True)
class _ListedSecurity:
    symbol: str
    ticker: str
    names: tuple[str, ...]

    def rank(self, query: str) -> tuple[int, int] | None:
        if self.ticker == query:
            return (0, 0)
        # 同为前缀时，短名称优先，避免衍生品的长名称排在正股前面。
        return min(
            (
                (1 if name.startswith(query) else 2, len(name))
                for name in self.names
                if query in name
            ),
            default=None,
        )


@dataclass
class _MarketDirectory:
    category: WatchlistCategory
    entries: tuple[_ListedSecurity, ...] = ()
    expires_at: float = 0
    lock: Lock = field(default_factory=Lock)

    def read(self, ctx: LongbridgeQuoteClient, market: type[Market]) -> tuple[_ListedSecurity, ...]:
        # 整个市场有上万条记录。相同凭据、市场的并发首次搜索共用一次加载。
        with self.lock:
            if monotonic() >= self.expires_at:
                entries = []
                for row in ctx.security_list(market):
                    symbol = canonical_symbol(row.symbol)
                    if symbol_market(symbol) != self.category:
                        continue
                    names = (row.name_cn, row.name_hk, row.name_en)
                    entries.append(
                        _ListedSecurity(
                            symbol,
                            symbol.rsplit(".", 1)[0].casefold(),
                            tuple(dict.fromkeys(search_text(name) for name in names if name)),
                        )
                    )
                self.entries = tuple(entries)
                self.expires_at = monotonic() + SECURITY_DIRECTORY_TTL_SECONDS
            return self.entries


@lru_cache(maxsize=SECURITY_DIRECTORY_CACHE_SIZE)
def _directory(credentials: str, category: WatchlistCategory) -> _MarketDirectory:
    return _MarketDirectory(category)


def clear_security_directories() -> None:
    _directory.cache_clear()


def matching_symbols(
    ctx: LongbridgeQuoteClient,
    credentials: str,
    query: str,
    category: WatchlistCategory | None,
    limit: int,
) -> list[str]:
    from longbridge.openapi import Market

    markets: dict[WatchlistCategory, type[Market]] = {
        "US": Market.US,
        "H": Market.HK,
        "A": Market.CN,
    }
    ranks: dict[str, tuple[int, int]] = {}
    failure: Exception | None = None
    for key in (category,) if category else markets:
        try:
            entries = _directory(credentials, key).read(ctx, markets[key])
        except Exception as exc:
            raise_if_token_expired(exc)
            failure = exc
            continue
        for entry in entries:
            rank = entry.rank(query)
            if rank is not None and (entry.symbol not in ranks or rank < ranks[entry.symbol]):
                ranks[entry.symbol] = rank

    # 某个市场暂不可用时仍可返回其他市场的命中，但不能把请求失败报成零匹配。
    if not ranks and failure is not None:
        raise LongbridgeUnavailableError(str(failure)) from failure
    return sorted(ranks, key=lambda symbol: (ranks[symbol], symbol))[:limit]
