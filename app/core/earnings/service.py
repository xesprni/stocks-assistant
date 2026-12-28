"""组合共享长桥连接、市场服务和纯计算，保留每个数据板块的缺失状态。"""

from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from statistics import median
from typing import Any
from zoneinfo import ZoneInfo

from app.constants.earnings import (
    RADAR_AFTER_CODES,
    RADAR_AFTER_LABELS,
    RADAR_BEFORE_CODES,
    RADAR_BEFORE_LABELS,
    RADAR_CALENDAR_CHUNK_DAYS,
    RADAR_CALENDAR_FAILURE_LIMIT,
    RADAR_EVENT_DATE_PATTERN,
    RADAR_EXPIRY_PROBES,
    RADAR_HISTORY_CACHE_MAX_ENTRIES,
    RADAR_HISTORY_CACHE_TTL_SECONDS,
    RADAR_HISTORY_DAYS,
    RADAR_HISTORY_SAMPLES,
    RADAR_MAX_CONCURRENT_SYMBOLS,
    RADAR_MISSING_VALUES,
    RADAR_OPTION_PERMISSION_DENIED_CODE,
    RADAR_OPTION_TRANSIENT_ERROR_CODES,
    RADAR_PERCENT,
    RADAR_STALE_QUOTE_DAYS,
    RADAR_TIMEZONE,
)
from app.core.earnings.calculations import (
    DailyClose,
    earnings_history,
    historical_volatility,
    positive_decimal,
    ratio_valuation,
)
from app.core.earnings.calendar import EarningsCalendarClient
from app.core.earnings.options import fetch_option_quotes, fetch_option_strikes
from app.core.market.errors import (
    LongbridgeUnavailableError,
    longbridge_error_code,
    raise_if_token_expired,
)
from app.core.market.longbridge_context import (
    content_language,
    create_http_client,
    credential_signature,
    get_cached_context,
    longbridge_quote_limiter,
)
from app.core.market.service import MarketService
from app.schemas.earnings import (
    EarningsEvent,
    EarningsOptionDiagnostic,
    EarningsOptionPricing,
    EarningsOptionScan,
    EarningsOptionStage,
    EarningsRadarItem,
    EarningsRadarRequest,
    EarningsRadarResponse,
    EarningsTiming,
)

logger = logging.getLogger("stocks-assistant.earnings")


def _event_date(value: str) -> date | None:
    match = RADAR_EVENT_DATE_PATTERN.search(value)
    if match is None:
        return None
    try:
        return date(*(int(part) for part in match.groups()))
    except ValueError:
        return None


def _timing(value: str) -> EarningsTiming:
    # 长桥独立字段使用 before/after，英文展示标签则为 Pre/Post，不能只匹配长文案。
    label = " ".join(value.strip().lower().replace("_", " ").replace("-", " ").split())
    if label in RADAR_BEFORE_CODES or any(part in label for part in RADAR_BEFORE_LABELS):
        return "before_open"
    if label in RADAR_AFTER_CODES or any(part in label for part in RADAR_AFTER_LABELS):
        return "after_close"
    return "unknown"


def _present(value: str) -> bool:
    return value.strip().lower() not in RADAR_MISSING_VALUES


def _timestamp(value: Any) -> str | None:
    if isinstance(value, datetime):
        return value.isoformat() if value.tzinfo else value.replace(tzinfo=UTC).isoformat()
    return None


def _stale(timestamp: str | None, now: datetime) -> bool:
    return timestamp is None or now - datetime.fromisoformat(timestamp) > timedelta(
        days=RADAR_STALE_QUOTE_DAYS
    )


