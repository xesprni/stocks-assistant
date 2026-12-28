"""用户级自动量化调度器。

调度器只在显式调用 start 时创建任务。进程启动和配置加载不会自动开启交易，
每轮执行仍调用 QuantService 的开关和风控检查。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from app.constants.quant import DEFAULT_QUANT_AUTO_INTERVAL_SECONDS
from app.core.quant.service import QuantService, QuantTradingDisabledError
from app.schemas.quant import QuantAutoRunnerStatusResponse

logger = logging.getLogger("stocks-assistant.quant.runner")


@dataclass
class _RunnerState:
    task: asyncio.Task[None]
    interval_seconds: int
    symbols: list[str]
    last_run_at: str | None = None
    last_error: str | None = None


class QuantAutoRunner:
    """按用户隔离的后台自动交易任务。"""

    def __init__(
        self,
        service: QuantService,
        *,
        settings_provider: Callable[[str], Any],
    ) -> None:
        self.service = service
        self.settings_provider = settings_provider
        self._states: dict[str, _RunnerState] = {}
        self._lock = asyncio.Lock()

    async def start(self, user_id: str, settings: Any) -> QuantAutoRunnerStatusResponse:
        self._validate_start(settings)
        async with self._lock:
            current = self._states.get(user_id)
            if current and not current.task.done():
                return self._status(user_id, current)
            interval = int(
                getattr(
                    settings, "quant_auto_interval_seconds", DEFAULT_QUANT_AUTO_INTERVAL_SECONDS
                )
            )
            symbols = [
                str(item).strip().upper()
                for item in getattr(settings, "quant_auto_symbols", [])
                if str(item).strip()
            ]
            task = asyncio.create_task(self._loop(user_id, interval, symbols))
            state = _RunnerState(task=task, interval_seconds=interval, symbols=symbols)
            self._states[user_id] = state
            task.add_done_callback(
                lambda _: self._states.pop(user_id, None) if task.cancelled() else None
            )
            return self._status(user_id, state)

    async def stop(self, user_id: str) -> QuantAutoRunnerStatusResponse:
        async with self._lock:
            state = self._states.pop(user_id, None)
            if state and not state.task.done():
                state.task.cancel()
                with suppress(asyncio.CancelledError):
                    await state.task
            return self._status(user_id, state)

    def status(self, user_id: str) -> QuantAutoRunnerStatusResponse:
        state = self._states.get(user_id)
        return self._status(user_id, state)

    async def stop_all(self) -> None:
        for user_id in list(self._states):
            await self.stop(user_id)

    async def reconcile(self, user_id: str | None = None) -> None:
        """根据最新设置启动或停止用户任务，默认关闭时保持完全空闲。"""
        if user_id is None:
            from app.core.app_store import get_app_store

            user_ids = [str(item["id"]) for item in get_app_store().list_users()]
        else:
            user_ids = [user_id]
        for current_id in user_ids:
            settings = self.settings_provider(current_id)
            if (
                self._has_trade_permission(current_id)
                and self._is_enabled(settings)
                and getattr(settings, "quant_auto_symbols", [])
            ):
                await self.start(current_id, settings)
            else:
                await self.stop(current_id)

    async def _loop(self, user_id: str, interval: int, symbols: list[str]) -> None:
        try:
            while True:
                settings = self.settings_provider(user_id)
                if not self._has_trade_permission(user_id) or not self._is_enabled(settings):
                    logger.info(
                        "Quant auto runner stopped because settings disabled user=%s", user_id
                    )
                    return
                state = self._states.get(user_id)
                if state:
                    state.interval_seconds = int(
                        getattr(settings, "quant_auto_interval_seconds", interval)
                    )
                    state.symbols = [
                        str(item).strip().upper()
                        for item in getattr(settings, "quant_auto_symbols", symbols)
                        if str(item).strip()
                    ]
                try:
                    result = await asyncio.to_thread(
                        self.service.run_auto_once,
                        user_id,
                        settings,
                        symbols=state.symbols if state else symbols,
                    )
                    if state:
                        state.last_run_at = result.ran_at
                        state.last_error = "; ".join(result.errors) if result.errors else None
                except Exception as exc:
                    if state:
                        state.last_run_at = datetime.now(UTC).isoformat()
                        state.last_error = str(exc)
                    logger.warning(
                        "Quant auto runner iteration failed user=%s", user_id, exc_info=True
                    )
                await asyncio.sleep(
                    max(1, int(getattr(settings, "quant_auto_interval_seconds", interval)))
                )
        except asyncio.CancelledError:
            raise

    @staticmethod
    def _is_enabled(settings: Any) -> bool:
        return bool(
            getattr(settings, "quant_enabled", False)
            and getattr(settings, "quant_auto_trading_enabled", False)
            and getattr(settings, "ibkr_enabled", False)
        )

    @staticmethod
    def _has_trade_permission(user_id: str) -> bool:
        from app.constants.security import Permission
        from app.core.app_store import get_app_store

        # 必须复核账号仍处于激活态并拥有实时 quant:trade 权限，避免停用或降权后继续自动下单。
        identity = get_app_store().identity.get_auth_identity(user_id)
        if not identity:
            return False
        perms = set(identity["permissions"])
        return "*" in perms or Permission.QUANT_TRADE.value in perms

    @classmethod
    def _validate_start(cls, settings: Any) -> None:
        if not cls._is_enabled(settings):
            raise QuantTradingDisabledError(
                "quant_enabled, quant_auto_trading_enabled and ibkr_enabled are required"
            )
        if not getattr(settings, "quant_auto_symbols", []):
            raise QuantTradingDisabledError("quant_auto_symbols is empty")

    @staticmethod
    def _status(user_id: str, state: _RunnerState | None) -> QuantAutoRunnerStatusResponse:
        return QuantAutoRunnerStatusResponse(
            user_id=user_id,
            running=bool(state and not state.task.done()),
            interval_seconds=state.interval_seconds
            if state
            else DEFAULT_QUANT_AUTO_INTERVAL_SECONDS,
            symbols=list(state.symbols) if state else [],
            last_run_at=state.last_run_at if state else None,
            last_error=state.last_error if state else None,
        )
