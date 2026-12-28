"""按交易日读取全市场成交额和成交股数。三个公开数据源均无需用户凭据。"""

import csv
import json
import logging
import re
from calendar import FRIDAY, SATURDAY
from collections import defaultdict
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from functools import partial
from http import HTTPStatus
from io import StringIO
from itertools import islice, zip_longest
from threading import Event, Lock
from time import monotonic
from typing import TYPE_CHECKING
from zoneinfo import ZoneInfo

import httpx
from sqlalchemy.exc import SQLAlchemyError

from app.constants.market import (
    CBOE_MARKET_SUMMARY_URL,
    CBOE_SUMMARY_CACHE_SECONDS,
    CBOE_VOLUME_CSV,
    CN_MARKET_CLOSE,
    CN_TRADING_SNAPSHOT_KEY,
    HKEX_DAILY_CALENDAR,
    HKEX_DAILY_QUOTES,
    HKEX_DAILY_REPORTS,
    HKEX_REPORT_HEADER_BYTES,
    HKEX_STATS_ORIGIN,
    HKEX_VOLUME_ARCHIVE,
    HKEX_VOLUME_ARCHIVE_LIMIT,
    HKEX_VOLUME_WORKERS,
    MARKET_CURRENCIES,
    MARKET_VOLUME_CACHE_SECONDS,
    MARKET_VOLUME_PREVIEW_SESSIONS,
    MARKET_VOLUME_RETRY_SECONDS,
    MARKET_VOLUME_SESSIONS,
    MARKET_VOLUME_TIMEOUT_SECONDS,
    THS_ALL_A_CODE,
    THS_ALL_A_SERIES_URL,
    US_MARKET_TIMEZONE,
    US_REGULAR_CLOSE,
    VOLUME_SOURCES,
    VolumeMarket,
)
from app.schemas.market import (
    MarketTradingHistory,
    MarketTradingPoint,
    MarketTurnoverPoint,
    MarketTurnoverResponse,
    MarketVolumeResponse,
)

if TYPE_CHECKING:
    from app.core.orm.repositories.app_config import AppConfigRepository

logger = logging.getLogger("stocks-assistant.market.volume")


_refresh_pool = ThreadPoolExecutor(
    max_workers=len(VolumeMarket) + 1, thread_name_prefix="market-refresh"
)


def shutdown_volume_refresh_pool() -> None:
    """应用退出时优雅回收市场成交量刷新线程池，并在重启/测试中重建池实例。"""
    global _refresh_pool
    pool = _refresh_pool
    pool.shutdown(wait=True, cancel_futures=True)
    _refresh_pool = ThreadPoolExecutor(
        max_workers=len(VolumeMarket) + 1, thread_name_prefix="market-refresh"
    )


class MarketVolumeUnavailableError(RuntimeError):
    """市场成交量来源暂时不可用。"""


def _nonnegative_decimal(value: str) -> Decimal:
    if not isinstance(value, str):
        raise ValueError("Missing trading statistic")
    quantity = Decimal(value.replace(",", ""))
    if not quantity.is_finite() or quantity < 0:
        raise ValueError("Invalid trading statistic")
    return quantity


@dataclass(frozen=True, slots=True)
class _TradingTotals:
    volume: Decimal = Decimal(0)
    turnover: Decimal = Decimal(0)

    def __add__(self, other: "_TradingTotals") -> "_TradingTotals":
        return _TradingTotals(self.volume + other.volume, self.turnover + other.turnover)


