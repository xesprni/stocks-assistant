import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import {
  addAuthExpiredListener,
  login as apiLogin,
  logout as apiLogout,
  clearAuthTokens,
  devLogin,
  getAuthSessionGeneration,
  getMe,
  getSetupStatus,
  getStoredAccessToken,
  getStoredRefreshToken,
  heartbeatLoginDevice,
  rejectAuthRecovery,
  resolveAuthRecovery,
  restoreAuthTokens,
  setAuthTokens,
  setupAdmin,
  updateOwnProfile,
} from "@/lib/api";
import { retryBrowserLogout } from "@/lib/api/auth";
import { ApiHttpError, browserLogoutPending, resumeBrowserSession } from "@/lib/api/transport";
import { AuthExpiredError } from "@/lib/auth-session";
import { useGlassAppearance } from "@/lib/glass-appearance";
import type { AuthUser } from "@/types/app";

type AuthState = {
  loading: boolean;
  startupFailed: boolean;
  retryStartup: () => void;
  reauthRequired: boolean;
  reauthMessage: string;
  setupRequired: boolean;
  user: AuthUser | null;
  permissions: Set<string>;
  login: (username: string, password: string, twoFactorCode?: string) => Promise<void>;
  reauthenticate: (password: string, twoFactorCode?: string) => Promise<void>;
  setup: (payload: { username: string; password: string; display_name?: string }) => Promise<void>;
  updateProfile: (payload: { display_name?: string; avatar_base64?: string }) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  can: (permission: string) => boolean;
};

const AuthContext = createContext<AuthState | null>(null);
const DEVICE_HEARTBEAT_INTERVAL_MS = 60_000;
const AUTH_STARTUP_TIMEOUT_MS = 12_000;
const DEV_AUTH_ENABLED = import.meta.env.DEV && import.meta.env.VITE_DEV_AUTH_BYPASS === "true";

