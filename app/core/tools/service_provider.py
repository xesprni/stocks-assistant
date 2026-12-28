"""工具运行期服务解析注册表。

由 `app.deps` 在组合根单向注册各领域服务工厂，`app/core/tools/*` 仅依赖本模块，
彻底消除 `deps -> agent/factory -> tool_manager -> builtin_registry -> tools -> deps` 的循环依赖。
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any

logger = logging.getLogger("stocks-assistant.tools.provider")

_providers: dict[str, Callable[[], Any]] = {}


def register_tool_service_provider(name: str, factory: Callable[[], Any]) -> None:
    """在应用组合根注册按需延迟解析的工具服务工厂。"""
    _providers[name] = factory


def resolve_tool_service(name: str) -> Any:
    """解析具名领域服务；未注册或初始化失败时记录告警并返回 None。"""
    factory = _providers.get(name)
    if factory is None:
        return None
    try:
        return factory()
    except Exception as exc:
        logger.warning("Failed to resolve tool service '%s': %s", name, exc)
        return None
