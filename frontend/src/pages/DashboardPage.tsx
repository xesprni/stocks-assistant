import { useToast } from "@/components/common/Toast";
import { MarketSnapshot } from "@/components/dashboard/MarketSnapshot";
import { MarketTurnover } from "@/components/dashboard/MarketTurnover";
import { DASHBOARD_ERROR_TOAST_INTERVAL_MS, DASHBOARD_MODULE_KEYS, dashboardHasModuleData, dashboardToastTitle, initialModuleStatuses, mergeDashboard, moduleStatusFromModule, moduleStatusLabel, readDashboardSnapshot, sectionSubtitle, writeDashboardSnapshot, type DashboardModuleKey, type DashboardPageProps, type ModuleStatus } from "@/components/dashboard/model";
import { PortfolioSummary } from "@/components/dashboard/PortfolioSummary";
import { PermissionHidden, SignalDeck } from "@/components/dashboard/shared";
import { WatchlistSymbolDetail } from "@/components/dashboard/SymbolDetail";
import { DashboardWatchlist, MOBILE_DASHBOARD_WATCHLIST_LIMIT } from "@/components/dashboard/DashboardWatchlist";
import { DashboardWatchlistFullList } from "@/components/dashboard/DashboardWatchlistFullList";
import { i18n } from "@/i18n";
import {
  getDashboard
} from "@/lib/api";
import { cn } from "@/lib/utils";
import { usePageViewState } from "@/lib/page-view";
import type {
  DashboardResponse,
  WatchlistCategory,
} from "@/types/app";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";

