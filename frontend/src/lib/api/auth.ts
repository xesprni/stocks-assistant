import { API_BASE, authHeaders, authSession, browserLogoutPending, clearAuthTokens, finishBrowserLogout, getDeviceId, markBrowserLogoutPending, request, withBrowserAuthLock } from "@/lib/api/transport";
import type {
  AuthTokenResponse,
  TwoFactorSetupResponse,
  AuthUser,
  ChangePasswordRequest,
  LoginDeviceHeartbeatResponse,
  LoginSessionListResponse,
  SetupStatusResponse,
  UserProfileUpdateRequest,
} from "@/types/app";

export function checkHealth() {
  return request<{ status: string }>("/api/v1/health");
}

export function getSetupStatus(signal?: AbortSignal) {
  return request<SetupStatusResponse>("/api/v1/auth/setup/status", { signal });
}

export function setupAdmin(payload: { username: string; password: string; display_name?: string }) {
  return request<AuthTokenResponse>("/api/v1/auth/setup", {
    method: "POST",
    body: JSON.stringify({ ...payload, device_id: getDeviceId() }),
  });
}

export function login(payload: { username: string; password: string; two_factor_code?: string }) {
  return request<AuthTokenResponse>("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ ...payload, device_id: getDeviceId() }),
  });
}

export function devLogin(signal?: AbortSignal) {
  return request<AuthTokenResponse>("/api/v1/auth/dev-login", {
    method: "POST",
    signal,
  });
}

export function getMe(signal?: AbortSignal) {
  return request<AuthUser>("/api/v1/auth/me", { signal });
}

export function updateOwnProfile(payload: UserProfileUpdateRequest) {
  return request<AuthUser>("/api/v1/auth/me/profile", {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function changeOwnPassword(payload: ChangePasswordRequest) {
  return request<{ status: string }>("/api/v1/auth/me/password", {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function listLoginSessions(init?: RequestInit) {
  return request<LoginSessionListResponse>("/api/v1/auth/sessions", init);
}

export function revokeOtherLoginDevices() {
  return request<{ status: string; revoked_devices: number; revoked_sessions: number }>(
    "/api/v1/auth/sessions/revoke-others",
    { method: "POST" },
  );
}

export function heartbeatLoginDevice() {
  return request<LoginDeviceHeartbeatResponse>("/api/v1/auth/device/heartbeat", {
    method: "POST",
    body: JSON.stringify({ device_id: getDeviceId() }),
  });
}

export function revokeLoginSession(sessionId: string, userId?: string) {
  const query = userId ? `?user_id=${encodeURIComponent(userId)}` : "";
  return request<{ status: string; revoked_current: boolean }>(`/api/v1/auth/sessions/${encodeURIComponent(sessionId)}${query}`, {
    method: "DELETE",
  });
}

export function deleteLoginDevice(deviceId: string, userId?: string) {
  const query = userId ? `?user_id=${encodeURIComponent(userId)}` : "";
  return request<{ status: string; deleted: number; deleted_current: boolean }>(
    `/api/v1/auth/sessions/${encodeURIComponent(deviceId)}/device${query}`,
    { method: "DELETE" },
  );
}

export function deleteLoginRecord(deviceId: string, recordId: string, userId?: string) {
  const query = userId ? `?user_id=${encodeURIComponent(userId)}` : "";
  return request<{ status: string; deleted_current: boolean }>(
    `/api/v1/auth/sessions/${encodeURIComponent(deviceId)}/records/${encodeURIComponent(recordId)}${query}`,
    { method: "DELETE" },
  );
}

function revokeBrowserCookie(token: string, headers: Headers, retry: boolean, signal?: AbortSignal) {
  return withBrowserAuthLock(async () => {
    if (retry && !browserLogoutPending()) return;
    const response = await fetch(`${API_BASE}/api/v1/auth/logout`, {
      method: "POST", credentials: "include", headers, signal, body: JSON.stringify({ refresh_token: token }),
    });
    if (response.ok) finishBrowserLogout();
  }, signal).catch(() => undefined);
}

export function retryBrowserLogout(signal?: AbortSignal) {
  return revokeBrowserCookie("", authHeaders(), true, signal);
}

export async function logout() {
  // 断线时先保留退出意图，防止刷新页面后从尚未被服务端撤销的 cookie 恢复身份。
  markBrowserLogoutPending();
  const pending = revokeBrowserCookie(authSession.refreshToken, authHeaders(), false);
  clearAuthTokens();
  await pending;
}

export function startTwoFactorSetup(current_password: string) {
  return request<TwoFactorSetupResponse>("/api/v1/auth/me/two-factor/setup", {
    method: "POST", body: JSON.stringify({ current_password }),
  });
}

export function enableTwoFactor(current_password: string, code: string) {
  return request<{ recovery_codes: string[] }>("/api/v1/auth/me/two-factor/enable", {
    method: "POST", body: JSON.stringify({ current_password, code }),
  });
}

export function disableTwoFactor(current_password: string, code: string) {
  return request<{ status: string }>("/api/v1/auth/me/two-factor/disable", {
    method: "POST", body: JSON.stringify({ current_password, code }),
  });
}
