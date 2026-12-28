import { AuthExpiredError, AuthSessionManager, waitWithSignal } from "@/lib/auth-session";
import { readStoredText, removeStoredValue, writeStoredValue } from "@/lib/local-storage";
import type {
  AuthTokenResponse
} from "@/types/app";

export const API_BASE = import.meta.env.VITE_API_BASE ?? "";

export const ACCESS_TOKEN_KEY = "stocks_assistant_access_token";

export const REFRESH_TOKEN_KEY = "stocks_assistant_refresh_token";

export const DEVICE_ID_KEY = "stocks_assistant_device_id";

export const DEVICE_ID_HEADER = "X-Device-Id";

export const AUTH_EXPIRED_EVENT = "stocks-assistant:auth-expired";

export const AUTH_RETRY_EXCLUDED_PATHS = new Set([
  "/api/v1/auth/login",
  "/api/v1/auth/dev-login",
  "/api/v1/auth/logout",
  "/api/v1/auth/refresh",
  "/api/v1/auth/setup",
  "/api/v1/auth/setup/status",
  "/api/v1/config/longbridge/oauth/callback",
]);

// GET 请求在途去重：同一 path 同时只保留一个请求，完成自动清除。
export const inflightGetRequests = new Map<string, Promise<unknown>>();

// 升级时一次性接管旧令牌；后续刷新凭据只存在于 HttpOnly cookie。
function takeLegacyCredentials() {
  const tokens = { access_token: readStoredText(ACCESS_TOKEN_KEY), refresh_token: readStoredText(REFRESH_TOKEN_KEY) };
  removeStoredValue(ACCESS_TOKEN_KEY);
  removeStoredValue(REFRESH_TOKEN_KEY);
  return tokens;
}
let activeUserId: string | undefined;
const ACCOUNT_KEY = "stocks-assistant-browser-account";
const PENDING_LOGOUT_KEY = "stocks-assistant-logout-pending";
export function browserLogoutPending() { return readStoredText(PENDING_LOGOUT_KEY) === "1"; }
export function markBrowserLogoutPending() { writeStoredValue(PENDING_LOGOUT_KEY, "1"); }
export function finishBrowserLogout() { removeStoredValue(PENDING_LOGOUT_KEY); }
if (typeof window !== "undefined") {
  window.addEventListener("storage", event => {
    if (event.key === ACCOUNT_KEY && event.newValue !== (activeUserId ?? null)) {
      authSession.clear();
      window.location.reload();
    }
  });
}

// 多标签页共用刷新 cookie，签发、轮换和注销必须按同一顺序完成。
export async function withBrowserAuthLock<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (globalThis.navigator?.locks) {
    return await navigator.locks.request("stocks-auth-refresh", { signal }, operation);
  }
  return operation();
}

async function refreshBrowserSession(token: string, signal: AbortSignal) {
  const rotate = async () => {
    if (browserLogoutPending()) throw new AuthExpiredError("Signed out");
    const response = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
      method: "POST", signal, credentials: "include",
      headers: { "Content-Type": "application/json", "X-Auth-Mode": "cookie", [DEVICE_ID_HEADER]: getDeviceId() },
      body: JSON.stringify({ refresh_token: token, device_id: getDeviceId() }),
    });
    if (!response.ok) {
      const message = apiErrorDetail(await response.json().catch(() => null), "Authentication expired");
      if (response.status === 401 || response.status === 403) throw new AuthExpiredError(message);
      throw new ApiHttpError(response.status, message);
    }
    const next: AuthTokenResponse = await response.json();
    if (!next.access_token) throw new AuthExpiredError("Authentication required");
    if (activeUserId && next.user && activeUserId !== next.user.id) throw new AuthExpiredError("Authentication session changed");
    return next;
  };
  return withBrowserAuthLock(rotate, signal);
}