export function AuthProvider({ children }: { children: ReactNode }) {
  const { acceptIntensity } = useGlassAppearance();
  const [startup, setStartup] = useState<"loading" | "ready" | "unavailable">("loading");
  const [attempt, setAttempt] = useState(0);
  const [reauthRequired, setReauthRequired] = useState(false);
  const [reauthMessage, setReauthMessage] = useState("");
  const [setupRequired, setSetupRequired] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const userRef = useRef<AuthUser | null>(null);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    let mounted = true;
    const controller = new AbortController();
    const { signal } = controller;
    // 状态检查、等待跨标签页的锁和会话恢复共用一次启动期限。
    const timer = window.setTimeout(() => controller.abort(), AUTH_STARTUP_TIMEOUT_MS);
    async function load() {
      let outcome: "ready" | "unavailable" = "ready";
      try {
        const setup = await getSetupStatus(signal);
        if (!mounted) return;
        if (setup.app_glass_intensity != null) acceptIntensity(setup.app_glass_intensity);
        if (browserLogoutPending()) {
          setSetupRequired(setup.setup_required);
          await retryBrowserLogout(signal);
          return;
        }
        const devTokens = DEV_AUTH_ENABLED ? await devLogin(signal).catch(() => null) : null;
        signal.throwIfAborted();
        if (!mounted) return;
        if (devTokens) {
          setAuthTokens(devTokens);
          setSetupRequired(false);
          setUser(devTokens.user);
          resolveAuthRecovery();
          return;
        }
        setSetupRequired(setup.setup_required);
        if (setup.setup_required) {
          clearAuthTokens();
          setUser(null);
          return;
        }
        if (setup.browser_session || getStoredRefreshToken()) {
          const tokens = await resumeBrowserSession(signal).catch((error: unknown) => {
            if (error instanceof AuthExpiredError) return null;
            throw error;
          });
          if (!mounted) return;
          if (tokens) {
            setAuthTokens(tokens);
            setUser(tokens.user);
            return;
          }
        }
        if (getStoredAccessToken()) {
          const me = await getMe(signal);
          if (mounted) setUser(me);
        }
      } catch (error) {
        if (mounted) setUser(null);
        if (!(error instanceof AuthExpiredError) &&
            !(error instanceof ApiHttpError && (error.status === 401 || error.status === 403))) {
          outcome = "unavailable";
        }
      } finally {
        window.clearTimeout(timer);
        if (mounted) setStartup(outcome);
      }
    }
    load();
    return () => {
      mounted = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [attempt, acceptIntensity]);

  useEffect(() => addAuthExpiredListener((message) => {
    if (userRef.current) {
      setReauthMessage(message);
      setReauthRequired(true);
    } else {
      setUser(null);
      rejectAuthRecovery(message);
    }
  }), []);

  useEffect(() => {
    if (!user) return undefined;
    let disposed = false;
    let timer: number | undefined;

    async function sendHeartbeat() {
      if (disposed || document.visibilityState === "hidden") return;
      try {
        await heartbeatLoginDevice();
      } catch {
        // 心跳只维护设备活跃状态；认证失效由统一请求恢复流程处理。
      }
    }

    void sendHeartbeat();
    timer = window.setInterval(() => void sendHeartbeat(), DEVICE_HEARTBEAT_INTERVAL_MS);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") void sendHeartbeat();
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      disposed = true;
      if (timer) window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [user?.id]);

  const permissions = useMemo(() => new Set(user?.permissions ?? []), [user?.permissions]);

  const value = useMemo<AuthState>(() => ({
    loading: startup === "loading",
    startupFailed: startup === "unavailable",
    retryStartup() {
      setStartup("loading");
      setAttempt((previous) => previous + 1);
    },
    reauthRequired,
    reauthMessage,
    setupRequired,
    user,
    permissions,
    async login(username: string, password: string, twoFactorCode?: string) {
      const tokens = await apiLogin({ username, password, two_factor_code: twoFactorCode });
      setAuthTokens(tokens);
      setReauthRequired(false);
      setReauthMessage("");
      setSetupRequired(false);
      setUser(tokens.user);
      resolveAuthRecovery();
    },
    async reauthenticate(password: string, twoFactorCode?: string) {
      if (!user) throw new Error("Authentication required");
      const generation = getAuthSessionGeneration();
      const tokens = await apiLogin({ username: user.username, password, two_factor_code: twoFactorCode });
      if (getAuthSessionGeneration() !== generation) throw new DOMException("Authentication session changed", "AbortError");
      if (tokens.user.id !== user.id) {
        clearAuthTokens();
        setUser(null);
        rejectAuthRecovery("Please sign in with the same account to continue");
        throw new Error("Please sign in with the same account to continue");
      }
      restoreAuthTokens(tokens, generation);
      setReauthRequired(false);
      setReauthMessage("");
      setSetupRequired(false);
      setUser(tokens.user);
      resolveAuthRecovery();
    },
    async setup(payload) {
      const tokens = await setupAdmin(payload);
      setAuthTokens(tokens);
      setReauthRequired(false);
      setReauthMessage("");
      setSetupRequired(false);
      setUser(tokens.user);
      resolveAuthRecovery();
    },
    async updateProfile(payload) {
      const nextUser = await updateOwnProfile(payload);
      setUser(nextUser);
      return nextUser;
    },
    async refreshUser() {
      setUser(await getMe());
    },
    async logout() {
      // 显式登出时清理共享设备上的 Web Push 订阅，避免其他使用者收到原账号股价提醒。
      if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
        try {
          const registration = await navigator.serviceWorker.getRegistration();
          const subscription = await registration?.pushManager?.getSubscription();
          if (subscription) {
            await subscription.unsubscribe().catch(() => {});
          }
        } catch {
          // 浏览器不支持或未启用 Push 时忽略。
        }
      }
      const pending = apiLogout();
      setReauthRequired(false);
      setReauthMessage("");
      setUser(null);
      rejectAuthRecovery();
      await pending;
    },
    can(permission: string) {
      return permissions.has("*") || permissions.has(permission);
    },
  }), [startup, permissions, reauthMessage, reauthRequired, setupRequired, user]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used within AuthProvider");
  return value;
}
