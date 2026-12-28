import json
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from http import HTTPStatus
from unittest.mock import Mock, call
from zoneinfo import ZoneInfo

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import market as market_api
from app.constants.market import HKEX_VOLUME_ARCHIVE, MARKET_VOLUME_CACHE_SECONDS, VolumeMarket
from app.core.app_store import AppStore
from app.core.market import volume
from app.core.security import CurrentUser, get_current_user
from app.schemas.market import MarketTradingHistory, MarketTradingPoint


def test_cboe_aggregates_notional_and_shares_independently_across_year_end():
    def serve(request: httpx.Request) -> httpx.Response:
        if "2026" in request.url.path:
            rows = "2026-01-02,NYSE (N),8,10,100.1234\n2026-01-02,TRF (D),2,3.125000,500"
        else:
            rows = "2025-12-31,NYSE (N),4,5,50"
        header = "Day,Market Participant,Tape A Shares,Total Shares,Total Notional\n"
        return httpx.Response(200, text=header + rows)

    with httpx.Client(transport=httpx.MockTransport(serve)) as client:
        points = volume._us_volumes(client, date(2026, 1, 4))
    assert points == {
        date(2025, 12, 31): volume._TradingTotals(Decimal(5), Decimal(50)),
        date(2026, 1, 2): volume._TradingTotals(Decimal("13.125"), Decimal("600.1234")),
    }


def wait_for_refresh(cache):
    with cache.lock:
        pending = cache.pending
    if pending:
        assert pending.wait(3)


def _cboe_summary(timestamp, turnover, share=1):
    return httpx.Response(
        200,
        json={
            "success": True,
            "data": {
                "type": "market",
                "end_ts": timestamp,
                "total": {"normal": [turnover, share], "integrated": [7, 0.5], "otc": [8, 0.5]},
            },
        },
    )


def test_us_turnover_adds_dated_postclose_and_replaces_it_with_the_official_day(monkeypatch):
    previous, closing = date(2026, 11, 27), date(2026, 11, 30)
    days = [previous - timedelta(days=i) for i in range(40)]
    days = sorted(day for day in days if day.weekday() < 5 and day != date(2026, 11, 26))
    clock = Mock(wraps=datetime)
    now = datetime(2026, 11, 30, 20, 59, tzinfo=UTC)
    clock.now.side_effect = lambda tz: now.astimezone(tz)
    monkeypatch.setattr(volume, "datetime", clock)
    ticks = Mock(return_value=0)
    monkeypatch.setattr(volume, "monotonic", ticks)
    summary = Mock(return_value=_cboe_summary("15:59 30/11/2026", 1234))

    def serve(request):
        if request.url.path.endswith("/all/data/"):
            assert dict(request.url.params) == {
                "bias": "Notional Value",
                "auctions": "y",
                "oddLots": "y",
                "subdollars": "y",
            }
            return summary()
        assert request.url.path.endswith("market_history_2026.csv")
        header = "Day,Market Participant,Total Shares,Total Notional\n"
        return httpx.Response(200, text=header + "\n".join(f"{d},NYSE,15,330" for d in days))

    client_class = httpx.Client
    monkeypatch.setattr(
        volume.httpx, "Client", lambda **_: client_class(transport=httpx.MockTransport(serve))
    )
    service = volume.MarketVolumeService()
    assert service.get_turnover(VolumeMarket.US).points[-1].trade_date == previous
    summary.assert_not_called()
    now = datetime(2026, 12, 1, 0, 55, tzinfo=UTC)
    # 来源延迟或盘中读数不能被当成收盘值，即使香港已是次日。
    assert service.get_turnover(VolumeMarket.US).points[-1].trade_date == previous
    ticks.return_value += volume.CBOE_SUMMARY_CACHE_SECONDS
    summary.return_value = _cboe_summary("19:44 30/11/2026", "1283860902615.691234")
    preliminary = service.get_turnover(VolumeMarket.US)
    assert [p.trade_date for p in preliminary.points] == (days + [closing])[-20:]
    assert preliminary.points[-1].turnover == Decimal("1283860902615.691234")
    assert preliminary.preliminary_as_of is not None
    assert preliminary.preliminary_as_of.isoformat() == "2026-11-30T19:44:00-05:00"
    assert preliminary.source_url == volume.CBOE_MARKET_SUMMARY_URL and not preliminary.stale
    assert service.get_turnover(VolumeMarket.US, 1).points == preliminary.points[-1:]
    assert summary.call_count == 2
    assert service.get_history(VolumeMarket.US).points[-1].trade_date == previous
    ticks.return_value += volume.CBOE_SUMMARY_CACHE_SECONDS
    summary.side_effect = httpx.ReadTimeout("timeout")
    cached = service.get_turnover(VolumeMarket.US)
    assert cached.stale and cached.points == preliminary.points
    wait_for_refresh(service._us_close)
    days.append(closing)
    ticks.return_value += MARKET_VOLUME_CACHE_SECONDS
    assert service.get_turnover(VolumeMarket.US).stale
    wait_for_refresh(service._markets[VolumeMarket.US])
    wait_for_refresh(service._us_close)
    final = service.get_turnover(VolumeMarket.US)
    assert [p.trade_date for p in final.points] == days[-20:]
    assert final.points[-1].turnover == 330 and final.preliminary_as_of is None
    assert not final.stale and final.source_url != preliminary.source_url
    assert summary.call_count in {3, 4}


