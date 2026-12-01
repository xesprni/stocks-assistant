import { createContext, useContext, useLayoutEffect, useState } from "react";

type ViewValue = string | number | boolean | null;
type ScrollPoint = { top: number; left: number };

export interface PageView {
  values: Record<string, ViewValue>;
  scroll: Record<string, ScrollPoint>;
  focus?: string;
}

export const PageViewContext = createContext<PageView | null>(null);

// 每条历史记录单独挂载页面，只保存视图选项，行情等业务数据仍由页面请求。
export function usePageViewState<T extends ViewValue>(key: string, initial: T | (() => T)) {
  const view = useContext(PageViewContext);
  const [value, setValue] = useState<T>(() => {
    const saved = view?.values[key];
    if (saved !== undefined) return saved as T;
    return typeof initial === "function" ? initial() : initial;
  });
  useLayoutEffect(() => {
    if (view) view.values[key] = value;
  }, [key, value, view]);
  return [value, setValue] as const;
}

function scrollRegions(main: HTMLElement) {
  const regions = new Map([["main", main]]);
  for (const element of main.querySelectorAll<HTMLElement>("[data-history-scroll]")) {
    regions.set(element.dataset.historyScroll!, element);
  }
  return regions;
}

export function trackPageView(main: HTMLElement, view: PageView) {
  const pending = new Map(Object.entries(view.scroll));
  let focus = view.focus;
  main.scrollTo({ top: 0, left: 0, behavior: "instant" });
  const changes = new MutationObserver(restore);
  const events = new AbortController();
  function stop() {
    changes.disconnect();
    events.abort();
  }
  function cancel() {
    pending.clear();
    focus = undefined;
    stop();
  }
  function restore() {
    if (focus) {
      const target = main.querySelector<HTMLElement>(`[data-history-focus="${CSS.escape(focus)}"]`);
      if (target?.getClientRects().length) {
        target.focus({ preventScroll: true });
        focus = undefined;
      }
    }
    for (const [key, element] of scrollRegions(main)) {
      const point = pending.get(key);
      if (!point || !element.clientHeight) continue;
      element.scrollTo({ ...point, behavior: "instant" });
      if (!focus && Math.abs(element.scrollTop - point.top) < 1 && Math.abs(element.scrollLeft - point.left) < 1) {
        pending.delete(key);
      }
    }
    if (!pending.size && !focus) stop();
  }
  if (pending.size || focus) {
    // 等待懒加载页面及公告展开后有足够的滚动空间，用户开始操作即交还控制。
    changes.observe(main, { childList: true, subtree: true, characterData: true, attributeFilter: ["open", "hidden"] });
    window.addEventListener("resize", restore, { signal: events.signal });
    main.addEventListener("load", restore, { capture: true, signal: events.signal });
    for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      main.addEventListener(event, cancel, { capture: true, passive: true, signal: events.signal });
    }
    restore();
  }
  return {
    stop,
    capture() {
      // 加载中再次离开时，保留尚未恢复的位置，避免把占位内容的高度写回。
      view.scroll = Object.fromEntries(pending);
      for (const [key, element] of scrollRegions(main)) {
        if (!pending.has(key) && (element.scrollTop || element.scrollLeft)) {
          view.scroll[key] = { top: element.scrollTop, left: element.scrollLeft };
        }
      }
      const active = document.activeElement;
      view.focus = focus ?? (active instanceof HTMLElement && main.contains(active) ? active.dataset.historyFocus : undefined);
    },
  };
}
