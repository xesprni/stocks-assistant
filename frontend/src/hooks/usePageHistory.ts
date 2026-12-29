import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { trackPageView, type PageView } from "@/lib/page-view";
import { companyRouteFromPath, configTabFromPath, DASHBOARD_WATCHLIST_PATH, DEFAULT_COMPANY_ROUTE, isDashboardWatchlistPath, pageFromPath, pathForCompany, pathForPage } from "@/lib/routes";

interface Entry {
  key: string;
  userId: string;
  moversDepth: number;
}

interface NavigateOptions {
  replace?: boolean;
  moversDepth?: number;
  values?: PageView["values"];
}

function newEntry(userId: string, moversDepth = 0): Entry {
  return { key: crypto.getRandomValues(new Uint32Array(4)).join("-"), userId, moversDepth };
}

function emptyView(): PageView {
  return { values: {}, scroll: {} };
}

// popstate 触发时浏览器已切换条目，离开页的临时视图按条目标识保存在当前标签页。
const MAX_CACHED_VIEWS = 50;

function viewCache(userId: string) {
  const storageKey = `stocks-assistant.page-views.v1.${userId}`;
  let views = new Map<string, PageView>();
  try {
    views = new Map(JSON.parse(sessionStorage.getItem(storageKey) ?? "[]"));
  } catch { /* 存储不可用时使用内存。 */ }
  return {
    get: (key: string) => views.get(key),
    update(key: string, view?: PageView) {
      if (!view && !views.has(key)) return;
      views.delete(key);
      if (view) views.set(key, view);
      if (views.size > MAX_CACHED_VIEWS) views.delete(views.keys().next().value!);
      try {
        sessionStorage.setItem(storageKey, JSON.stringify([...views]));
      } catch { /* 写入失败时仍能在当前页面前进、后退。 */ }
    },
  };
}

function currentVisit(userId: string, cache: ReturnType<typeof viewCache>) {
  const state = window.history.state;
  const saved: Entry | undefined = state?.workspaceEntry;
  const owned = saved?.userId === userId && typeof saved.key === "string";
  const entry = owned ? saved : newEntry(userId);
  const stored = owned ? cache.get(entry.key) ?? state.workspaceView : undefined;
  const view: PageView = stored?.values && stored.scroll ? stored : emptyView();
  // 旧版历史记录仅保存了自选标的。
  if (!saved && state?.dashboardWatchlistUserId === userId && typeof state.dashboardWatchlistSymbol === "string") {
    view.values.dashboardSymbol = state.dashboardWatchlistSymbol;
  }
  const path = window.location.pathname;
  const page = pageFromPath(path);
  const configTab = configTabFromPath(path);
  if (configTab) view.values.configTab = configTab;
  const pathname = page === "company"
    ? pathForCompany(companyRouteFromPath(path) ?? DEFAULT_COMPANY_ROUTE)
    : isDashboardWatchlistPath(path)
      ? DASHBOARD_WATCHLIST_PATH
      : pathForPage(page);
  return { entry, view, pathname };
}

export function usePageHistory(userId: string, main: RefObject<HTMLElement | null>) {
  const [cache] = useState(() => viewCache(userId));
  const [visit, setVisit] = useState(() => currentVisit(userId, cache));
  const current = useRef(visit);
  const previousKey = useRef(visit.entry.key);
  const tracker = useRef<ReturnType<typeof trackPageView> | null>(null);

  const remember = useCallback((saveToTab = false) => {
    const { entry, view } = current.current;
    if (entry.key === previousKey.current) tracker.current?.capture();
    const state = window.history.state;
    if (!saveToTab && state?.workspaceEntry?.key === entry.key) {
      window.history.replaceState({ ...state, workspaceView: view }, "");
    } else {
      cache.update(entry.key, view);
    }
  }, [cache]);

  useLayoutEffect(() => {
    function assignEntry() {
      const { entry, view, pathname } = current.current;
      window.history.replaceState({ ...window.history.state, workspaceEntry: entry, workspaceView: view }, "",
        pathname + window.location.search + window.location.hash);
      cache.update(entry.key);
    }
    // 刷新时浏览器可能已复制了目标条目，pagehide 中应把最后一次编辑写入标签页缓存。
    function onPageHide() { remember(true); }
    function onPop() {
      remember(true);
      const next = currentVisit(userId, cache);
      current.current = next;
      assignEntry();
      setVisit(next);
    }
    assignEntry();
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    window.addEventListener("popstate", onPop);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.history.scrollRestoration = previous;
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [cache, remember, userId]);

  const navigate = useCallback((pathname: string, options: NavigateOptions = {}) => {
    if (current.current.pathname === pathname) return;
    remember();
    const entry = newEntry(userId, options.moversDepth);
    const view = emptyView();
    Object.assign(view.values, options.values);
    const next = { entry, view, pathname };
    window.history[options.replace ? "replaceState" : "pushState"](
      { workspaceEntry: entry }, "", pathname + window.location.search + window.location.hash,
    );
    current.current = next;
    setVisit(next);
  }, [remember, userId]);

  useLayoutEffect(() => {
    const element = main.current;
    if (!element) return;
    if (previousKey.current !== visit.entry.key) element.focus({ preventScroll: true });
    previousKey.current = visit.entry.key;
    const tracking = trackPageView(element, visit.view);
    tracker.current = tracking;
    return () => { tracking.stop(); tracker.current = null; };
  }, [main, visit]);

  return { visit, navigate };
}