def test_us_after_rollover_uses_previous_session_and_ignores_empty_holiday_report(monkeypatch):
    # 下一交易日开盘后，实时汇总已换日，仍能按日期取回前一日的盘后初值。
    clock = Mock(wraps=datetime)
    now = datetime(2026, 7, 2, 11, tzinfo=ZoneInfo("America/New_York"))
    clock.now.side_effect = lambda tz: now.astimezone(tz)
    monkeypatch.setattr(volume, "datetime", clock)
    responses = [_cboe_summary("10:40 02/07/2026", 123), _cboe_summary("20:05 01/07/2026", 456)]
    dates = []

    def serve(req):
        dates.append(req.url.params.get("dt"))
        return responses.pop(0)

    client_class = httpx.Client
    monkeypatch.setattr(
        volume.httpx, "Client", lambda **_: client_class(transport=httpx.MockTransport(serve))
    )
    archive = MarketTradingHistory(
        market=VolumeMarket.US,
        currency="USD",
        source="Cboe",
        source_url=volume.VOLUME_SOURCES[VolumeMarket.US][1],
        points=[
            MarketTradingPoint(
                trade_date=date(2026, 6, 30), turnover=Decimal(20), volume=Decimal(2)
            )
        ],
    )
    service = volume.MarketVolumeService()
    monkeypatch.setattr(service, "_load", lambda *_: archive)
    result = service.get_turnover(VolumeMarket.US, 1)
    assert dates == [None, "2026-07-01"]
    assert result.points[0].trade_date == date(2026, 7, 1) and result.points[0].turnover == 456
    assert result.preliminary_as_of is not None
    assert result.preliminary_as_of.isoformat() == "2026-07-01T20:05:00-04:00"
    now = datetime(2026, 7, 3, 17, tzinfo=now.tzinfo)
    responses.append(_cboe_summary("", 0))
    assert service.get_turnover(VolumeMarket.US, 1) == result.model_copy(update={"stale": True})
    wait_for_refresh(service._us_close)
    assert service.get_turnover(VolumeMarket.US, 1) == result


