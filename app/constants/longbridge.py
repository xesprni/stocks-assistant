"""longbridge 领域常量的唯一定义。"""

import re

MAX_STATIC_INFO_SYMBOLS = 500
AUTH_TIMEOUT = 300
QUOTE_REQUEST_TIMEOUT_SECONDS = 15
TOKEN_EXPIRED_CODE = 401003
API_RATE_LIMIT_CODE = 429002

REGISTER_URL = "https://openapi.longbridge.com/oauth2/register"
AUTHORIZE_URL = "https://openapi.longbridge.com/oauth2/authorize"
TOKEN_URL = "https://openapi.longbridge.com/oauth2/token"
WEB_CALLBACK_PATH = "/callback"
LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
OAUTH_SECRET_BYTES = 32
OAUTH_HTTP_TIMEOUT = 15
OAUTH_DEFAULT_TOKEN_LIFETIME = 3600

_CLIENT_ID = re.compile(r"[A-Za-z0-9_-]{8,128}\Z")


_CONTEXT_CLASSES = {
    "QuoteContext",
    "MarketContext",
    "FundamentalContext",
    "ContentContext",
    "CalendarContext",
}
