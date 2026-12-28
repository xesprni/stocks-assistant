import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState,
  useSyncExternalStore, type ReactNode,
} from "react";
import { getSetupStatus } from "@/lib/api/auth";

export const DEFAULT_GLASS_INTENSITY = 55;
export const GLASS_INTENSITY_STEP = 5;

const GlassAppearance = createContext({
  intensity: DEFAULT_GLASS_INTENSITY,
  acceptIntensity: (_value: number) => {},
  publishIntensity: (_value: number) => {},
});

export function GlassAppearanceProvider({ children }: { children: ReactNode }) {
  const [intensity, setIntensity] = useState(DEFAULT_GLASS_INTENSITY);
  const pending = useRef<AbortController | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);

  const acceptIntensity = useCallback((value: number) => {
    pending.current?.abort();
    setIntensity(value);
  }, []);

  useEffect(() => {
    // 其他标签页只通知变更；数值始终从服务端读取，切回窗口也会取得其他设备的更新。
    function refresh() {
      if (document.hidden) return;
      pending.current?.abort();
      const controller = new AbortController();
      pending.current = controller;
      void getSetupStatus(controller.signal).then((status) => {
        if (!controller.signal.aborted && status.app_glass_intensity != null) {
          setIntensity(status.app_glass_intensity);
        }
      }).catch(() => { /* 后台刷新失败时沿用最近一次确认值。 */ });
    }
    const updates = typeof BroadcastChannel === "function" ? new BroadcastChannel("stocks-assistant-glass") : null;
    channel.current = updates;
    updates?.addEventListener("message", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      updates?.close();
      channel.current = null;
      pending.current?.abort();
    };
  }, []);

  const publishIntensity = useCallback((value: number) => {
    acceptIntensity(value);
    channel.current?.postMessage("saved");
  }, [acceptIntensity]);

  const value = useMemo(
    () => ({ intensity, acceptIntensity, publishIntensity }),
    [intensity, acceptIntensity, publishIntensity],
  );

  return (
    <GlassAppearance.Provider value={value}>
      {children}
    </GlassAppearance.Provider>
  );
}

export function useGlassAppearance() {
  return useContext(GlassAppearance);
}

// 固定栏覆盖整个滚动区。触屏只采样控件自身，避免 Glisse 每帧测量和过滤整页。
export function useWorkspaceGlassBackdrop() {
  const [pointer] = useState(() => window.matchMedia("(pointer: coarse)"));
  const subscribe = useCallback((notify: () => void) => {
    pointer.addEventListener("change", notify);
    return () => pointer.removeEventListener("change", notify);
  }, [pointer]);
  return useSyncExternalStore(subscribe, () => !pointer.matches);
}

export function useGlassMaterial(intensity: number | null) {
  useLayoutEffect(() => {
    if (intensity === null) return;
    const level = intensity / 100;
    const root = document.documentElement;
    // 滑杆每一档都会更新材质，只有开关折射时才需要通知 Glisse 重新查找背景。
    const refraction = intensity === 0 ? "off" : "on";
    if (root.dataset.glisseRefraction !== refraction) root.dataset.glisseRefraction = refraction;
    root.style.setProperty("--glass-level", String(level));
    root.style.setProperty("--glass-frost", (20 - 14 * level).toFixed(1) + "px");
    // Glisse 直接读取数值绘制折射边缘。
    root.style.setProperty("--lg-glass-bend", String(3 * level));
    root.style.setProperty("--lg-segment-bend", String(0.6 * level));
    root.style.setProperty("--lg-slider-bend", String(1.5 * level));
    root.style.setProperty("--lg-switch-bend", String(0.9 * level));
    root.style.setProperty("--lg-glass-depth", String(0.12 + 0.34 * level));
    root.style.setProperty("--lg-glass-dispersion", String(0.9 * level));
    root.style.setProperty("--lg-rim-shine", String(0.10 + 0.40 * level));
  }, [intensity]);
}
