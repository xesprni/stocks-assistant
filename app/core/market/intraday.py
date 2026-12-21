"""用交易所时间和长桥的盘中数据标记美股分时。"""

from datetime import date, datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from app.constants.market import (
    HISTORICAL_INTRADAY_PERIOD_GAP_SECONDS,
    US_HALF_DAY_CLOSE,
    US_HALF_DAY_POST_CLOSE,
    US_MARKET_TIMEZONE,
    US_OVERNIGHT_CLOSE,
    US_OVERNIGHT_OPEN,
    US_PRE_MARKET_OPEN,
    US_REGULAR_CLOSE,
    US_REGULAR_OPEN,
    QuoteSession,
)
from app.schemas.market import (
    IntradayItem,
    IntradayPeriod,
    IntradaySession,
    QuoteItem,
    SessionQuote,
)
from app.schemas.market_data import Candle, Intraday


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


def extended_quote_period(now: datetime, half_day: bool) -> IntradayPeriod | None:
    zone = ZoneInfo(US_MARKET_TIMEZONE)
    local = now.astimezone(zone)
    day = us_trading_date(int(local.timestamp()))
    if day.weekday() >= 5:
        return None
    clock = local.time()
    close = US_HALF_DAY_CLOSE if half_day else US_REGULAR_CLOSE
    post_close = US_HALF_DAY_POST_CLOSE if half_day else US_OVERNIGHT_OPEN
    if clock >= US_OVERNIGHT_OPEN or clock < US_OVERNIGHT_CLOSE:
        return session_period(
            day, zone, QuoteSession.OVERNIGHT, US_OVERNIGHT_OPEN, US_OVERNIGHT_CLOSE
        )
    if US_PRE_MARKET_OPEN <= clock < US_REGULAR_OPEN:
        return session_period(day, zone, QuoteSession.PRE, US_PRE_MARKET_OPEN, US_REGULAR_OPEN)
    if close <= clock < post_close:
        return session_period(day, zone, QuoteSession.POST, close, post_close)
    return None


def session_snapshot(quote: QuoteItem, kind: QuoteSession) -> SessionQuote | None:
    match kind:
        case QuoteSession.PRE:
            return quote.pre_market_quote
        case QuoteSession.POST:
            return quote.post_market_quote
        case QuoteSession.OVERNIGHT:
            return quote.overnight_quote
        case _:
            return None


def candle_minutes(
    candles: list[Candle], *, regular_only: bool, time_zone: str = US_MARKET_TIMEZONE
) -> list[IntradayItem]:
    zone = ZoneInfo(time_zone)
    minutes: list[IntradayItem] = []
    previous: tuple[date, QuoteSession] | None = None
    volume = turnover = Decimal(0)
    by_time = {
        bar.timestamp: bar
        for bar in candles
        if not regular_only or (bar.trade_session or "").lower() in ("", QuoteSession.REGULAR)
    }
    for stamp in sorted(by_time):
        candle = by_time[stamp]
        kind = (candle.trade_session or "").lower()
        if not regular_only and kind not in QuoteSession:
            continue
        session = QuoteSession.REGULAR if regular_only else QuoteSession(kind)
        if candle.timestamp <= 0 or Decimal(candle.close) <= 0:
            continue
        day = (
            us_trading_date(stamp)
            if session == QuoteSession.OVERNIGHT
            else datetime.fromtimestamp(stamp, zone).date()
        )
        key = (day, session)
        if key != previous:
            volume = turnover = Decimal(0)
            previous = key
        # 历史分钟 K 线没有均价。部分 A 股历史响应还会省略成交额，使用收盘价乘成交量
        # 作为该分钟的成交额兜底，避免均价线从零开始或退化成一条异常直线。
        shares, amount = Decimal(candle.volume), Decimal(candle.turnover)
        if shares > 0:
            if amount <= 0:
                amount = Decimal(candle.close) * shares
            turnover += amount
            volume += shares
        minutes.append(
            IntradayItem(
                timestamp=candle.timestamp,
                price=candle.close,
                volume=candle.volume,
                turnover=candle.turnover,
                trade_session=session,
                avg_price=str(turnover / volume) if volume else "0",
            )
        )
    return minutes


def observed_intraday_periods(bars: list[IntradayItem]) -> list[IntradayPeriod]:
    """按实际分钟缺口划分历史常规时段，保留 A 股午休等空档。"""
    periods: list[IntradayPeriod] = []
    for bar in bars:
        if (
            not periods
            or bar.timestamp - periods[-1].closes_at > HISTORICAL_INTRADAY_PERIOD_GAP_SECONDS
        ):
            periods.append(IntradayPeriod(opens_at=bar.timestamp, closes_at=bar.timestamp))
        else:
            periods[-1] = periods[-1].model_copy(update={"closes_at": bar.timestamp})
    return periods


def regular_open_window(
    chart: Intraday, history: list[IntradayItem], since: int | None
) -> Intraday:
    # 同一分钟以原始分时覆盖历史 K 线，保留长桥实时均价和最新成交量。
    by_time = {bar.timestamp: bar for bar in [*history, *chart.bars]}
    ordered = [by_time[stamp] for stamp in sorted(by_time)]
    last_regular = next(
        (bar for bar in reversed(ordered) if bar.trade_session == QuoteSession.REGULAR), None
    )
    zone = ZoneInfo(US_MARKET_TIMEZONE)
    periods: list[IntradayPeriod] = []
    bars: list[IntradayItem] = []
    anchor = None
    if last_regular:
        anchor = us_trading_date(last_regular.timestamp)
        opens_at = int(datetime.combine(anchor, US_REGULAR_OPEN, zone).timestamp())
        latest_day = us_trading_date(ordered[-1].timestamp)
        # 盘后属于盘中当天，随后的夜盘在长桥已归入下一交易日。
        bars = [
            bar
            for bar in ordered
            if (bar.trade_session == QuoteSession.REGULAR and bar.timestamp >= opens_at)
            or (
                bar.trade_session == QuoteSession.POST
                and bar.timestamp > last_regular.timestamp
                and datetime.fromtimestamp(bar.timestamp, zone).date() == anchor
            )
            or (
                bar.trade_session == QuoteSession.OVERNIGHT
                and bar.timestamp > last_regular.timestamp
                and us_trading_date(bar.timestamp) == latest_day
            )
        ]
        published = chart.session.periods if chart.session else []
        regular = next(
            (
                p
                for p in published
                if p.trade_session == QuoteSession.REGULAR and p.opens_at == opens_at
            ),
            None,
        )
        periods.append(
            regular or IntradayPeriod(opens_at=opens_at, closes_at=last_regular.timestamp)
        )
        for kind in (QuoteSession.POST, QuoteSession.OVERNIGHT):
            group = [bar for bar in bars if bar.trade_session == kind]
            if group:
                periods.append(
                    IntradayPeriod(
                        trade_session=kind,
                        opens_at=group[0].timestamp,
                        closes_at=group[-1].timestamp,
                    )
                )
    return Intraday(
        symbol=chart.symbol,
        source=chart.source,
        trade_sessions=chart.trade_sessions,
        quote=chart.quote,
        bars=[bar for bar in bars if since is None or bar.timestamp >= since],
        trading_date=anchor,
        prev_close=chart.quote.prev_close if chart.quote else None,
        session=IntradaySession(time_zone=zone.key, periods=periods),
    )
