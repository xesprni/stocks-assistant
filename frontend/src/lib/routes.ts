import type { MouseEvent } from "react";
import type { ConfigTab, Page } from "@/types/ui";

export const DEFAULT_PAGE_PERMISSION: Partial<Record<Page, string>> = {
  overview: "config:read",
  company: "knowledge:read",
  tracing: "tracing:read",
  security: "config:read",
  watchlist: "watchlist:read",
  portfolio: "portfolio:read",
  news: "market:read",
  config: "config:read",
  fundamentals: "fundamentals:read",
  earnings: "fundamentals:read",
  skills: "skills:read",
  subagents: "config:write",
  mcp: "mcp:read",
  memory: "memory:read",
  knowledge: "knowledge:read",
  scheduler: "scheduler:read",
  users: "users:manage",
  quant: "quant:read",
};

export const PAGE_PATH: Record<Page, string> = {
  overview: "/dashboard",
  company: "/security",
  tracing: "/tracing",
  security: "/admin/security",
  watchlist: "/watchlist",
  portfolio: "/portfolio",
  news: "/news",
  config: "/settings",
  fundamentals: "/fundamentals",
  earnings: "/earnings-radar",
  skills: "/skills",
  subagents: "/subagents",
  mcp: "/mcp",
  memory: "/memory",
  knowledge: "/knowledge",
  scheduler: "/alerts",
  users: "/users",
  quant: "/quant",
};

export const DASHBOARD_WATCHLIST_PATH = "/dashboard/watchlist";

export const PATH_PAGE = new Map<string, Page>([
  ...Object.entries(PAGE_PATH).map(([page, path]) => [path, page as Page] as const),
  ["/", "overview"],
  [DASHBOARD_WATCHLIST_PATH, "overview"],
  ["/config", "config"],
  ["/chat", "overview"],
  ["/chart", "watchlist"],
  ["/market", "overview"],
  ["/market/config", "config"],
  ["/overview", "overview"],
  ["/scheduler", "scheduler"],
  ["/quant", "quant"],
]);

export function normalizeRoutePath(pathname: string) {
  const clean = pathname.replace(/\/+$/, "");
  return clean || "/";
}

export function isDashboardWatchlistPath(pathname: string) {
  return normalizeRoutePath(pathname) === DASHBOARD_WATCHLIST_PATH;
}

export function pageFromPath(pathname: string): Page {
  if (companyRouteFromPath(pathname)) return "company";
  return PATH_PAGE.get(normalizeRoutePath(pathname)) ?? "overview";
}

export function pathForPage(page: Page) {
  return PAGE_PATH[page] ?? PAGE_PATH.overview;
}

export type CompanyTab = "chart" | "financials" | "news" | "position";
export const DEFAULT_COMPANY_ROUTE = { symbol: "AAPL.US", tab: "chart" } as const;
export const COMPANY_TABS = new Set<CompanyTab>(["chart", "financials", "news", "position"]);

export function followInternalLink(event: MouseEvent<HTMLAnchorElement>, navigate: () => void) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  // Safari 的指针点击不一定聚焦链接，记录实际触发导航的位置。
  if (event.currentTarget.dataset.historyFocus) event.currentTarget.focus({ preventScroll: true });
  navigate();
}

export function companyRouteFromPath(pathname: string): { symbol: string; tab: CompanyTab } | null {
  const match = normalizeRoutePath(pathname).match(/^\/security\/([^/]+)(?:\/([^/]+))?$/);
  if (!match) return null;
  const symbol = decodeURIComponent(match[1]).trim().toUpperCase();
  const tabValue = decodeURIComponent(match[2] || "chart") as CompanyTab;
  if (!symbol || !COMPANY_TABS.has(tabValue)) return null;
  return { symbol, tab: tabValue };
}

export function pathForCompany(route: { symbol: string; tab: CompanyTab }) {
  return `/security/${encodeURIComponent(route.symbol)}/${route.tab}`;
}

export function configTabFromPath(pathname: string): ConfigTab | undefined {
  return normalizeRoutePath(pathname) === "/market/config" ? "market" : undefined;
}
