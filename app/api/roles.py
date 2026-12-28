"""Role management API."""

from http import HTTPStatus

from fastapi import APIRouter, Depends, HTTPException

from app.constants.security import ROLE_PERMISSIONS, Permission
from app.core.app_store import PERMISSION_DESCRIPTIONS, get_app_store
from app.core.orm.repositories.identity import RoleAlreadyExistsError
from app.core.security import CurrentUser, require_permissions
from app.schemas.auth import (
    PagePermissionUpdateRequest,
    RoleListResponse,
    RoleResponse,
    RoleUpdateRequest,
)

router = APIRouter()


def _role_list_response(page_permissions: dict[str, str] | None = None) -> RoleListResponse:
    store = get_app_store()
    return RoleListResponse(
        roles=[RoleResponse.model_validate(role) for role in store.list_roles()],
        permissions=PERMISSION_DESCRIPTIONS,
        page_permissions=store.list_page_permissions()
        if page_permissions is None
        else page_permissions,
    )


def _assert_can_manage_role(
    current: CurrentUser,
    role_name: str,
    requested_permissions: list[str],
    existing_role: dict | None,
) -> None:
    """非管理员不能编辑内置角色，也不能授予通配符或自身未持有的权限。"""
    if current.is_admin:
        return
    clean_name = role_name.strip()
    if clean_name in ROLE_PERMISSIONS or (existing_role and existing_role.get("builtin")):
        raise HTTPException(
            status_code=HTTPStatus.FORBIDDEN,
            detail="Only admins can modify built-in roles",
        )
    if existing_role:
        existing_perms = set(existing_role.get("permissions") or [])
        if "*" in existing_perms or not existing_perms.issubset(current.permissions):
            raise HTTPException(
                status_code=HTTPStatus.FORBIDDEN,
                detail="Cannot modify a role with higher privileges",
            )
    requested_set = set(requested_permissions)
    if "*" in requested_set or not requested_set.issubset(current.permissions):
        raise HTTPException(
            status_code=HTTPStatus.FORBIDDEN,
            detail="Cannot grant permissions you do not hold",
        )


@router.get("", response_model=RoleListResponse)
def list_roles(
    _: CurrentUser = Depends(require_permissions(Permission.ROLES_MANAGE)),
) -> RoleListResponse:
    return _role_list_response()


@router.put("/pages/{page}", response_model=RoleListResponse)
def update_page_permission(
    page: str,
    request: PagePermissionUpdateRequest,
    current: CurrentUser = Depends(require_permissions(Permission.ROLES_MANAGE)),
) -> RoleListResponse:
    if not current.is_admin and (
        request.permission == "*" or request.permission not in current.permissions
    ):
        raise HTTPException(
            status_code=HTTPStatus.FORBIDDEN,
            detail="Cannot assign a page permission you do not hold",
        )
    try:
        page_permissions = get_app_store().upsert_page_permission(page, request.permission)
    except Exception as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    get_app_store().audit(
        current.id, "roles.page_permission", page, {"permission": request.permission}
    )
    return _role_list_response(page_permissions)


@router.put("/{name}", response_model=RoleResponse)
def upsert_role(
    name: str,
    request: RoleUpdateRequest,
    current: CurrentUser = Depends(require_permissions(Permission.ROLES_MANAGE)),
    create_only: bool = False,
) -> RoleResponse:
    if name != request.name:
        raise HTTPException(
            status_code=HTTPStatus.BAD_REQUEST, detail="Role path name must match request name"
        )
    store = get_app_store()
    existing = store.identity.get_role_by_name(request.name)
    _assert_can_manage_role(current, request.name, request.permissions, existing)
    try:
        role = store.upsert_role(
            request.name, request.description, request.permissions, create_only=create_only
        )
    except RoleAlreadyExistsError as exc:
        raise HTTPException(status_code=HTTPStatus.CONFLICT, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    store.audit(current.id, "roles.upsert", role["name"])
    return RoleResponse.model_validate(role)
