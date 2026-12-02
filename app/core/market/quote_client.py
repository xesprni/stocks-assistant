"""在现有同步 service 中使用长桥的异步行情连接。"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING

from anyio.from_thread import BlockingPortalProvider

from app.constants.longbridge import QUOTE_REQUEST_TIMEOUT_SECONDS
from app.core.market.errors import LongbridgeUnavailableError

if TYPE_CHECKING:
    from longbridge.openapi import Config

_portal = BlockingPortalProvider()


def _read[**P, T](method: Callable[P, Awaitable[T]]) -> Callable[P, T]:
    def read(*args: P.args, **kwargs: P.kwargs) -> T:
        async def invoke() -> T:
            # SDK 在调用方法时绑定当前事件循环。超时取消其 Future，释放等待的请求线程。
            try:
                async with asyncio.timeout(QUOTE_REQUEST_TIMEOUT_SECONDS):
                    return await method(*args, **kwargs)
            except TimeoutError as exc:
                raise LongbridgeUnavailableError("Longbridge quote request timed out") from exc

        with _portal as portal:
            return portal.call(invoke)

    return read


class LongbridgeQuoteClient:
    def __init__(self, config: Config) -> None:
        from longbridge.openapi import AsyncQuoteContext

        # 同步 QuoteContext 的原生网络等待会持有 GIL，足以阻塞整个 API 的健康检查和登录。
        # 所有市场读取共享同一条异步行情连接，API、定时任务和工具沿用同步调用方式。
        ctx = AsyncQuoteContext.create(config)
        self.intraday = _read(ctx.intraday)
        self.quote = _read(ctx.quote)
        self.candlesticks = _read(ctx.candlesticks)
        self.history_candlesticks_by_date = _read(ctx.history_candlesticks_by_date)
        self.history_candlesticks_by_offset = _read(ctx.history_candlesticks_by_offset)
        self.trading_session = _read(ctx.trading_session)
        self.trading_days = _read(ctx.trading_days)
        self.capital_flow = _read(ctx.capital_flow)
        self.trades = _read(ctx.trades)
        self.depth = _read(ctx.depth)
        self.calc_indexes = _read(ctx.calc_indexes)
        self.static_info = _read(ctx.static_info)
        self.security_list = _read(ctx.security_list)
        self.option_chain_expiry_date_list = _read(ctx.option_chain_expiry_date_list)
        self.option_chain_info_by_date = _read(ctx.option_chain_info_by_date)
        self.option_quote = _read(ctx.option_quote)
        self.filings = _read(ctx.filings)
