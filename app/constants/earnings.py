"""财报雷达查询边界与计算口径。"""

import re

MAX_RADAR_SYMBOLS = 20
MAX_RADAR_SYMBOL_LENGTH = 24
DEFAULT_RADAR_DAYS = 45
MAX_RADAR_DAYS = 90
RADAR_HISTORY_DAYS = 3 * 366
RADAR_HISTORY_SAMPLES = 12
RADAR_HISTORY_CACHE_TTL_SECONDS = 3600
RADAR_HISTORY_CACHE_MAX_ENTRIES = 256
RADAR_MAX_CONCURRENT_SYMBOLS = 5
RADAR_CALENDAR_CHUNK_DAYS = 30
RADAR_CALENDAR_FAILURE_LIMIT = 3
RADAR_CALENDAR_PAGE_SIZE = 100
RADAR_CALENDAR_SYMBOL_BATCH_SIZE = 10
RADAR_CALENDAR_MAX_PAGES = 100
RADAR_CALENDAR_PATH = "/v1/quote/finance_calendar"
RADAR_OPTION_CHAIN_PATH = "/quote/options/strikes"
RADAR_OPTION_API_NOT_FOUND_CODE = 404000
RADAR_EXPIRY_PROBES = 4
RADAR_OPTION_QUOTE_ATTEMPTS = 2
RADAR_OPTION_TRANSIENT_ERROR_CODES = frozenset({500})
RADAR_OPTION_PERMISSION_DENIED_CODE = 301604
RADAR_MAX_SESSION_GAP_DAYS = 7
RADAR_STALE_QUOTE_DAYS = 3
RADAR_HV_RETURNS = 30
RADAR_TRADING_DAYS = 252
RADAR_PERCENT = 100
RADAR_RATIO_HIGH = 1.5
RADAR_RATIO_ABOVE = 1.15
RADAR_RATIO_NORMAL = 0.85
RADAR_TIMEZONE = "America/New_York"
RADAR_SOURCE = "Longbridge finance_calendar + QuoteContext"
RADAR_SYMBOL_PATTERN = re.compile(r"[A-Z][A-Z0-9.-]*\.US\Z")
RADAR_EVENT_DATE_PATTERN = re.compile(r"(?<!\d)(\d{4})[.-](\d{2})[.-](\d{2})(?!\d)")
RADAR_OPTION_DATE_PATTERN = re.compile(r"[0-9]{8}\Z")
RADAR_MISSING_VALUES = frozenset(
    {"", "-", "--", "待公布", "待公佈", "n/a", "none", "pending", "tba", "tbd"}
)
RADAR_BEFORE_CODES = frozenset({"before", "pre", "bmo"})
RADAR_AFTER_CODES = frozenset({"after", "post", "amc"})
RADAR_BEFORE_LABELS = ("盘前", "盤前", "before market", "before open", "pre market", "premarket")
RADAR_AFTER_LABELS = (
    "盘后",
    "盤後",
    "after market",
    "after close",
    "post market",
    "postmarket",
    "after hours",
)
