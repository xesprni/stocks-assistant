import tempfile
import unittest
from decimal import Decimal
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.core.portfolio.service import PortfolioService
from app.core.portfolio.valuation import portfolio_quote
from app.core.serialization import to_payload
from app.schemas.market import QuoteItem, SessionQuote
from app.schemas.portfolio import PortfolioItemCreate, PortfolioItemUpdate, PortfolioSellRequest


class FakeLongbridge:
    def __init__(self, ctx):
        self.ctx = ctx

    def _quote_context(self, settings=None):
        return self.ctx


class FakeQuoteContext:
    def quote(self, symbols):
        self.symbols = symbols
        return [
            SimpleNamespace(
                symbol="MSFT.US",
                last_done="120",
                prev_close="100",
                currency="USD",
            )
        ]

    def calc_indexes(self, symbols, indexes):
        self.calc_symbols = symbols
        return [SimpleNamespace(symbol="MSFT.US", pe_ttm_ratio="31.5")]


@pytest.mark.parametrize(
    ("latest", "expected_price", "expected_change", "expected_rate"),
    [
        ("post_market_quote", "112.123", "12.123", "12.12%"),
        ("overnight_quote", "108", "-2", "-1.82%"),
        ("pre_market_quote", "113", "3", "2.73%"),
        ("regular", "110", "10.00", "10.00%"),
    ],
)
def test_us_holdings_use_latest_trade_and_daily_baseline(
    tmp_path, latest, expected_price, expected_change, expected_rate
):
    quotes = {
        "post_market_quote": SimpleNamespace(last_done="112.123", prev_close="110", timestamp=3),
        "overnight_quote": SimpleNamespace(last_done="108", prev_close="112.123", timestamp=2),
        "pre_market_quote": SimpleNamespace(last_done="113", prev_close="108", timestamp=1),
    }
    if latest != "regular":
        quotes[latest].timestamp = 5
    ctx = FakeQuoteContext()
    ctx.quote = lambda _: [
        SimpleNamespace(symbol="MSFT.US", last_done="110", prev_close="100", timestamp=4, **quotes)
    ]
    service = PortfolioService(str(tmp_path))
    service.longbridge = FakeLongbridge(ctx)
    service.add_item(
        PortfolioItemCreate(market="US", symbol="MSFT.US", shares="10", cost_price="80")
    )
    result = service.list_items("US")
    row = result.items[0]
    assert (row.current_price, row.change_value, row.change_rate) == (
        expected_price,
        expected_change,
        expected_rate,
    )
    assert result.valuation_complete
    assert row.stock_value == result.total_assets == f"{Decimal(expected_price) * 10:.2f}"


@pytest.mark.parametrize(
    ("price", "stamp"),
    [
        (None, 5),
        ("NaN", 5),
        ("0", 5),
        ("-2", 5),
        ("111", None),
        ("111", 3),
        ("111", 4),
        ("111", 10**12),
    ],
)
def test_invalid_or_older_extended_trade_keeps_regular_quote(price, stamp):
    regular = QuoteItem(
        symbol="MSFT.US",
        timestamp=4,
        last_done="110",
        overnight_quote=SessionQuote(last_done=price, timestamp=stamp),
    )
    assert portfolio_quote(regular) is regular


@pytest.mark.parametrize("symbol", ["700.HK", "600000.SH"])
def test_non_us_holdings_keep_regular_quote(symbol):
    regular = QuoteItem(
        symbol=symbol,
        timestamp=4,
        last_done="110",
        post_market_quote=SessionQuote(last_done="112", timestamp=5),
    )
    assert portfolio_quote(regular) is regular


def test_extended_trade_can_value_shares_without_a_daily_reference():
    quote = QuoteItem(
        symbol="MSFT.US",
        post_market_quote=SessionQuote(last_done="112", prev_close="110", timestamp=5),
    )
    selected = portfolio_quote(quote)
    assert selected.last_done == "112"
    assert selected.change_value is None
    assert selected.change_rate is None