let bootstrap: { generation: number; promise: Promise<AuthTokenResponse> } | undefined;
export function resumeBrowserSession(signal?: AbortSignal) {
  signal?.throwIfAborted();
  const generation = authSession.generation;
  if (bootstrap?.generation !== generation) {
    // 刷新会消费旧 cookie。界面可以停止等待，已发出的轮换仍须接收替代 cookie。
    const promise = refreshBrowserSession(authSession.refreshToken, authSession.signal).then(tokens => {
      authSession.assertCurrent(generation);
      return tokens;
    }).finally(() => {
      if (bootstrap?.promise === promise) bootstrap = undefined;
    });
    bootstrap = { generation, promise };
  }
  return signal ? waitWithSignal(bootstrap.promise, signal) : bootstrap.promise;
}

export const authSession = new AuthSessionManager({
  initial: takeLegacyCredentials(),
  cookieRefresh: true,
  persist() {},
  refresh: refreshBrowserSession,
  onExpired: notifyAuthExpired,
});

export class ApiHttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
  }
}

export function getStoredAccessToken() {
  return authSession.accessToken;
}

export function getStoredRefreshToken() {
  return authSession.refreshToken;
}

export function getDeviceId() {
  let deviceId = readStoredText(DEVICE_ID_KEY);
  if (!deviceId) {
    deviceId = globalThis.crypto?.randomUUID?.() ?? `device-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    writeStoredValue(DEVICE_ID_KEY, deviceId);
  }
  return deviceId;
}

export function setAuthTokens(tokens: { access_token: string; refresh_token: string }) {
  activeUserId = (tokens as Partial<AuthTokenResponse>).user?.id;
  if (activeUserId) writeStoredValue(ACCOUNT_KEY, activeUserId);
  authSession.replace(tokens);
  inflightGetRequests.clear();
}

export function getAuthSessionGeneration() { return authSession.generation; }

export function restoreAuthTokens(tokens: { access_token: string; refresh_token: string }, generation: number) {
  authSession.restore(tokens, generation);
}

const USER_SCOPED_STORAGE_PREFIXES = [
  "stocks_assistant_dashboard_snapshot_v1",
  "stocks-assistant.page-views.v1",
  "stocks-assistant-active-session",
  "stocks-assistant.news.",
];

function clearStorageByPrefixes(storage: Storage | undefined) {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key && USER_SCOPED_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        keys.push(key);
      }
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // 隐私模式或受限环境可能拒绝遍历存储。
  }
}

export function clearAuthTokens() {
  activeUserId = undefined;
  removeStoredValue(ACCOUNT_KEY);
  if (typeof window !== "undefined") {
    clearStorageByPrefixes(window.sessionStorage);
    clearStorageByPrefixes(window.localStorage);
  }
  authSession.clear();
  inflightGetRequests.clear();
}

export function notifyAuthExpired(message: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT, { detail: { message } }));
}

export function resolveAuthRecovery() { authSession.resolveRecovery(); }

export function rejectAuthRecovery(message = "Authentication required") { authSession.rejectRecovery(message); }

export function addAuthExpiredListener(listener: (message: string) => void) {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<{ message?: string }>).detail;
    listener(typeof detail?.message === "string" ? detail.message : "Authentication expired");
  };
  window.addEventListener(AUTH_EXPIRED_EVENT, handler);
  return () => window.removeEventListener(AUTH_EXPIRED_EVENT, handler);
}

export function authHeaders(init?: RequestInit) {
  const headers = new Headers(init?.headers);
  const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData;
  if (!isFormData && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  headers.set("X-Auth-Mode", "cookie");
  headers.set(DEVICE_ID_HEADER, getDeviceId());
  if (authSession.accessToken) headers.set("Authorization", `Bearer ${authSession.accessToken}`);
  return headers;
}

export function linkSessionSignal(signal?: AbortSignal | null) {
  const session = authSession.signal;
  const noop = () => {};
  if (!signal || session.aborted || signal === session) return { signal: session, release: noop };
  if (signal.aborted) return { signal, release: noop };
  if (typeof AbortSignal.any === "function") return { signal: AbortSignal.any([signal, session]), release: noop };
  // 支持 Web Push 的早期 iOS 尚无 AbortSignal.any；请求结束时释放会话监听器。
  const combined = new AbortController();
  const release = () => {
    signal.removeEventListener("abort", abort);
    session.removeEventListener("abort", abort);
  };
  const abort = (e: Event) => { release(); combined.abort((e.target as AbortSignal).reason); };
  signal.addEventListener("abort", abort);
  session.addEventListener("abort", abort);
  return { signal: combined.signal, release };
}

export function sessionSignal(signal?: AbortSignal | null) {
  return linkSessionSignal(signal).signal;
}

/** Shared authentication boundary for JSON, blobs and both streaming protocols. */
export async function authenticatedFetch(path: string, init?: RequestInit, generation = authSession.generation, signal = sessionSignal(init?.signal)): Promise<Response> {
  authSession.assertCurrent(generation);
  const issuesCookie = init?.method === "POST" &&
    (path === "/api/v1/auth/login" || path === "/api/v1/auth/dev-login" || path === "/api/v1/auth/setup");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    signal.throwIfAborted();
    authSession.assertCurrent(generation);
    const access = authSession.accessToken;
    const send = () => fetch(`${API_BASE}${path}`, { credentials: "include", ...init, signal, headers: authHeaders(init) });
    const response = await waitWithSignal(issuesCookie ? withBrowserAuthLock(async () => {
      const issued = await send();
      if (issued.ok) finishBrowserLogout();
      return issued;
    }, signal) : send(), signal);
    authSession.assertCurrent(generation);
    if (response.status !== 401 || attempt > 0 || AUTH_RETRY_EXCLUDED_PATHS.has(path)) return response;
    await response.body?.cancel();
    await authSession.authorizeRetry(generation, access, signal);
  }
  throw new Error("Authentication required");
}

export function apiErrorDetail(body: unknown, fallback: string) {
  if (!body || typeof body !== "object") return fallback;
  const detail = (body as { detail?: unknown }).detail;
  if (typeof detail === "string" && detail.trim()) return detail;
  if (Array.isArray(detail)) {
    const messages = detail.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const record = item as { loc?: unknown; msg?: unknown };
      const message = typeof record.msg === "string" ? record.msg : "";
      if (!message) return [];
      const location = Array.isArray(record.loc)
        ? record.loc.filter((part) => part !== "body").map(String).join(" › ")
        : "";
      return [location ? `${location}: ${message}` : message];
    });
    if (messages.length) return messages.join("；");
  }
  if (detail && typeof detail === "object") {
    const message = (detail as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return fallback;
}

export async function request<T>(path: string, init?: RequestInit, responseType: "json" | "blob" = "json"): Promise<T> {
  const generation = authSession.generation;
  const isGet = !init?.method || init.method === "GET";
  // Abortable requests own their lifetime and cannot share another caller's cancellation.
  const deduplicate = isGet && !init?.signal;
  const key = `${generation}:${responseType}:${path}`;
  if (deduplicate) {
    const existing = inflightGetRequests.get(key);
    if (existing) return existing as Promise<T>;
  }
  const linked = linkSessionSignal(init?.signal);
  const run = async () => {
    const response = await authenticatedFetch(path, init, generation, linked.signal);
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new ApiHttpError(response.status, apiErrorDetail(body, response.statusText || "Request failed"));
    }
    const value = await (responseType === "blob" ? response.blob() : response.json());
    authSession.assertCurrent(generation);
    init?.signal?.throwIfAborted();
    return value as T;
  };
  const promise = run().finally(() => {
    linked.release();
    if (inflightGetRequests.get(key) === promise) inflightGetRequests.delete(key);
  });
  if (deduplicate) inflightGetRequests.set(key, promise);
  return promise;
}