def test_hkex_joins_both_boards_using_hkd_value_and_share_columns():
    def serve(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        board = HKEX_VOLUME_ARCHIVE + ("_gem" if "_gem" in path else "")
        if path == board + ".json":
            return httpx.Response(200, json=[{"url": board + "_2025_2029.json"}])
        days = [("2026/06/01", "0"), ("2026/06/02", "1,012")]
        days.append(("2026/06/03", "999") if "_gem" in path else ("2026/06/04", "999"))
        body = [
            {"row": i, "col": col, "text": text}
            for i, (day, shares) in enumerate(days)
            for col, text in enumerate([day, shares, "6,000"])
        ]
        headers = [
            "Year/Month/Day",
            "Total trading volume<br/>(Shares)",
            "Total trading value<br/>(HKD)",
        ]
        return httpx.Response(
            200,
            json={
                "tables": [
                    {
                        "header": [{"col": col, "text": text} for col, text in enumerate(headers)],
                        "body": list(reversed(body)),
                    }
                ]
            },
        )

    with httpx.Client(transport=httpx.MockTransport(serve)) as client:
        points = volume._hk_archive_volumes(client)
    assert points == {
        date(2026, 6, 1): volume._TradingTotals(Decimal(0), Decimal(12000)),
        date(2026, 6, 2): volume._TradingTotals(Decimal(2024), Decimal(12000)),
    }


def test_hkex_appends_only_matching_published_daily_reports(monkeypatch):
    archive_day = date(2026, 10, 30)
    monkeypatch.setattr(
        volume,
        "_hk_archive_volumes",
        lambda _: {archive_day: volume._TradingTotals(Decimal(120), Decimal(5400))},
    )
    previous = MarketTradingHistory(
        market=VolumeMarket.HK,
        currency="HKD",
        source="HKEX",
        source_url=volume.HKEX_DAILY_CALENDAR,
        points=[
            MarketTradingPoint(
                trade_date=date(2026, 11, 2), volume=Decimal(200), turnover=Decimal(4100)
            )
        ],
    )
    calls = []

    def serve(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("qtn.asp"):
            html = "".join(f"<a href='../dayquot/d2611{n:02}e.htm'>{n}</a>" for n in range(2, 8))
            return httpx.Response(200, text=html)
        calls.append(path)
        assert request.headers["Range"] == f"bytes=0-{volume.HKEX_REPORT_HEADER_BYTES - 1}"
        if "261103" in path:
            return httpx.Response(200, text="Hong Kong Public Holiday, NO TRADING.")
        if "G261104" in path:
            return httpx.Response(404)
        day = "261104" if "261104" in path else "261105"
        shares = "1,001" if "GEM" in path else "299,000"
        report = (
            f"  224/{day}\r\nToday's Turnover:\r\n(HK$): 500\r\n(Shares): {shares}\r\n(Deals): 9"
        )
        return httpx.Response(206, text=report)

    with httpx.Client(transport=httpx.MockTransport(serve)) as client:
        points = volume._hk_volumes(
            client, date(2026, 11, 5), previous, volume.MARKET_VOLUME_SESSIONS
        )
    assert points == {
        archive_day: volume._TradingTotals(Decimal(120), Decimal(5400)),
        date(2026, 11, 2): volume._TradingTotals(Decimal(200), Decimal(4100)),
        date(2026, 11, 5): volume._TradingTotals(Decimal(300001), Decimal(1000)),
    }
    assert all("261102" not in path for path in calls)


def test_all_a_uses_published_cny_turnover_and_waits_for_shanghai_close():
    rows = "20260529,1,1,1,1,0,999;20260601,2,2,2,2,120300,4680000"
    body = "quotebridge_v4_line_bk_883957_01_last(" + json.dumps({"data": rows}) + ");"
    tz = ZoneInfo("Asia/Shanghai")
    with httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200, text=body))) as c:
        assert volume._cn_volumes(c, datetime(2026, 6, 1, 14, 59, tzinfo=tz)) == {
            date(2026, 5, 29): volume._TradingTotals(Decimal(0), Decimal(999))
        }
        assert volume._cn_volumes(c, datetime(2026, 6, 1, 15, tzinfo=tz)) == {
            date(2026, 5, 29): volume._TradingTotals(Decimal(0), Decimal(999)),
            date(2026, 6, 1): volume._TradingTotals(Decimal(120300), Decimal(4680000)),
        }


def _all_a_report(period, days):
    records = ";".join(f"{day:%Y%m%d},1,2,1,2,{shares},999999999" for day, shares in days)
    return httpx.Response(
        200,
        text=f"quotebridge_v4_line_bk_883957_01_{period}(" + json.dumps({"data": records}) + ");",
    )


