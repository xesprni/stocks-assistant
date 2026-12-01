"""Tool permission helpers for the main Agent."""

from __future__ import annotations

from collections.abc import Iterable

from app.core.tools.base_tool import BaseTool


def is_mcp_tool_name(name: str) -> bool:
    return str(name).startswith("mcp_")


def mcp_server_name_from_tool(name: str) -> str | None:
    if not is_mcp_tool_name(name):
        return None
    remainder = name.removeprefix("mcp_")
    if "_" not in remainder:
        return None
    return remainder.split("_", 1)[0]


def is_tool_allowed_for_agent(name: str, settings) -> bool:
    if name == "delegate_agent" and not bool(getattr(settings, "multi_agent_enabled", False)):
        return False
    allowlist = set(str(item) for item in (getattr(settings, "agent_tool_allowlist", []) or []))
    return name in allowlist or (
        bool(getattr(settings, "agent_allow_all_mcp_tools", False)) and is_mcp_tool_name(name)
    )


def filter_agent_tools(
    tools: Iterable[BaseTool], settings, user_id: str | None = None
) -> list[BaseTool]:
    allowed = [tool for tool in tools if is_tool_allowed_for_agent(tool.name, settings)]
    if not allowed or not user_id:
        return allowed
    from app.core.app_store import get_app_store

    identity = get_app_store().identity.get_auth_identity(user_id)
    if not identity:
        return []
    grants = set(identity["permissions"])
    if "*" in grants:
        return allowed
    # 混合工具即使只有其中一种操作获准也会显示，真正执行时按实时权限复核。
    return [
        tool
        for tool in allowed
        if any(
            permission_for_action(tool, {"action": action}) in grants
            for action in ("list", "add", "run")
        )
    ]


def permission_for_action(tool: BaseTool, params: dict):
    from app.constants.security import Permission

    if tool.name == "scheduler" and params.get("action") in {"run", "run_now"}:
        return Permission.SCHEDULER_RUN
    domains = {
        "portfolio": (Permission.PORTFOLIO_READ, Permission.PORTFOLIO_WRITE),
        "watchlist": (Permission.WATCHLIST_READ, Permission.WATCHLIST_WRITE),
        "scheduler": (Permission.SCHEDULER_READ, Permission.SCHEDULER_WRITE),
    }
    if tool.name in domains:
        read, write = domains[tool.name]
        return read if tool.is_read_only(params) else write
    if (
        tool.name.startswith(("get_longbridge_", "get_security_"))
        or tool.name == "get_technical_indicators"
    ):
        return Permission.MARKET_READ
    if is_mcp_tool_name(tool.name):
        return Permission.MCP_WRITE
    return {
        "get_portfolio_positions": Permission.PORTFOLIO_READ,
        "get_financial_reports": Permission.FUNDAMENTALS_READ,
        "read_skill": Permission.SKILLS_READ,
        "memory_search": Permission.MEMORY_READ,
        "memory_get": Permission.MEMORY_READ,
        "knowledge_search": Permission.KNOWLEDGE_READ,
        "knowledge_get": Permission.KNOWLEDGE_READ,
        "delegate_agent": Permission.CHAT_WRITE,
        "web_fetch": Permission.CHAT_WRITE,
        "web_search": Permission.CHAT_WRITE,
        "generate_image": Permission.CHAT_WRITE,
        "ocr_image": Permission.CHAT_WRITE,
        "render_image": Permission.CHAT_WRITE,
        "view_image": Permission.CHAT_READ,
    }.get(tool.name, Permission.TOOLS_EXECUTE)


def require_tool_access(tool: BaseTool, params: dict, user_id: str) -> None:
    from app.core.app_store import get_app_store

    identity = get_app_store().identity.get_auth_identity(user_id)
    permission = permission_for_action(tool, params)
    if getattr(tool, "admin_only", False) and (
        not identity or ("*" not in identity["permissions"] and "admin" not in identity["roles"])
    ):
        raise PermissionError("Local MCP tools require an administrator")
    if not identity or not {"*", permission}.intersection(identity["permissions"]):
        raise PermissionError(f"Missing permission: {permission}")
