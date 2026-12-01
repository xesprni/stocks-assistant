import type { EffectiveTheme, Theme } from "@/types/ui";

export function isTheme(value: string | null): value is Theme {
  return value === "system" || value === "dark" || value === "light";
}

export function isCompactChatViewport(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 1279px)").matches;
}

export function observeVisualViewport(update: (height: number, top: number) => void) {
  const viewport = window.visualViewport;
  function sync() {
    // iOS 键盘改变可视区；用户捏合放大时，让浏览器自行平移和缩放原布局。
    if (viewport && Math.abs(viewport.scale - 1) > 0.01) return;
    update(viewport?.height ?? window.innerHeight, viewport?.offsetTop ?? 0);
  }
  sync();
  viewport?.addEventListener("resize", sync);
  viewport?.addEventListener("scroll", sync);
  window.addEventListener("resize", sync);
  return () => {
    viewport?.removeEventListener("resize", sync);
    viewport?.removeEventListener("scroll", sync);
    window.removeEventListener("resize", sync);
  };
}

export function systemTheme(): EffectiveTheme {
  if (typeof window === "undefined") return "dark";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function effectiveTheme(theme: Theme, systemPreference: EffectiveTheme): EffectiveTheme {
  return theme === "system" ? systemPreference : theme;
}
