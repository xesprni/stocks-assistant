"""将长桥同一条行情的常规及延长时段成交转换为统一报价。"""

from itertools import batched
from typing import TYPE_CHECKING, Any

from app.constants.longbridge import MAX_STATIC_INFO_SYMBOLS
from app.core.market.errors import LongbridgeUnavailableError
from app.core.market.utils import (
    canonical_symbol,
    change_rate,
    change_value,
    enum_name,
    stringify,
    timestamp,
)
from app.schemas.market_data import RealtimeQuote, SecurityStaticInfo, SessionQuote

if TYPE_CHECKING:
    from app.core.market.quote_client import LongbridgeQuoteClient


def serialize_quote(item: Any) -> RealtimeQuote:
    last_done = getattr(item, "last_done", None)
    prev_close = getattr(item, "prev_close", None)
    return RealtimeQuote(
        symbol=canonical_symbol(getattr(item, "symbol", "")),
        timestamp=timestamp(getattr(item, "timestamp", None)),
        last_done=stringify(last_done),
        prev_close=stringify(prev_close),
        open=stringify(getattr(item, "open", None)),
        high=stringify(getattr(item, "high", None)),
        low=stringify(getattr(item, "low", None)),
        volume=stringify(getattr(item, "volume", None)),
        turnover=stringify(getattr(item, "turnover", None)),
        trade_status=enum_name(getattr(item, "trade_status", None)),
        change_value=change_value(last_done, prev_close),
        change_rate=change_rate(last_done, prev_close),
        pre_market_quote=_serialize_prepost_quote(getattr(item, "pre_market_quote", None)),
        post_market_quote=_serialize_prepost_quote(getattr(item, "post_market_quote", None)),
        overnight_quote=_serialize_prepost_quote(getattr(item, "overnight_quote", None)),
    )


def _serialize_prepost_quote(item: Any) -> SessionQuote | None:
    if item is None:
        return None
    last_done = getattr(item, "last_done", None)
    prev_close = getattr(item, "prev_close", None)
    return SessionQuote(
        timestamp=timestamp(getattr(item, "timestamp", None)),
        last_done=stringify(last_done),
        prev_close=stringify(prev_close),
        high=stringify(getattr(item, "high", None)),
        low=stringify(getattr(item, "low", None)),
        volume=stringify(getattr(item, "volume", None)),
        turnover=stringify(getattr(item, "turnover", None)),
        change_value=change_value(last_done, prev_close),
        change_rate=change_rate(last_done, prev_close),
    )


def fetch_static_info(ctx: "LongbridgeQuoteClient", symbols: list[str]) -> list[SecurityStaticInfo]:
    results: list[SecurityStaticInfo] = []
    try:
        for batch in batched(symbols, MAX_STATIC_INFO_SYMBOLS):
            results.extend(_serialize_static_info(item) for item in ctx.static_info(list(batch)))
    except Exception as exc:
        raise LongbridgeUnavailableError(str(exc)) from exc
    return results


def _serialize_static_info(item: Any) -> SecurityStaticInfo:
    def value(attr: str) -> str:
        raw = getattr(item, attr, None)
        if raw in (None, ""):
            return ""
        return enum_name(raw) or stringify(raw) or str(raw)

    symbol = canonical_symbol(getattr(item, "symbol", ""))
    name_cn = str(getattr(item, "name_cn", "") or "").strip()
    name_hk = str(getattr(item, "name_hk", "") or "").strip()
    name_en = str(getattr(item, "name_en", "") or "").strip()
    return SecurityStaticInfo(
        symbol=symbol,
        name=name_cn or name_hk or name_en or symbol,
        name_cn=name_cn,
        name_en=name_en,
        name_hk=name_hk,
        exchange=value("exchange"),
        currency=value("currency"),
        lot_size=value("lot_size"),
        board=value("board"),
        security_type=value("security_type"),
        total_shares=stringify(getattr(item, "total_shares", None)),
        circulating_shares=stringify(getattr(item, "circulating_shares", None)),
        eps=stringify(getattr(item, "eps", None)),
        eps_ttm=stringify(getattr(item, "eps_ttm", None)),
        bps=stringify(getattr(item, "bps", None)),
        # SDK 静态资料的 dividend_yield 实际是每股派息，股息率取 DividendRatioTtm。
        dividend_per_share=stringify(getattr(item, "dividend_yield", None)),
    )
