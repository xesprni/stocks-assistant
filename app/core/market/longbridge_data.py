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
    TEMPERATURE_MARKETS,
    TEMPERATURE_RETRY_DELAYS_SECONDS,
    TEMPERATURE_RETRY_JITTER_SECONDS,
)
from app.core.market.errors import (
    LongbridgeUnavailableError,
    longbridge_error_code,
    raise_if_token_expired,
)
from app.core.market.longbridge_context import content_language, create_http_client
from app.core.market.technical_indicators import calculate_technical_indicators
from app.core.market.utils import (
    canonical_symbol,
    change_rate,
    change_value,
    date_iso,
    enum_name,
    normalize_symbols,
    stringify,
    timestamp,
)
from app.schemas.market import (
    CapitalFlowItem,
    CapitalFlowResponse,
    IntradayItem,
    IntradayPeriod,
    IntradaySession,
    LongbridgeTemperatureReading,
    MarketTemperatureResponse,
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
            start=start_date.isoformat() if start_date else None,
            end=end_date.isoformat() if end_date else None,
            adjust_type=adjust_name,
            trade_sessions=trade_sessions_name,
            bars=bars,
        )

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
        try:
            raw = (
                ctx.intraday(symbol)
                if lb_trade_sessions is None
                else ctx.intraday(symbol, lb_trade_sessions)
            )
        except Exception as exc:
            raise LongbridgeUnavailableError(str(exc)) from exc

        bars = [self._serialize_intraday_line(item) for item in raw]
        # 获取昨收价用于前端计算正确的涨跌幅，失败时静默忽略（不阻塞分时数据返回）
        prev_close = self._fetch_prev_close(ctx, symbol)
        if since is not None:
            bars = [bar for bar in bars if int(bar.timestamp) >= since]
        session = None
        if include_session and bars:
            last_timestamp = max(bar.timestamp for bar in bars)
            session = self._intraday_session(ctx, symbol, last_timestamp, since)
        return Intraday(
            source="Longbridge QuoteContext.intraday",
            symbol=symbol,
            trade_sessions=trade_sessions_name,
            prev_close=prev_close,
            session=session,
            bars=bars,
        )

    def _intraday_session(
        self, ctx: Any, symbol: str, last_timestamp: int, since: int | None
    ) -> IntradaySession | None:
        venue = INTRADAY_MARKETS.get(symbol.rpartition(".")[2])
        if venue is None:
            return None
        market, time_zone = venue
        zone = ZoneInfo(time_zone)
        day = datetime.fromtimestamp(last_timestamp, zone).date()
        # SDK 只提供各市场当日时段，不能套用到假日返回的上一交易日。日内轮询沿用首包时段。
        if since is not None and since >= datetime.combine(day, time.min, zone).timestamp():
            return None
        observed = IntradaySession(time_zone=time_zone, periods=[])
        if day != datetime.now(zone).date():
            return observed
        try:
            sessions = next(
                (s.trade_sessions for s in ctx.trading_session() if enum_name(s.market) == market),
                [],
            )
            periods = [
                IntradayPeriod(
                    opens_at=int(datetime.combine(day, item.begin_time, zone).timestamp()),
                    closes_at=int(datetime.combine(day, item.end_time, zone).timestamp()),
                )
                for item in sessions
                if enum_name(item.trade_session) == "Intraday" and item.begin_time < item.end_time
            ]
            periods.sort(key=lambda period: period.opens_at)
        except Exception:
            # 时段是图表附加信息；获取失败时仍交付已取得的真实分时数据。
            logger.debug("Intraday session unavailable for %s", symbol, exc_info=True)
            return observed
        return IntradaySession(time_zone=time_zone, periods=periods)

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

    def _fetch_prev_close(self, ctx: Any, symbol: str) -> str | None:
        """获取单个标的的昨收价，用于分时涨跌幅计算。失败时返回 None。"""
        try:
            quotes = list(ctx.quote([symbol]))
            if quotes:
                return stringify(getattr(quotes[0], "prev_close", None)) or None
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
