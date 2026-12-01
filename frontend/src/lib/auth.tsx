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
import { browserLogoutPending, resumeBrowserSession } from "@/lib/api/transport";
import type { AuthUser } from "@/types/app";

type AuthState = {
  loading: boolean;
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
const DEV_AUTH_ENABLED = import.meta.env.DEV && import.meta.env.VITE_DEV_AUTH_BYPASS === "true";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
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
    async function load() {
      setLoading(true);
      try {
        const setup = await getSetupStatus();
        if (!mounted) return;
        if (browserLogoutPending()) {
          setSetupRequired(setup.setup_required);
          await retryBrowserLogout();
          return;
        }
        const devTokens = DEV_AUTH_ENABLED ? await devLogin().catch(() => null) : null;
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
          const tokens = await resumeBrowserSession().catch(() => null);
          if (!mounted) return;
          if (tokens) {
            setAuthTokens(tokens);
            setUser(tokens.user);
            return;
          }
        }
        if (getStoredAccessToken()) {
          const me = await getMe();
          if (mounted) setUser(me);
        }
      } catch {
        if (mounted) {
          setUser(null);
        }
      } finally {
        if (mounted) setLoading(false);
      }
    }
    load();
    return () => {
      mounted = false;
    };
  }, []);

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
    loading,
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
  }), [loading, permissions, reauthMessage, reauthRequired, setupRequired, user]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used within AuthProvider");
  return value;
}
