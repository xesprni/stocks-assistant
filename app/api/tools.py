"""工具系统 API

提供工具列表和直接执行工具的接口。
"""

from contextlib import ExitStack
from http import HTTPStatus

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse

from app.config import get_effective_settings
from app.constants.security import Permission
from app.core.security import CurrentUser, require_permissions, user_workspace_dir
from app.core.tools.call_context import ToolCallContext
from app.core.tools.permissions import is_tool_allowed_for_agent, mcp_server_name_from_tool
from app.core.tools.render_artifacts import rendered_image_path
from app.core.tools.result_metadata import normalize_tool_metadata, parse_image_artifacts
from app.core.tools.tool_manager import ToolManager
from app.deps import get_mcp_manager_for_user, get_memory_manager_for_user
from app.schemas.tools import ToolExecuteRequest, ToolExecuteResponse, ToolInfo, ToolListResponse

router = APIRouter()


@router.get("/render-image/{artifact_id}/{filename}", response_class=FileResponse)
def get_rendered_image(
    artifact_id: str,
    filename: str,
    current_user: CurrentUser = Depends(require_permissions(Permission.CHAT_READ)),
) -> FileResponse:
    settings = get_effective_settings(current_user.id)
    try:
        workspace = user_workspace_dir(settings.workspace_dir, current_user.id)
        path = rendered_image_path(workspace, artifact_id, filename)
    except (OSError, RuntimeError, ValueError) as exc:
        raise HTTPException(
            status_code=HTTPStatus.NOT_FOUND, detail="Rendered image not found"
        ) from exc
    return FileResponse(
        path,
        media_type="image/png",
        filename=f"{artifact_id}-{filename}",
        content_disposition_type="inline",
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


def _tool_manager_for_user(current_user: CurrentUser, settings, memory_manager=None) -> ToolManager:
    workspace_dir = user_workspace_dir(settings.workspace_dir, current_user.id)
    manager = ToolManager(workspace_dir=workspace_dir, user_id=current_user.id)
    if memory_manager is None and settings.memory_enabled:
        memory_manager = get_memory_manager_for_user(current_user.id)
    manager.load_builtin_tools(
        memory_manager=memory_manager, user_id=current_user.id, settings=settings
    )
    return manager


@router.get("", response_model=ToolListResponse)
def list_tools(
    current_user: CurrentUser = Depends(require_permissions(Permission.TOOLS_READ)),
) -> ToolListResponse:
    settings = get_effective_settings(current_user.id)
    # 仅列举工具元数据，直接读取类属性 schema，不冷启动 MemoryManager 也不实例化全部内置工具。
    manager = ToolManager(user_id=current_user.id)
    manager.load_builtin_tools(
        memory_manager=None,
        user_id=current_user.id,
        settings=settings,
        include_memory_tools=settings.memory_enabled,
    )
    items = [
        ToolInfo(
            name=name,
            description=meta["description"],
            parameters=meta["parameters"].get("parameters", {}),
            source="builtin",
            server_name=None,
            enabled=is_tool_allowed_for_agent(name, settings),
        )
        for name, meta in manager.list_tools().items()
    ]
    if settings.mcp_servers:
        for tool in get_mcp_manager_for_user(current_user.id).get_tools():
            items.append(
                ToolInfo(
                    name=tool.name,
                    description=tool.description,
                    parameters=tool.params,
                    source="mcp",
                    server_name=getattr(tool, "server_name", None)
                    or mcp_server_name_from_tool(tool.name),
                    enabled=is_tool_allowed_for_agent(tool.name, settings),
                )
            )
    return ToolListResponse(tools=items, total=len(items))


@router.post("/{name}/execute", response_model=ToolExecuteResponse)
def execute_tool(
    name: str,
    request: ToolExecuteRequest,
    current_user: CurrentUser = Depends(require_permissions(Permission.TOOLS_EXECUTE)),
) -> ToolExecuteResponse:
    import time

    from app import deps

    settings = get_effective_settings(current_user.id)
    with ExitStack() as resources:
        memory = (
            resources.enter_context(
                deps.lease_memory_manager_for_user(current_user.id, settings=settings)
            )
            if settings.memory_enabled
            else None
        )
        mgr = _tool_manager_for_user(current_user, settings, memory_manager=memory)
        tool = mgr.get_tool(name)
        if not tool and name.startswith("mcp_") and settings.mcp_servers:
            manager = resources.enter_context(
                deps.lease_mcp_manager_for_user(current_user.id, settings=settings)
            )
            tool = next((item for item in manager.get_tools() if item.name == name), None)
        if not tool:
            raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail=f"Tool '{name}' not found")

        context = ToolCallContext(
            tool_name=name,
            user_id=current_user.id,
            settings=settings,
            memory_manager=memory,
            skill_manager=deps.get_skill_manager(),
            workspace_dir=user_workspace_dir(settings.workspace_dir, current_user.id),
        )
        start = time.monotonic()
        result = tool.execute_tool(request.arguments, context)
        execution_time = time.monotonic() - start
        metadata = normalize_tool_metadata(
            status=result.status,
            result=result.result,
            metadata=result.ext_data,
            tool_name=name,
        )
        return ToolExecuteResponse(
            status=result.status,
            result=result.result,
            evidence=metadata["evidence"],
            sources=metadata["sources"],
            rendered_images=parse_image_artifacts(metadata["rendered_images"]),
            execution_time=execution_time,
        )
