from types import SimpleNamespace
from unittest.mock import Mock, call

import pytest
from longbridge.openapi import Market

from app.core.market.errors import LongbridgeUnavailableError
from app.core.market.utils import canonical_symbol
from app.core.watchlist import directory
from app.core.watchlist.service import LongbridgeSearchClient


def security(symbol, cn, hk, en):
    return SimpleNamespace(symbol=symbol, name_cn=cn, name_hk=hk, name_en=en)


@pytest.fixture
def search(monkeypatch):
    listings = {
        "US": [
            security("APLE.US", "", "", "Apple Hospitality REIT"),
            security("BIG.US", "", "", "Big Apple"),
            security("AAPL.US", "苹果", "蘋果", "Apple Inc."),
            security("TCEHY.US", "腾讯控股(ADR)", "騰訊控股(ADR)", "Tencent Holdings ADR"),
        ],
        "HK": [
            security("800.HK", "腾讯示例认购", "騰訊示例認購", "Tencent Call"),
            security("00700.HK", "腾讯控股", "騰訊控股", "Tencent"),
            security("700.HK", "腾讯控股", "騰訊控股", "Tencent"),
        ],
        "CN": [security("600519.SH", "贵州茅台", "貴州茅台", "Kweichow Moutai")],
    }
    ctx = Mock()
    ctx.security_list.side_effect = lambda market: listings[str(market).split(".")[-1]]
    by_symbol = {canonical_symbol(row.symbol): row for rows in listings.values() for row in rows}
    ctx.static_info.side_effect = lambda symbols: [
        by_symbol[symbol] for symbol in reversed(symbols) if symbol in by_symbol
    ]
    ctx.quote.return_value = []
    client = LongbridgeSearchClient()
    monkeypatch.setattr(client, "_quote_context", lambda settings: ctx)
    directory.clear_security_directories()
    yield client, ctx
    directory.clear_security_directories()


def test_names_are_ranked_across_markets_before_bounded_hydration(search):
    client, ctx = search
    results = client.search("  ａＰｐＬｅ  ", None, 2)
    assert [row.symbol for row in results] == ["AAPL.US", "APLE.US"]
    assert results[0].name_cn == "苹果"
    assert results[0].name_en == "Apple Inc."
    ctx.static_info.assert_called_once_with(["AAPL.US", "APLE.US"])
    ctx.quote.assert_called_once_with(["AAPL.US", "APLE.US"])
    assert client.search("腾讯", None, 1)[0].symbol == "700.HK"
    assert client.search("apple inc.", "US", 1)[0].symbol == "AAPL.US"


def test_localized_partial_names_and_market_filter(search):
    client, ctx = search
    for term in ("腾讯", "騰訊", "teNcent"):
        rows = client.search(term, "H", 10)
        assert [row.symbol for row in rows] == ["700.HK", "800.HK"]
        assert all(row.category == "H" for row in rows)
    ctx.security_list.assert_called_once_with(Market.HK)
    assert not client.search("腾讯", "A", 10)
    assert [row.symbol for row in client.search("茅台", None, 1)] == ["600519.SH"]
    assert not client.search("从未上市的公司", None, 10)


def test_qualified_and_numeric_symbols_skip_the_directory(search):
    client, ctx = search
    for query, category, symbol in [
        ("aapl.us", None, "AAPL.US"),
        ("00700", "H", "700.HK"),
        ("600519", None, "600519.SH"),
    ]:
        assert [row.symbol for row in client.search(query, category, 1)] == [symbol]
    assert not client.search("  ", None, 10)
    ctx.security_list.assert_not_called()


def test_catalog_is_cached_per_credential_market_and_expires(search, monkeypatch):
    client, ctx = search
    clock = Mock(return_value=1)
    monkeypatch.setattr(directory, "monotonic", clock)
    first, second = (SimpleNamespace(longbridge_app_key=key) for key in ("first", "second"))
    for settings in (first, first, second):
        assert client.search("苹果", "US", 1, settings)
    assert ctx.security_list.call_args_list == [call(Market.US), call(Market.US)]
    clock.return_value += directory.SECURITY_DIRECTORY_TTL_SECONDS
    assert client.search("蘋果", "US", 1, first)
    assert ctx.security_list.call_count == 3


def test_unavailable_directory_keeps_exact_lookup_and_reports_name_search_failure(search):
    client, ctx = search
    ctx.security_list.side_effect = RuntimeError("Directory unavailable")
    assert client.search("aapl", "US", 1)[0].symbol == "AAPL.US"
    with pytest.raises(LongbridgeUnavailableError, match="Directory unavailable"):
        client.search("苹果", None, 10)


def test_one_unavailable_market_and_missing_quotes_do_not_hide_matches(search):
    client, ctx = search
    ctx.security_list.side_effect = [
        RuntimeError("US directory unavailable"),
        [security("00700.HK", "腾讯控股", "騰訊控股", "Tencent")],
        [],
    ]
    ctx.quote.side_effect = RuntimeError("Quote unavailable")
    (result,) = client.search("腾讯", None, 10)
    assert (result.symbol, result.category, result.last_done) == ("700.HK", "H", None)
