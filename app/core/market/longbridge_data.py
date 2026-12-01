"""Longbridge quote data access for MarketService."""

from __future__ import annotations

import logging
from datetime import date, datetime, time
from random import uniform
from time import sleep
from typing import Any
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from app.constants.longbridge import API_RATE_LIMIT_CODE
from app.constants.market import (
    DEFAULT_CANDLESTICK_COUNT,
    DEFAULT_TECHNICAL_BAR_COUNT,
    DEFAULT_TECHNICAL_SERIES_LIMIT,
    DEFAULT_TRADE_COUNT,
    INTRADAY_MARKETS,
    MARKET_TEMPERATURE_PATH,
    MAX_CANDLESTICK_COUNT,
    MAX_TRADE_COUNT,
    PREVIOUS_CLOSE_BAR_COUNT,
    TEMPERATURE_MARKETS,
    TEMPERATURE_RETRY_DELAYS_SECONDS,
    TEMPERATURE_RETRY_JITTER_SECONDS,
    US_HALF_DAY_CLOSE,
    US_MARKET_TIMEZONE,
    US_OVERNIGHT_OPEN,
    US_REGULAR_CLOSE,
    US_REGULAR_MINUTE_COUNT,
    QuoteSession,
)
from app.core.market.errors import (
    LongbridgeUnavailableError,
    longbridge_error_code,
    raise_if_token_expired,
)
from app.core.market.intraday import (
    candle_minutes,
    extended_quote_period,
    regular_open_window,
    session_period,
    session_snapshot,
    us_quote_session,
    us_trading_date,
)
from app.core.market.longbridge_context import content_language, create_http_client
from app.core.market.technical_indicators import calculate_technical_indicators
from app.core.market.utils import (
    canonical_symbol,
    change_rate,
    change_value,
    date_iso,
    enum_name,
    market_time_zone,
    normalize_symbols,
    stringify,
    timestamp,
)
from app.schemas.market import (
    CapitalFlowItem,
    CapitalFlowResponse,
    IntradayItem,
    IntradaySession,
    LongbridgeTemperatureReading,
    MarketTemperatureResponse,
    QuoteItem,
)
from app.schemas.market_data import (
    Candle,
    Candlesticks,
    Depth,
    DepthLevel,
    HistoryCandlesticks,
    Intraday,
    MarketStatus,
    MarketTime,
    QuoteIndicators,
    RealtimeQuote,
    RealtimeQuotes,
    SessionQuote,
    TechnicalIndicators,
    Trade,
    Trades,
    TradingDays,
)

logger = logging.getLogger("stocks-assistant.market")


