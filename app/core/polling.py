"""应用生命周期管理的同步后台轮询，支持有界退出。"""

import asyncio
import logging
from collections.abc import Callable
from contextlib import suppress
from threading import Event


class PollingWorker:
    def __init__(
        self,
        capture: Callable[[Event], None],
        interval: int,
        shutdown_timeout: int,
        logger_name: str,
    ):
        self.capture = capture
        self.interval = interval
        self.shutdown_timeout = shutdown_timeout
        self.logger = logging.getLogger(logger_name)
        self._task: asyncio.Task[None] | None = None
        self._stop = Event()
        self._wake = asyncio.Event()

    async def start(self) -> None:
        if self._task is not None and not self._task.done():
            return
        self._stop = Event()
        self._wake = asyncio.Event()
        self._task = asyncio.create_task(self._run(self._stop, self._wake))

    async def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._task is None:
            return
        done, _ = await asyncio.wait({self._task}, timeout=self.shutdown_timeout)
        if not done:
            self._task.cancel()
        with suppress(asyncio.CancelledError):
            await self._task
        self._task = None

    async def _run(self, stop: Event, wake: asyncio.Event) -> None:
        while not stop.is_set():
            try:
                await asyncio.to_thread(self.capture, stop)
            except Exception:
                self.logger.exception("Background poll failed")
            if stop.is_set():
                break
            with suppress(TimeoutError):
                await asyncio.wait_for(wake.wait(), timeout=self.interval)
