"""User management API."""

from http import HTTPStatus

from fastapi import APIRouter, Depends, HTTPException

from app.constants.security import Permission
from app.core.app_store import get_app_store
from app.core.orm.repositories.identity import UsernameAlreadyExistsError
from app.core.security import CurrentUser, hash_password, public_user, require_permissions
from app.schemas.auth import (
    UserCreateRequest,
    UserListResponse,
    UserPublic,
    UserUpdateRequest,
)

router = APIRouter()


def _assert_can_assign_roles(current: CurrentUser, role_names: list[str]) -> None:
    """非管理员只能分配自身权限子集内的角色，阻止借 users:manage 提权为管理员。"""
    if current.is_admin:
        return
    if any(name.strip() == "admin" for name in role_names):
        raise HTTPException(
            status_code=HTTPStatus.FORBIDDEN,
            detail="Only admins can assign the admin role",
        )
    try:
        target_perms = get_app_store().identity.get_roles_permissions(role_names)
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    if "*" in target_perms or not target_perms.issubset(current.permissions):
        raise HTTPException(
            status_code=HTTPStatus.FORBIDDEN,
            detail="Cannot assign roles with privileges you do not hold",
        )


def _assert_can_manage_user(current: CurrentUser, target: dict) -> None:
    """非管理员不能修改、重置密码或停用管理员及高权限账号。"""
    if current.is_admin:
        return
    target_roles = set(target.get("roles") or [])
    target_perms = set(target.get("permissions") or [])
    if (
        "admin" in target_roles
        or "*" in target_perms
        or not target_perms.issubset(current.permissions)
    ):
        raise HTTPException(
            status_code=HTTPStatus.FORBIDDEN,
            detail="Cannot modify a user with higher privileges",
        )


@router.get("", response_model=UserListResponse)
def list_users(
    _: CurrentUser = Depends(require_permissions(Permission.USERS_MANAGE)),
) -> UserListResponse:
    store = get_app_store()
    page_permissions = store.list_page_permissions()
    users = [
        UserPublic.model_validate(public_user(user, page_permissions=page_permissions))
        for user in store.list_users()
    ]
    # 分配角色只需要名称；角色权限明细仍由独立的角色管理接口提供。
    return UserListResponse(
        users=users, total=len(users), role_names=store.identity.list_role_names()
    )


@router.post("", response_model=UserPublic)
def create_user(
    request: UserCreateRequest,
    current: CurrentUser = Depends(require_permissions(Permission.USERS_MANAGE)),
) -> UserPublic:
    role_names = request.roles or ["user"]
    _assert_can_assign_roles(current, role_names)
    try:
        user = get_app_store().create_user(
            username=request.username,
            password_hash=hash_password(request.password),
            display_name=request.display_name,
            role_names=role_names,
            is_active=request.is_active,
        )
    except UsernameAlreadyExistsError as exc:
        raise HTTPException(status_code=HTTPStatus.CONFLICT, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    get_app_store().audit(current.id, "users.create", user["id"], {"username": user["username"]})
    return UserPublic.model_validate(public_user(user))


@router.patch("/{user_id}", response_model=UserPublic)
def update_user(
    user_id: str,
    request: UserUpdateRequest,
    current: CurrentUser = Depends(require_permissions(Permission.USERS_MANAGE)),
) -> UserPublic:
    store = get_app_store()
    target = store.get_user_by_id(user_id)
    if not target:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="User not found")
    _assert_can_manage_user(current, target)
    if request.roles is not None:
        _assert_can_assign_roles(current, request.roles)
    try:
        user = store.update_user(
            user_id,
            display_name=request.display_name,
            password_hash=hash_password(request.password) if request.password else None,
            role_names=request.roles,
            is_active=request.is_active,
        )
    except KeyError as exc:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="User not found") from exc
    except Exception as exc:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    store.audit(current.id, "users.update", user_id)
    return UserPublic.model_validate(public_user(user))
