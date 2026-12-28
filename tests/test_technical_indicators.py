import unittest

from app.core.market.technical_indicators import calculate_technical_indicators
from app.core.serialization import to_payload


def _bars(count: int) -> list[dict]:
    bars = []
    for index in range(count):
        close = 100 + index + (index % 3 - 1) * 0.2
        bars.append(
            {
                "timestamp": index + 1,
                "open": close - 0.5,
                "high": close + 1.0,
                "low": close - 1.0,
                "close": close,
                "volume": 1000 + index * 10,
            }
        )
    return bars


class TechnicalIndicatorsTest(unittest.TestCase):
    def test_calculates_common_indicators_and_limits_series(self):
        bars = _bars(80)

        result = to_payload(
            calculate_technical_indicators(
                bars,
                indicators=[
                    "vol",
                    "ma",
                    "ema",
                    "macd",
                    "kdj",
                    "rsi",
                    "cci",
                    "wr",
                    "dmi",
                    "osc",
                    "boll",
                    "bbiboll",
                ],
                params={
                    "vol_periods": [5],
                    "ma_periods": [5],
                    "ema_periods": [5],
                    "wr_periods": [10],
                },
                series_limit=5,
            )
        )

        self.assertEqual(result["bars_count"], 80)
        self.assertEqual(len(result["series_timestamps"]), 5)
        self.assertEqual(result["requested_indicators"][0], "VOL")
        expected_ma5 = sum(float(bar["close"]) for bar in bars[-5:]) / 5
        self.assertEqual(result["latest"]["MA"]["ma5"], round(expected_ma5, 6))
        self.assertIn("ema5", result["latest"]["EMA"])
        self.assertIn("macd", result["latest"]["MACD"])
        self.assertIsNotNone(result["latest"]["KDJ"]["j"])
        self.assertIsNotNone(result["latest"]["RSI"]["rsi6"])
        self.assertIsNotNone(result["latest"]["CCI"]["cci14"])
        self.assertIsNotNone(result["latest"]["WR"]["wr10"])
        self.assertIsNotNone(result["latest"]["DMI"]["adx"])
        self.assertIsNotNone(result["latest"]["OSC"]["osc_pct"])
        self.assertIsNotNone(result["latest"]["BOLL"]["upper"])
        self.assertIsNotNone(result["latest"]["BBIBOLL"]["bbi"])
        self.assertEqual(len(result["series"]["MA"]["ma5"]), 5)

    def test_supports_aliases_and_validates_parameters(self):
        result = to_payload(
            calculate_technical_indicators(
                _bars(30),
                indicators=["volume", "bollinger_bands"],
                params={"boll_period": 10, "boll_std": 2.5},
            )
        )

        self.assertEqual(result["requested_indicators"], ["VOL", "BOLL"])
        self.assertEqual(result["params"]["boll_period"], 10)
        self.assertEqual(result["params"]["boll_std"], 2.5)
        with self.assertRaisesRegex(ValueError, "unsupported technical indicator"):
            to_payload(calculate_technical_indicators(_bars(10), indicators=["DMA"]))
        with self.assertRaisesRegex(ValueError, "macd_fast"):
            to_payload(
                calculate_technical_indicators(_bars(30), params={"macd_fast": 30, "macd_slow": 20})
            )

    def test_formula_parity_with_frontend_indicators(self):
        # 平盘序列：RSI=50、WR=-50、MACD=0、EMA=close。
        flat_bars = [
            {
                "timestamp": idx + 1,
                "open": 10.0,
                "high": 10.0,
                "low": 10.0,
                "close": 10.0,
                "volume": 100,
            }
            for idx in range(20)
        ]
        flat = to_payload(
            calculate_technical_indicators(
                flat_bars,
                indicators=["ema", "macd", "rsi", "wr"],
                params={"ema_periods": [5], "rsi_periods": [6], "wr_periods": [6]},
            )
        )
        self.assertEqual(flat["latest"]["RSI"]["rsi6"], 50.0)
        self.assertEqual(flat["latest"]["WR"]["wr6"], -50.0)
        self.assertEqual(flat["latest"]["MACD"]["macd"], 0.0)
        self.assertEqual(flat["latest"]["EMA"]["ema5"], 10.0)

        # 精确 MACD/WR/EMA 数值与前端 indicators.ts 对齐（histogram = dif - dea，WR ∈ [-100, 0]）。
        sample_bars = [
            {
                "timestamp": idx + 1,
                "open": price,
                "high": price,
                "low": price,
                "close": price,
                "volume": 30,
            }
            for idx, price in enumerate([10.0, 14.0, 8.0])
        ]
        macd_res = to_payload(
            calculate_technical_indicators(
                sample_bars,
                indicators=["macd", "wr", "ema"],
                params={
                    "macd_fast": 2,
                    "macd_slow": 4,
                    "macd_signal": 2,
                    "wr_periods": [3],
                    "ema_periods": [2],
                },
                series_limit=3,
            )
        )
        self.assertAlmostEqual(macd_res["series"]["MACD"]["dif"][1], 16 / 15, places=6)
        self.assertAlmostEqual(macd_res["series"]["MACD"]["macd"][1], 16 / 45, places=6)
        # WR3 on [10, 14, 8] -> hh=14, ll=8, close=8 -> -100.0
        self.assertEqual(macd_res["latest"]["WR"]["wr3"], -100.0)
        # SMA-seeded EMA2: index 0 is None, index 1 is (10+14)/2 = 12, index 2 is 8*(2/3)+12*(1/3)=9.333333
        self.assertIsNone(macd_res["series"]["EMA"]["ema2"][0])
        self.assertEqual(macd_res["series"]["EMA"]["ema2"][1], 12.0)
        self.assertAlmostEqual(macd_res["series"]["EMA"]["ema2"][2], 28 / 3, places=6)


if __name__ == "__main__":
    unittest.main()