export function DashboardPage({
  userId,
  canPermission,
  chatExpanded,
  onCollapseChat,
  chatPanel,
  isMobileViewport,
  language,
  onBackToOverview,
  onOpenCompany,
  onOpenFullWatchlist,
  onOpenMarketConfig,
  onOpenPortfolio,
  onOpenWatchlist,
  refreshInterval,
  marketConfig,
  watchlistFullView = false,
}: DashboardPageProps) {
  const { showToast } = useToast();
  const copy = i18n[language].overview;
  const canMarket = canPermission("market:read");
  const canPortfolio = canPermission("portfolio:read");
  const canWatchlist = canPermission("watchlist:read");
  const canChat = canPermission("chat:read");
  const [isStackedMobile, setIsStackedMobile] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(max-width: 799px)").matches,
  );

  useEffect(() => {
    const media = window.matchMedia("(max-width: 799px)");
    const sync = () => setIsStackedMobile(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const initialSnapshotRef = useRef<DashboardResponse | null | undefined>(undefined);
  if (initialSnapshotRef.current === undefined) {
    initialSnapshotRef.current = readDashboardSnapshot(userId);
  }
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(() => initialSnapshotRef.current ?? null);
  const [moduleStatus, setModuleStatus] = useState<Record<DashboardModuleKey, ModuleStatus>>(() =>
    initialModuleStatuses(initialSnapshotRef.current ?? null),
  );
  const [dashboardError, setDashboardError] = useState("");
  const [selectedWatchlistSymbol, setWatchlistSymbol] = usePageViewState<string>("dashboardSymbol", "");
  const [listScrollTop, setListScrollTop] = usePageViewState<number>("moversListTop", 0);
  const focusDetail = useRef(false);
  const focusList = useRef(false);
  const rowTrigger = useRef<HTMLButtonElement | null>(null);
  const watchlistColumn = useRef<HTMLDivElement | null>(null);
  const detailBack = useRef<HTMLButtonElement | null>(null);
  const dashboardRef = useRef<DashboardResponse | null>(dashboard);
  const modulesAbortRef = useRef<AbortController | null>(null);
  const errorToastRef = useRef(new Map<string, { message: string; time: number }>());
  const snapshotSerializedRef = useRef("");
  const snapshotTimerRef = useRef(0);
  const [, startDashboardTransition] = useTransition();

  const notifyDashboardError = useCallback((key: string, scope: DashboardModuleKey | "dashboard" | "quote", message: string) => {
    const text = message.trim();
    if (!text) return;
    const now = Date.now();
    const previous = errorToastRef.current.get(key);
    if (previous?.message === text && now - previous.time < DASHBOARD_ERROR_TOAST_INTERVAL_MS) return;
    errorToastRef.current.set(key, { message: text, time: now });
    showToast({
      kind: "error",
      message: text,
      title: dashboardToastTitle(scope, language),
    });
  }, [language, showToast]);

  useEffect(() => {
    dashboardRef.current = dashboard;
    if (!dashboard) return;
    // 防抖写入：只在内容确实变化时序列化，避免轮询刷新时每次都全量 stringify。
    const serialized = JSON.stringify(dashboard);
    if (snapshotSerializedRef.current === serialized) return;
    snapshotSerializedRef.current = serialized;
    if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current);
    snapshotTimerRef.current = window.setTimeout(() => {
      writeDashboardSnapshot(userId, dashboard);
      snapshotTimerRef.current = 0;
    }, 1000);
  }, [dashboard, userId]);

  const refreshModules = useCallback((quiet = true) => {
    modulesAbortRef.current?.abort();
    const controller = new AbortController();
    modulesAbortRef.current = controller;
    const signal = controller.signal;
    setModuleStatus((previous) => {
      const next = { ...previous };
      for (const key of DASHBOARD_MODULE_KEYS) {
        const hasData = dashboardHasModuleData(dashboardRef.current, key);
        next[key] = {
          ...next[key],
          loading: !quiet && !hasData,
          refreshing: quiet || hasData,
          error: quiet ? next[key].error : "",
        };
      }
      return next;
    });

    // 聚合接口在后端先合并并去重全部标的，只触发一轮 Longbridge 批量行情；
    // 分别请求三个模块会把同一次 Dashboard 刷新拆成多轮上游调用。
    return getDashboard("full", { signal })
      .then((response) => {
        if (signal.aborted) return;
        startDashboardTransition(() => {
          setDashboardError("");
          setDashboard((previous) => mergeDashboard(previous, response));
          setModuleStatus({
            market: moduleStatusFromModule(response.market),
            watchlist: moduleStatusFromModule(response.watchlist),
            portfolio: moduleStatusFromModule(response.portfolio),
          });
        });
      })
      .catch((caught) => {
        if (signal.aborted) return;
        const message = caught instanceof Error ? caught.message : copy.loadFailed;
        startDashboardTransition(() => {
          setDashboardError(message);
          setModuleStatus((previous) => {
            const next = { ...previous };
            for (const key of DASHBOARD_MODULE_KEYS) {
              next[key] = { ...next[key], loading: false, refreshing: false, error: message, stale: true };
            }
            return next;
          });
        });
      })
      .finally(() => {
        if (modulesAbortRef.current === controller) modulesAbortRef.current = null;
      });
  }, [copy.loadFailed, startDashboardTransition]);

  useEffect(() => {
    const controller = new AbortController();
    setDashboardError("");
    setModuleStatus((previous) => {
      const next = { ...previous };
      for (const key of DASHBOARD_MODULE_KEYS) {
        const hasData = dashboardHasModuleData(dashboardRef.current, key);
        next[key] = { ...next[key], loading: !hasData, refreshing: hasData, error: "" };
      }
      return next;
    });

    getDashboard("bootstrap", { signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        startDashboardTransition(() => {
          setDashboardError("");
          setDashboard((previous) => mergeDashboard(previous, response));
          setModuleStatus({
            market: moduleStatusFromModule(response.market),
            watchlist: moduleStatusFromModule(response.watchlist),
            portfolio: moduleStatusFromModule(response.portfolio),
          });
        });
      })
      .catch((caught) => {
        if (controller.signal.aborted) return;
        const message = caught instanceof Error ? caught.message : copy.loadFailed;
        startDashboardTransition(() => {
          setDashboardError(message);
          setModuleStatus((previous) => {
            const next = { ...previous };
            for (const key of DASHBOARD_MODULE_KEYS) {
              next[key] = {
                ...next[key],
                loading: false,
                refreshing: false,
                error: dashboardHasModuleData(dashboardRef.current, key) ? next[key].error : message,
              };
            }
            return next;
          });
        });
      })
      .finally(() => {
        if (!controller.signal.aborted) void refreshModules(true);
      });

    return () => {
      controller.abort();
    };
  }, [copy.loadFailed, refreshModules, startDashboardTransition, marketConfig]);

  useEffect(() => () => modulesAbortRef.current?.abort(), []);

  useEffect(() => () => {
    if (snapshotTimerRef.current) {
      clearTimeout(snapshotTimerRef.current);
      snapshotTimerRef.current = 0;
      if (dashboardRef.current) writeDashboardSnapshot(userId, dashboardRef.current);
    }
  }, [userId]);

  const handleOpenFullWatchlist = useCallback((filter: WatchlistCategory | null) => {
    if (!onOpenFullWatchlist) return;
    // 同步落盘当前快照，保证新挂载的完整清单二级页在首帧即可拿到全部标的，不闪加载态。
    if (snapshotTimerRef.current) {
      clearTimeout(snapshotTimerRef.current);
      snapshotTimerRef.current = 0;
    }
    if (dashboardRef.current) writeDashboardSnapshot(userId, dashboardRef.current);
    onOpenFullWatchlist(filter);
  }, [onOpenFullWatchlist, userId]);

  const refreshMs = useMemo(() => Math.max(8, Number(refreshInterval) || 60) * 1000, [refreshInterval]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refreshModules(true);
    }, refreshMs);
    return () => window.clearInterval(timer);
  }, [refreshModules, refreshMs]);

  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const handleVisibilityChange = () => {
      if (!document.hidden) void refreshModules(true);
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [refreshModules]);

  const marketModule = dashboard?.market;
  const watchlistModule = dashboard?.watchlist;
  const portfolioModule = dashboard?.portfolio;
  const portfolioQuoteError = useMemo(
    () => (portfolioModule?.markets ?? []).map((market) => market.quote_error).filter(Boolean).join(" · "),
    [portfolioModule?.markets],
  );
  const watchlistRows = watchlistModule?.items ?? [];
  const selectedWatchlistRow = useMemo(
    () => watchlistRows.find((row) => row.symbol === selectedWatchlistSymbol) ?? null,
    [selectedWatchlistSymbol, watchlistRows],
  );

  useEffect(() => {
    notifyDashboardError("dashboard", "dashboard", dashboardError);
    notifyDashboardError("market:status", "market", moduleStatus.market.error);
    notifyDashboardError("market:module", "market", marketModule?.error ?? "");
    notifyDashboardError("watchlist:status", "watchlist", moduleStatus.watchlist.error);
    notifyDashboardError("watchlist:module", "watchlist", watchlistModule?.error ?? "");
    notifyDashboardError("watchlist:quote", "quote", watchlistModule?.quote_error ?? "");
    notifyDashboardError("portfolio:status", "portfolio", moduleStatus.portfolio.error);
    notifyDashboardError("portfolio:module", "portfolio", portfolioModule?.error ?? "");
    notifyDashboardError("portfolio:quote", "quote", portfolioQuoteError);
  }, [
    dashboardError,
    marketModule?.error,
    moduleStatus.market.error,
    moduleStatus.portfolio.error,
    moduleStatus.watchlist.error,
    notifyDashboardError,
    portfolioModule?.error,
    portfolioQuoteError,
    watchlistModule?.error,
    watchlistModule?.quote_error,
  ]);

  useEffect(() => {
    if (dashboard !== initialSnapshotRef.current && selectedWatchlistSymbol && watchlistModule?.available && !watchlistModule.stale && !watchlistModule.error && !selectedWatchlistRow) {
      setWatchlistSymbol("");
    }
  }, [dashboard, setWatchlistSymbol, selectedWatchlistRow, selectedWatchlistSymbol, watchlistModule]);

  const detailSymbol = selectedWatchlistRow?.symbol;
  useEffect(() => {
    if (detailSymbol) {
      rowTrigger.current = watchlistColumn.current?.querySelector<HTMLButtonElement>(".dashboard-quote-row button[aria-pressed=true]") ?? rowTrigger.current;
      if (focusDetail.current) detailBack.current?.focus();
      focusDetail.current = false;
    } else if (focusList.current) {
      rowTrigger.current?.focus({ preventScroll: true });
      watchlistColumn.current?.closest("main")?.scrollTo({ top: listScrollTop, behavior: "instant" });
      focusList.current = false;
    }
  }, [detailSymbol, listScrollTop]);

  const handleSelectWatchlistSymbol = useCallback((symbol: string, trigger: HTMLButtonElement) => {
    rowTrigger.current = trigger;
    if (!selectedWatchlistRow) setListScrollTop(trigger.closest("main")?.scrollTop ?? 0);
    focusDetail.current = true;
    if (chatExpanded && !isMobileViewport) onCollapseChat();
    setWatchlistSymbol(symbol);
  }, [chatExpanded, isMobileViewport, onCollapseChat, selectedWatchlistRow, setListScrollTop, setWatchlistSymbol]);

  if (watchlistFullView) {
    return (
      <div className="dashboard-page">
        <div
          className={cn(
            "dashboard-wide-grid",
            !selectedWatchlistRow && "dashboard-watchlist-full-solo",
          )}
          data-chat-expanded="false"
          data-show-detail={Boolean(canWatchlist && selectedWatchlistRow)}
        >
          <div className="dashboard-primary-column dashboard-scroll-column" data-history-scroll="movers" ref={watchlistColumn}>
            {canWatchlist ? (
              <DashboardWatchlistFullList
                language={language}
                loading={moduleStatus.watchlist.loading}
                module={watchlistModule}
                onBack={() => onBackToOverview?.()}
                onOpenChart={canMarket && onOpenCompany ? (symbol) => onOpenCompany(symbol, "chart") : undefined}
                onOpenWatchlist={onOpenWatchlist}
                onSelectSymbol={handleSelectWatchlistSymbol}
                selectedSymbol={selectedWatchlistSymbol}
                statusLabel={moduleStatusLabel(moduleStatus.watchlist, language)}
              />
            ) : (
              <PermissionHidden>{copy.watchlistHidden}</PermissionHidden>
            )}
          </div>
          {canWatchlist && selectedWatchlistRow ? (
            <div
              data-history-scroll="dashboardDetail"
              className="dashboard-secondary-column dashboard-scroll-column"
            >
              <WatchlistSymbolDetail
                key={selectedWatchlistRow.symbol}
                backRef={detailBack}
                canPermission={canPermission}
                language={language}
                onBack={() => { focusList.current = true; setWatchlistSymbol(""); }}
                onOpenCompany={onOpenCompany}
                refreshMs={refreshMs}
                row={selectedWatchlistRow}
              />
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="dashboard-page">
      {(!chatExpanded || isMobileViewport) && (canMarket ? (
        <MarketSnapshot
          indices={marketModule?.indices ?? []}
          language={language}
          loading={moduleStatus.market.loading}
          onOpenMarketConfig={onOpenMarketConfig}
          subtitle={sectionSubtitle(copy.marketSnapshotSubtitle, moduleStatus.market, language)}
        />
      ) : <PermissionHidden>{copy.marketHidden}</PermissionHidden>)}
      <div
        className="dashboard-wide-grid"
        data-chat-expanded={chatExpanded && !isMobileViewport}
        data-show-detail={Boolean(canWatchlist && selectedWatchlistRow)}
      >
        <div className="dashboard-primary-column dashboard-scroll-column" data-history-scroll="movers" ref={watchlistColumn}>
          {canWatchlist ? (
            <DashboardWatchlist
              language={language}
              loading={moduleStatus.watchlist.loading}
              maxItems={isStackedMobile ? MOBILE_DASHBOARD_WATCHLIST_LIMIT : undefined}
              module={watchlistModule}
              onOpenChart={canMarket && onOpenCompany ? (symbol) => onOpenCompany(symbol, "chart") : undefined}
              onOpenFullList={onOpenFullWatchlist ? handleOpenFullWatchlist : undefined}
              onOpenWatchlist={onOpenWatchlist}
              onSelectSymbol={handleSelectWatchlistSymbol}
              selectedSymbol={selectedWatchlistSymbol}
              statusLabel={moduleStatusLabel(moduleStatus.watchlist, language)}
            />
          ) : (
            <PermissionHidden>{copy.watchlistHidden}</PermissionHidden>
          )}
        </div>

        <div
          data-history-scroll="dashboardDetail"
          className={cn(
            "dashboard-secondary-column dashboard-scroll-column",
            chatExpanded && "xl:hidden",
          )}
        >
          {canWatchlist && selectedWatchlistRow ? (
            <WatchlistSymbolDetail
              key={selectedWatchlistRow.symbol}
              backRef={detailBack}
              canPermission={canPermission}
              language={language}
              onBack={() => { focusList.current = true; setWatchlistSymbol(""); }}
              onOpenCompany={onOpenCompany}
              refreshMs={refreshMs}
              row={selectedWatchlistRow}
            />
          ) : (
            <>
              {canMarket && <MarketTurnover refreshMs={refreshMs} />}
              {canMarket && <SignalDeck language={language} refreshMs={refreshMs} />}
              {canPortfolio ? (
                <PortfolioSummary
                  error=""
                  language={language}
                  loading={moduleStatus.portfolio.loading}
                  module={portfolioModule}
                  onOpenPortfolio={onOpenPortfolio}
                  subtitle={sectionSubtitle(copy.portfolioSubtitle, moduleStatus.portfolio, language)}
                />
              ) : (
                <PermissionHidden>{copy.portfolioHidden}</PermissionHidden>
              )}
            </>
          )}
        </div>

        {!isMobileViewport ? (
          <aside className="dashboard-chat-column" aria-label={i18n[language].chatUi.title}>
            {canChat ? chatPanel : <PermissionHidden>{copy.chatHidden}</PermissionHidden>}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