class LongbridgeMarketDataMixin:
    """Longbridge SDK quote/market-data methods shared by APIs and builtin tools."""

    _us_schedule: tuple[str | None, date, IntradaySession] | None = None
    _us_quote_calendar: tuple[str | None, date, TradingDays] | None = None

    def _quote_context(self, settings: Any = None):
        from app.core.market.longbridge_context import get_cached_context

        return get_cached_context("QuoteContext", settings=settings)

    def _market_context(self, settings: Any = None):
        from app.core.market.longbridge_context import get_cached_context

        return get_cached_context("MarketContext", settings=settings)

    def get_realtime_quotes(self, symbols: list[str], settings: Any = None) -> RealtimeQuotes:
        """拉取证券实时报价。"""
        normalized_symbols = normalize_symbols(symbols)
        if not normalized_symbols:
            return RealtimeQuotes(source="Longbridge QuoteContext.quote", quotes=[], total=0)

        ctx = self._quote_context(settings=settings)
        try:
            raw_quotes = list(ctx.quote(normalized_symbols))
        except Exception as exc:
            raise LongbridgeUnavailableError(str(exc)) from exc
        quotes = [self._serialize_quote(item) for item in raw_quotes]
        return RealtimeQuotes(
            source="Longbridge QuoteContext.quote",
            symbols=normalized_symbols,
            quotes=quotes,
            total=len(quotes),
        )

    def get_candlesticks(
        self,
        symbol: str,
        period: str,
        count: int = DEFAULT_CANDLESTICK_COUNT,
        adjust_type: str = "forward",
        trade_sessions: str | None = None,
        settings: Any = None,
    ) -> Candlesticks:
        """拉取近期 K 线数据。period 支持日/周/月及 Longbridge 分钟周期。"""
        lb_period, period_name = self._longbridge_period(period)
        lb_adjust_type, adjust_name = self._longbridge_adjust_type(adjust_type)
        lb_trade_sessions, trade_sessions_name = self._longbridge_trade_sessions(trade_sessions)
        symbol = canonical_symbol(symbol)
        ctx = self._quote_context(settings=settings)
        try:
            if lb_trade_sessions is None:
                raw = ctx.candlesticks(
                    symbol,
                    lb_period,
                    min(max(int(count), 1), MAX_CANDLESTICK_COUNT),
                    lb_adjust_type,
                )
            else:
                raw = ctx.candlesticks(
                    symbol,
                    lb_period,
                    min(max(int(count), 1), MAX_CANDLESTICK_COUNT),
                    lb_adjust_type,
                    lb_trade_sessions,
                )
        except Exception as exc:
            raise LongbridgeUnavailableError(str(exc)) from exc

        bars = [self._serialize_candlestick(item) for item in raw]
        return Candlesticks(
            source="Longbridge QuoteContext.candlesticks",
            symbol=symbol,
            period=period_name,
            time_zone=market_time_zone(symbol),
            adjust_type=adjust_name,
            trade_sessions=trade_sessions_name,
            bars=bars,
        )

    def get_history_candlesticks(
        self,
        symbol: str,
        period: str = "1D",
        start: str | None = None,
        end: str | None = None,
        adjust_type: str = "forward",
        trade_sessions: str | None = None,
        settings: Any = None,
    ) -> HistoryCandlesticks:
        """按日期区间拉取历史 K 线。start/end 使用 YYYY-MM-DD。"""
        lb_period, period_name = self._longbridge_period(period)
        lb_adjust_type, adjust_name = self._longbridge_adjust_type(adjust_type)
        lb_trade_sessions, trade_sessions_name = self._longbridge_trade_sessions(trade_sessions)
        symbol = canonical_symbol(symbol)
        start_date = self._parse_date(start)
        end_date = self._parse_date(end)
        ctx = self._quote_context(settings=settings)
        try:
            if lb_trade_sessions is None:
                raw = ctx.history_candlesticks_by_date(
                    symbol, lb_period, lb_adjust_type, start_date, end_date
                )
            else:
                raw = ctx.history_candlesticks_by_date(
                    symbol,
                    lb_period,
                    lb_adjust_type,
                    start_date,
                    end_date,
                    lb_trade_sessions,
                )
        except Exception as exc:
            raise LongbridgeUnavailableError(str(exc)) from exc

        bars = [self._serialize_candlestick(item) for item in raw]
        return HistoryCandlesticks(
            source="Longbridge QuoteContext.history_candlesticks_by_date",
            symbol=symbol,
            period=period_name,
            time_zone=market_time_zone(symbol),
            start=start_date.isoformat() if start_date else None,
            end=end_date.isoformat() if end_date else None,
            adjust_type=adjust_name,
            trade_sessions=trade_sessions_name,
            bars=bars,
        )

    def get_historical_intraday(
        self, symbol: str, trading_date: date, settings: Any = None
    ) -> Intraday:
        """按交易所当地日期回看常规时段的一分钟行情。"""
        day = trading_date.isoformat()
        history = self.get_history_candlesticks(
            symbol, "1MIN", day, day, "none", "intraday", settings
        )
        zone = ZoneInfo(market_time_zone(history.symbol))
        candles = [
            bar
            for bar in history.bars
            if bar.timestamp > 0
            and datetime.fromtimestamp(bar.timestamp, zone).date() == trading_date
        ]
        bars = candle_minutes(candles, regular_only=True, time_zone=zone.key)
        prev_close = (
            self._historical_previous_close(history.symbol, trading_date, zone, settings)
            if bars
            else None
        )
        return Intraday(
            source=history.source,
            symbol=history.symbol,
            trade_sessions=history.trade_sessions,
            trading_date=trading_date,
            prev_close=prev_close,
            # 历史时段按实际分钟铺图，避免将今天的作息套到半日市或午休。
            session=IntradaySession(time_zone=zone.key, periods=[]),
            bars=bars,
        )

    def _historical_previous_close(
        self, symbol: str, day: date, zone: ZoneInfo, settings: Any
    ) -> str | None:
        try:
            from longbridge.openapi import AdjustType, Period

            # 长桥偏移查询使用市场当地日期。取邻近日 K，可跨周末、假期和停牌找昨收。
            ctx = self._quote_context(settings=settings)
            raw = ctx.history_candlesticks_by_offset(
                symbol,
                Period.Day,
                AdjustType.NoAdjust,
                False,
                PREVIOUS_CLOSE_BAR_COUNT,
                datetime.combine(day, time.min),
            )
            candles = (self._serialize_candlestick(item) for item in raw)
            previous = max(
                (
                    bar
                    for bar in candles
                    if bar.timestamp > 0
                    and datetime.fromtimestamp(bar.timestamp, zone).date() < day
                ),
                key=lambda bar: bar.timestamp,
                default=None,
            )
            return previous.close if previous else None
        except Exception as exc:
            raise_if_token_expired(exc)
            logger.debug(
                "Historical previous close unavailable for %s on %s", symbol, day, exc_info=True
            )
            return None

    def get_intraday(
        self,
        symbol: str,
        since: int | None = None,
        trade_sessions: str | None = None,
        settings: Any = None,
        *,
        include_session: bool = False,
    ) -> Intraday:
        """拉取今日分时数据。"""
        symbol = canonical_symbol(symbol)
        lb_trade_sessions, trade_sessions_name = self._longbridge_trade_sessions(trade_sessions)
        ctx = self._quote_context(settings=settings)
        extended = symbol.endswith(".US") and trade_sessions_name == "All"
        regular_fallback = False
        try:
            try:
                raw = (
                    ctx.intraday(symbol)
                    if lb_trade_sessions is None
                    else ctx.intraday(symbol, lb_trade_sessions)
                )
            except Exception as exc:
                if not (extended and include_session):
                    raise
                raise_if_token_expired(exc)
                raw = []
            # 部分标的只提供常规分时。行情图仍可展示盘中线，扩展时段留空。
            if extended and include_session and not raw:
                raw = ctx.intraday(symbol)
                regular_fallback = True
        except Exception as exc:
            raise LongbridgeUnavailableError(str(exc)) from exc

        bars = [self._serialize_intraday_line(item) for item in raw]
        last_timestamp = max((bar.timestamp for bar in bars), default=0)
        trading_date = us_trading_date(last_timestamp) if extended and last_timestamp else None
        if trading_date:
            bars = [bar for bar in bars if us_trading_date(bar.timestamp) == trading_date]
        # 一个快照同时提供常规昨收和各时段报价；附加请求失败不阻断图表。
        quote = self._fetch_intraday_quote(ctx, symbol)
        if include_session and quote:
            self._mark_active_quotes([quote], settings)
        prev_close = quote.prev_close if quote else None
        if (
            trading_date
            and quote
            and quote.timestamp
            and us_trading_date(quote.timestamp) < trading_date
        ):
            prev_close = quote.last_done
        if since is not None:
            bars = [bar for bar in bars if int(bar.timestamp) >= since]
        session = None
        if include_session and bars:
            session = self._intraday_session(
                ctx, symbol, last_timestamp, since, None if regular_fallback else trading_date
            )
        if trading_date and bars and not regular_fallback:
            # 缓存只含该行情接入点最近交易日的公共时刻，不持有报价或 SDK 连接。
            source = getattr(settings, "longbridge_quote_ws_url", None)
            cached = self._us_schedule
            schedule = session
            if session and session.periods:
                self._us_schedule = (source, trading_date, session)
            elif cached and cached[:2] == (source, trading_date):
                schedule = cached[2]
            self._label_us_intraday(ctx, symbol, bars, schedule, trading_date, quote)
        return Intraday(
            source="Longbridge QuoteContext.intraday",
            symbol=symbol,
            trade_sessions=trade_sessions_name,
            prev_close=prev_close,
            quote=quote if include_session else None,
            trading_date=trading_date,
            session=session,
            bars=bars,
        )

    def _mark_active_quotes(self, quotes: list[QuoteItem], settings: Any) -> None:
        now = datetime.now(ZoneInfo(US_MARKET_TIMEZONE))
        now_stamp = int(now.timestamp())
        day = us_trading_date(now_stamp)
        if day.weekday() >= 5:
            return
        us_quotes = [q for q in quotes if q.symbol.endswith(".US")]
        half_day = False
        if US_HALF_DAY_CLOSE <= now.time() < US_OVERNIGHT_OPEN:
            # 只有可能展示今日盘后快照时才查半日市，公共日历按接入点和日期复用。
            if not any(
                q.post_market_quote
                and q.post_market_quote.last_done
                and q.post_market_quote.timestamp
                and us_trading_date(q.post_market_quote.timestamp) == day
                for q in us_quotes
            ):
                return
            source = getattr(settings, "longbridge_quote_ws_url", None)
            cached = self._us_quote_calendar
            if not cached or cached[:2] != (source, day):
                try:
                    calendar = self.get_trading_days(
                        "US", day.isoformat(), day.isoformat(), settings
                    )
                except LongbridgeUnavailableError:
                    return
                self._us_quote_calendar = (source, day, calendar)
            else:
                calendar = cached[2]
            half_day = day.isoformat() in calendar.half_trading_days
            if not half_day and day.isoformat() not in calendar.trading_days:
                return
        period = extended_quote_period(now, half_day)
        if period:
            for quote in us_quotes:
                snapshot = session_snapshot(quote, period.trade_session)
                # 相同时段名可能来自前一交易日；只展示本次时段内真实成交的快照。
                if (
                    snapshot
                    and snapshot.last_done
                    and snapshot.timestamp
                    and period.opens_at <= snapshot.timestamp <= now_stamp
                ):
                    quote.active_session = period

    def get_intraday_from_regular_open(
        self,
        symbol: str,
        since: int | None = None,
        settings: Any = None,
    ) -> Intraday:
        symbol = canonical_symbol(symbol)
        if not symbol.endswith(".US"):
            return self.get_intraday(symbol, since=since, settings=settings, include_session=True)
        chart = self.get_intraday(
            symbol, trade_sessions="all", settings=settings, include_session=True
        )
        kinds = {bar.trade_session for bar in chart.bars}
        history: list[IntradayItem] = []
        if QuoteSession.REGULAR not in kinds:
            # 夜盘开始时 SDK 的今日分时已翻日。最近的常规一分钟 K 线可以跨周末、假日补回完整盘中。
            try:
                candles = self.get_candlesticks(
                    symbol, "1MIN", US_REGULAR_MINUTE_COUNT, "none", settings=settings
                )
                history = candle_minutes(candles.bars, regular_only=True)
            except LongbridgeUnavailableError:
                logger.debug("Regular minute candles unavailable for %s", symbol, exc_info=True)
            if not history:
                try:
                    ctx = self._quote_context(settings=settings)
                    history = [self._serialize_intraday_line(item) for item in ctx.intraday(symbol)]
                except Exception:
                    logger.debug("Regular minutes unavailable for %s", symbol, exc_info=True)
        last_regular = max(
            (
                bar.timestamp
                for bar in [*history, *chart.bars]
                if bar.trade_session == QuoteSession.REGULAR and bar.timestamp > 0
            ),
            default=None,
        )
        missing_quote_time = max(
            (
                snapshot.timestamp
                for kind in (QuoteSession.POST, QuoteSession.OVERNIGHT)
                if chart.quote
                and kind not in kinds
                and (snapshot := session_snapshot(chart.quote, kind))
                and snapshot.timestamp
            ),
            default=0,
        )
        if (
            last_regular is None
            or not chart.bars
            or missing_quote_time > last_regular
            or (chart.trading_date and chart.trading_date > us_trading_date(last_regular))
        ):
            history.extend(self._us_window_history(chart, last_regular, settings))
        return regular_open_window(chart, history, since)

    def _us_window_history(
        self, chart: Intraday, last_regular: int | None, settings: Any
    ) -> list[IntradayItem]:
        # 换日后的今日分时可能只有夜盘或盘前。用有时段标签的真实成交补回盘后和夜盘。
        symbol = chart.symbol
        recent: list[IntradayItem] = []
        try:
            candles = self.get_candlesticks(
                symbol, "1MIN", MAX_CANDLESTICK_COUNT, "none", "all", settings
            )
            recent = candle_minutes(candles.bars, regular_only=False)
        except LongbridgeUnavailableError:
            logger.debug("Extended minute candles unavailable for %s", symbol, exc_info=True)

        # 常规分钟源缺失时，报价日期只用于定位请求，图表仍以实际盘中成交为起点。
        anchor_stamp = last_regular or next(
            (
                bar.timestamp
                for bar in reversed(recent)
                if bar.trade_session == QuoteSession.REGULAR
            ),
            chart.quote.timestamp if chart.quote else None,
        )
        if anchor_stamp and (
            last_regular is None or not recent or recent[0].timestamp > last_regular
        ):
            # 活跃标的到次日盘前时，最近 1000 根可能已截断前一段盘后。按盘中所属日补齐。
            anchor_day = us_trading_date(anchor_stamp).isoformat()
            try:
                prior = self.get_history_candlesticks(
                    symbol, "1MIN", anchor_day, anchor_day, "none", "all", settings
                )
                recent = [*candle_minutes(prior.bars, regular_only=False), *recent]
            except LongbridgeUnavailableError:
                logger.debug(
                    "Historical session minutes unavailable for %s on %s",
                    symbol,
                    anchor_day,
                    exc_info=True,
                )
        if last_regular is None:
            return recent
        return [
            bar
            for bar in recent
            if bar.timestamp > last_regular
            and bar.trade_session in (QuoteSession.POST, QuoteSession.OVERNIGHT)
        ]

    def _intraday_session(
        self,
        ctx: Any,
        symbol: str,
        last_timestamp: int,
        since: int | None,
        trading_date: date | None = None,
    ) -> IntradaySession | None:
        venue = INTRADAY_MARKETS.get(symbol.rpartition(".")[2])
        if venue is None:
            return None
        market, time_zone = venue
        zone = ZoneInfo(time_zone)
        last_day = datetime.fromtimestamp(last_timestamp, zone).date()
        day = trading_date or last_day
        # SDK 只提供各市场当日时段，不能套用到假日返回的上一交易日。日内轮询沿用首包时段。
        if (
            since is not None
            and 0 <= since <= last_timestamp
            and datetime.fromtimestamp(since, zone).date() == last_day
            and (trading_date is None or us_trading_date(since) == trading_date)
        ):
            return None
        observed = IntradaySession(time_zone=time_zone, periods=[])
        if day != datetime.now(zone).date():
            return observed
        try:
            sessions = next(
                (s.trade_sessions for s in ctx.trading_session() if enum_name(s.market) == market),
                [],
            )
            periods = []
            for item in sessions:
                kind = (enum_name(item.trade_session) or "").lower()
                if kind not in QuoteSession or item.begin_time == item.end_time:
                    continue
                if not trading_date and kind != QuoteSession.REGULAR:
                    continue
                periods.append(
                    session_period(day, zone, QuoteSession(kind), item.begin_time, item.end_time)
                )
            periods.sort(key=lambda period: period.opens_at)
        except Exception:
            # 时段是图表附加信息；获取失败时仍交付已取得的真实分时数据。
            logger.debug("Intraday session unavailable for %s", symbol, exc_info=True)
            return observed
        return IntradaySession(time_zone=time_zone, periods=periods)

    def _label_us_intraday(
        self,
        ctx: Any,
        symbol: str,
        bars: list[IntradayItem],
        session: IntradaySession | None,
        trading_date: date,
        quote: QuoteItem | None,
    ) -> None:
        periods = session.periods if session else []
        unresolved = []
        for bar in bars:
            bar.trade_session = us_quote_session(bar.timestamp, periods)
            if bar.trade_session is None:
                unresolved.append(bar)
        if unresolved:
            # 5.6.1 的分钟数据不带时段。无交易日时段表时用实际盘中样本识别半日市。
            try:
                regular_minutes = (
                    minute
                    for item in ctx.intraday(symbol)
                    if (minute := timestamp(item.timestamp))
                    and us_trading_date(minute) == trading_date
                )
                last_regular = max(regular_minutes, default=None)
            except Exception:
                logger.debug("Regular session unavailable for %s", symbol, exc_info=True)
                return
            if last_regular is None:
                return
            now = datetime.now(ZoneInfo(US_MARKET_TIMEZONE))
            day_closed = now.date() > trading_date or (
                now.date() == trading_date and now.time() >= US_REGULAR_CLOSE
            )
            post_time = (
                quote.post_market_quote.timestamp if quote and quote.post_market_quote else None
            )
            post_today = (
                post_time if post_time and us_trading_date(post_time) == trading_date else None
            )
            # 无时段表且仍在交易时，两份分钟数据可能短暂错位。等盘后快照或收盘再确认。
            for bar in unresolved:
                if bar.timestamp <= last_regular:
                    bar.trade_session = QuoteSession.REGULAR
                elif day_closed or (post_today is not None and bar.timestamp <= post_today):
                    bar.trade_session = QuoteSession.POST

    def get_capital_flow(self, symbol: str, settings: Any = None) -> CapitalFlowResponse:
        """拉取标的当日资金净流入时序。"""
        symbol = canonical_symbol(symbol)
        if not symbol:
            raise ValueError("symbol is required")

        ctx = self._quote_context(settings=settings)
        try:
            raw = ctx.capital_flow(symbol)
        except Exception as exc:
            raise LongbridgeUnavailableError(str(exc)) from exc

        # Longbridge 返回的是盘中资金净流入曲线；按时间排序后前端和工具都能稳定消费。
        lines = sorted(
            (line for item in raw if (line := self._serialize_capital_flow_line(item)) is not None),
            key=lambda item: item.timestamp,
        )
        return CapitalFlowResponse(
            source="Longbridge QuoteContext.capital_flow",
            symbol=symbol,
            lines=lines,
            total=len(lines),
        )

    def get_trades(
        self, symbol: str, count: int = DEFAULT_TRADE_COUNT, settings: Any = None
    ) -> Trades:
        """拉取逐笔成交。"""
        symbol = canonical_symbol(symbol)
        ctx = self._quote_context(settings=settings)
        try:
            raw = ctx.trades(symbol, min(max(int(count), 1), MAX_TRADE_COUNT))
        except Exception as exc:
            raise LongbridgeUnavailableError(str(exc)) from exc
        trades = [self._serialize_trade(item) for item in raw]
        return Trades(
            source="Longbridge QuoteContext.trades", symbol=symbol, trades=trades, total=len(trades)
        )

    def get_depth(self, symbol: str, settings: Any = None) -> Depth:
        """拉取买卖盘口深度。"""
        symbol = canonical_symbol(symbol)
        ctx = self._quote_context(settings=settings)
        try:
            raw = ctx.depth(symbol)
        except Exception as exc:
            raise LongbridgeUnavailableError(str(exc)) from exc
        return Depth(
            source="Longbridge QuoteContext.depth",
            symbol=symbol,
            bids=[self._serialize_depth_level(item) for item in getattr(raw, "bids", [])],
            asks=[self._serialize_depth_level(item) for item in getattr(raw, "asks", [])],
        )

    def get_market_status(self, settings: Any = None) -> MarketStatus:
        """拉取所有市场当前交易状态。"""
        ctx = self._market_context(settings=settings)
        try:
            raw = ctx.market_status()
        except Exception as exc:
            raise LongbridgeUnavailableError(str(exc)) from exc
        items = [self._serialize_market_time_item(item) for item in getattr(raw, "market_time", [])]
        return MarketStatus(
            source="Longbridge MarketContext.market_status", market_time=items, total=len(items)
        )

    def get_trading_days(
        self, market: str, begin: str, end: str, settings: Any = None
    ) -> TradingDays:
        """拉取指定市场交易日历。begin/end 使用 YYYY-MM-DD。"""
        lb_market, market_name = self._longbridge_market(market)
        begin_date = self._parse_date(begin)
        end_date = self._parse_date(end)
        if begin_date is None or end_date is None:
            raise ValueError("begin and end are required and must use YYYY-MM-DD")
        ctx = self._quote_context(settings=settings)
        try:
            raw = ctx.trading_days(lb_market, begin_date, end_date)
        except Exception as exc:
            raise LongbridgeUnavailableError(str(exc)) from exc
        return TradingDays(
            source="Longbridge QuoteContext.trading_days",
            market=market_name,
            begin=begin_date.isoformat(),
            end=end_date.isoformat(),
            trading_days=[date_iso(item) for item in getattr(raw, "trading_days", [])],
            half_trading_days=[date_iso(item) for item in getattr(raw, "half_trading_days", [])],
        )

    def get_quote_indicators(
        self, symbols: list[str], indexes: list[str], settings: Any = None
    ) -> QuoteIndicators:
        """拉取 Longbridge 支持的证券计算指标。"""
        normalized_symbols = normalize_symbols(symbols)
        if not normalized_symbols:
            return QuoteIndicators(
                source="Longbridge QuoteContext.calc_indexes", indicators=[], total=0
            )
        lb_indexes, index_names = self._longbridge_calc_indexes(indexes)
        ctx = self._quote_context(settings=settings)
        try:
            raw = ctx.calc_indexes(normalized_symbols, lb_indexes)
        except Exception as exc:
            raise LongbridgeUnavailableError(str(exc)) from exc
        indicators = [self._serialize_calc_index(item) for item in raw]
        return QuoteIndicators(
            source="Longbridge QuoteContext.calc_indexes",
            symbols=normalized_symbols,
            requested_indexes=index_names,
            indicators=indicators,
            total=len(indicators),
        )

    def get_technical_indicators(
        self,
        symbol: str,
        period: str = "1D",
        count: int = DEFAULT_TECHNICAL_BAR_COUNT,
        indicators: list[str] | None = None,
        adjust_type: str = "forward",
        trade_sessions: str | None = None,
        params: dict[str, Any] | None = None,
        series_limit: int = DEFAULT_TECHNICAL_SERIES_LIMIT,
        settings: Any = None,
    ) -> TechnicalIndicators:
        """基于 Longbridge K 线本地计算经典技术指标。"""
        try:
            bounded_count = min(max(int(count), 1), MAX_CANDLESTICK_COUNT)
        except (TypeError, ValueError) as exc:
            raise ValueError("count must be an integer") from exc

        # 复用同一条 K 线数据通道，保证 API 与内置工具的复权、盘段和 symbol 规范一致。
        kline_payload = self.get_candlesticks(
            symbol,
            period,
            count=bounded_count,
            adjust_type=adjust_type,
            trade_sessions=trade_sessions,
            settings=settings,
        )
        calculation = calculate_technical_indicators(
            kline_payload.bars,
            indicators=indicators,
            params=params,
            series_limit=series_limit,
        )
        return TechnicalIndicators(
            source="Longbridge QuoteContext.candlesticks + local technical indicator calculation",
            symbol=kline_payload.symbol,
            period=kline_payload.period,
            adjust_type=kline_payload.adjust_type,
            trade_sessions=kline_payload.trade_sessions,
            bars_count=calculation.bars_count,
            latest_timestamp=calculation.latest_timestamp,
            requested_indicators=calculation.requested_indicators,
            available_indicators=calculation.available_indicators,
            params=calculation.params,
            series_limit=calculation.series_limit,
            series_timestamps=calculation.series_timestamps,
            latest=calculation.latest,
            series=calculation.series,
        )

    def get_market_temperature(
        self, market: str = "US", settings: Any = None
    ) -> MarketTemperatureResponse:
        """读取长桥发布的市场温度及其估值、情绪和更新时间。"""
        _, market = self._longbridge_market(market)
        if market not in TEMPERATURE_MARKETS:
            raise ValueError("market must be one of: US, HK, CN, SG")
        client = create_http_client(settings)
        query = urlencode({"market": market})
        language = "en" if content_language(settings) == "en" else "zh-CN"
        delays = iter(TEMPERATURE_RETRY_DELAYS_SECONDS)
        while True:
            try:
                # 5.6.1 的强类型接口只接受字符串时间，直接解析原始 data 可兼容整数时间。
                raw = client.request(
                    "GET",
                    f"{MARKET_TEMPERATURE_PATH}?{query}",
                    headers={"Accept-Language": language},
                )
                resp = LongbridgeTemperatureReading.model_validate({} if raw is None else raw)
                break
            except Exception as exc:
                code = longbridge_error_code(exc)
                delay = next(delays, None) if code == API_RATE_LIMIT_CODE else None
                if delay is not None:
                    # 三个市场共用接口秒级配额。等窗口结束，错开多个标签页的重试。
                    wait = delay + uniform(0, TEMPERATURE_RETRY_JITTER_SECONDS)
                    logger.info(
                        "长桥市场温度限流，%.2f 秒后重试 market=%s code=%s", wait, market, code
                    )
                    sleep(wait)
                    continue
                logger.warning(
                    "长桥市场温度读取失败 market=%s error=%s code=%s",
                    market,
                    type(exc).__name__,
                    code,
                )
                raise_if_token_expired(exc)
                raise LongbridgeUnavailableError(
                    f"Longbridge market temperature is unavailable ({market})"
                ) from exc
        if resp.temperature is None:
            logger.info("长桥尚未提供市场温度 market=%s", market)
        return MarketTemperatureResponse(
            market=market,
            temperature=resp.temperature,
            description=resp.description or "",
            valuation=resp.valuation,
            sentiment=resp.sentiment,
            updated_at=resp.updated_at,
        )

    def _longbridge_period(self, period: str):
        try:
            from longbridge.openapi import Period
        except ImportError as exc:
            raise LongbridgeUnavailableError("Longbridge SDK is not installed") from exc

        key = str(period or "1D").strip().upper().replace("-", "_").replace(" ", "")
        period_map = {
            "D": Period.Day,
            "DAY": Period.Day,
            "1D": Period.Day,
            "W": Period.Week,
            "WEEK": Period.Week,
            "1W": Period.Week,
            "M": Period.Month,
            "MONTH": Period.Month,
            "1M": Period.Month,
            "Q": Period.Quarter,
            "QUARTER": Period.Quarter,
            "1Q": Period.Quarter,
            "Y": Period.Year,
            "YEAR": Period.Year,
            "1Y": Period.Year,
            "1MIN": Period.Min_1,
            "MIN_1": Period.Min_1,
            "M1": Period.Min_1,
            "2M": Period.Min_2,
            "2MIN": Period.Min_2,
            "MIN_2": Period.Min_2,
            "3M": Period.Min_3,
            "3MIN": Period.Min_3,
            "MIN_3": Period.Min_3,
            "5M": Period.Min_5,
            "5MIN": Period.Min_5,
            "MIN_5": Period.Min_5,
            "10M": Period.Min_10,
            "10MIN": Period.Min_10,
            "MIN_10": Period.Min_10,
            "15M": Period.Min_15,
            "15MIN": Period.Min_15,
            "MIN_15": Period.Min_15,
            "20M": Period.Min_20,
            "20MIN": Period.Min_20,
            "MIN_20": Period.Min_20,
            "30M": Period.Min_30,
            "30MIN": Period.Min_30,
            "MIN_30": Period.Min_30,
            "45M": Period.Min_45,
            "45MIN": Period.Min_45,
            "MIN_45": Period.Min_45,
            "60M": Period.Min_60,
            "60MIN": Period.Min_60,
            "1H": Period.Min_60,
            "MIN_60": Period.Min_60,
            "120M": Period.Min_120,
            "120MIN": Period.Min_120,
            "2H": Period.Min_120,
            "MIN_120": Period.Min_120,
            "180M": Period.Min_180,
            "180MIN": Period.Min_180,
            "3H": Period.Min_180,
            "MIN_180": Period.Min_180,
            "240M": Period.Min_240,
            "240MIN": Period.Min_240,
            "4H": Period.Min_240,
            "MIN_240": Period.Min_240,
        }
        value = period_map.get(key)
        if value is None:
            raise ValueError(
                "period must be one of: 1D, 1W, 1M, 1Y, 1min, 5min, 15min, 30min, 60min"
            )
        return value, enum_name(value) or key

    def _longbridge_adjust_type(self, adjust_type: str):
        try:
            from longbridge.openapi import AdjustType
        except ImportError as exc:
            raise LongbridgeUnavailableError("Longbridge SDK is not installed") from exc

        key = str(adjust_type or "forward").strip().lower().replace("-", "_")
        if key in {"forward", "forward_adjust", "qfq", "前复权"}:
            value = AdjustType.ForwardAdjust
        elif key in {"none", "no", "no_adjust", "raw", "不复权"}:
            value = AdjustType.NoAdjust
        else:
            raise ValueError("adjust_type must be forward or none")
        return value, enum_name(value) or key

    def _longbridge_trade_sessions(self, trade_sessions: str | None):
        if trade_sessions is None or str(trade_sessions).strip() == "":
            return None, None
        try:
            from longbridge.openapi import TradeSessions
        except ImportError as exc:
            raise LongbridgeUnavailableError("Longbridge SDK is not installed") from exc

        key = str(trade_sessions).strip().lower()
        if key in {"all", "extended", "prepost", "pre_post", "全部"}:
            value = TradeSessions.All
        elif key in {"intraday", "regular", "rth", "盘中"}:
            value = TradeSessions.Intraday
        else:
            raise ValueError("trade_sessions must be intraday or all")
        return value, enum_name(value) or key

    def _longbridge_market(self, market: str):
        try:
            from longbridge.openapi import Market
        except ImportError as exc:
            raise LongbridgeUnavailableError("Longbridge SDK is not installed") from exc

        key = str(market or "US").strip().upper()
        market_map = {
            "US": Market.US,
            "HK": Market.HK,
            "CN": Market.CN,
            "A": Market.CN,
            "SH": Market.CN,
            "SZ": Market.CN,
            "SG": Market.SG,
            "CRYPTO": Market.Crypto,
        }
        value = market_map.get(key)
        if value is None:
            raise ValueError("market must be one of: US, HK, CN, SG, Crypto")
        return value, enum_name(value) or key

    def _longbridge_calc_indexes(self, indexes: list[str]):
        try:
            from longbridge.openapi import CalcIndex
        except ImportError as exc:
            raise LongbridgeUnavailableError("Longbridge SDK is not installed") from exc

        default_indexes = [
            "LastDone",
            "ChangeRate",
            "ChangeValue",
            "Volume",
            "Turnover",
            "TurnoverRate",
            "VolumeRatio",
            "Amplitude",
            "FiveMinutesChangeRate",
            "FiveDayChangeRate",
            "TenDayChangeRate",
            "YtdChangeRate",
            "PeTtmRatio",
            "PbRatio",
            "TotalMarketValue",
        ]
        requested = indexes or default_indexes
        members = {name.lower(): name for name in dir(CalcIndex) if not name.startswith("_")}
        values = []
        names = []
        for raw in requested:
            key = str(raw or "").strip()
            if not key:
                continue
            normalized = key.replace("_", "").replace("-", "").replace(" ", "").lower()
            member_name = members.get(key.lower()) or next(
                (
                    name
                    for lower, name in members.items()
                    if lower.replace("_", "").lower() == normalized
                ),
                None,
            )
            if member_name is None:
                raise ValueError(f"unsupported Longbridge calc index: {key}")
            value = getattr(CalcIndex, member_name)
            values.append(value)
            names.append(member_name)
        if not values:
            raise ValueError("indexes must include at least one Longbridge calc index")
        return values, names

    @staticmethod
    def _parse_date(value: Any) -> date | None:
        if value is None or value == "":
            return None
        if isinstance(value, datetime):
            return value.date()
        if isinstance(value, date):
            return value
        try:
            return date.fromisoformat(str(value)[:10])
        except ValueError as exc:
            raise ValueError("date must use YYYY-MM-DD") from exc

    def _serialize_quote(self, item: Any) -> RealtimeQuote:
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
            pre_market_quote=self._serialize_prepost_quote(getattr(item, "pre_market_quote", None)),
            post_market_quote=self._serialize_prepost_quote(
                getattr(item, "post_market_quote", None)
            ),
            overnight_quote=self._serialize_prepost_quote(getattr(item, "overnight_quote", None)),
        )

    def _serialize_prepost_quote(self, item: Any) -> SessionQuote | None:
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

    def _serialize_candlestick(self, item: Any) -> Candle:
        return Candle(
            timestamp=timestamp(getattr(item, "timestamp", None)) or 0,
            open=stringify(getattr(item, "open", None)) or "0",
            high=stringify(getattr(item, "high", None)) or "0",
            low=stringify(getattr(item, "low", None)) or "0",
            close=stringify(getattr(item, "close", None)) or "0",
            volume=stringify(getattr(item, "volume", None)) or "0",
            turnover=stringify(getattr(item, "turnover", None)) or "0",
            trade_session=enum_name(getattr(item, "trade_session", None)),
        )

    def _fetch_intraday_quote(self, ctx: Any, symbol: str) -> QuoteItem | None:
        try:
            quotes = list(ctx.quote([symbol]))
            if quotes:
                return QuoteItem.model_validate(self._serialize_quote(quotes[0]))
        except Exception:
            pass
        return None

    def _serialize_intraday_line(self, item: Any) -> IntradayItem:
        return IntradayItem(
            timestamp=timestamp(getattr(item, "timestamp", None)) or 0,
            price=stringify(getattr(item, "price", None)) or "0",
            volume=stringify(getattr(item, "volume", None)) or "0",
            turnover=stringify(getattr(item, "turnover", None)) or "0",
            avg_price=stringify(getattr(item, "avg_price", None)) or "0",
        )

    def _serialize_capital_flow_line(self, item: Any) -> CapitalFlowItem | None:
        when = timestamp(getattr(item, "timestamp", None))
        inflow = stringify(getattr(item, "inflow", None))
        if not when or inflow in (None, ""):
            return None
        return CapitalFlowItem(timestamp=when, inflow=inflow)

    def _serialize_trade(self, item: Any) -> Trade:
        return Trade(
            timestamp=timestamp(getattr(item, "timestamp", None)),
            price=stringify(getattr(item, "price", None)),
            volume=stringify(getattr(item, "volume", None)),
            direction=enum_name(getattr(item, "direction", None)),
            trade_type=stringify(getattr(item, "trade_type", None)),
            trade_session=enum_name(getattr(item, "trade_session", None)),
        )

    def _serialize_depth_level(self, item: Any) -> DepthLevel:
        return DepthLevel(
            position=stringify(getattr(item, "position", None)),
            price=stringify(getattr(item, "price", None)),
            volume=stringify(getattr(item, "volume", None)),
            order_num=stringify(getattr(item, "order_num", None)),
        )

    def _serialize_market_time_item(self, item: Any) -> MarketTime:
        return MarketTime(
            market=enum_name(getattr(item, "market", None)),
            trade_status=enum_name(getattr(item, "trade_status", None)),
            timestamp=timestamp(getattr(item, "timestamp", None)),
            delay_trade_status=enum_name(getattr(item, "delay_trade_status", None)),
            delay_timestamp=timestamp(getattr(item, "delay_timestamp", None)),
            sub_status=stringify(getattr(item, "sub_status", None)),
            delay_sub_status=stringify(getattr(item, "delay_sub_status", None)),
        )

    def _serialize_calc_index(self, item: Any) -> dict:
        data = {"symbol": canonical_symbol(getattr(item, "symbol", ""))}
        for name in [attr for attr in dir(item) if not attr.startswith("_") and attr != "symbol"]:
            value = getattr(item, name, None)
            if value is not None:
                data[name] = stringify(value)
        return data