def _us_volumes(client: httpx.Client, today: date) -> dict[date, _TradingTotals]:
    totals: dict[date, _TradingTotals] = defaultdict(_TradingTotals)
    for year in (today.year, today.year - 1):
        response = client.get(CBOE_VOLUME_CSV.format(year=year))
        # 一月初当年首份文件可能尚未发布，衔接上一年度的交易日。
        if response.status_code == HTTPStatus.NOT_FOUND and year == today.year and today.month == 1:
            continue
        response.raise_for_status()
        rows = csv.DictReader(StringIO(response.content.decode("utf-8-sig")))
        if not {"Day", "Market Participant", "Total Shares", "Total Notional"}.issubset(
            rows.fieldnames or []
        ):
            raise ValueError("Missing Cboe volume columns")
        venues: set[tuple[date, str]] = set()
        for row in rows:
            day = date.fromisoformat(row["Day"])
            venue = (row["Market Participant"] or "").strip()
            if not venue or (day, venue) in venues or day.year != year:
                raise ValueError("Invalid Cboe market participant record")
            venues.add((day, venue))
            # 每个场所的总列已合并三个 tape，美元成交额与股数分别汇总。
            if day <= today:
                totals[day] += _TradingTotals(
                    _nonnegative_decimal(row["Total Shares"]),
                    _nonnegative_decimal(row["Total Notional"]),
                )
        if len(totals) >= MARKET_VOLUME_SESSIONS:
            break
    return totals


@dataclass(frozen=True, slots=True)
class _CboeSnapshot:
    as_of: datetime
    turnover: Decimal


def _cboe_post_close(client: httpx.Client, day: date | None = None) -> _CboeSnapshot | None:
    # Cboe 对当日的带日期查询可能返回空表，留空才能取得带时间戳的最新快照。
    params = {"bias": "Notional Value", "auctions": "y", "oddLots": "y", "subdollars": "y"}
    if day is not None:
        params["dt"] = day.isoformat()
    response = client.get(CBOE_MARKET_SUMMARY_URL + "data/", params=params).raise_for_status()
    payload = response.json(parse_float=Decimal)
    data = payload["data"]
    if payload["success"] is not True or data["type"] != "market":
        raise ValueError("Invalid Cboe market summary")
    if not data["end_ts"]:
        return None
    as_of = datetime.strptime(data["end_ts"], "%H:%M %d/%m/%Y").replace(
        tzinfo=ZoneInfo(US_MARKET_TIMEZONE)
    )
    # 只接纳来源确认的盘后时间，不用请求日期代替交易日期。
    if as_of.time() < US_REGULAR_CLOSE or as_of.weekday() >= SATURDAY:
        return None
    if day is not None and as_of.date() != day:
        return None
    # normal 是全市场合计（覆盖率为 1），已含交易所与场外成交。
    amount, market_share = data["total"]["normal"]
    turnover = _nonnegative_decimal(str(amount))
    if market_share != 1 or not turnover:
        raise ValueError("Incomplete Cboe consolidated turnover")
    return _CboeSnapshot(as_of, turnover)


