"""配置更新的权限边界、持久化及依赖刷新编排。"""

import asyncio
import logging
from typing import Any

from app.config import (
    ALWAYS_USER_CONFIG_KEYS,
    USER_CONFIG_KEYS,
    Settings,
    get_effective_config,
    get_effective_settings,
    get_settings,
    reset_settings_cache,
)
from app.constants.security import Permission
from app.core.app_store import get_app_store
from app.core.configuration.runtime import MCP_KEYS, invalidate_runtime
from app.core.public_http import validate_outbound_host, validate_outbound_url
from app.core.security import CurrentUser
from app.core.tools.mcp.config import preserve_masked_mcp_secrets
from app.schemas.config import ConfigUpdate

logger = logging.getLogger("stocks-assistant.configuration")


class ConfigPermissionError(PermissionError):
    """当前用户试图更新非个人配置。"""


def can_mutate_personal_config(current: CurrentUser) -> bool:
    """阻止纯只读角色修改个人配置或触发出站连接探测。"""
    if current.is_admin or current.can(Permission.CONFIG_WRITE):
        return True
    if "readonly" in current.roles and not any(
        perm.endswith((":write", ":manage", ":trade", ":run", ":execute"))
        for perm in current.permissions
    ):
        return False
    if "user" in current.roles:
        return True
    return any(
        perm.endswith((":write", ":manage", ":trade", ":run", ":execute"))
        for perm in current.permissions
    )


def _validate_user_outbound_endpoints(patch: dict[str, Any], *, allow_local: bool) -> None:
    """校验非管理员写入的外部端点 URL 与主机，防止内网/元数据 SSRF。"""
    url_fields = (
        "llm_api_base",
        "embedding_api_base",
        "image_generation_api_base",
        "ocr_api_base",
        "telegram_api_base",
        "search_api_url",
    )
    for field in url_fields:
        raw = patch.get(field)
        if isinstance(raw, str) and raw.strip():
            validate_outbound_url(raw, allow_local=allow_local, resolve_dns=False)

    ibkr_host = patch.get("ibkr_host")
    if isinstance(ibkr_host, str) and ibkr_host.strip():
        validate_outbound_host(ibkr_host, allow_local=allow_local, resolve_dns=False)

    raw_mcp = patch.get("mcp_servers")
    if isinstance(raw_mcp, dict):
        for cfg in raw_mcp.values():
            if not isinstance(cfg, dict):
                continue
            url = cfg.get("url")
            if isinstance(url, str) and url.strip():
                validate_outbound_url(url, allow_local=allow_local, resolve_dns=False)
            auth = cfg.get("auth")
            if isinstance(auth, dict):
                for key in ("token_url", "token_endpoint", "client_metadata_url"):
                    auth_url = auth.get(key)
                    if isinstance(auth_url, str) and auth_url.strip():
                        validate_outbound_url(auth_url, allow_local=allow_local, resolve_dns=False)


