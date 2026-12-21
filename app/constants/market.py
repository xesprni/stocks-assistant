"""market 领域常量的唯一定义。"""

from datetime import time
from enum import StrEnum
from typing import Literal

US_MARKET_TIMEZONE = "America/New_York"
INTRADAY_MARKETS = {
    "US": ("US", US_MARKET_TIMEZONE),
    "HK": ("HK", "Asia/Hong_Kong"),
    "SH": ("CN", "Asia/Shanghai"),
    "SZ": ("CN", "Asia/Shanghai"),
    "SG": ("SG", "Asia/Singapore"),
}


class VolumeMarket(StrEnum):
    US = "US"
    HK = "HK"
    CN = "CN"


MARKET_VOLUME_SESSIONS = 20
MARKET_VOLUME_PREVIEW_SESSIONS = 5
MARKET_VOLUME_CACHE_SECONDS = 3600
MARKET_VOLUME_RETRY_SECONDS = 60
MARKET_VOLUME_TIMEOUT_SECONDS = 10
CBOE_VOLUME_CSV = (
    "https://cdn.cboe.com/resources/us/equities/market-statistics/"
    "historical-market-volume/market_history_{year}.csv"
)
CBOE_MARKET_SUMMARY_URL = "https://www.cboe.com/us/equities/market_share/market/all/"
CBOE_SUMMARY_CACHE_SECONDS = 300
US_REGULAR_CLOSE = time(16)
US_OVERNIGHT_OPEN = time(20)
US_PRE_MARKET_OPEN = time(4)
US_REGULAR_OPEN = time(9, 30)
US_OVERNIGHT_CLOSE = time(3, 50)
US_HALF_DAY_CLOSE = time(13)
US_HALF_DAY_POST_CLOSE = time(17)
# 一次覆盖常规交易的 390 分钟及可能单列的收盘分钟。
US_REGULAR_MINUTE_COUNT = 391
# 向前取日 K 时，起始日自身也可能在返回结果内。
PREVIOUS_CLOSE_BAR_COUNT = 2
# 历史分时用实际成交分钟划分时段，短暂缺一两根 K 线仍视为同一时段。
HISTORICAL_INTRADAY_PERIOD_GAP_SECONDS = 5 * 60


class QuoteSession(StrEnum):
    REGULAR = "intraday"
    PRE = "pre"
    POST = "post"
    OVERNIGHT = "overnight"


HKEX_STATS_ORIGIN = "https://www.hkex.com.hk"
HKEX_VOLUME_ARCHIVE = "/eng/stat/smstat/mthbull/rpt_data_statistics_archive_trading_data"
HKEX_VOLUME_ARCHIVE_LIMIT = 2
HKEX_DAILY_QUOTES = HKEX_STATS_ORIGIN + "/eng/stat/smstat/dayquot"
HKEX_DAILY_CALENDAR = HKEX_DAILY_QUOTES + "/qtn.asp"
HKEX_DAILY_REPORTS = ("/d{day}e.htm", "/GEM/e_G{day}.htm")
HKEX_REPORT_HEADER_BYTES = 8192
HKEX_VOLUME_WORKERS = 4
THS_ALL_A_CODE = "883957"
THS_ALL_A_SERIES_URL = f"https://d.10jqka.com.cn/v4/line/bk_{THS_ALL_A_CODE}/01/{{period}}.js"
CN_TRADING_SNAPSHOT_KEY = "market.trading.cn"
CN_MARKET_CLOSE = time(15)
type MarketCurrency = Literal["USD", "HKD", "CNY"]
MARKET_CURRENCIES: dict[VolumeMarket, MarketCurrency] = {
    VolumeMarket.US: "USD",
    VolumeMarket.HK: "HKD",
    VolumeMarket.CN: "CNY",
}
VOLUME_SOURCES = {
    VolumeMarket.US: (
        "Cboe",
        "https://www.cboe.com/markets/us/equities/market-statistics/historical-market-volume",
    ),
    VolumeMarket.HK: ("HKEX", HKEX_DAILY_CALENDAR),
    VolumeMarket.CN: ("同花顺", f"https://q.10jqka.com.cn/thshy/detail/code/{THS_ALL_A_CODE}/"),
}

DEFAULT_INDICES = [
    {"symbol": "HSI.HK", "name": "恒生指数", "enabled": True},
    {"symbol": "HSCEI.HK", "name": "国企指数", "enabled": True},
    {"symbol": ".SPX.US", "name": "S&P 500", "enabled": True},
    {"symbol": ".NDX.US", "name": "纳斯达克100", "enabled": True},
    {"symbol": ".DJI.US", "name": "道琼斯", "enabled": True},
    {"symbol": "000001.SH", "name": "上证综指", "enabled": True},
    {"symbol": "000300.SH", "name": "沪深300", "enabled": True},
]