class EarningsRadarService:
    def __init__(self, market_service: MarketService):
        self.market = market_service
        self._cache_lock = threading.Lock()
        # 历史财报日历与历史日线（< today）属于已结算数据，按凭据/语言/日期窗口缓存避免重复分页。
        self._history_calendar_cache: dict[
            tuple[str, str, tuple[str, ...], date, date],
            tuple[float, dict[str, list[EarningsEvent]], dict[str, str]],
        ] = {}
        self._history_bars_cache: dict[
            tuple[str, str, date, date],
            tuple[float, list[DailyClose]],
        ] = {}

    def _put_bounded(self, cache: dict, key: Any, value: Any) -> None:
        if key not in cache and len(cache) >= RADAR_HISTORY_CACHE_MAX_ENTRIES:
            cache.pop(next(iter(cache)))
        cache[key] = value

    def _batch_quotes(self, symbols: list[str], settings: Any) -> dict[str, Any]:
        """单次批量拉取全部扫描标的实时报价，替代每标的单独调用一次 QuoteContext。"""
        if not symbols:
            return {}
        try:
            with longbridge_quote_limiter():
                response = self.market.get_realtime_quotes(list(symbols), settings=settings)
            return {q.symbol: q for q in response.quotes}
        except Exception as exc:
            raise_if_token_expired(exc)
            return {}

    def scan(self, request: EarningsRadarRequest, settings: Any = None) -> EarningsRadarResponse:
        now = datetime.now(UTC)
        today = now.astimezone(ZoneInfo(RADAR_TIMEZONE)).date()
        start = today - timedelta(days=RADAR_HISTORY_DAYS)
        end = today + timedelta(days=request.days_ahead)
        # 凭据与内容语言隔离沿用共享 Context；不创建第二条行情长连接。
        try:
            lang = content_language(settings)
            cred_sig = credential_signature(settings)
            calendar = EarningsCalendarClient(
                lambda: create_http_client(settings=settings),
                lang,
                request.symbols,
            )
            quote = get_cached_context("QuoteContext", settings=settings)
        except Exception as exc:
            raise_if_token_expired(exc)
            raise LongbridgeUnavailableError("Longbridge connection unavailable") from exc
        events, names, calendar_issues = self._calendar(
            calendar,
            request.symbols,
            start,
            end,
            today,
            cache_scope=(cred_sig, lang),
            history_cache=self._history_calendar_cache,
            cache_lock=self._cache_lock,
        )
        prefetched_quotes = self._batch_quotes(request.symbols, settings)

        def run_one(symbol: str) -> EarningsRadarItem:
            return self._analyze(
                symbol,
                names.get(symbol, ""),
                events[symbol],
                calendar_issues,
                quote,
                now,
                start,
                end,
                settings,
                prefetched_quote=prefetched_quotes.get(symbol),
                use_prefetched_quote=True,
                cred_sig=cred_sig,
            )

        if len(request.symbols) <= 1:
            items = [run_one(symbol) for symbol in request.symbols]
        else:
            workers = min(RADAR_MAX_CONCURRENT_SYMBOLS, len(request.symbols))
            with ThreadPoolExecutor(
                max_workers=workers, thread_name_prefix="earnings-radar"
            ) as pool:
                items = list(pool.map(run_one, request.symbols))
        # 全部板块失败时不能以“成功扫描”的空卡片掩盖连接或行情权限问题。
        if all(item.status == "unavailable" for item in items):
            raise LongbridgeUnavailableError("No earnings radar data available")
        return EarningsRadarResponse(
            as_of=now.isoformat(),
            window_start=today,
            window_end=end,
            history_start=start,
            items=items,
        )

    @staticmethod
    def _calendar(
        ctx: EarningsCalendarClient,
        symbols: list[str],
        start: date,
        end: date,
        today: date,
        *,
        cache_scope: tuple[str, str] | None = None,
        history_cache: dict[
            tuple[str, str, tuple[str, ...], date, date],
            tuple[float, dict[str, list[EarningsEvent]], dict[str, str]],
        ]
        | None = None,
        cache_lock: threading.Lock | None = None,
    ) -> tuple[dict[str, list[EarningsEvent]], dict[str, str], list[str]]:
        events: dict[str, list[EarningsEvent]] = {symbol: [] for symbol in symbols}
        names: dict[str, str] = {}
        issues: list[str] = []
        symbol_key = tuple(sorted(symbols))
        # 先取未来，再从最近历史回溯；两个窗口分别熔断，旧日历不可用不影响未来财报。
        windows = [
            (max(start, today), end, "upcoming_calendar_unavailable"),
            (start, min(end, today - timedelta(days=1)), "history_calendar_unavailable"),
        ]
        for window_start, window_end, issue in windows:
            ranges = [
                (
                    window_start + timedelta(days=offset),
                    min(
                        window_start + timedelta(days=offset + RADAR_CALENDAR_CHUNK_DAYS - 1),
                        window_end,
                    ),
                )
                for offset in range(
                    0, (window_end - window_start).days + 1, RADAR_CALENDAR_CHUNK_DAYS
                )
            ]
            is_historical_window = window_end < today
            if is_historical_window:
                ranges.reverse()
            consecutive_failures = 0
            # 标的分批过滤后共用每段分页；仍读取完整游标，不能只取第一页。
            for cursor, chunk_end in ranges:
                seg_key = (
                    (cache_scope[0], cache_scope[1], symbol_key, cursor, chunk_end)
                    if is_historical_window and cache_scope and history_cache is not None
                    else None
                )
                if seg_key is not None and history_cache is not None and cache_lock is not None:
                    now_mono = time.monotonic()
                    with cache_lock:
                        cached_seg = history_cache.get(seg_key)
                    if cached_seg is not None and cached_seg[0] > now_mono:
                        _, seg_events, seg_names = cached_seg
                        names.update(seg_names)
                        for sym, ev_list in seg_events.items():
                            for ev in ev_list:
                                if not any(
                                    (e.date, e.period) == (ev.date, ev.period) for e in events[sym]
                                ):
                                    events[sym].append(ev)
                        consecutive_failures = 0
                        continue
                try:
                    seg_events_collected: dict[str, list[EarningsEvent]] = {
                        symbol: [] for symbol in symbols
                    }
                    seg_names_collected: dict[str, str] = {}
                    for response in ctx.pages(cursor, chunk_end):
                        for group in response.groups:
                            for info in group.infos:
                                symbol = info.symbol.upper()
                                if symbol not in events:
                                    continue
                                event_date = _event_date(info.date) or _event_date(group.date)
                                if event_date is None or not cursor <= event_date <= chunk_end:
                                    continue
                                values = {item.value_type: item.value for item in info.data_kv}
                                names[symbol] = info.counter_name
                                seg_names_collected[symbol] = info.counter_name
                                # SDK 提供独立披露时段字段；日期标签为空时仍可识别盘前/盘后。
                                timing = _timing(info.financial_market_time)
                                if timing == "unknown":
                                    timing = _timing(info.date_type)
                                event = EarningsEvent(
                                    date=event_date,
                                    timing=timing,
                                    period=info.content,
                                    currency=info.currency,
                                    eps_estimate=values.get("estimate_eps"),
                                    revenue_estimate=values.get("estimate_revenue"),
                                    reported=any(
                                        _present(values.get(key, ""))
                                        for key in ("actual_eps", "actual_revenue")
                                    ),
                                )
                                if not any(
                                    (e.date, e.period) == (event.date, event.period)
                                    for e in events[symbol]
                                ):
                                    events[symbol].append(event)
                                if not any(
                                    (e.date, e.period) == (event.date, event.period)
                                    for e in seg_events_collected[symbol]
                                ):
                                    seg_events_collected[symbol].append(event)
                    if seg_key is not None and history_cache is not None and cache_lock is not None:
                        with cache_lock:
                            if (
                                seg_key not in history_cache
                                and len(history_cache) >= RADAR_HISTORY_CACHE_MAX_ENTRIES
                            ):
                                history_cache.pop(next(iter(history_cache)))
                            history_cache[seg_key] = (
                                time.monotonic() + RADAR_HISTORY_CACHE_TTL_SECONDS,
                                seg_events_collected,
                                seg_names_collected,
                            )
                    consecutive_failures = 0
                except Exception as exc:
                    raise_if_token_expired(exc)
                    logger.warning(
                        "Earnings calendar segment unavailable: %s to %s (%s, code=%s)",
                        cursor,
                        chunk_end,
                        type(exc).__name__,
                        longbridge_error_code(exc),
                    )
                    issues.append(issue)
                    consecutive_failures += 1
                    if consecutive_failures >= RADAR_CALENDAR_FAILURE_LIMIT:
                        break
        return events, names, list(dict.fromkeys(issues))

    def _analyze(
        self,
        symbol: str,
        name: str,
        events: list[EarningsEvent],
        calendar_issues: list[str],
        quote: Any,
        now: datetime,
        start: date,
        end: date,
        settings: Any,
        *,
        prefetched_quote: Any = None,
        use_prefetched_quote: bool = False,
        cred_sig: str | None = None,
    ) -> EarningsRadarItem:
        today = now.astimezone(ZoneInfo(RADAR_TIMEZONE)).date()
        item = EarningsRadarItem(symbol=symbol, name=name, issues=list(calendar_issues))
        upcoming = sorted(
            (e for e in events if today <= e.date <= end and not e.reported),
            key=lambda event: event.date,
        )
        item.next_event = upcoming[0] if upcoming else None
        if item.next_event is None:
            if "upcoming_calendar_unavailable" not in item.issues:
                item.issues.append("no_upcoming_event")
        elif item.next_event.timing == "unknown":
            item.issues.append("unknown_timing")
        past = [event for event in events if event.date < today]
        # 日线失败也要保留日历记录，明确区分“没有事件”与“无法计算反应”。
        item.history_events = earnings_history([], past)
        try:
            if use_prefetched_quote:
                current = prefetched_quote
            else:
                with longbridge_quote_limiter():
                    quotes = self.market.get_realtime_quotes([symbol], settings=settings).quotes
                current = next((q for q in quotes if q.symbol == symbol), None)
            if current is not None and positive_decimal(current.last_done) is not None:
                item.spot = current.last_done
                item.spot_timestamp = (
                    datetime.fromtimestamp(current.timestamp, UTC).isoformat()
                    if current.timestamp
                    else None
                )
                if _stale(item.spot_timestamp, now):
                    item.issues.append("stale_quote")
            else:
                item.issues.append("quote_unavailable")
        except Exception as exc:
            raise_if_token_expired(exc)
            item.issues.append("quote_unavailable")
        try:
            history_end = today - timedelta(days=1)
            bars_key = (cred_sig, symbol, start, history_end) if cred_sig is not None else None
            cached_bars: list[DailyClose] | None = None
            if bars_key is not None:
                now_mono = time.monotonic()
                with self._cache_lock:
                    entry = self._history_bars_cache.get(bars_key)
                if entry is not None and entry[0] > now_mono:
                    cached_bars = entry[1]
            if cached_bars is not None:
                bars = cached_bars
            else:
                with longbridge_quote_limiter():
                    response = self.market.get_history_candlesticks(
                        symbol,
                        start=start.isoformat(),
                        end=history_end.isoformat(),
                        adjust_type="forward",
                        trade_sessions="intraday",
                        settings=settings,
                    )
                bars = []
                for bar in response.bars:
                    close = positive_decimal(bar.close)
                    if bar.timestamp is None or close is None:
                        continue
                    bar_date = datetime.fromtimestamp(
                        bar.timestamp, ZoneInfo(RADAR_TIMEZONE)
                    ).date()
                    if start <= bar_date < today:
                        bars.append(DailyClose(bar_date, close))
                if bars_key is not None and bars:
                    with self._cache_lock:
                        self._put_bounded(
                            self._history_bars_cache,
                            bars_key,
                            (time.monotonic() + RADAR_HISTORY_CACHE_TTL_SECONDS, bars),
                        )
            item.history_events = earnings_history(bars, past)
            item.history = [entry.move for entry in item.history_events if entry.move is not None]
            item.sample_count = len(item.history)
            item.hv30_pct = historical_volatility(bars)
            if item.history:
                item.historical_median_pct = median(abs(move.move_pct) for move in item.history)
        except Exception as exc:
            raise_if_token_expired(exc)
            item.issues.append("history_prices_unavailable")
        if any(entry.exclusion_reason == "unknown_timing" for entry in item.history_events):
            item.issues.append("unknown_history_timing")
        if item.sample_count < RADAR_HISTORY_SAMPLES:
            item.issues.append("insufficient_history")
        if item.hv30_pct is None:
            item.issues.append("hv_unavailable")
        spot = positive_decimal(item.spot)
        if item.next_event and spot is not None:
            with longbridge_quote_limiter():
                options = self._options(
                    quote, symbol, spot, item.next_event.date, today, settings=settings
                )
            item.option = options.pricing
            item.option_diagnostics = options.diagnostics
            if item.option is None:
                reasons = {diagnostic.reason for diagnostic in options.diagnostics}
                if "permission_denied" in reasons:
                    item.issues.append("options_permission_denied")
                elif reasons & {"upstream_error", "request_failed"}:
                    item.issues.append("options_request_failed")
                else:
                    item.issues.append("options_unavailable")
            elif _stale(item.option.call_timestamp, now) or _stale(item.option.put_timestamp, now):
                item.issues.append("stale_option")
        if item.option and item.historical_median_pct:
            item.ratio = item.option.implied_move_pct / item.historical_median_pct
        item.valuation = ratio_valuation(item.ratio)
        item.status = (
            "ready"
            if item.ratio is not None and not item.issues
            else (
                "partial" if item.next_event or item.history_events or item.spot else "unavailable"
            )
        )
        return item

    @staticmethod
    def _options(
        ctx: Any,
        symbol: str,
        spot: Decimal,
        earnings_date: date,
        today: date,
        settings: Any = None,
    ) -> EarningsOptionScan:
        result = EarningsOptionScan()

        def record_error(stage: EarningsOptionStage, expiry: date | None, exc: Exception) -> None:
            raise_if_token_expired(exc)
            code = longbridge_error_code(exc)
            result.diagnostics.append(
                EarningsOptionDiagnostic(
                    stage=stage,
                    expiry=expiry,
                    error_code=code,
                    reason=(
                        "permission_denied"
                        if code == RADAR_OPTION_PERMISSION_DENIED_CODE
                        else "upstream_error"
                        if code in RADAR_OPTION_TRANSIENT_ERROR_CODES
                        else "request_failed"
                    ),
                )
            )
            # 只记录可审计的阶段、标的和错误码，不能将 SDK 异常文本或凭据返回用户。
            logger.warning(
                "Earnings options unavailable: %s stage=%s expiry=%s (%s, code=%s)",
                symbol,
                stage,
                expiry,
                type(exc).__name__,
                code,
            )

        # 严格使用财报日之后的到期日，避免周五盘后事件误选当天已到期合约。
        try:
            expiries = sorted(
                set(e for e in ctx.option_chain_expiry_date_list(symbol) if e > earnings_date)
            )[:RADAR_EXPIRY_PROBES]
        except Exception as exc:
            record_error("expiry", None, exc)
            return result
        if not expiries:
            result.diagnostics.append(EarningsOptionDiagnostic(stage="expiry", reason="no_expiry"))
        for expiry in expiries:
            stage: EarningsOptionStage = "chain"
            try:
                chain = fetch_option_strikes(ctx, symbol, expiry, settings=settings)
                if not chain:
                    result.diagnostics.append(
                        EarningsOptionDiagnostic(
                            stage=stage,
                            expiry=expiry,
                            reason="empty_chain",
                        )
                    )
                    continue
                # 固定选最近的标准行权价；ATM 缺价就顺延，不拿远价外合约冒充 ATM。
                strike = min(chain, key=lambda row: (abs(row.price - spot), row.price))
                if not strike.call_symbol or not strike.put_symbol:
                    result.diagnostics.append(
                        EarningsOptionDiagnostic(
                            stage=stage,
                            expiry=expiry,
                            reason="incomplete_pair",
                        )
                    )
                    continue
                stage = "quote"
                quotes = {
                    q.symbol: q
                    for q in fetch_option_quotes(ctx, [strike.call_symbol, strike.put_symbol])
                }
                call, put = quotes.get(strike.call_symbol), quotes.get(strike.put_symbol)
                call_price = positive_decimal(getattr(call, "last_done", None))
                put_price = positive_decimal(getattr(put, "last_done", None))
                if call_price is None or put_price is None:
                    result.diagnostics.append(
                        EarningsOptionDiagnostic(
                            stage=stage,
                            expiry=expiry,
                            reason="missing_quote",
                        )
                    )
                    continue
                call_iv = positive_decimal(getattr(call, "implied_volatility", None))
                put_iv = positive_decimal(getattr(put, "implied_volatility", None))
                result.pricing = EarningsOptionPricing(
                    expiry=expiry,
                    primary_expiry=expiries[0],
                    fallback=expiry != expiries[0],
                    dte=(expiry - today).days,
                    days_after_earnings=(expiry - earnings_date).days,
                    strike=str(strike.price),
                    call_symbol=strike.call_symbol,
                    put_symbol=strike.put_symbol,
                    call_price=str(call_price),
                    put_price=str(put_price),
                    call_timestamp=_timestamp(getattr(call, "timestamp", None)),
                    put_timestamp=_timestamp(getattr(put, "timestamp", None)),
                    straddle=str(call_price + put_price),
                    implied_move_pct=float((call_price + put_price) / spot * RADAR_PERCENT),
                    iv_pct=float((call_iv + put_iv) / 2 * RADAR_PERCENT)
                    if call_iv and put_iv
                    else None,
                )
                return result
            except Exception as exc:
                record_error(stage, expiry, exc)
                if longbridge_error_code(exc) == RADAR_OPTION_PERMISSION_DENIED_CODE:
                    break
        return result
