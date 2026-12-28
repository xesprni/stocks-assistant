import { Lightbulb, LightbulbOff, Loader2 } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { useErrorToast } from "@/components/common/Toast";
import { useI18n } from "@/i18n/react";
import { readStoredBoolean, writeStoredBoolean } from "@/lib/local-storage";
import { cn } from "@/lib/utils";

type WakeStatus = "off" | "requesting" | "active" | "paused" | "denied";

const ScreenWakeLockContext = createContext<{
  supported: boolean;
  enabled: boolean;
  status: WakeStatus;
  toggle: () => void;
} | null>(null);

export function ScreenWakeLockProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const storageKey = `stocks-assistant.screen-awake.${userId}`;
  const supported = window.isSecureContext && typeof navigator.wakeLock?.request === "function";
  const [enabled, setEnabled] = useState(() => supported && readStoredBoolean(storageKey, false));
  const [status, setStatus] = useState<WakeStatus>("off");
  const { messages } = useI18n();
  useErrorToast(status === "denied" ? messages.shell.screenAwake.denied : "");

  useEffect(() => {
    if (!enabled || !supported) return;
    let generation = 0;
    let requesting = false;
    let lock: WakeLockSentinel | null = null;

    function release() {
      generation++;
      requesting = false;
      const held = lock;
      lock = null;
      if (held) void held.release().catch(() => {});
    }

    async function syncVisibility() {
      if (document.visibilityState !== "visible") {
        release();
        setStatus("paused");
        return;
      }
      if (requesting || (lock && !lock.released)) return;
      requesting = true;
      const request = ++generation;
      setStatus("requesting");
      try {
        const acquired = await navigator.wakeLock.request("screen");
        // 请求返回时可能已切到后台、关闭开关或退出账号。
        if (request !== generation) {
          await acquired.release();
          return;
        }
        lock = acquired;
        setStatus(acquired.released ? "paused" : "active");
        acquired.addEventListener("release", () => {
          if (lock !== acquired) return;
          lock = null;
          setStatus("paused");
        }, { once: true });
      } catch {
        if (request !== generation) return;
        if (document.visibilityState !== "visible") {
          setStatus("paused");
          return;
        }
        setStatus("denied");
        setEnabled(false);
        writeStoredBoolean(storageKey, false);
      } finally {
        if (request === generation) requesting = false;
      }
    }

    document.addEventListener("visibilitychange", syncVisibility);
    void syncVisibility();
    return () => {
      document.removeEventListener("visibilitychange", syncVisibility);
      release();
    };
  }, [enabled, storageKey, supported]);

  const toggle = useCallback(() => {
    setEnabled((current) => {
      const next = !current;
      setStatus(next ? "requesting" : "off");
      writeStoredBoolean(storageKey, next);
      return next;
    });
  }, [storageKey]);

  const value = useMemo(
    () => ({ supported, enabled, status, toggle }),
    [supported, enabled, status, toggle],
  );

  return <ScreenWakeLockContext.Provider value={value}>{children}</ScreenWakeLockContext.Provider>;
}

export function ScreenWakeLockButton({ compact = false }: { compact?: boolean }) {
  const wake = useContext(ScreenWakeLockContext);
  const { messages } = useI18n();
  if (!wake) return null;
  const copy = messages.shell.screenAwake;
  const { enabled, status, supported, toggle } = wake;
  const hint = supported ? copy[status] : copy.unsupported;
  const Icon = status === "requesting" ? Loader2 : status === "active" ? Lightbulb : LightbulbOff;
  return (
    <button type="button" aria-label={copy.label} aria-pressed={enabled} aria-description={hint}
      disabled={!supported} title={hint} onClick={toggle}
      className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-md text-xs focus-visible:outline-ring disabled:opacity-60",
        compact ? "min-h-9 min-w-9 justify-center px-1.5" : "w-full gap-2.5 px-2 py-2 text-start",
        status === "active" ? "bg-primary/10 text-primary" : "text-muted-foreground enabled:hover:bg-muted")}>
      <Icon aria-hidden="true" className={cn("size-4 shrink-0", status === "requesting" && "animate-spin")} />
      {compact ? <span className="hidden min-[360px]:inline">{status === "paused" ? copy.pausedShort : copy.short}</span> : (
        <span className="min-w-0">
          <span className="block font-medium text-foreground">{copy.label}</span>
          <span className="block text-[11px]">{hint}</span>
        </span>
      )}
    </button>
  );
}