def test_all_a_homepage_recovers_from_rolling_404_and_keeps_snapshot_across_restart(
    tmp_path, monkeypatch
):
    days = [date(2026, 11, day) for day in range(1, 31) if date(2026, 11, day).weekday() < 5]
    points = [(day, 142438920000 + i) for i, day in enumerate(days)]
    paths = []
    online = True

    def serve(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        paths.append(path)
        if not online or path.endswith("last.js"):
            return httpx.Response(404)
        assert path.endswith("/bk_883957/01/2026.js")
        return _all_a_report("2026", points)

    original_client = httpx.Client
    monkeypatch.setattr(
        volume.httpx, "Client", lambda **_: original_client(transport=httpx.MockTransport(serve))
    )
    clock = Mock(wraps=datetime)
    clock.now.return_value = datetime(2026, 11, 30, 8, tzinfo=UTC)
    monkeypatch.setattr(volume, "datetime", clock)
    store = AppStore(tmp_path / "market.db").config
    service = volume.MarketVolumeService(store)
    monkeypatch.setattr(market_api, "get_market_volume_service", lambda: service)
    app = FastAPI()
    app.include_router(market_api.router, prefix="/api/v1/market")
    app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        "u", "u", "u", (), frozenset({"market:read"}), True
    )
    api_path = "/api/v1/market/turnover?market=CN"
    with TestClient(app) as client:
        res = client.get(api_path)
        assert res.status_code == HTTPStatus.OK
        data = res.json()
        assert data["points"] == [
            {"trade_date": day.isoformat(), "turnover": "999999999"}
            for day, _shares in points[-volume.MARKET_VOLUME_SESSIONS :]
        ]
        assert data["currency"] == "CNY" and not data["stale"]
        legacy = client.get("/api/v1/market/volume?market=CN").json()
        assert legacy["unit"] == "shares" and legacy["points"][-1]["volume"] == str(points[-1][1])
        assert [path.rsplit("/", 1)[1] for path in paths] == ["last.js", "2026.js"]
        online = False
        reopened_store = AppStore(tmp_path / "market.db").config
        service = volume.MarketVolumeService(reopened_store)
        assert client.get(api_path).json() == {**data, "stale": True}
        service = volume.MarketVolumeService()
        assert client.get(api_path).status_code == HTTPStatus.SERVICE_UNAVAILABLE


