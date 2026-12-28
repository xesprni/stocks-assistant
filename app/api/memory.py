"""记忆系统 API

提供记忆搜索、添加、同步、状态查询、文件列表和内容读取接口。
"""

import asyncio
from http import HTTPStatus
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query

import app.config as config_module
from app.constants.memory import MAX_MEMORY_FILE_BYTES, MEMORY_ALLOWED_SUFFIXES
from app.constants.security import Permission
from app.core.safe_fs import resolve_within_root, safe_read_text, validate_relative_path
from app.core.security import CurrentUser, require_permissions
from app.deps import get_memory_manager, get_memory_manager_for_user
from app.schemas.common import StatusResponse
from app.schemas.memory import (
    MemoryAddRequest,
    MemoryClearResponse,
    MemoryDeleteResponse,
    MemoryFileInfo,
    MemoryFileResponse,
    MemoryFilesResponse,
    MemorySearchResult,
    MemoryStatusResponse,
)

router = APIRouter()


def _workspace_root() -> Path:
    return Path(config_module.get_settings().workspace_dir).expanduser().resolve()


def _resolve_memory_target(
    name: str,
    current_user: CurrentUser,
    *,
    action: str,
    target_user_id: str | None = None,
    allow_shared: bool = False,
) -> tuple[Path, Path, str]:
    """统一按解析后的真实路径校验记忆文件边界，拦截 ../、符号链接和非 Markdown 路径。"""
    workspace = _workspace_root()
    try:
        rel = validate_relative_path(name)
    except ValueError as exc:
        status_code = (
            HTTPStatus.FORBIDDEN if "traversal" in str(exc).lower() else HTTPStatus.BAD_REQUEST
        )
        raise HTTPException(status_code=status_code, detail=str(exc)) from exc

    resolved = (workspace / rel).resolve()
    if not resolved.is_relative_to(workspace):
        raise HTTPException(status_code=HTTPStatus.FORBIDDEN, detail="Path outside workspace")

    if not current_user.is_admin:
        user_root = (workspace / "memory" / "users" / current_user.id).resolve()
        if not resolved.is_relative_to(user_root):
            raise HTTPException(
                status_code=HTTPStatus.FORBIDDEN,
                detail=f"Cannot {action} another user's memory",
            )
        try:
            _, canonical_sub = resolve_within_root(
                user_root,
                resolved.relative_to(user_root),
                allowed_suffixes=MEMORY_ALLOWED_SUFFIXES,
            )
        except PermissionError as exc:
            raise HTTPException(status_code=HTTPStatus.FORBIDDEN, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
        canonical_rel = (user_root / canonical_sub).relative_to(workspace).as_posix()
        return user_root, canonical_sub, canonical_rel

    # 管理员也只能操作 MEMORY.md 或 memory/ 目录下的 Markdown 文件，防止误改数据库或技能目录。
    try:
        resolved, canonical_workspace_rel = resolve_within_root(
            workspace, rel, allowed_suffixes=MEMORY_ALLOWED_SUFFIXES
        )
    except PermissionError as exc:
        raise HTTPException(status_code=HTTPStatus.FORBIDDEN, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc

    canonical_str = canonical_workspace_rel.as_posix()
    memory_root = (workspace / "memory").resolve()
    if canonical_str == "MEMORY.md":
        if target_user_id and not allow_shared:
            raise HTTPException(
                status_code=HTTPStatus.FORBIDDEN,
                detail="Path must be inside the target user's memory directory",
            )
        return workspace, Path("MEMORY.md"), canonical_str

    if not resolved.is_relative_to(memory_root):
        raise HTTPException(
            status_code=HTTPStatus.FORBIDDEN,
            detail="Path must be inside the memory directory",
        )
    if target_user_id and not allow_shared:
        target_root = (memory_root / "users" / target_user_id).resolve()
        if not resolved.is_relative_to(target_root):
            raise HTTPException(
                status_code=HTTPStatus.FORBIDDEN,
                detail="Path must be inside the target user's memory directory",
            )
        return target_root, resolved.relative_to(target_root), canonical_str
    return memory_root, resolved.relative_to(memory_root), canonical_str


def _user_id_from_memory_path(path: str) -> str | None:
    parts = path.split("/")
    if len(parts) >= 3 and parts[0] == "memory" and parts[1] == "users":
        return parts[2]
    return None


def _manager_for_memory_path(path: str, current_user: CurrentUser):
    path_user_id = _user_id_from_memory_path(path)
    if path_user_id:
        return get_memory_manager_for_user(
            path_user_id if current_user.is_admin else current_user.id
        )
    return (
        get_memory_manager()
        if current_user.is_admin
        else get_memory_manager_for_user(current_user.id)
    )


@router.get("/search", response_model=list[MemorySearchResult])
async def search_memory(
    q: str = Query(..., description="Search query"),
    user_id: str | None = None,
    limit: int | None = None,
    min_score: float | None = None,
    current_user: CurrentUser = Depends(require_permissions(Permission.MEMORY_READ)),
) -> list[MemorySearchResult]:
    effective_user_id = user_id if (user_id and current_user.is_admin) else current_user.id
    # MemoryManager 首次初始化会打开 SQLite，放到线程池避免阻塞 ASGI 事件循环。
    mgr = await asyncio.to_thread(get_memory_manager_for_user, effective_user_id)
    try:
        results = await mgr.search(
            query=q,
            user_id=effective_user_id,
            max_results=limit,
            min_score=min_score,
            include_shared=False,
        )
        return [MemorySearchResult.model_validate(r.__dict__) for r in results]
    except Exception as e:
        raise HTTPException(status_code=HTTPStatus.INTERNAL_SERVER_ERROR, detail=str(e)) from e


@router.post("/add")
async def add_memory(
    request: MemoryAddRequest,
    current_user: CurrentUser = Depends(require_permissions(Permission.MEMORY_WRITE)),
) -> StatusResponse:
    effective_user_id = (
        request.user_id if (request.user_id and current_user.is_admin) else current_user.id
    )
    use_shared = current_user.is_admin and request.scope == "shared"
    validated_path: str | None = None
    if request.path:
        _, _, validated_path = _resolve_memory_target(
            request.path,
            current_user,
            action="write",
            target_user_id=None if use_shared else effective_user_id,
            allow_shared=use_shared,
        )
    mgr = await asyncio.to_thread(
        get_memory_manager if use_shared else get_memory_manager_for_user,
        *([] if use_shared else [effective_user_id]),
    )
    try:
        # HTTP 写入入口固定 source="memory"，避免客户端借此伪造知识库或研究文档来源。
        await mgr.add_memory(
            content=request.content,
            user_id=None if use_shared else effective_user_id,
            scope="shared" if use_shared else "user",
            source="memory",
            path=validated_path,
            metadata=request.metadata,
        )
        return StatusResponse()
    except PermissionError as exc:
        raise HTTPException(status_code=HTTPStatus.FORBIDDEN, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    except Exception as e:
        raise HTTPException(status_code=HTTPStatus.INTERNAL_SERVER_ERROR, detail=str(e)) from e


@router.post("/sync")
async def sync_memory(
    current_user: CurrentUser = Depends(require_permissions(Permission.MEMORY_WRITE)),
) -> StatusResponse:
    if not current_user.is_admin:
        raise HTTPException(
            status_code=HTTPStatus.FORBIDDEN, detail="Only admins can run full memory sync"
        )
    mgr = await asyncio.to_thread(get_memory_manager)
    try:
        await mgr.sync()
        return StatusResponse()
    except Exception as e:
        raise HTTPException(status_code=HTTPStatus.INTERNAL_SERVER_ERROR, detail=str(e)) from e


@router.get("/status", response_model=MemoryStatusResponse)
def memory_status(
    current_user: CurrentUser = Depends(require_permissions(Permission.MEMORY_READ)),
) -> MemoryStatusResponse:
    mgr = get_memory_manager_for_user(current_user.id)
    return mgr.get_status()


@router.delete("/clear")
def clear_memory(
    current_user: CurrentUser = Depends(require_permissions(Permission.MEMORY_WRITE)),
) -> MemoryClearResponse:
    mgr = get_memory_manager_for_user(current_user.id)
    try:
        # 一键清除只作用于当前账号的用户记忆，避免误删共享记忆或其他用户数据。
        result = mgr.clear_user_memory(current_user.id)
        return MemoryClearResponse.model_validate(result.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc


@router.get("/files", response_model=MemoryFilesResponse, response_model_exclude_unset=True)
def list_memory_files(
    current_user: CurrentUser = Depends(require_permissions(Permission.MEMORY_READ)),
) -> MemoryFilesResponse:
    mgr = get_memory_manager_for_user(current_user.id)
    workspace = _workspace_root()
    memory_dir = workspace / "memory"

    files_by_path = {}
    root_memory = workspace / "MEMORY.md"
    disk_files = (
        [root_memory]
        if (current_user.is_admin and root_memory.exists() and not root_memory.is_symlink())
        else []
    )
    if memory_dir.exists():
        if current_user.is_admin:
            disk_files.extend(f for f in memory_dir.rglob("*.md") if not f.is_symlink())
        else:
            user_dir = memory_dir / "users" / current_user.id
            if user_dir.exists():
                disk_files.extend(f for f in user_dir.rglob("*.md") if not f.is_symlink())

    for f in disk_files:
        if not f.is_file():
            continue
        rel = f.relative_to(workspace).as_posix()
        stat = f.stat()
        files_by_path[rel] = MemoryFileInfo(path=rel, size=stat.st_size, modified=stat.st_mtime)

    try:
        rows = mgr.storage.list_indexed_files(source="memory")
        for row in rows:
            path = str(row["path"])
            if not current_user.is_admin and not path.startswith(
                f"memory/users/{current_user.id}/"
            ):
                continue
            files_by_path.setdefault(
                path,
                MemoryFileInfo(
                    path=path, size=row["size"], modified=row["mtime"], indexed_only=True
                ),
            )
    except Exception:
        pass

    files = sorted(files_by_path.values(), key=lambda item: item.modified, reverse=True)
    return MemoryFilesResponse(files=files)


@router.delete("/files/{name:path}")
def delete_memory_file(
    name: str, current_user: CurrentUser = Depends(require_permissions(Permission.MEMORY_WRITE))
) -> MemoryDeleteResponse:
    _, _, canonical_name = _resolve_memory_target(
        name, current_user, action="delete", allow_shared=current_user.is_admin
    )
    mgr = _manager_for_memory_path(canonical_name, current_user)
    try:
        result = mgr.delete_memory_path(canonical_name, delete_file=True)
        return MemoryDeleteResponse.model_validate(result.model_dump())
    except PermissionError as exc:
        raise HTTPException(status_code=HTTPStatus.FORBIDDEN, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="File not found") from exc


@router.delete("/index/{name:path}")
def delete_memory_index(
    name: str, current_user: CurrentUser = Depends(require_permissions(Permission.MEMORY_WRITE))
) -> MemoryDeleteResponse:
    _, _, canonical_name = _resolve_memory_target(
        name, current_user, action="delete", allow_shared=current_user.is_admin
    )
    mgr = _manager_for_memory_path(canonical_name, current_user)
    result = mgr.storage.delete_indexed_file(canonical_name)
    if result.deleted_chunks == 0 and result.deleted_index_files == 0:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="Indexed memory not found")
    return MemoryDeleteResponse(deleted_file=False, **result.model_dump())


@router.get(
    "/files/{name:path}", response_model=MemoryFileResponse, response_model_exclude_unset=True
)
def get_memory_file(
    name: str, current_user: CurrentUser = Depends(require_permissions(Permission.MEMORY_READ))
) -> MemoryFileResponse:
    allowed_root, sub_rel, canonical_name = _resolve_memory_target(
        name, current_user, action="read", allow_shared=current_user.is_admin
    )
    try:
        content = safe_read_text(
            allowed_root,
            sub_rel,
            max_bytes=MAX_MEMORY_FILE_BYTES,
            allowed_suffixes=MEMORY_ALLOWED_SUFFIXES,
        )
        return MemoryFileResponse(path=canonical_name, content=content, size=len(content))
    except FileNotFoundError:
        mgr = _manager_for_memory_path(canonical_name, current_user)
        rows = mgr.storage.get_chunks_by_path(canonical_name)
        if not rows:
            raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="File not found") from None
        content = "\n\n".join(row["text"] for row in rows)
        return MemoryFileResponse(
            path=canonical_name, content=content, size=len(content), indexed_only=True
        )
    except PermissionError as exc:
        raise HTTPException(status_code=HTTPStatus.FORBIDDEN, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