@dataclass
class _CboeCloseCache:
    pending: Event | None = None
    lock: Lock = field(default_factory=Lock)
    snapshot: _CboeSnapshot | None = None
    checked_day: date | None = None
    expires_at: float = 0
    failed: bool = False

    def supplement(self, history: MarketTurnoverResponse, limit: int) -> MarketTurnoverResponse:
        now = datetime.now(ZoneInfo(US_MARKET_TIMEZONE))
        through = now.date() if now.time() >= US_REGULAR_CLOSE else now.date() - timedelta(days=1)
        if through.weekday() >= SATURDAY:
            through -= timedelta(days=through.weekday() - FRIDAY)
        archived = history.points[-1].trade_date if history.points else date.min
        if archived >= through:
            return history

        cold = False
        with self.lock:
            expired = self.checked_day != through or monotonic() >= self.expires_at
            pending = self.pending
            if expired and pending is None:
                pending = self.pending = Event()
                if self.snapshot is not None:
                    _refresh_pool.submit(self._refresh, now, through, pending)
                    history.stale = True
                else:
                    cold = True
            elif pending is not None:
                history.stale = True
        if pending is not None and self.snapshot is None:
            if cold:
                self._refresh(now, through, pending)
            else:
                pending.wait()
        with self.lock:
            history.stale = history.stale or self.failed or self.pending is not None
            snapshot = self.snapshot
            if snapshot is not None and archived < snapshot.as_of.date() <= through:
                point = MarketTurnoverPoint(
                    trade_date=snapshot.as_of.date(), turnover=snapshot.turnover
                )
                history.points = [*history.points, point][-limit:]
                history.preliminary_as_of = snapshot.as_of
                history.source_url = CBOE_MARKET_SUMMARY_URL
        return history

    def _refresh(self, now: datetime, through: date, done: Event) -> None:
        latest = None
        failed = True
        try:
            with httpx.Client(
                timeout=MARKET_VOLUME_TIMEOUT_SECONDS, follow_redirects=True
            ) as client:
                latest = _cboe_post_close(client)
                if through < now.date() and (latest is None or latest.as_of.date() > through):
                    latest = _cboe_post_close(client, through)
            failed = False
        except (httpx.HTTPError, ValueError, InvalidOperation, LookupError, TypeError) as exc:
            logger.warning("Cboe post-close turnover unavailable: %s", exc)
        finally:
            with self.lock:
                if (
                    latest is not None
                    and latest.as_of <= now
                    and (self.snapshot is None or latest.as_of >= self.snapshot.as_of)
                ):
                    self.snapshot = latest
                self.failed, self.checked_day = failed, through
                self.expires_at = monotonic() + (
                    MARKET_VOLUME_RETRY_SECONDS if failed else CBOE_SUMMARY_CACHE_SECONDS
                )
                self.pending = None
                done.set()


def _hk_board_archives(client: httpx.Client, archive: str) -> Iterator[dict[date, _TradingTotals]]:
    catalog = client.get(f"{HKEX_STATS_ORIGIN}{archive}.json").raise_for_status().json()
    for entry in catalog[:HKEX_VOLUME_ARCHIVE_LIMIT]:
        path = entry["url"]
        if not re.fullmatch(re.escape(archive) + r"_\d{4}_\d{4}\.json", path):
            raise ValueError("Unexpected HKEX volume archive")
        report = client.get(HKEX_STATS_ORIGIN + path).raise_for_status().json()
        table = report["tables"][0]
        headers = {cell["text"]: cell["col"] for cell in table["header"]}
        day_col = headers["Year/Month/Day"]
        volume_col = headers["Total trading volume<br/>(Shares)"]
        turnover_col = headers["Total trading value<br/>(HKD)"]
        rows: dict[int, dict[int, str]] = defaultdict(dict)
        for cell in table["body"]:
            if cell["col"] in (day_col, volume_col, turnover_col):
                rows[cell["row"]][cell["col"]] = cell["text"]
        history: dict[date, _TradingTotals] = {}
        for row in rows.values():
            day = datetime.strptime(row[day_col], "%Y/%m/%d").date()
            quantity = row.get(volume_col)
            amount = row.get(turnover_col)
            if quantity and quantity != "-" and amount and amount != "-":
                history[day] = _TradingTotals(
                    _nonnegative_decimal(quantity), _nonnegative_decimal(amount)
                )
        yield history


def _hk_archive_volumes(client: httpx.Client) -> dict[date, _TradingTotals]:
    main: dict[date, _TradingTotals] = {}
    gem: dict[date, _TradingTotals] = {}
    archives = zip_longest(
        _hk_board_archives(client, HKEX_VOLUME_ARCHIVE),
        _hk_board_archives(client, HKEX_VOLUME_ARCHIVE + "_gem"),
        fillvalue=dict[date, _TradingTotals](),
    )
    # 两板独立分卷和发布，仅在共同日期不足时才读取上一卷。
    for main_dates, gem_dates in archives:
        main.update(main_dates)
        gem.update(gem_dates)
        if len(main.keys() & gem.keys()) >= MARKET_VOLUME_SESSIONS:
            break
    return {day: main[day] + gem[day] for day in main.keys() & gem.keys()}


