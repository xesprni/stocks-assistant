import json
import tempfile
import unittest
from datetime import date, datetime, time, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from zoneinfo import ZoneInfo

from app.constants.longbridge import API_RATE_LIMIT_CODE, TOKEN_EXPIRED_CODE
from app.constants.market import TEMPERATURE_RETRY_DELAYS_SECONDS, TEMPERATURE_RETRY_JITTER_SECONDS
from app.core.market.errors import LongbridgeTokenExpiredError, LongbridgeUnavailableError
from app.core.market.service import MarketService
from app.core.serialization import to_payload


class FakeQuoteContext:
    def __init__(self):
        self.requested_symbols = []
        self.candlestick_args = None
        self.history_args = None
        self.intraday_args = None
        self.capital_flow_symbol = None
        self.trades_args = None
        self.depth_symbol = None
        self.trading_days_args = None
        self.calc_indexes_args = None

    def quote(self, symbols):
        self.requested_symbols = symbols
        return [
            SimpleNamespace(
                symbol="HSI.HK",
                timestamp=datetime(2026, 1, 2, 9, 30),
                last_done="10",
                prev_close="8",
                open=None,
                high=None,
                low=None,
                volume=None,
                turnover=None,
                trade_status="TradeStatus.Normal",
                pre_market_quote=SimpleNamespace(
                    timestamp=datetime(2026, 1, 2, 9, 0),
                    last_done="9",
                    prev_close="8",
                    high="9.2",
                    low="8.9",
                    volume="100",
                    turnover="900",
                ),
                post_market_quote=None,
                overnight_quote=None,
            )
        ]

    def candlesticks(self, symbol, period, count, adjust_type, *args):
        self.candlestick_args = (
            symbol,
            str(period),
            count,
            str(adjust_type),
            [str(arg) for arg in args],
        )
        return [
            SimpleNamespace(
                timestamp=datetime(2026, 1, 2, 9, 30),
                open=str(10 + index),
                high=str(12 + index),
                low=str(9 + index),
                close=str(11 + index),
                volume=str(1000 + index),
                turnover=str(11000 + index),
                trade_session="TradeSession.Intraday",
            )
            for index in range(max(1, min(count, 80)))
        ]

    def history_candlesticks_by_date(self, symbol, period, adjust_type, start, end, *args):
        self.history_args = (
            symbol,
            str(period),
            str(adjust_type),
            start,
            end,
            [str(arg) for arg in args],
        )
        return [
            SimpleNamespace(
                timestamp=datetime(2026, 1, 1),
                open="8",
                high="11",
                low="7",
                close="10",
                volume="900",
                turnover="9000",
            )
        ]

    def intraday(self, symbol, *args):
        self.intraday_args = (symbol, [str(arg) for arg in args])
        return [
            SimpleNamespace(
                timestamp=datetime(2026, 1, 2, 9, 30),
                price="10",
                volume="100",
                turnover="1000",
                avg_price="10",
            ),
            SimpleNamespace(
                timestamp=datetime(2026, 1, 2, 9, 31),
                price="11",
                volume="200",
                turnover="2200",
                avg_price="10.5",
            ),
        ]

    def capital_flow(self, symbol):
        self.capital_flow_symbol = symbol
        return [
            SimpleNamespace(timestamp=datetime(2026, 1, 2, 9, 31), inflow="-2000"),
            SimpleNamespace(timestamp=datetime(2026, 1, 2, 9, 30), inflow="1000"),
        ]

    def trades(self, symbol, count):
        self.trades_args = (symbol, count)
        return [
            SimpleNamespace(
                timestamp=datetime(2026, 1, 2, 9, 31),
                price="11",
                volume="200",
                direction="TradeDirection.Up",
                trade_type="odd_lot",
                trade_session="TradeSession.Intraday",
            )
        ]

    def depth(self, symbol):
        self.depth_symbol = symbol
        return SimpleNamespace(
            bids=[SimpleNamespace(position=1, price="10.9", volume="100", order_num=2)],
            asks=[SimpleNamespace(position=1, price="11.1", volume="120", order_num=3)],
        )

    def trading_days(self, market, begin, end):
        self.trading_days_args = (str(market), begin, end)
        return SimpleNamespace(
            trading_days=[date(2026, 1, 2)], half_trading_days=[date(2026, 1, 5)]
        )

    def calc_indexes(self, symbols, indexes):
        self.calc_indexes_args = (symbols, [str(index) for index in indexes])
        return [
            SimpleNamespace(symbol="HSI.HK", last_done="10", change_rate="2.5", pe_ttm_ratio=None)
        ]


class FakeMarketContext:
    def market_status(self):
        return SimpleNamespace(
            market_time=[
                SimpleNamespace(
                    market="Market.US",
                    trade_status="TradeStatus.Normal",
                    timestamp=datetime(2026, 1, 2, 9, 30),
                    delay_trade_status="TradeStatus.Normal",
                    delay_timestamp=datetime(2026, 1, 2, 9, 29),
                    sub_status="subscribed",
                    delay_sub_status="delayed",
                )
            ]
        )


class FakeMarketService(MarketService):
    def __init__(self, workspace_dir: str, quote_context: FakeQuoteContext, market_context=None):
        super().__init__(workspace_dir)
        self.fake_quote_context = quote_context
        self.fake_market_context = market_context or FakeMarketContext()

    def _quote_context(self, settings=None):
        return self.fake_quote_context

    def _market_context(self, settings=None):
        return self.fake_market_context


