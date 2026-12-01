import { request } from "@/lib/api/transport";
import type {
  AuthUser,
  PagePermissionUpdateRequest,
  RoleListResponse,
  RoleUpdateRequest,
  UserCreateRequest,
  UserListResponse,
  UserUpdateRequest,
} from "@/types/app";

export function listUsers(init?: RequestInit) {
  return request<UserListResponse>("/api/v1/users", init);
}

export function createUser(payload: UserCreateRequest) {
  return request<AuthUser>("/api/v1/users", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateUser(userId: string, payload: UserUpdateRequest) {
  return request<AuthUser>(`/api/v1/users/${encodeURIComponent(userId)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function listRoles(init?: RequestInit) {
  return request<RoleListResponse>("/api/v1/roles", init);
}

export function saveRole(name: string, payload: RoleUpdateRequest, options: { createOnly?: boolean } = {}) {
  const query = options.createOnly ? "?create_only=true" : "";
  return request<RoleListResponse["roles"][number]>(`/api/v1/roles/${encodeURIComponent(name)}${query}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export function savePagePermission(page: string, payload: PagePermissionUpdateRequest) {
  return request<RoleListResponse>(`/api/v1/roles/pages/${encodeURIComponent(page)}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}
