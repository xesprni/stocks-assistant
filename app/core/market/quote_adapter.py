"""将长桥同一条行情的常规及延长时段成交转换为统一报价。"""

from typing import Any

from app.core.market.utils import (
    canonical_symbol,
    change_rate,
    change_value,
    enum_name,
    stringify,
    timestamp,
)
from app.schemas.market_data import RealtimeQuote, SessionQuote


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