class PortfolioServiceTest(unittest.TestCase):
    def test_list_items_enriches_market_value_position_and_pnl(self):
        with tempfile.TemporaryDirectory() as tmp:
            ctx = FakeQuoteContext()
            service = PortfolioService(tmp)
            service.longbridge = FakeLongbridge(ctx)
            to_payload(service.save_settings("US", "10000"))
            to_payload(
                service.add_item(
                    PortfolioItemCreate(
                        market="US",
                        symbol="msft.us",
                        name="Microsoft",
                        shares="10",
                        cost_price="80",
                        note="core",
                    )
                )
            )

            result = to_payload(service.list_items("US"))

        self.assertEqual(ctx.symbols, ["MSFT.US"])
        item = result["items"][0]
        self.assertEqual(item["current_price"], "120")
        self.assertEqual(item["stock_value"], "1200.00")
        self.assertEqual(item["position_ratio"], "10.71%")
        self.assertEqual(item["pnl_ratio"], "50.00%")
        self.assertEqual(item["pe_ttm_ratio"], "31.5")
        self.assertEqual(item["change_rate"], "20.00%")
        self.assertEqual(result["total_assets"], "11200.00")
        self.assertEqual(result["cash_ratio"], "89.29%")

    def test_partial_quote_response_uses_cost_basis_and_marks_valuation_incomplete(self):
        with tempfile.TemporaryDirectory() as tmp:
            service = PortfolioService(tmp)
            service.longbridge = FakeLongbridge(FakeQuoteContext())
            to_payload(service.save_settings("US", "100"))
            to_payload(
                service.add_item(
                    PortfolioItemCreate(market="US", symbol="MSFT.US", shares="10", cost_price="80")
                )
            )
            to_payload(
                service.add_item(
                    PortfolioItemCreate(market="US", symbol="AAPL.US", shares="5", cost_price="80")
                )
            )

            result = to_payload(service.list_items("US"))

        items = {item["symbol"]: item for item in result["items"]}
        self.assertEqual("1700.00", result["total_assets"])
        self.assertFalse(result["valuation_complete"])
        self.assertEqual(["AAPL.US"], result["unpriced_symbols"])
        self.assertIn("cost basis was used", result["quote_error"])
        self.assertEqual("cost", items["AAPL.US"]["valuation_price_source"])
        self.assertEqual("400.00", items["AAPL.US"]["stock_value"])
        self.assertIsNone(items["AAPL.US"]["pnl_ratio"])

    def test_invalid_numeric_and_market_symbol_updates_are_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            service = PortfolioService(tmp)
            with self.assertRaisesRegex(ValueError, "total_capital"):
                to_payload(service.save_settings("US", "typo"))
            with self.assertRaises(ValidationError):
                PortfolioItemCreate(market="US", symbol="AAPL.US", shares="oops", cost_price="100")
            with self.assertRaisesRegex(ValueError, "does not match market"):
                to_payload(
                    service.add_item(
                        PortfolioItemCreate(
                            market="H", symbol="AAPL.US", shares="1", cost_price="1"
                        )
                    )
                )

            item = to_payload(
                service.add_item(
                    PortfolioItemCreate(market="US", symbol="AAPL.US", shares="1", cost_price="100")
                )
            )
            with self.assertRaisesRegex(ValueError, "explicit matching symbol"):
                to_payload(service.update_item(item["id"], PortfolioItemUpdate(market="H")))

    def test_sell_item_reduces_shares_increases_cash_and_records_transaction(self):
        with tempfile.TemporaryDirectory() as tmp:
            service = PortfolioService(tmp)
            to_payload(service.save_settings("US", "100"))
            item = to_payload(
                service.add_item(
                    PortfolioItemCreate(
                        market="US",
                        symbol="msft.us",
                        name="Microsoft",
                        shares="10",
                        cost_price="80",
                        note="core",
                    )
                )
            )

            result = to_payload(
                service.sell_item(
                    item["id"], PortfolioSellRequest(shares="4", price="120", note=" trim ")
                )
            )
            transactions = to_payload(service.list_transactions("US"))["transactions"]

        self.assertEqual(result["item"]["shares"], "6")
        self.assertEqual(result["total_capital"], "580")
        self.assertEqual(len(transactions), 1)
        self.assertEqual(transactions[0]["side"], "sell")
        self.assertEqual(transactions[0]["symbol"], "MSFT.US")
        self.assertEqual(transactions[0]["shares"], "4")
        self.assertEqual(transactions[0]["price"], "120")
        self.assertEqual(transactions[0]["amount"], "480.00")
        self.assertEqual(transactions[0]["realized_pnl"], "160.00")
        self.assertEqual(transactions[0]["note"], "trim")


if __name__ == "__main__":
    unittest.main()