@pytest.mark.parametrize("new_year_published", [True, False])
def test_all_a_archive_joins_year_end_and_filters_unclosed_session(new_year_published):
    def serve(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("last.js"):
            return httpx.Response(200, text="wrong_callback({})")
        if request.url.path.endswith("2026.js"):
            if not new_year_published:
                return httpx.Response(404)
            return _all_a_report("2026", [(date(2026, 1, 5), 300), (date(2026, 1, 6), 400)])
        assert request.url.path.endswith("2025.js")
        return _all_a_report("2025", [(date(2025, 12, 31), 200)])

    with httpx.Client(transport=httpx.MockTransport(serve)) as client:
        now = datetime(2026, 1, 6, 12, tzinfo=ZoneInfo("Asia/Shanghai"))
        data = volume._cn_volumes(client, now)
        expected = {date(2025, 12, 31): volume._TradingTotals(Decimal(200), Decimal(999999999))}
        if new_year_published:
            expected[date(2026, 1, 5)] = volume._TradingTotals(Decimal(300), Decimal(999999999))
        assert data == expected


def test_hk_preview_downloads_only_recent_reports_and_keeps_the_wider_cache(monkeypatch):
    service = volume.MarketVolumeService()
    days = [date(2026, 11, day) for day in (2, 3, 4, 5, 6, 9, 10)]
    archive = Mock(return_value={days[0]: volume._TradingTotals(Decimal(80), Decimal(900))})
    reports = Mock(return_value=volume._TradingTotals(Decimal(10), Decimal(200)))
    monkeypatch.setattr(volume, "_hk_archive_volumes", archive)
    monkeypatch.setattr(volume, "_hk_daily_volume", reports)
    paths = "".join(f"<a href='/d{day:%y%m%d}e.htm'>" for day in days)
    transport = httpx.MockTransport(lambda _: httpx.Response(200, text=paths))
    client_class = httpx.Client
    monkeypatch.setattr(volume.httpx, "Client", lambda **_: client_class(transport=transport))
    clock = Mock(wraps=datetime)
    clock.now.return_value = datetime(2026, 11, 10, tzinfo=UTC)
    monkeypatch.setattr(volume, "datetime", clock)
    preview = volume.MARKET_VOLUME_PREVIEW_SESSIONS
    short = service.get_turnover(VolumeMarket.HK, preview)
    assert [p.trade_date for p in short.points] == days[-preview:]
    archive.assert_not_called()
    assert reports.call_count == preview
    full = service.get_turnover(VolumeMarket.HK)
    assert [p.trade_date for p in full.points] == days
    assert reports.call_count == len(days) - 1
    assert service.get_turnover(VolumeMarket.HK, 2).points == full.points[-2:]
    assert service.get_turnover(VolumeMarket.HK) == full
    assert full.currency == "HKD" and full.points[0].turnover == 900
    archive.assert_called_once()


def test_volume_route_validates_market_permissions_and_isolates_cached_failures(monkeypatch):
    clock_date = Mock(wraps=datetime)
    clock_date.now.return_value = datetime(2026, 1, 2, 17, tzinfo=ZoneInfo("America/New_York"))
    monkeypatch.setattr(volume, "datetime", clock_date)
    service = volume.MarketVolumeService()
    history = MarketTradingHistory(
        market=VolumeMarket.US,
        currency="USD",
        source="Cboe",
        source_url="https://www.cboe.com",
        points=[
            MarketTradingPoint(
                trade_date=date(2026, 1, 2), volume=Decimal("12.125"), turnover=Decimal("7123.1234")
            )
        ],
    )
    load = Mock(side_effect=[history, ValueError("bad CSV"), httpx.ReadTimeout("timeout"), history])
    monkeypatch.setattr(service, "_load", load)
    clock = Mock(return_value=1)
    monkeypatch.setattr(volume, "monotonic", clock)
    monkeypatch.setattr(market_api, "get_market_volume_service", lambda: service)
    app = FastAPI()
    app.include_router(market_api.router)
    with TestClient(app) as client:
        assert client.get("/volume?market=US").status_code == HTTPStatus.UNAUTHORIZED
        assert client.get("/turnover?market=US").status_code == HTTPStatus.UNAUTHORIZED
        user = CurrentUser("u", "u", "u", (), frozenset(), True)
        app.dependency_overrides[get_current_user] = lambda: user
        assert client.get("/volume?market=US").status_code == HTTPStatus.FORBIDDEN
        assert client.get("/turnover?market=US").status_code == HTTPStatus.FORBIDDEN
        user = CurrentUser("u", "u", "u", (), frozenset({"market:read"}), True)
        assert client.get("/volume?market=AAPL.US").status_code == HTTPStatus.UNPROCESSABLE_ENTITY
        for limit in (0, volume.MARKET_VOLUME_SESSIONS + 1):
            assert (
                client.get(f"/volume?market=US&limit={limit}").status_code
                == HTTPStatus.UNPROCESSABLE_ENTITY
            )
        payload = client.get("/volume?market=US").json()
        assert payload["unit"] == "shares"
        assert payload["points"] == [{"trade_date": "2026-01-02", "volume": "12.125"}]
        assert client.get("/volume?market=US").json() == payload
        cash = client.get("/turnover?market=US").json()
        assert cash["currency"] == "USD" and cash["points"] == [
            {"trade_date": "2026-01-02", "turnover": "7123.1234"}
        ]
        load.assert_called_once_with(VolumeMarket.US, volume.MARKET_VOLUME_SESSIONS)
        clock.return_value += MARKET_VOLUME_CACHE_SECONDS
        assert client.get("/volume?market=US").json() == {**payload, "stale": True}
        assert client.get("/volume?market=HK").status_code == HTTPStatus.SERVICE_UNAVAILABLE
        assert client.get("/volume?market=HK").status_code == HTTPStatus.SERVICE_UNAVAILABLE
        wait_for_refresh(service._markets[VolumeMarket.US])
        clock.return_value += volume.MARKET_VOLUME_RETRY_SECONDS
        assert client.get("/volume?market=US").json() == {**payload, "stale": True}
        wait_for_refresh(service._markets[VolumeMarket.US])
        assert client.get("/volume?market=US").json() == payload
    assert load.call_args_list == [
        call(market, volume.MARKET_VOLUME_SESSIONS)
        for market in (VolumeMarket.US, VolumeMarket.US, VolumeMarket.HK, VolumeMarket.US)
    ]


@pytest.mark.parametrize("value", ["", "-1", "NaN", "Infinity"])
def test_invalid_quantities_never_become_zero(value):
    with pytest.raises((ValueError, ArithmeticError)):
        volume._nonnegative_decimal(value)