def _hk_daily_volume(client: httpx.Client, day: date) -> _TradingTotals | None:
    code = day.strftime("%y%m%d")
    total = _TradingTotals()
    for path in HKEX_DAILY_REPORTS:
        # 完整日报含数万条成交明细，只读开头的市场摘要，即使源站忽略 Range 也限量读取。
        headers = {
            "Range": f"bytes=0-{HKEX_REPORT_HEADER_BYTES - 1}",
            "Accept-Encoding": "identity",
        }
        with client.stream("GET", HKEX_DAILY_QUOTES + path.format(day=code), headers=headers) as r:
            if r.status_code == HTTPStatus.NOT_FOUND:
                return None
            r.raise_for_status()
            # 消费完 206 短响应可复用连接；忽略 Range 的上游仅消费首块。
            if (
                r.status_code == HTTPStatus.PARTIAL_CONTENT
                and r.headers.get("content-encoding", "identity") == "identity"
                and r.headers.get("content-length") == str(HKEX_REPORT_HEADER_BYTES)
            ):
                prefix = r.read()
            else:
                prefix = next(r.iter_bytes(chunk_size=HKEX_REPORT_HEADER_BYTES), b"")
        header = prefix.decode("latin-1")
        if "NO TRADING" in header.upper() and "Today's Turnover:" not in header:
            return None
        quantity = re.search(r"^\(Shares\):[ \t]*([\d,]+)[ \t]*\r?$", header, re.MULTILINE)
        amount = re.search(r"^\(HK\$\):[ \t]*([\d,]+(?:\.\d+)?)[ \t]*\r?$", header, re.MULTILINE)
        if (
            not quantity
            or not amount
            or not re.search(rf"^\s*\d+/{code}\s*$", header, re.MULTILINE)
        ):
            raise ValueError("Missing or misdated HKEX daily market highlights")
        total += _TradingTotals(_nonnegative_decimal(quantity[1]), _nonnegative_decimal(amount[1]))
    return total


def _hk_volumes(
    client: httpx.Client, today: date, previous: MarketTradingHistory | None, limit: int
) -> dict[date, _TradingTotals]:
    # 短窗口只需最近的日报，长窗口再用月档补齐历史。
    history = _hk_archive_volumes(client) if limit > MARKET_VOLUME_PREVIEW_SESSIONS else {}
    calendar = client.get(HKEX_DAILY_CALENDAR).raise_for_status().text
    codes = re.findall(r"""href=['"][^'"]*/d(\d{6})e\.htm['"]""", calendar, re.IGNORECASE)
    if not codes:
        raise ValueError("Missing HKEX daily report calendar")
    archive_end = max(history, default=date.min)
    dates = {datetime.strptime(code, "%y%m%d").date() for code in codes}
    dates_to_check = iter(
        sorted((day for day in dates if archive_end < day <= today), reverse=True)
    )
    # 已发布的日报复用至月档接管，扩展窗口时只取缺少的日期。
    daily = (
        {p.trade_date: _TradingTotals(p.volume, p.turnover) for p in previous.points}
        if previous
        else {}
    )
    count = 0
    with ThreadPoolExecutor(max_workers=HKEX_VOLUME_WORKERS) as workers:
        while batch := list(islice(dates_to_check, limit - count)):
            missing = [day for day in batch if day not in daily]
            for day, quantity in zip(
                missing, workers.map(partial(_hk_daily_volume, client), missing), strict=True
            ):
                if quantity is not None:
                    daily[day] = quantity
            for day in batch:
                if day in daily:
                    history[day] = daily[day]
                    count += 1
    return history


