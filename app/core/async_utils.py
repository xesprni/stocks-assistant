"""同步上下文中安全执行协程的统一桥接工具。"""

from __future__ import annotations

import asyncio
import concurrent.futures
from collections.abc import Coroutine
from typing import Any


def run_coroutine_sync[T](coro: Coroutine[Any, Any, T]) -> T:
    """在同步调用点运行协程，避免嵌套事件循环和泄漏未关闭的 loop。"""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)

    # 调用线程已运行事件循环时，在短生命周期工作线程中隔离运行独立事件循环。
    with concurrent.futures.ThreadPoolExecutor(
        max_workers=1, thread_name_prefix="sync-coro-bridge"
    ) as pool:
        return pool.submit(asyncio.run, coro).result()