async def persist_config_update(update: ConfigUpdate, current: CurrentUser) -> Settings:
    if not can_mutate_personal_config(current):
        raise ConfigPermissionError("Read-only accounts cannot modify configuration")
    # 显式清空温度表示恢复模型采样默认值；省略字段仍保留已保存的设置。
    patch = {
        key: value
        for key, value in update.model_dump(exclude_unset=True).items()
        if value is not None or key == "llm_temperature"
    }
    personal_only = not current.can(Permission.CONFIG_WRITE)
    if personal_only and (disallowed := sorted(patch.keys() - USER_CONFIG_KEYS)):
        raise ConfigPermissionError(
            f"Only personal config keys can be updated: {', '.join(disallowed)}"
        )

    store = get_app_store()
    if patch.keys() & {"mcp_servers", "mcp_tool_timeout_seconds"} and not current.can(
        Permission.MCP_WRITE
    ):
        raise ConfigPermissionError("Updating MCP requires mcp:write")
    raw_mcp_servers = patch.get("mcp_servers")
    mcp_servers = raw_mcp_servers if isinstance(raw_mcp_servers, dict) else {}
    if not current.is_admin and any(
        server.get("transport", "stdio") not in {"sse", "streamable_http"}
        for server in mcp_servers.values()
    ):
        raise ConfigPermissionError("Only administrators can configure local MCP processes")

    def _commit_update() -> tuple[dict[str, Any], dict[str, Any]]:
        stored = get_effective_config(current.id)
        if "mcp_servers" in patch and isinstance(raw_mcp_servers, dict):
            patch["mcp_servers"] = preserve_masked_mcp_secrets(
                (store.get_user_config(current.id) if personal_only else store.get_config()).get(
                    "mcp_servers"
                ),
                raw_mcp_servers,
            )
        # 先跑 Pydantic 整份配置校验（保留 422 与脱敏错误语义），再执行 SSRF 出站地址边界校验。
        Settings(**{**stored, **patch})
        _validate_user_outbound_endpoints(patch, allow_local=current.is_admin)
        user_patch = {
            key: value
            for key, value in patch.items()
            if personal_only or key in ALWAYS_USER_CONFIG_KEYS
        }
        system_patch = {key: value for key, value in patch.items() if key not in user_patch}
        store.apply_config_update(current.id, user_patch=user_patch, system_patch=system_patch)
        # 事务失败会直接返回错误，只有已提交的配置才推进缓存代次。
        reset_settings_cache(None if system_patch else current.id)
        return user_patch, system_patch

    user_patch, system_patch = await asyncio.to_thread(_commit_update)

    for scope_patch, user_id in ((system_patch, None), (user_patch, current.id)):
        if not scope_patch:
            continue
        # 关闭旧 MCP 连接可能等待 I/O，避免占住 ASGI 事件循环。
        try:
            await asyncio.to_thread(invalidate_runtime, scope_patch, user_id=user_id)
        except Exception:
            logger.warning("Saved configuration, but runtime cache refresh failed", exc_info=True)
        if scope_patch.keys() & MCP_KEYS:
            await _refresh_mcp(user_id)

    if "scheduler_enabled" in system_patch:
        await _refresh_scheduler()
    if patch.keys() & {
        "quant_enabled",
        "quant_auto_trading_enabled",
        "quant_auto_symbols",
        "quant_auto_interval_seconds",
        "quant_auto_min_confidence",
        "quant_auto_order_quantity",
        "quant_auto_cooldown_seconds",
        "ibkr_enabled",
    }:
        await _refresh_quant_runner(None if system_patch else current.id)
    return get_effective_settings(current.id)


async def _refresh_quant_runner(user_id: str | None) -> None:
    from app import deps

    try:
        runner = deps.get_quant_auto_runner()
        await runner.reconcile(user_id)
    except Exception:
        logger.warning("Saved quant configuration, but auto runner refresh failed", exc_info=True)


async def _refresh_mcp(user_id: str | None) -> None:
    from app import deps

    try:
        settings = get_effective_settings(user_id) if user_id else get_settings()
        with deps.lease_mcp_manager_for_user(user_id) as manager:
            manager.set_tool_timeout_seconds(settings.mcp_tool_timeout_seconds)
            if user_id is None:
                # 用户 manager 创建时已经启动后台连接，应用级 manager 由生命周期显式启动。
                await asyncio.to_thread(manager.reconnect_sync, settings.mcp_servers)
    except Exception:
        # 配置已经保存，连接失败由 MCP 状态接口呈现，不回滚有效配置。
        logger.warning("Saved configuration, but MCP reconnect failed", exc_info=True)


async def _refresh_scheduler() -> None:
    from app.deps import get_scheduler_service

    try:
        scheduler = get_scheduler_service()
        if get_settings().scheduler_enabled:
            await scheduler.start()
        else:
            await scheduler.stop()
    except Exception:
        logger.warning("Saved configuration, but scheduler refresh failed", exc_info=True)