def _cn_volume_file(client: httpx.Client, now: datetime, period: str) -> dict[date, _TradingTotals]:
    url = THS_ALL_A_SERIES_URL.format(period=period)
    raw = client.get(url).raise_for_status().text.strip().removesuffix(";")
    prefix = f"quotebridge_v4_line_bk_{THS_ALL_A_CODE}_01_{period}("
    if not raw.startswith(prefix) or not raw.endswith(")"):
        raise ValueError("Unexpected all-A series")
    # 只解析固定沪深京全 A 序列中的 JSON，不执行上游脚本。
    payload = json.loads(raw[len(prefix) : -1])
    records = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(records, str):
        raise ValueError("Invalid all-A volume history")
    history: dict[date, _TradingTotals] = {}
    for record in records.split(";"):
        if not record:
            continue
        fields = record.split(",")
        if len(fields) < 7:
            raise ValueError("Missing all-A trading totals")
        day = date.fromisoformat(fields[0])
        if period != "last" and str(day.year) != period:
            raise ValueError("Unexpected year in all-A archive")
        if day < now.date() or (day == now.date() and now.time() >= CN_MARKET_CLOSE):
            # 全 A 日线的第六列是股数，第七列是人民币成交额。
            history[day] = _TradingTotals(
                _nonnegative_decimal(fields[5]), _nonnegative_decimal(fields[6])
            )
    return history


def _cn_volumes(client: httpx.Client, now: datetime) -> dict[date, _TradingTotals]:
    try:
        recent = _cn_volume_file(client, now, "last")
        if recent:
            return recent
    except (httpx.HTTPError, ValueError, InvalidOperation) as exc:
        logger.info("All-A rolling series unavailable, reading annual archive: %s", exc)

    # 滚动文件偶发 404，年档保留同一全 A 序列的交易日和成交统计。
    history: dict[date, _TradingTotals] = {}
    for year in (now.year, now.year - 1):
        try:
            history.update(_cn_volume_file(client, now, str(year)))
        except httpx.HTTPStatusError as exc:
            # 元旦休市时新年文件可能尚未发布，仍可展示上年最后的交易日。
            if (
                year == now.year
                and now.month == 1
                and exc.response.status_code == HTTPStatus.NOT_FOUND
            ):
                continue
            raise
        if len(history) >= MARKET_VOLUME_SESSIONS:
            break
        if year == now.year and not history and now.month != 1:
            raise ValueError("Empty current all-A archive")
    if not history:
        raise ValueError("No published all-A volumes")
    return history


@dataclass
class _MarketCache:
    pending: Event | None = None
    lock: Lock = field(default_factory=Lock)
    expires_at: float = 0
    requested: int = 0
    response: MarketTradingHistory | None = None