class MarketServiceConfigTest(unittest.TestCase):
    def test_historical_intraday_matches_exchange_date_session_and_previous_close(self):
        zone = ZoneInfo("America/New_York")
        opening = datetime(2026, 11, 27, 9, 30, tzinfo=zone)
        day = opening.date()

        def minute(stamp, price, kind="Intraday"):
            return SimpleNamespace(
                timestamp=stamp,
                close=str(price),
                volume=10,
                turnover=str(price * 10),
                trade_session=f"TradeSession.{kind}",
            )

        ctx = Mock()
        ctx.history_candlesticks_by_date.return_value = [
            minute(opening.replace(hour=12, minute=59), 105),
            minute(opening, 99),
            minute(opening, 101),
            minute(opening.replace(hour=13), 110, "Post"),
            minute(opening + timedelta(days=3), 108),
        ]
        ctx.history_candlesticks_by_offset.return_value = [
            minute(opening, 105),
            minute(opening - timedelta(days=2), 98),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            service = FakeMarketService(tmp, ctx)
            chart = service.get_historical_intraday("aapl.us", day)
        args = ctx.history_candlesticks_by_date.call_args.args
        self.assertEqual(
            tuple(map(str, args)),
            (
                "AAPL.US",
                "Period.Min_1",
                "AdjustType.NoAdjust",
                str(day),
                str(day),
                "TradeSessions.Intraday",
            ),
        )
        offset = ctx.history_candlesticks_by_offset.call_args.args
        self.assertEqual(
            (str(offset[1]), str(offset[2]), *offset[3:]),
            (
                "Period.Day",
                "AdjustType.NoAdjust",
                False,
                2,
                datetime.combine(day, time.min),
            ),
        )
        self.assertEqual(chart.trading_date, day)
        assert chart.session is not None
        self.assertEqual(chart.session.time_zone, zone.key)
        self.assertEqual(chart.prev_close, "98")
        self.assertEqual([b.price for b in chart.bars], ["101", "105"])
        self.assertEqual([b.avg_price for b in chart.bars], ["101", "103"])
        ctx.quote.assert_not_called()
        ctx.intraday.assert_not_called()
        ctx.trading_session.assert_not_called()

    def test_historical_intraday_handles_empty_day_and_missing_reference(self):
        zone = ZoneInfo("Asia/Hong_Kong")
        opening = datetime(2026, 11, 30, 9, 30, tzinfo=zone)
        ctx = Mock()
        ctx.history_candlesticks_by_date.return_value = []
        with tempfile.TemporaryDirectory() as tmp:
            service = FakeMarketService(tmp, ctx)
            empty = service.get_historical_intraday("0700.hk", opening.date())
            self.assertEqual(
                (empty.symbol, empty.trading_date, empty.bars),
                (
                    "700.HK",
                    opening.date(),
                    [],
                ),
            )
            ctx.history_candlesticks_by_offset.assert_not_called()
            ctx.history_candlesticks_by_date.return_value = [
                SimpleNamespace(timestamp=opening, close="10", volume=100, turnover="1000"),
            ]
            ctx.history_candlesticks_by_offset.side_effect = RuntimeError("no daily history")
            chart = service.get_historical_intraday("0700.hk", opening.date())
            assert chart.session is not None
            self.assertEqual(chart.session.time_zone, zone.key)
            self.assertEqual([bar.price for bar in chart.bars], ["10"])
            self.assertIsNone(chart.prev_close)
            ctx.history_candlesticks_by_date.side_effect = RuntimeError("history unavailable")
            with self.assertRaisesRegex(LongbridgeUnavailableError, "history unavailable"):
                service.get_historical_intraday("0700.hk", opening.date())
        ctx.quote.assert_not_called()
        ctx.intraday.assert_not_called()

    def test_historical_cn_intraday_fills_missing_turnover_and_preserves_lunch_break(self):
        zone = ZoneInfo("Asia/Shanghai")
        morning = datetime(2026, 11, 30, 9, 30, tzinfo=zone)
        afternoon = datetime(2026, 11, 30, 13, 0, tzinfo=zone)
        ctx = Mock()
        ctx.history_candlesticks_by_date.return_value = [
            SimpleNamespace(timestamp=morning, close="10", volume="100", turnover="0"),
            SimpleNamespace(
                timestamp=morning + timedelta(minutes=1), close="11", volume="100", turnover="0"
            ),
            SimpleNamespace(timestamp=afternoon, close="12", volume="100", turnover="0"),
        ]
        ctx.history_candlesticks_by_offset.return_value = []
        with tempfile.TemporaryDirectory() as tmp:
            chart = FakeMarketService(tmp, ctx).get_historical_intraday("600519.SH", morning.date())

        assert chart.session is not None
        self.assertEqual(chart.session.time_zone, zone.key)
        self.assertEqual([bar.avg_price for bar in chart.bars], ["10", "10.5", "11"])
        self.assertEqual(
            [(period.opens_at, period.closes_at) for period in chart.session.periods],
            [
                (int(morning.timestamp()), int((morning + timedelta(minutes=1)).timestamp())),
                (int(afternoon.timestamp()), int(afternoon.timestamp())),
            ],
        )

    def test_one_day_extends_friday_regular_with_post_and_sunday_night_until_monday_open(self):
        zone = ZoneInfo("America/New_York")
        friday = datetime(2026, 11, 27, 9, 30, tzinfo=zone)
        sunday_night = datetime(2026, 11, 29, 20, 0, tzinfo=zone)
        pre = datetime(2026, 11, 30, 4, 0, tzinfo=zone)
        opening = pre.replace(hour=9, minute=30)
        previous = SimpleNamespace(
            timestamp=friday - timedelta(days=2), close="98", turnover="980", volume=10
        )
        start = SimpleNamespace(timestamp=friday, close="101", turnover="1010", volume=10)
        close = SimpleNamespace(
            timestamp=friday.replace(hour=12, minute=59),
            close="105",
            turnover="1050",
            volume=10,
            trade_session="TradeSession.Intraday",
        )
        post_open = SimpleNamespace(
            timestamp=friday.replace(hour=13, minute=0),
            close="105.25",
            trade_session="TradeSession.Post",
        )
        post_end = SimpleNamespace(
            timestamp=friday.replace(hour=16, minute=59),
            close="105.50",
            trade_session="TradeSession.Post",
        )
        night_candle = SimpleNamespace(
            timestamp=sunday_night, close="106", trade_session="TradeSession.Overnight"
        )
        night = SimpleNamespace(timestamp=sunday_night, price="106", avg_price="106")
        before = SimpleNamespace(timestamp=pre, price="107", avg_price="107")
        ctx = Mock()
        ctx.quote.return_value = [
            SimpleNamespace(
                symbol="SKHY.US", timestamp=close.timestamp, last_done="105", prev_close="100"
            )
        ]
        ctx.candlesticks.side_effect = [
            [previous, start, close],
            [close, post_open, post_end, night_candle],
        ]
        ctx.intraday.return_value = [night]
        with tempfile.TemporaryDirectory() as tmp:
            service = FakeMarketService(tmp, ctx)
            chart = service.get_intraday_from_regular_open("skhy.us")
            self.assertEqual(chart.trading_date, friday.date())
            self.assertEqual(chart.prev_close, "100")
            self.assertEqual(
                [b.price for b in chart.bars], ["101", "105", "105.25", "105.50", "106"]
            )
            self.assertEqual(
                [b.trade_session for b in chart.bars],
                ["intraday", "intraday", "post", "post", "overnight"],
            )
            self.assertEqual(chart.bars[1].avg_price, "103")
            self.assertEqual(chart.bars[-1].avg_price, "106")
            assert chart.session is not None
            self.assertEqual(
                [p.opens_at for p in chart.session.periods],
                [int(t.timestamp()) for t in (friday, post_open.timestamp, sunday_night)],
            )
            ctx.history_candlesticks_by_date.assert_not_called()
            # 盘前只返回盘前点，近期全时段 K 线又截掉了盘后开头，须按周五补回。
            ctx.intraday.return_value = [before]
            recent = [
                post_end,
                night_candle,
                SimpleNamespace(timestamp=pre, close="107", trade_session="TradeSession.Pre"),
            ]
            ctx.candlesticks.side_effect = [[previous, start, close], recent] * 2
            ctx.history_candlesticks_by_date.return_value = [close, post_open, post_end]
            before_open = service.get_intraday_from_regular_open("SKHY.US")
            self.assertEqual([b.price for b in before_open.bars], [b.price for b in chart.bars])
            self.assertEqual(
                ctx.history_candlesticks_by_date.call_args.args[3:5], (friday.date(), friday.date())
            )
            result = service.get_intraday_from_regular_open(
                "SKHY.US", since=int(sunday_night.timestamp())
            )
            self.assertEqual([b.price for b in result.bars], ["106"])
            self.assertEqual(result.trading_date, friday.date())
            # 新的常规时段有首笔成交后切换窗口，只接上这一天自己的盘后。
            regular = SimpleNamespace(timestamp=opening, price="110")
            post = SimpleNamespace(timestamp=opening.replace(hour=16, minute=0), price="114")
            ctx.intraday.side_effect = lambda symbol, *sessions: (
                [night, before, regular, post] if sessions else [regular]
            )
            ctx.candlesticks.reset_mock()
            ctx.quote.return_value = [
                SimpleNamespace(
                    symbol="SKHY.US", timestamp=opening, last_done="110", prev_close="105"
                )
            ]
            next_day = service.get_intraday_from_regular_open("SKHY.US")
            self.assertEqual(next_day.trading_date, opening.date())
            self.assertEqual([b.price for b in next_day.bars], ["110", "114"])
            self.assertEqual([b.trade_session for b in next_day.bars], ["intraday", "post"])
            self.assertEqual(next_day.prev_close, "105")
            ctx.candlesticks.assert_not_called()

    def test_one_day_recovers_scoped_minutes_when_only_the_night_feed_is_live(self):
        zone = ZoneInfo("America/New_York")
        opening = datetime(2026, 11, 30, 9, 30, tzinfo=zone)
        post = opening.replace(hour=16)
        night = opening.replace(hour=20)
        ctx = Mock()
        ctx.quote.return_value = [
            SimpleNamespace(
                symbol="AAPL.US",
                timestamp=opening,
                prev_close="100",
                last_done="102",
            )
        ]
        ctx.intraday.side_effect = lambda symbol, *sessions: (
            [SimpleNamespace(timestamp=night, price="106")] if sessions else []
        )
        ctx.candlesticks.side_effect = RuntimeError("recent candles unavailable")
        ctx.history_candlesticks_by_date.return_value = [
            SimpleNamespace(timestamp=opening, close="102", trade_session="TradeSession.Intraday"),
            SimpleNamespace(timestamp=post, close="104", trade_session="TradeSession.Post"),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            chart = FakeMarketService(tmp, ctx).get_intraday_from_regular_open("AAPL.US")
        self.assertEqual(chart.trading_date, opening.date())
        self.assertEqual(
            [(bar.trade_session, bar.price) for bar in chart.bars],
            [
                ("intraday", "102"),
                ("post", "104"),
                ("overnight", "106"),
            ],
        )

    def test_night_without_a_regular_anchor_leaves_the_one_day_chart_empty(self):
        night = datetime(2026, 11, 30, 21, 30, tzinfo=ZoneInfo("America/New_York"))
        ctx = Mock()
        ctx.quote.return_value = []
        ctx.intraday.side_effect = lambda symbol, *sessions: (
            [SimpleNamespace(timestamp=night, price="134.42")] if sessions else []
        )
        ctx.candlesticks.side_effect = RuntimeError("no minute history")
        with tempfile.TemporaryDirectory() as tmp:
            chart = FakeMarketService(tmp, ctx).get_intraday_from_regular_open("SKHY.US")
        self.assertIsNone(chart.trading_date)
        self.assertEqual(chart.bars, [])

    def test_secondary_quote_requires_a_trade_in_the_current_exchange_session(self):
        zone = ZoneInfo("America/New_York")
        monday = datetime(2026, 11, 30, 0, 0, tzinfo=zone)
        ctx = Mock()
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("app.core.market.longbridge_data.datetime", wraps=datetime) as clock,
        ):
            service = FakeMarketService(tmp, ctx)
            for now, tick, field, expected in [
                (
                    monday.replace(hour=1),
                    monday - timedelta(hours=3),
                    "overnight_quote",
                    "overnight",
                ),
                (
                    monday.replace(hour=3, minute=50),
                    monday.replace(hour=3),
                    "overnight_quote",
                    None,
                ),
                (monday.replace(hour=4), monday.replace(hour=4), "pre_market_quote", "pre"),
                (
                    monday.replace(hour=9, minute=30),
                    monday.replace(hour=9),
                    "pre_market_quote",
                    None,
                ),
                (monday.replace(hour=21), monday.replace(hour=20), "overnight_quote", "overnight"),
                (monday.replace(hour=21), monday - timedelta(hours=3), "overnight_quote", None),
                (
                    monday - timedelta(days=2, hours=2),
                    monday - timedelta(days=2, hours=3),
                    "overnight_quote",
                    None,
                ),
            ]:
                with self.subTest(now=now, tick=tick):
                    clock.now.return_value = now
                    ctx.quote.return_value = [
                        SimpleNamespace(
                            symbol="AAPL.US",
                            last_done="100",
                            **{
                                field: SimpleNamespace(
                                    timestamp=tick, last_done="101", prev_close="99"
                                )
                            },
                        )
                    ]
                    q = service._fetch_quotes(["AAPL.US"])[0]
                    self.assertEqual(q.last_done, "100")
                    self.assertEqual(
                        q.active_session.trade_session if q.active_session else None, expected
                    )

        # 真正的半日市在 13:00 至 17:00 展示盘后，避免旧快照延续到晚间。
        class Clock(datetime):
            current = datetime(2026, 11, 27, 13, 15, tzinfo=zone)

            @classmethod
            def now(cls, tz=None):
                return cls.current.astimezone(tz)

        half = Clock.current.date()
        ctx.trading_days.return_value = SimpleNamespace(trading_days=[], half_trading_days=[half])
        ctx.quote.return_value = [
            SimpleNamespace(
                symbol="AAPL.US",
                post_market_quote=SimpleNamespace(timestamp=Clock.current, last_done="101"),
            )
        ]
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("app.core.market.longbridge_data.datetime", Clock),
        ):
            service = FakeMarketService(tmp, ctx)
            q = service._fetch_quotes(["AAPL.US"])[0]
            assert q.active_session is not None
            self.assertEqual(q.active_session.trade_session, "post")
            self.assertEqual(
                q.active_session.closes_at,
                int(Clock.current.replace(hour=17, minute=0).timestamp()),
            )
            Clock.current = Clock.current.replace(hour=17)
            self.assertIsNone(service._fetch_quotes(["AAPL.US"])[0].active_session)
            ctx.trading_days.assert_called_once()

    def test_full_us_chart_keeps_one_trading_day_across_midnight_and_quotes_separate(self):
        zone = ZoneInfo("America/New_York")
        opening = datetime(2026, 12, 1, 9, 30, tzinfo=zone)
        evening = opening.replace(hour=20, minute=0) - timedelta(days=1)
        midnight = opening.replace(hour=0, minute=0)
        moments = [
            evening - timedelta(minutes=1),
            evening,
            midnight,
            opening.replace(hour=4, minute=0),
            opening,
            opening.replace(hour=16, minute=0),
        ]
        ctx = Mock()
        ctx.intraday.return_value = [
            SimpleNamespace(timestamp=t, price=str(i + 100)) for i, t in enumerate(moments)
        ]
        ctx.trading_session.return_value = [
            SimpleNamespace(
                market="US",
                trade_sessions=[
                    SimpleNamespace(trade_session=kind, begin_time=start, end_time=end)
                    for kind, start, end in [
                        ("Overnight", time(20), time(3, 50)),
                        ("Pre", time(4), time(9, 30)),
                        ("Intraday", time(9, 30), time(16)),
                        ("Post", time(16), time(20)),
                    ]
                ],
            )
        ]
        ctx.quote.return_value = [
            SimpleNamespace(
                symbol="AAPL.US",
                last_done="104",
                prev_close="100",
                timestamp=opening,
                post_market_quote=SimpleNamespace(last_done="105", prev_close="104"),
                overnight_quote=SimpleNamespace(last_done="101", prev_close=None),
            )
        ]
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("app.core.market.longbridge_data.datetime", wraps=datetime) as clock,
        ):
            clock.now.return_value = opening
            service = FakeMarketService(tmp, ctx)
            chart = service.get_intraday("AAPL.US", trade_sessions="all", include_session=True)
            self.assertEqual(chart.trading_date, opening.date())
            self.assertEqual(
                [bar.trade_session for bar in chart.bars],
                ["overnight", "overnight", "pre", "intraday", "post"],
            )
            assert chart.session is not None
            self.assertEqual(chart.session.periods[0].opens_at, int(evening.timestamp()))
            self.assertEqual(
                chart.session.periods[0].closes_at,
                int(midnight.replace(hour=3, minute=50).timestamp()),
            )
            assert chart.quote is not None
            self.assertEqual(chart.quote.change_rate, "4.00%")
            assert chart.quote.post_market_quote is not None
            self.assertEqual(chart.quote.post_market_quote.change_rate, "0.96%")
            assert chart.quote.overnight_quote is not None
            self.assertIsNone(chart.quote.overnight_quote.change_rate)
            self.assertIsNone(chart.quote.pre_market_quote)
            self.assertEqual(ctx.intraday.call_count, 1)
            self.assertEqual(str(ctx.intraday.call_args.args[1]), "TradeSessions.All")
            delta = service.get_intraday(
                "AAPL.US",
                since=int(opening.timestamp()),
                trade_sessions="all",
                include_session=True,
            )
            self.assertIsNone(delta.session)
            self.assertEqual([bar.trade_session for bar in delta.bars], ["intraday", "post"])
            self.assertEqual(ctx.intraday.call_count, 2)
            ctx.trading_session.assert_called_once()
            next_night = evening + timedelta(days=1)
            ctx.intraday.return_value.append(SimpleNamespace(timestamp=next_night, price="111"))
            rollover = service.get_intraday(
                "AAPL.US",
                since=int(moments[-1].timestamp()),
                trade_sessions="all",
                include_session=True,
            )
            self.assertEqual(rollover.trading_date, next_night.date() + timedelta(days=1))
            self.assertEqual([bar.price for bar in rollover.bars], ["111"])
            self.assertEqual(rollover.prev_close, "104")

    def test_historical_half_day_uses_regular_minutes_and_missing_extended_feed_falls_back(self):
        zone = ZoneInfo("America/New_York")
        opening = datetime(2026, 11, 27, 9, 30, tzinfo=zone)
        regular = SimpleNamespace(timestamp=opening, price="110")
        after = SimpleNamespace(timestamp=opening.replace(hour=13, minute=0), price="115")
        ctx = Mock()
        ctx.quote.return_value = []
        ctx.intraday.side_effect = [[regular, after], [regular]]
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("app.core.market.longbridge_data.datetime", wraps=datetime) as clock,
        ):
            clock.now.return_value = opening + timedelta(days=2)
            service = FakeMarketService(tmp, ctx)
            chart = service.get_intraday("AAPL.US", trade_sessions="all", include_session=True)
            self.assertEqual([bar.trade_session for bar in chart.bars], ["intraday", "post"])
            ctx.trading_session.assert_not_called()
            for unavailable in ([], RuntimeError("no extended feed")):
                ctx.intraday.side_effect = [unavailable, [regular]]
                chart = service.get_intraday("AAPL.US", trade_sessions="all", include_session=True)
                self.assertEqual([bar.trade_session for bar in chart.bars], ["intraday"])
                self.assertEqual(chart.trading_date, opening.date())
            clock.now.return_value = opening.replace(hour=13, minute=1)
            ctx.trading_session.return_value = []
            ctx.intraday.side_effect = [[regular, after], [regular]]
            chart = service.get_intraday("AAPL.US", trade_sessions="all", include_session=True)
            self.assertEqual([bar.trade_session for bar in chart.bars], ["intraday", None])
            ctx.quote.return_value = [
                SimpleNamespace(
                    symbol="AAPL.US", post_market_quote=SimpleNamespace(timestamp=after.timestamp)
                )
            ]
            ctx.intraday.side_effect = [[regular, after], [regular]]
            chart = service.get_intraday("AAPL.US", trade_sessions="all", include_session=True)
            self.assertEqual([bar.trade_session for bar in chart.bars], ["intraday", "post"])

    def test_intraday_chart_uses_exchange_day_and_sessions_only_on_first_load_or_rollover(self):
        zone = ZoneInfo("America/New_York")
        opening = datetime(2026, 11, 27, 9, 30, tzinfo=zone)
        closing = opening.replace(hour=13, minute=0)
        bar = SimpleNamespace(timestamp=opening, price="127.410", avg_price="127.461")
        pre = SimpleNamespace(
            trade_session="TradeSession.Pre", begin_time=time(4), end_time=time(9, 30)
        )
        regular = SimpleNamespace(
            trade_session="TradeSession.Intraday",
            begin_time=opening.time(),
            end_time=closing.time(),
        )
        ctx = Mock()
        ctx.quote.return_value = [SimpleNamespace(prev_close="119.500")]
        ctx.intraday.return_value = [bar]
        ctx.trading_session.return_value = [
            SimpleNamespace(market="Market.HK", trade_sessions=[regular]),
            SimpleNamespace(market="Market.US", trade_sessions=[pre, regular]),
        ]
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("app.core.market.longbridge_data.datetime", wraps=datetime) as clock,
        ):
            service = FakeMarketService(tmp, ctx)
            clock.now.return_value = opening
            first = service.get_intraday("SKHY.US", include_session=True)
            self.assertEqual(first.prev_close, "119.500")
            assert first.session is not None
            self.assertEqual(first.session.time_zone, zone.key)
            self.assertEqual(
                [(p.opens_at, p.closes_at) for p in first.session.periods],
                [(int(opening.timestamp()), int(closing.timestamp()))],
            )
            ctx.trading_session.assert_called_once_with()
            update = service.get_intraday(
                "SKHY.US", since=int(opening.timestamp()), include_session=True
            )
            self.assertIsNone(update.session)
            self.assertEqual(update.bars[0].price, "127.410")
            self.assertIsNone(service.get_intraday("SKHY.US").session)
            ctx.trading_session.assert_called_once_with()

            ctx.trading_session.side_effect = RuntimeError("schedule unavailable")
            rollover = service.get_intraday(
                "SKHY.US",
                since=int((opening - timedelta(days=1)).timestamp()),
                include_session=True,
            )
            assert rollover.session is not None
            self.assertEqual(rollover.session.periods, [])
            self.assertEqual(rollover.bars, first.bars)
            clock.now.return_value = opening + timedelta(days=1)
            stale = service.get_intraday("SKHY.US", include_session=True)
            assert stale.session is not None
            self.assertEqual(stale.session.periods, [])
            self.assertEqual(ctx.trading_session.call_count, 2)

    def test_temperature_normalizes_cn_and_preserves_source_timestamp_and_zero(self):
        quote = FakeQuoteContext()
        settings = SimpleNamespace(app_language="zh")
        when = 1796021701
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("app.core.market.longbridge_data.create_http_client") as factory,
        ):
            service = FakeMarketService(tmp, quote)
            for market, field, value in (
                ("CN", "updated_at", when),
                (" cn ", "updated_at", str(when)),
                ("SH", "timestamp", when),
                ("sz", "timestamp", str(when)),
                ("A", "updated_at", when),
            ):
                factory.return_value.request.return_value = {
                    "temperature": 0,
                    "valuation": 12,
                    "sentiment": 0,
                    "description": None,
                    field: value,
                }
                result = service.get_market_temperature(market, settings=settings)
                factory.assert_called_with(settings)
                factory.return_value.request.assert_called_with(
                    "GET",
                    "/v1/quote/market_temperature?market=CN",
                    headers={"Accept-Language": "zh-CN"},
                )
                self.assertEqual(
                    (result.market, result.source, result.temperature), ("CN", "longbridge", 0)
                )
                self.assertEqual(
                    (result.valuation, result.sentiment, result.updated_at),
                    (12, 0, when),
                )
            for market in ("eu", "Crypto"):
                with self.assertRaises(ValueError):
                    service.get_market_temperature(market)
            self.assertEqual(quote.requested_symbols, [])

    def test_temperature_uses_only_official_readings_for_hk_and_cn(self):
        quote = FakeQuoteContext()
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("app.core.market.longbridge_data.create_http_client") as factory,
        ):
            service = FakeMarketService(tmp, quote)
            request = factory.return_value.request
            for market, temperature, valuation, sentiment in (
                ("HK", 55, 38, 73),
                ("CN", 61, 67, 56),
            ):
                with self.subTest(market=market):
                    request.side_effect = None
                    request.return_value = {
                        "temperature": temperature,
                        "valuation": valuation,
                        "sentiment": sentiment,
                        "description": "适中且保持稳定",
                        "updated_at": "1796044806",
                    }
                    result = service.get_market_temperature(market.lower())
                    self.assertEqual((result.source, result.market), ("longbridge", market))
                    self.assertEqual(
                        request.call_args.args[1], f"/v1/quote/market_temperature?market={market}"
                    )
                    self.assertEqual(
                        (result.temperature, result.valuation, result.sentiment),
                        (temperature, valuation, sentiment),
                    )
                    self.assertEqual(result.updated_at, 1796044806)

                    for empty in (None, {}, {"temperature": None}):
                        request.return_value = empty
                        self.assertIsNone(service.get_market_temperature(market).temperature)
                    for bad_score in (-1, 101):
                        request.return_value = {"temperature": bad_score}
                        with self.assertRaises(LongbridgeUnavailableError):
                            service.get_market_temperature(market)
                    request.side_effect = RuntimeError("upstream unavailable")
                    with self.assertRaises(LongbridgeUnavailableError):
                        service.get_market_temperature(market)
                    self.assertEqual(quote.requested_symbols, [])

    def test_temperature_retries_rate_limit_within_a_bound_and_preserves_auth_errors(self):
        class OpenAPIError(Exception):
            def __init__(self, code):
                self.code = code

        limited = OpenAPIError(API_RATE_LIMIT_CODE)
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("app.core.market.longbridge_data.create_http_client") as factory,
            patch("app.core.market.longbridge_data.sleep") as wait,
        ):
            service = FakeMarketService(tmp, FakeQuoteContext())
            request = factory.return_value.request
            request.side_effect = [limited, {"temperature": 61, "updated_at": "1796044806"}]
            result = service.get_market_temperature("CN")
            self.assertEqual((result.temperature, result.source), (61, "longbridge"))
            self.assertEqual(request.call_count, 2)
            self.assertEqual(request.call_args_list[0], request.call_args_list[1])
            wait.assert_called_once()

            request.reset_mock()
            wait.reset_mock()
            request.side_effect = limited
            with self.assertRaises(LongbridgeUnavailableError):
                service.get_market_temperature("HK")
            self.assertEqual(request.call_count, 1 + len(TEMPERATURE_RETRY_DELAYS_SECONDS))
            for call, delay in zip(
                wait.call_args_list, TEMPERATURE_RETRY_DELAYS_SECONDS, strict=True
            ):
                self.assertGreaterEqual(call.args[0], delay)
                self.assertLessEqual(call.args[0], delay + TEMPERATURE_RETRY_JITTER_SECONDS)

            request.reset_mock()
            wait.reset_mock()
            request.side_effect = OpenAPIError(TOKEN_EXPIRED_CODE)
            with self.assertRaises(LongbridgeTokenExpiredError):
                service.get_market_temperature("HK")
            request.assert_called_once()
            wait.assert_not_called()

    def test_capital_flow_omits_missing_samples_and_preserves_exact_zero(self):
        quote = FakeQuoteContext()
        quote.capital_flow = Mock(
            return_value=[
                SimpleNamespace(timestamp=4, inflow="0.000"),
                SimpleNamespace(timestamp=None, inflow="10"),
                SimpleNamespace(timestamp=1, inflow=None),
                SimpleNamespace(timestamp=2, inflow="-123456789012345.6789"),
            ]
        )
        with tempfile.TemporaryDirectory() as tmp:
            result = FakeMarketService(tmp, quote).get_capital_flow("00700.hk")
        quote.capital_flow.assert_called_once_with("700.HK")
        self.assertEqual([p.inflow for p in result.lines], ["-123456789012345.6789", "0.000"])
        self.assertEqual(result.total, 2)

    def test_get_config_normalizes_legacy_hk_index_symbols(self):
        with tempfile.TemporaryDirectory() as tmp:
            config_path = Path(tmp) / "market_config.json"
            config_path.write_text(
                json.dumps(
                    {
                        "indices": [
                            {"symbol": ".HSI.HK", "name": "恒生指数", "enabled": True},
                            {"symbol": ".HSCEI.HK", "name": "国企指数", "enabled": True},
                            {"symbol": ".HSTECH.HK", "name": "恒生科技指数", "enabled": True},
                        ],
                        "refresh_interval": 30,
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            config = to_payload(MarketService(tmp).get_config())

        self.assertEqual(
            [index["symbol"] for index in config["indices"]],
            ["HSI.HK", "HSCEI.HK", "HSTECH.HK"],
        )
        self.assertEqual(config["refresh_interval"], 30)

    def test_save_config_persists_normalized_symbols(self):
        with tempfile.TemporaryDirectory() as tmp:
            service = MarketService(tmp)

            saved = to_payload(
                service.save_config(
                    {
                        "indices": [
                            {"symbol": ".HSI.HK", "name": "恒生指数", "enabled": True},
                            {"symbol": "hsi.hk", "name": "重复旧配置", "enabled": True},
                        ],
                        "refresh_interval": 45,
                    }
                )
            )

            stored = json.loads(service.config_path.read_text(encoding="utf-8"))

        self.assertEqual(
            saved["indices"], [{"symbol": "HSI.HK", "name": "恒生指数", "enabled": True}]
        )
        self.assertEqual(stored, saved)

    def test_retired_dashboard_index_is_omitted_from_config_and_quote_requests(self):
        with tempfile.TemporaryDirectory() as tmp:
            quotes = FakeQuoteContext()
            service = FakeMarketService(tmp, quotes)
            defaults = service.get_config()
            legacy = {
                "indices": [
                    {"symbol": " .sox.us ", "name": "费半"},
                    {"symbol": ".IXIC.US", "name": "纳指", "enabled": False},
                    "HSI.HK",
                    "SOX.US",
                ],
                "refresh_interval": 30,
            }
            service.config_repository.save(legacy)
            config = service.get_config()
            self.assertEqual(
                [(row.symbol, row.enabled) for row in config.indices],
                [(".IXIC.US", False), ("HSI.HK", True)],
            )
            self.assertEqual(config.refresh_interval, 30)
            service.get_index_quotes()
            self.assertEqual(quotes.requested_symbols, ["HSI.HK"])
            self.assertEqual(service.save_config(legacy), config)
            self.assertEqual(service.config_repository.load(), config.model_dump())

            self.assertEqual(service.save_config({"indices": [".SOX.US"]}), defaults)
            self.assertEqual(service.get_config(), defaults)

    def test_fetch_quotes_normalizes_legacy_symbols_and_metadata_maps(self):
        with tempfile.TemporaryDirectory() as tmp:
            quote_context = FakeQuoteContext()
            service = FakeMarketService(tmp, quote_context)

            quotes = to_payload(
                service._fetch_quotes(
                    [".HSI.HK", "HSI.HK"],
                    name_map={".HSI.HK": "恒生指数"},
                    category_map={".HSI.HK": "HK"},
                )
            )

        self.assertEqual(quote_context.requested_symbols, ["HSI.HK"])
        self.assertEqual(quotes[0]["symbol"], "HSI.HK")
        self.assertEqual(quotes[0]["name"], "恒生指数")
        self.assertEqual(quotes[0]["category"], "HK")
        self.assertEqual(quotes[0]["change_rate"], "25.00%")
        self.assertEqual(quotes[0]["pre_market_quote"]["change_rate"], "12.50%")

    def test_realtime_quotes_return_richer_longbridge_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            quote_context = FakeQuoteContext()
            service = FakeMarketService(tmp, quote_context)

            payload = to_payload(service.get_realtime_quotes([".HSI.HK", "HSI.HK"]))

        self.assertEqual(quote_context.requested_symbols, ["HSI.HK"])
        self.assertEqual(payload["source"], "Longbridge QuoteContext.quote")
        self.assertEqual(payload["total"], 1)
        quote = payload["quotes"][0]
        self.assertEqual(quote["symbol"], "HSI.HK")
        self.assertEqual(quote["trade_status"], "Normal")
        self.assertEqual(quote["pre_market_quote"]["change_rate"], "12.50%")

    def test_candlesticks_supports_minute_period_adjust_and_sessions(self):
        with tempfile.TemporaryDirectory() as tmp:
            quote_context = FakeQuoteContext()
            service = FakeMarketService(tmp, quote_context)

            payload = to_payload(
                service.get_candlesticks(
                    "hsi.hk", "5min", count=1200, adjust_type="none", trade_sessions="all"
                )
            )

        assert quote_context.candlestick_args is not None
        self.assertEqual(quote_context.candlestick_args[0], "HSI.HK")
        self.assertEqual(quote_context.candlestick_args[1], "Period.Min_5")
        self.assertEqual(quote_context.candlestick_args[2], 1000)
        self.assertEqual(quote_context.candlestick_args[3], "AdjustType.NoAdjust")
        self.assertEqual(quote_context.candlestick_args[4], ["TradeSessions.All"])
        self.assertEqual(payload["bars"][0]["trade_session"], "Intraday")

    def test_technical_indicators_calculate_from_longbridge_candlesticks(self):
        with tempfile.TemporaryDirectory() as tmp:
            quote_context = FakeQuoteContext()
            service = FakeMarketService(tmp, quote_context)

            payload = to_payload(
                service.get_technical_indicators(
                    "hsi.hk",
                    "1D",
                    count=60,
                    indicators=["MA", "MACD"],
                    params={"ma_periods": [5]},
                    series_limit=3,
                )
            )

        assert quote_context.candlestick_args is not None
        self.assertEqual(quote_context.candlestick_args[0], "HSI.HK")
        self.assertEqual(payload["symbol"], "HSI.HK")
        self.assertEqual(payload["requested_indicators"], ["MA", "MACD"])
        self.assertEqual(payload["bars_count"], 60)
        self.assertEqual(len(payload["series_timestamps"]), 3)
        self.assertEqual(payload["latest"]["MA"]["ma5"], 68.0)

    def test_history_trades_depth_trading_days_status_and_indicators(self):
        with tempfile.TemporaryDirectory() as tmp:
            quote_context = FakeQuoteContext()
            service = FakeMarketService(tmp, quote_context)

            history = to_payload(
                service.get_history_candlesticks("HSI.HK", start="2026-01-01", end="2026-01-31")
            )
            trades = to_payload(service.get_trades("HSI.HK", count=999))
            depth = to_payload(service.get_depth("HSI.HK"))
            days = to_payload(service.get_trading_days("US", "2026-01-01", "2026-01-31"))
            status = to_payload(service.get_market_status())
            indicators = to_payload(
                service.get_quote_indicators(["HSI.HK"], ["LastDone", "pe_ttm_ratio"])
            )
            capital_flow = to_payload(service.get_capital_flow(".HSI.HK"))

        assert quote_context.history_args is not None
        self.assertEqual(quote_context.history_args[3], date(2026, 1, 1))
        self.assertEqual(history["bars"][0]["close"], "10")
        self.assertEqual(quote_context.trades_args, ("HSI.HK", 500))
        self.assertEqual(trades["trades"][0]["direction"], "Up")
        self.assertEqual(depth["bids"][0]["price"], "10.9")
        assert quote_context.trading_days_args is not None
        self.assertEqual(quote_context.trading_days_args[0], "Market.US")
        self.assertEqual(days["trading_days"], ["2026-01-02"])
        self.assertEqual(status["market_time"][0]["market"], "US")
        assert quote_context.calc_indexes_args is not None
        self.assertEqual(
            quote_context.calc_indexes_args[1], ["CalcIndex.LastDone", "CalcIndex.PeTtmRatio"]
        )
        self.assertEqual(indicators["indicators"][0]["last_done"], "10")
        self.assertEqual(quote_context.capital_flow_symbol, "HSI.HK")
        self.assertEqual(capital_flow["source"], "Longbridge QuoteContext.capital_flow")
        self.assertEqual(capital_flow["total"], 2)
        self.assertEqual([line["inflow"] for line in capital_flow["lines"]], ["1000", "-2000"])


if __name__ == "__main__":
    unittest.main()
