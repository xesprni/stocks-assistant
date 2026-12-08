"""为只保存代码的持仓补充证券简称，不修改用户录入的数据。"""

from collections import OrderedDict
from collections.abc import Callable, Sequence
from contextlib import suppress
from threading import Lock
from time import monotonic

from app.constants.portfolio import (
    SECURITY_NAME_CACHE_SIZE,
    SECURITY_NAME_RETRY_SECONDS,
    SECURITY_NAME_TTL_SECONDS,
)
from app.core.market.errors import LongbridgeUnavailableError
from app.schemas.market_data import SecurityStaticInfo
from app.schemas.portfolio import PortfolioItem, PortfolioTransaction


def _has_name(name: str, symbol: str, *, official: bool = False) -> bool:
    text = name.strip().upper()
    ticker = symbol.rsplit(".", 1)[0].upper()
    if text in {"", "-", "—", symbol.upper()}:
        return False
    # 本地裸代码可能是占位符，但长桥返回的英文正式简称也可能恰好等于 ticker（如 HSBC）。
    return text != ticker or (official and not ticker.isdecimal())


class PortfolioNames:
    def __init__(self) -> None:
        self._entries: OrderedDict[tuple[str, str], tuple[float, SecurityStaticInfo | None]] = (
            OrderedDict()
        )
        self._lock = Lock()

    def fill(
        self,
        rows: Sequence[PortfolioItem | PortfolioTransaction],
        scope: str,
        language: str,
        fetch: Callable[[list[str]], list[SecurityStaticInfo]],
    ) -> None:
        pending = [row for row in rows if not _has_name(row.name, row.symbol)]
        if not pending:
            return
        infos: dict[str, SecurityStaticInfo | None] = {}
        missing = []
        now = monotonic()
        with self._lock:
            for symbol in dict.fromkeys(row.symbol for row in pending):
                entry = self._entries.get((scope, symbol))
                if entry and now < entry[0]:
                    infos[symbol] = entry[1]
                else:
                    missing.append(symbol)
        if missing:
            # 资料可独立于报价失败，保留估值并短暂缓存未命中，避免轮询反复请求。
            with suppress(LongbridgeUnavailableError):
                infos.update(
                    (info.symbol, info)
                    for info in fetch(missing)
                    if any(
                        _has_name(name, info.symbol, official=True)
                        for name in (info.name_cn, info.name_hk, info.name_en)
                    )
                )
            with self._lock:
                for symbol in missing:
                    info = infos.get(symbol)
                    ttl = SECURITY_NAME_TTL_SECONDS if info else SECURITY_NAME_RETRY_SECONDS
                    self._entries[scope, symbol] = (monotonic() + ttl, info)
                    self._entries.move_to_end((scope, symbol))
                while len(self._entries) > SECURITY_NAME_CACHE_SIZE:
                    self._entries.popitem(last=False)
        for row in pending:
            info = infos.get(row.symbol)
            if not info:
                row.name = ""
                continue
            # A 股始终优先中文简称；其他市场跟随界面语言并保留多语言回退。
            names = (info.name_cn, info.name_hk, info.name_en)
            if row.market != "A" and language == "en":
                names = (info.name_en, info.name_cn, info.name_hk)
            row.name = next(
                (name for name in names if _has_name(name, row.symbol, official=True)), ""
            )
