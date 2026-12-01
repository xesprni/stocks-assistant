"""用交易所时间和长桥的盘中数据标记美股分时。"""

from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from app.constants.market import (
    US_MARKET_TIMEZONE,
    US_OVERNIGHT_OPEN,
    US_PRE_MARKET_OPEN,
    US_REGULAR_CLOSE,
    US_REGULAR_OPEN,
    QuoteSession,
)
from app.schemas.market import IntradayPeriod


def us_trading_date(timestamp: int) -> date:
    local = datetime.fromtimestamp(timestamp, ZoneInfo(US_MARKET_TIMEZONE))
    # 美东晚间夜盘属于下一交易日；午夜和夏令时变化不应截断同一段行情。
    return local.date() + timedelta(days=1) if local.time() >= US_OVERNIGHT_OPEN else local.date()


def session_period(
    day: date, zone: ZoneInfo, kind: QuoteSession, begin: time, end: time
) -> IntradayPeriod:
    # SDK 可将夜盘表示为跨日区间，也可在午夜拆开两个区间。
    start_day = day
    if kind == QuoteSession.OVERNIGHT and begin >= US_OVERNIGHT_OPEN:
        start_day -= timedelta(days=1)
    end_day = start_day + timedelta(days=1) if end < begin else start_day
    return IntradayPeriod(
        opens_at=int(datetime.combine(start_day, begin, zone).timestamp()),
        closes_at=int(datetime.combine(end_day, end, zone).timestamp()),
        trade_session=kind,
    )


def us_quote_session(timestamp: int, periods: list[IntradayPeriod]) -> QuoteSession | None:
    for period in periods:
        if period.opens_at <= timestamp < period.closes_at:
            return period.trade_session
    clock = datetime.fromtimestamp(timestamp, ZoneInfo(US_MARKET_TIMEZONE)).time()
    if clock >= US_OVERNIGHT_OPEN or clock < US_PRE_MARKET_OPEN:
        return QuoteSession.OVERNIGHT
    if clock < US_REGULAR_OPEN:
        return QuoteSession.PRE
    if clock >= US_REGULAR_CLOSE or any(
        p.trade_session == QuoteSession.REGULAR and timestamp >= p.closes_at for p in periods
    ):
        return QuoteSession.POST
    return None