DEFAULT_CONFIG = {
    "indices": DEFAULT_INDICES,
    "refresh_interval": 60,
}

RETIRED_DASHBOARD_INDEX_SYMBOLS = frozenset({".SOX.US", "SOX.US", "SOX"})

SYMBOL_ALIASES = {
    # Longbridge 对部分指数会返回带前导点的 symbol，配置和结果统一归一成无前导点格式。
    ".HSI.HK": "HSI.HK",
    ".HSCEI.HK": "HSCEI.HK",
    ".HSTECH.HK": "HSTECH.HK",
    ".HSCFI.HK": "HSCFI.HK",
    ".HSHCI.HK": "HSHCI.HK",
}

SUPPORTED_INDICATORS = (
    "VOL",
    "MA",
    "EMA",
    "MACD",
    "KDJ",
    "RSI",
    "CCI",
    "WR",
    "DMI",
    "OSC",
    "BOLL",
    "BBIBOLL",
)

DEFAULT_PARAMS = {
    "vol_periods": [5, 10, 20],
    "ma_periods": [5, 10, 20, 30, 60],
    "ema_periods": [5, 10, 20, 30, 60],
    "macd_fast": 12,
    "macd_slow": 26,
    "macd_signal": 9,
    "kdj_period": 9,
    "rsi_periods": [6, 12, 24],
    "cci_period": 14,
    "wr_periods": [10, 14],
    "dmi_period": 14,
    "osc_period": 10,
    "osc_signal_period": 6,
    "boll_period": 20,
    "boll_std": 2.0,
    "bbiboll_ma_periods": [3, 6, 12, 24],
    "bbiboll_std_period": 11,
    "bbiboll_std": 6.0,
}

_INDICATOR_ALIASES = {
    "VOLUME": "VOL",
    "VOLMA": "VOL",
    "MOVINGAVERAGE": "MA",
    "SMA": "MA",
    "EXPONENTIALMOVINGAVERAGE": "EMA",
    "WILLIAMSR": "WR",
    "WILLIAMS": "WR",
    "W%R": "WR",
    "DIRECTIONALMOVEMENTINDEX": "DMI",
    "BOLLINGER": "BOLL",
    "BOLLINGERBANDS": "BOLL",
    "BBI_BOLL": "BBIBOLL",
    "BBI-BOLL": "BBIBOLL",
}

WATCHLIST_QUOTE_FIELDS = (
    "last_done",
    "prev_close",
    "open",
    "high",
    "low",
    "volume",
    "turnover",
    "change_value",
    "change_rate",
    "timestamp",
    "pre_market_quote",
    "post_market_quote",
    "overnight_quote",
    "active_session",
)

# 仅对打开详情的标的一次性查询。报价缺失时仍能展示计算指标中的成交数据。
STOCK_METRIC_INDEXES = (
    "LastDone",
    "ChangeValue",
    "ChangeRate",
    "Volume",
    "Turnover",
    "TurnoverRate",
    "VolumeRatio",
    "Amplitude",
    "CapitalFlow",
    "PeTtmRatio",
    "PbRatio",
    "DividendRatioTtm",
    "TotalMarketValue",
    "FiveMinutesChangeRate",
    "FiveDayChangeRate",
    "TenDayChangeRate",
    "HalfYearChangeRate",
    "YtdChangeRate",
)
MAX_METRICS_SYMBOL_LENGTH = 32


DEFAULT_CANDLESTICK_COUNT = 200
MAX_CANDLESTICK_COUNT = 1000
DEFAULT_TRADE_COUNT = 50
MAX_TRADE_COUNT = 500
DEFAULT_TECHNICAL_BAR_COUNT = 300
DEFAULT_TECHNICAL_SERIES_LIMIT = 120
TEMPERATURE_MARKETS = frozenset({"US", "HK", "CN", "SG"})
MARKET_TEMPERATURE_PATH = "/v1/quote/market_temperature"
TEMPERATURE_MAX = 100
TEMPERATURE_RETRY_DELAYS_SECONDS = (1.0, 2.0)
TEMPERATURE_RETRY_JITTER_SECONDS = 0.25


DEFAULT_REFRESH_INTERVAL = 60
MAX_REFRESH_INTERVAL = 3600


DEFAULT_SYMBOL_SEARCH_LIMIT = 10
MAX_SYMBOL_SEARCH_LIMIT = 20