class MarketVolumeService:
    def __init__(self, store: "AppConfigRepository | None" = None) -> None:
        self._store = store
        self._markets = {market: _MarketCache() for market in VolumeMarket}
        self._us_close = _CboeCloseCache()

    def _restore_cn_snapshot(self) -> MarketTradingHistory | None:
        if self._store is None:
            return None
        try:
            raw = self._store.get_system_value(CN_TRADING_SNAPSHOT_KEY)
            if raw:
                saved = MarketTradingHistory.model_validate_json(raw)
                if (
                    saved.market == VolumeMarket.CN
                    and saved.currency == MARKET_CURRENCIES[VolumeMarket.CN]
                    and len(saved.points) == MARKET_VOLUME_SESSIONS
                    and (saved.source, saved.source_url) == VOLUME_SOURCES[VolumeMarket.CN]
                ):
                    return saved
        except (SQLAlchemyError, ValueError) as exc:
            logger.warning("Unable to read saved all-A volumes: %s", exc)
        return None

    def _save_cn_snapshot(self, response: MarketTradingHistory) -> None:
        # 只把完整的已公布窗口写入应用数据库，容器重启后仍能展示上次数据。
        if self._store is None or len(response.points) != MARKET_VOLUME_SESSIONS:
            return
        try:
            self._store.set_system_value(CN_TRADING_SNAPSHOT_KEY, response.model_dump_json())
        except SQLAlchemyError as exc:
            logger.warning("Unable to save all-A volumes: %s", exc)

    def get_history(
        self, market: VolumeMarket, limit: int = MARKET_VOLUME_SESSIONS
    ) -> MarketVolumeResponse:
        return MarketVolumeResponse.model_validate(self._history(market, limit))

    def get_turnover(
        self, market: VolumeMarket, limit: int = MARKET_VOLUME_SESSIONS
    ) -> MarketTurnoverResponse:
        history = MarketTurnoverResponse.model_validate(self._history(market, limit))
        if market == VolumeMarket.US:
            return self._us_close.supplement(history, limit)
        return history

    def _history(self, market: VolumeMarket, limit: int) -> MarketTradingHistory:
        if not 1 <= limit <= MARKET_VOLUME_SESSIONS:
            raise ValueError("Invalid market volume history length")
        cache = self._markets[market]
        while True:
            with cache.lock:
                requested = (
                    max(cache.requested, limit)
                    if market == VolumeMarket.HK
                    else MARKET_VOLUME_SESSIONS
                )
                current = cache.response
                extend = current is not None and not current.stale and requested > cache.requested
                expired = monotonic() >= cache.expires_at
                pending = cache.pending
                if not expired and not extend and pending is None:
                    if current is None:
                        raise MarketVolumeUnavailableError(market.value)
                    break
                leader = pending is None
                if pending is None:
                    pending = cache.pending = Event()
                # 热缓存立即返回原采集时间与 stale 标记；只有首次加载或扩展历史必须等结果。
                if current is not None and not extend:
                    if leader:
                        _refresh_pool.submit(
                            self._refresh_history, market, requested, cache, pending
                        )
                    current = current.model_copy(update={"stale": True})
                    break
            if leader:
                self._refresh_history(market, requested, cache, pending)
            else:
                pending.wait()
        if len(current.points) <= limit:
            return current
        return current.model_copy(update={"points": current.points[-limit:]})

    def _refresh_history(
        self, market: VolumeMarket, requested: int, cache: _MarketCache, done: Event
    ) -> None:
        response = None
        try:
            response = self._load(market, requested)
            if not response.points and cache.response and cache.response.points:
                raise ValueError("Missing published market volumes")
            if market == VolumeMarket.CN:
                self._save_cn_snapshot(response)
        except (
            httpx.HTTPError,
            ValueError,
            InvalidOperation,
            LookupError,
            TypeError,
            csv.Error,
        ) as exc:
            logger.warning("Market volume unavailable for %s: %s", market, exc)
            response = None
        finally:
            previous = cache.response
            if response is None and previous is None and market == VolumeMarket.CN:
                previous = self._restore_cn_snapshot()
            with cache.lock:
                if response is None:
                    cache.response = (
                        previous.model_copy(update={"stale": True}) if previous else None
                    )
                    cache.expires_at = monotonic() + MARKET_VOLUME_RETRY_SECONDS
                else:
                    cache.response, cache.requested = response, requested
                    cache.expires_at = monotonic() + MARKET_VOLUME_CACHE_SECONDS
                cache.pending = None
                done.set()

    def _load(self, market: VolumeMarket, limit: int) -> MarketTradingHistory:
        now = datetime.now(UTC)
        with httpx.Client(timeout=MARKET_VOLUME_TIMEOUT_SECONDS, follow_redirects=True) as client:
            if market == VolumeMarket.US:
                volumes = _us_volumes(client, now.astimezone(ZoneInfo(US_MARKET_TIMEZONE)).date())
            elif market == VolumeMarket.HK:
                volumes = _hk_volumes(
                    client,
                    now.astimezone(ZoneInfo("Asia/Hong_Kong")).date(),
                    self._markets[market].response,
                    limit,
                )
            else:
                volumes = _cn_volumes(client, now.astimezone(ZoneInfo("Asia/Shanghai")))
        source, url = VOLUME_SOURCES[market]
        return MarketTradingHistory(
            market=market,
            currency=MARKET_CURRENCIES[market],
            source=source,
            source_url=url,
            points=[
                MarketTradingPoint(
                    trade_date=day, volume=volumes[day].volume, turnover=volumes[day].turnover
                )
                for day in sorted(volumes)[-limit:]
            ],
        )
