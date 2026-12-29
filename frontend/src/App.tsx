import { AppErrorBoundary } from "@/components/AppErrorBoundary";
import { ReauthDialog } from "@/components/ReauthDialog";
import { DashboardChatContainer } from "@/components/chat/DashboardChatContainer";
import { useConfirmDialog } from "@/components/common/ConfirmDialog";
import { useToast } from "@/components/common/Toast";
import { DashboardMobileChatDock } from "@/components/shell/DashboardMobileChatDock";
import { Header } from "@/components/shell/Header";
import { MAX_QUICK_TABS, MobileBottomNav, QUICK_NAV_CANDIDATES } from "@/components/shell/MobileBottomNav";
import { PageFallback } from "@/components/shell/PageFallback";
import { ScreenWakeLockProvider } from "@/components/shell/ScreenWakeLock";
import { Button } from "@/components/ui/button";
import { getNavigationGroups } from "@/components/shell/navigation";
import { useMarketConfig } from "@/hooks/useMarketConfig";
import { usePageHistory } from "@/hooks/usePageHistory";
import { formatTemplate, getMessages, i18n, normalizeLanguage } from "@/i18n";
import { I18nProvider, useI18n } from "@/i18n/react";
import {
  loadConfig,
  saveConfig,
  trackProductEvent,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { toDraft } from "@/lib/config";
import { createConfigAutosave, type ConfigSaveState } from "@/lib/config-autosave";
import { buildConfigPayload } from "@/lib/config-payload";
import { ChartIndicatorContext } from "@/lib/chart-indicator-context";
import { readStoredText, readStoredValue, writeStoredBoolean, writeStoredValue } from "@/lib/local-storage";
import { PageViewContext } from "@/lib/page-view";
import { companyRouteFromPath, DASHBOARD_WATCHLIST_PATH, DEFAULT_COMPANY_ROUTE, DEFAULT_PAGE_PERMISSION, isDashboardWatchlistPath, pageFromPath, pathForCompany, pathForPage, type CompanyTab } from "@/lib/routes";
import { effectiveTheme, isCompactChatViewport, systemTheme } from "@/lib/shell-layout";
import { useThemeColor } from "@/lib/theme-color";
import {
  DEFAULT_GLASS_INTENSITY, useGlassAppearance, useGlassMaterial, useWorkspaceGlassBackdrop,
} from "@/lib/glass-appearance";
import { cn } from "@/lib/utils";
import type {
  AppConfig,
  ConfigDraft,
  LongbridgeOAuthStatus,
  WatchlistCategory,
} from "@/types/app";
import type { ChartIndicatorPreferences } from "@/types/market";
import type { ConfigTab, EffectiveTheme, Page, Theme } from "@/types/ui";
import {
  Loader2,
  ShieldCheck
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

const AuthPage = lazy(() => import("@/pages/AuthPage").then((module) => ({ default: module.AuthPage })));

const ConfigPage = lazy(() => import("@/pages/ConfigPage").then((module) => ({ default: module.ConfigPage })));

const DashboardPage = lazy(() => import("@/pages/DashboardPage").then((module) => ({ default: module.DashboardPage })));

const CompanyWorkspacePage = lazy(() => import("@/pages/CompanyWorkspacePage").then((module) => ({ default: module.CompanyWorkspacePage })));

const SchedulerPage = lazy(() => import("@/pages/SchedulerPage").then((module) => ({ default: module.SchedulerPage })));

const EarningsRadarPage = lazy(() => import("@/pages/EarningsRadarPage").then((module) => ({ default: module.EarningsRadarPage })));

const FinancialReportsPage = lazy(() => import("@/pages/FinancialReportsPage").then((module) => ({ default: module.FinancialReportsPage })));

const KnowledgePage = lazy(() => import("@/pages/KnowledgePage").then((module) => ({ default: module.KnowledgePage })));

const MCPPage = lazy(() => import("@/pages/MCPPage").then((module) => ({ default: module.MCPPage })));

const MemoryPage = lazy(() => import("@/pages/MemoryPage").then((module) => ({ default: module.MemoryPage })));

const NewsPage = lazy(() => import("@/pages/NewsPage").then((module) => ({ default: module.NewsPage })));

const PortfolioPage = lazy(() => import("@/pages/PortfolioPage").then((module) => ({ default: module.PortfolioPage })));

const SecurityPage = lazy(() => import("@/pages/SecurityPage").then((module) => ({ default: module.SecurityPage })));

const SkillsPage = lazy(() => import("@/pages/SkillsPage").then((module) => ({ default: module.SkillsPage })));

const SubAgentsPage = lazy(() => import("@/pages/SubAgentsPage").then((module) => ({ default: module.SubAgentsPage })));

const TracingPage = lazy(() => import("@/pages/TracingPage").then((module) => ({ default: module.TracingPage })));

const UsersPage = lazy(() => import("@/pages/UsersPage").then((module) => ({ default: module.UsersPage })));

const QuantPage = lazy(() => import("@/pages/QuantPage").then((module) => ({ default: module.QuantPage })));

const WatchlistPage = lazy(() => import("@/pages/WatchlistPage").then((module) => ({ default: module.WatchlistPage })));

const MOBILE_HEADER_VISIBLE_KEY = "stocks-assistant-mobile-header-visible";

const LEGACY_MOBILE_CHROME_HIDDEN_KEY = "stocks-assistant-mobile-chrome-hidden";

// ── App Root ───────────────────────────────────────────────────────────────

function App() {
  const auth = useAuth();
  const { intensity } = useGlassAppearance();
  useGlassMaterial(auth.user ? null : intensity);
  const { messages } = useI18n();
  const [theme, setTheme] = useState<Theme>(() =>
    readStoredValue<Theme>("stocks-assistant-theme", ["system", "dark", "light"], "system"));
  const [systemPreference, setSystemPreference] = useState(systemTheme);
  const resolvedTheme = effectiveTheme(theme, systemPreference);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = () => setSystemPreference(media.matches ? "dark" : "light");
    handleChange();
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", resolvedTheme === "dark");
    root.dataset.theme = resolvedTheme;
    root.style.colorScheme = resolvedTheme;
    writeStoredValue("stocks-assistant-theme", theme);
  }, [resolvedTheme, theme]);

  if (auth.loading || auth.startupFailed) {
    return (
      <div className="console-shell grid h-[100dvh] place-items-center">
        <div role="status" className="flex items-center gap-2 rounded-md border border-border/80 bg-background/70 px-3 py-2 text-sm text-muted-foreground">
          {auth.startupFailed ? (
            <>
              {messages.auth.serviceUnavailable}
              <Button size="sm" variant="outline" onClick={auth.retryStartup}>{messages.auth.retry}</Button>
            </>
          ) : (
            <>
              <Loader2 className="size-4 animate-spin text-primary" />
              {messages.ui.common.loading}
            </>
          )}
        </div>
      </div>
    );
  }
  if (auth.setupRequired || !auth.user) {
    return (
      <Suspense fallback={<PageFallback />}>
        <AuthPage />
      </Suspense>
    );
  }
  return <ConsoleApp key={auth.user.id} userId={auth.user.id} theme={theme} resolvedTheme={resolvedTheme} onThemeChange={setTheme} />;
}

function ConsoleApp({ userId, theme, resolvedTheme, onThemeChange }: {
  userId: string;
  theme: Theme;
  resolvedTheme: EffectiveTheme;
  onThemeChange: (theme: Theme) => void;
}) {
  const auth = useAuth();
  const { showToast } = useToast();
  const mainContentRef = useRef<HTMLElement | null>(null);
  const { navigate, visit } = usePageHistory(userId, mainContentRef);
  const page = pageFromPath(visit.pathname);
  const companyRoute = companyRouteFromPath(visit.pathname) ?? DEFAULT_COMPANY_ROUTE;
  const [selectedSymbol, setSelectedSymbol] = useState<string>("");
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [draft, setDraft] = useState<ConfigDraft | null>(null);
  const [configState, setConfigState] = useState<ConfigSaveState>("idle");
  const [configError, setConfigError] = useState<string | null>(null);
  const { intensity, acceptIntensity, publishIntensity } = useGlassAppearance();
  const refractWorkspace = useWorkspaceGlassBackdrop();
  const previewGlass = draft && config && draft.app_glass_intensity !== (config.app_glass_intensity ?? DEFAULT_GLASS_INTENSITY);
  useGlassMaterial(previewGlass && configState !== "error" ? draft.app_glass_intensity : intensity);
  const [isMobileHeaderVisible, setIsMobileHeaderVisible] = useState(() => {
    const stored = readStoredText(MOBILE_HEADER_VISIBLE_KEY, "");
    if (stored === "true" || stored === "false") return stored === "true";
    return readStoredText(LEGACY_MOBILE_CHROME_HIDDEN_KEY, "") !== "true";
  });
  const [isMobileViewport, setIsMobileViewport] = useState(() => isCompactChatViewport());
  const [isCompactNavViewport, setIsCompactNavViewport] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(max-width: 1119px)").matches,
  );
  const [dashboardChatExpanded, setDashboardChatExpanded] = useState(false);
  const [dashboardChatDrawerOpen, setDashboardChatDrawerOpen] = useState(false);
  const [dashboardChatFullscreen, setDashboardChatFullscreen] = useState(false);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const bottomChatTriggerRef = useRef<HTMLButtonElement | null>(null);
  const headerChatTriggerRef = useRef<HTMLButtonElement | null>(null);
  const lastChatTriggerRef = useRef<HTMLButtonElement | null>(null);
  const configAutosaveRef = useRef<ReturnType<typeof createConfigAutosave> | null>(null);
  const persistConfigRef = useRef(persistConfigChanges);
  persistConfigRef.current = persistConfigChanges;
  const confirmDialog = useConfirmDialog();
  const language = normalizeLanguage(draft?.app_language ?? config?.app_language);
  useThemeColor(draft?.app_theme_color ?? config?.app_theme_color);
  const ui = i18n[language];
  const marketSettings = useMarketConfig(language, auth.can("market:read"), auth.can("market:write"));
  const savedIndicators = config?.chart_indicators;
  const [savingIndicators, setSavingIndicators] = useState(false);
  const indicatorPreferences = useMemo(() => ({
    preferences: savedIndicators ?? {},
    saving: savingIndicators,
    save: savedIndicators ? async (preferences: ChartIndicatorPreferences) => {
      setSavingIndicators(true);
      try {
        const saved = await saveConfig({ chart_indicators: preferences });
        configAutosaveRef.current?.acceptSavedPatch({ chart_indicators: saved.chart_indicators });
      } finally {
        setSavingIndicators(false);
      }
    } : null,
  }), [savedIndicators, savingIndicators]);
  const configSuccessRef = useRef(() => {
    setConfigError(null);
    showConfigToast("success", ui.config.saved);
  });
  configSuccessRef.current = () => {
    setConfigError(null);
    showConfigToast("success", ui.config.saved);
  };
  const configErrorRef = useRef((caught: unknown) => {
    const message = caught instanceof Error ? caught.message : ui.config.saveFailed;
    setConfigError(message);
    showConfigToast("error", message);
  });
  configErrorRef.current = (caught) => {
    const message = caught instanceof Error ? caught.message : ui.config.saveFailed;
    setConfigError(message);
    showConfigToast("error", message);
  };

  const pagePermissions = auth.user?.page_permissions ?? DEFAULT_PAGE_PERMISSION;
  const canPage = (target: Page) => {
    const permission = pagePermissions[target] ?? DEFAULT_PAGE_PERMISSION[target];
    return !permission || auth.can(permission);
  };
  const navigationGroups = getNavigationGroups(language)
    .map((group) => ({ ...group, items: group.items.filter((item) => canPage(item.id)) }))
    .filter((group) => group.items.length > 0);
  const firstAllowedPage = navigationGroups[0]?.items[0]?.id ?? null;
  // 权限在前端渲染前即生效，避免未授权页面先挂载并发起数据请求。
  const activePage = canPage(page) ? page : firstAllowedPage;
  const activeNavItem = navigationGroups.flatMap((group) => group.items).find((item) => item.id === activePage);

  useLayoutEffect(() => {
    if (activePage && activePage !== page) navigate(pathForPage(activePage), { replace: true });
  }, [activePage, navigate, page]);

  useEffect(() => {
    setDashboardChatDrawerOpen(false);
    setDashboardChatFullscreen(false);
  }, [visit.pathname]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 1279px)");
    const handleChange = () => {
      setIsMobileViewport(media.matches);
      if (!media.matches) {
        setDashboardChatDrawerOpen(false);
        setDashboardChatFullscreen(false);
      }
    };
    handleChange();
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 1119px)");
    const sync = () => setIsCompactNavViewport(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    document.title = `${activeNavItem?.label ?? ui.shell.noPageAccessTitle} — Stocks Assistant`;
  }, [activeNavItem?.label, language, ui.shell.noPageAccessTitle]);

  useEffect(() => {
    writeStoredBoolean(MOBILE_HEADER_VISIBLE_KEY, isMobileHeaderVisible);
  }, [isMobileHeaderVisible]);

  function findInvalidConfigField(): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null {
    const form = document.getElementById("config-form");
    if (!form) return null;
    const candidates = form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input:invalid, textarea:invalid, select:invalid");
    for (const candidate of candidates) {
      if (!candidate.closest("[data-autosave-ignore]")) return candidate;
    }
    return null;
  }

  useEffect(() => {
    const autosave = createConfigAutosave({
      persist: (source, patch) => persistConfigRef.current(source, patch),
      toDraft,
      onDraft: setDraft,
      onSaved: setConfig,
      onState: (next) => {
        setConfigState(next);
        if (next !== "error") setConfigError(null);
      },
      onError: (caught) => configErrorRef.current(caught),
      onPersisted: () => configSuccessRef.current(),
      canSave: () => !findInvalidConfigField(),
    });
    configAutosaveRef.current = autosave;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!autosave.isDirty()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      autosave.dispose();
      window.removeEventListener("beforeunload", beforeUnload);
      if (configAutosaveRef.current === autosave) configAutosaveRef.current = null;
    };
  }, []);

  useEffect(() => {
    let mounted = true;

    async function bootstrap() {
      const [configResult] = await Promise.allSettled([loadConfig()]);
      if (!mounted) return;

      if (configResult.status === "fulfilled") {
        configAutosaveRef.current?.acceptSaved(configResult.value);
        if (configResult.value.app_glass_intensity != null) acceptIntensity(configResult.value.app_glass_intensity);
      } else {
        const message = configResult.reason instanceof Error ? configResult.reason.message : (getMessages(language).shell.loadConfigFailed);
        showToast({ kind: "error", message, title: getMessages(language).shell.configuration });
      }
    }

    bootstrap();
    return () => {
      mounted = false;
    };
  }, [acceptIntensity]);

  const savedGlass = config?.app_glass_intensity;
  useEffect(() => {
    if (savedGlass != null && savedGlass !== intensity) {
      configAutosaveRef.current?.acceptSavedPatch({ app_glass_intensity: intensity });
    }
  }, [intensity, savedGlass]);

  const enabledCount = useMemo(() => {
    if (!config) return 0;
    return [config.memory_enabled, config.knowledge_enabled, config.scheduler_enabled, config.tracing_enabled].filter(Boolean).length;
  }, [config]);

  function showConfigToast(kind: "success" | "error", message: string) {
    showToast({ kind, message, title: ui.config.title });
  }

  async function persistConfigChanges(source: ConfigDraft, patch: Partial<ConfigDraft>) {
    const changedKeys = Object.keys(patch) as Array<keyof ConfigDraft>;
    if (changedKeys.length === 0) return null;
    const payload = buildConfigPayload(source, changedKeys, auth.can("config:write"));
    if (!Object.keys(payload).length) return null;
    const saved = await saveConfig(payload);
    if ("app_glass_intensity" in payload) publishIntensity(saved.app_glass_intensity);
    return saved;
  }

  function handleSaveConfig() {
    const invalid = findInvalidConfigField();
    if (invalid) { invalid.reportValidity(); return; }
    void configAutosaveRef.current?.flush();
    marketSettings.editor.onSave();
  }

  function handleConfigBlur() {
    if (findInvalidConfigField()) return;
    void configAutosaveRef.current?.flush();
    marketSettings.editor.onSave();
  }

  function patchDraft(patch: Partial<ConfigDraft>) {
    configAutosaveRef.current?.patch(patch);
  }

  function applySavedConfig(next: AppConfig) {
    configAutosaveRef.current?.acceptSaved(next);
  }

  function applyLongbridgeOAuthStatus(status: LongbridgeOAuthStatus, replaceDraftMode = false) {
    configAutosaveRef.current?.acceptSavedPatch({
      longbridge_auth_mode: status.auth_mode,
      longbridge_oauth_connected: status.status === "connected",
      longbridge_oauth_client_id: status.client_id,
    }, replaceDraftMode ? ["longbridge_auth_mode"] : []);
  }

  function handleNavigate(nextPage: Page, configTab?: ConfigTab) {
    if (!canPage(nextPage)) {
      const targetLabel = getNavigationGroups(language)
        .flatMap((group) => group.items)
        .find((item) => item.id === nextPage)?.label ?? nextPage;
      showToast({
        kind: "info",
        title: ui.shell.pageAccessRestrictedTitle,
        message: formatTemplate(ui.shell.pageAccessRestrictedBody, { page: targetLabel }),
      });
      return false;
    }
    if (config?.product_analytics_enabled && nextPage !== activePage) {
      void trackProductEvent("page_navigated", { from: activePage, to: nextPage }).catch(() => undefined);
    }
    if (nextPage === "fundamentals") {
      setSelectedSymbol("");
    }
    const path = nextPage === "company" ? pathForCompany(companyRoute) : pathForPage(nextPage);
    navigate(path, { values: configTab ? { configTab } : undefined });
    return true;
  }

  function openConfig(tab: ConfigTab = "model") {
    handleNavigate("config", tab);
  }

  function openCompany(symbol: string, tab: CompanyTab = "chart") {
    if (!canPage("company")) return false;
    const normalized = symbol.trim().toUpperCase();
    const fromMovers = activePage === "overview" || (activePage === "company" && visit.entry.moversDepth > 0);
    const depth = fromMovers ? visit.entry.moversDepth + 1 : 0;
    navigate(pathForCompany({ symbol: normalized, tab }), { moversDepth: depth });
    setSelectedSymbol(normalized);
    return true;
  }

  const legacyMover = typeof visit.view.values.dashboardSymbol === "string" ? visit.view.values.dashboardSymbol : "";
  const isFullWatchlistView = activePage === "overview" && isDashboardWatchlistPath(visit.pathname);

  function openFullWatchlist(filter: WatchlistCategory | null) {
    if (!canPage("overview") || !auth.can("watchlist:read")) return;
    navigate(DASHBOARD_WATCHLIST_PATH, {
      values: {
        moversMarket: filter,
        fromOverview: true,
      },
    });
  }

  function returnToOverviewFromFullWatchlist() {
    if (visit.view.values.fromOverview && window.history.length > 1) {
      window.history.back();
    } else {
      navigate(pathForPage("overview"));
    }
  }

  function returnToMovers() {
    if (visit.entry.moversDepth > 0 && visit.entry.moversDepth < window.history.length) window.history.go(-visit.entry.moversDepth);
    else navigate(pathForPage("overview"), { values: { dashboardSymbol: legacyMover } });
  }

  const handleToggleDashboardChatExpanded = useCallback(() => {
    if (isMobileViewport) {
      setDashboardChatFullscreen((current) => !current);
    } else {
      setDashboardChatExpanded((current) => !current);
    }
  }, [isMobileViewport]);

  const chatDisplayName = auth.user?.display_name || auth.user?.username || "";
  const canReadChat = auth.can("chat:read");
  const productAnalyticsEnabled = config?.product_analytics_enabled === true;

  function openMobileChatFrom(trigger: HTMLButtonElement | null) {
    lastChatTriggerRef.current = trigger;
    setDashboardChatDrawerOpen(true);
  }

  const renderDashboardChatPanel = (onClose?: () => void) => (
    <DashboardChatContainer
      active={canReadChat && (isMobileViewport ? dashboardChatDrawerOpen : page === "overview")}
      confirmAction={confirmDialog.confirm}
      displayName={chatDisplayName}
      expanded={isMobileViewport ? dashboardChatFullscreen : dashboardChatExpanded}
      language={language}
      onActiveSessionChange={setActiveConvId}
      onClose={onClose}
      onToggleExpanded={handleToggleDashboardChatExpanded}
      productAnalyticsEnabled={productAnalyticsEnabled}
    />
  );

  const desktopDashboardChatPanel = useMemo(
    () => (
      isMobileViewport || !canReadChat ? null : (
        <DashboardChatContainer
          active={canReadChat && page === "overview" && !isFullWatchlistView}
          confirmAction={confirmDialog.confirm}
          displayName={chatDisplayName}
          expanded={dashboardChatExpanded}
          language={language}
          onActiveSessionChange={setActiveConvId}
          onToggleExpanded={handleToggleDashboardChatExpanded}
          productAnalyticsEnabled={productAnalyticsEnabled}
        />
      )
    ),
    [
      canReadChat,
      chatDisplayName,
      confirmDialog.confirm,
      dashboardChatExpanded,
      handleToggleDashboardChatExpanded,
      isFullWatchlistView,
      isMobileViewport,
      language,
      page,
      productAnalyticsEnabled,
    ],
  );

  const handleNavigateRef = useRef(handleNavigate);
  handleNavigateRef.current = handleNavigate;
  const stableNavigate = useCallback((nextPage: Page) => {
    handleNavigateRef.current(nextPage);
  }, []);
  const handleOpenBottomChat = useCallback(() => {
    lastChatTriggerRef.current = bottomChatTriggerRef.current;
    setDashboardChatDrawerOpen(true);
  }, []);
  const quickTabSignature = QUICK_NAV_CANDIDATES.filter((id) => canPage(id)).slice(0, MAX_QUICK_TABS).join(",");
  const hasBottomNav = Boolean(activePage) && isCompactNavViewport;
  const isChartWorkspace = activePage === "watchlist" || (activePage === "company" && companyRoute.tab === "chart");

  return (
    <I18nProvider language={language}>
      <ScreenWakeLockProvider userId={userId}>
      <div className={cn("console-shell h-[100dvh] overflow-hidden", activePage === "watchlist" && "console-shell-watchlist", isChartWorkspace && "console-shell-chart")}>
        <a className="skip-link" href="#main-content">{getMessages(language).shell.skipToContent}</a>
        {confirmDialog.dialog}
        <ReauthDialog />
        <div className="app-frame flex h-full min-h-0 w-full flex-col gap-0 p-0">
          <button
            aria-hidden={isMobileHeaderVisible}
            aria-label={getMessages(language).shell.showHeader}
            className={cn("app-top-edge-trigger lg:hidden", isMobileHeaderVisible && "app-edge-trigger-hidden")}
            disabled={isMobileHeaderVisible}
            onClick={() => setIsMobileHeaderVisible(true)}
            tabIndex={isMobileHeaderVisible ? -1 : 0}
            type="button"
          >
            <span className="app-edge-grabber" />
          </button>
          <Header
            canChat={canReadChat && isMobileViewport}
            chatTriggerRef={headerChatTriggerRef}
            isMobileVisible={isMobileHeaderVisible}
            language={language}
            onHideMobileChrome={() => {
              setIsMobileHeaderVisible(false);
            }}
            onHome={firstAllowedPage ? () => handleNavigate(canPage("overview") ? "overview" : firstAllowedPage) : undefined}
            onLogout={auth.logout}
            onOpenChat={() => openMobileChatFrom(headerChatTriggerRef.current)}
            onUpdateProfile={auth.updateProfile}
            navigationGroups={navigationGroups}
            refractWorkspace={refractWorkspace}
            page={activePage}
            setPage={handleNavigate}
            onThemeChange={onThemeChange}
            resolvedTheme={resolvedTheme}
            theme={theme}
            user={auth.user}
          />

          <div
            className="app-main-grid flex min-h-0 flex-1"
          >
            <main
              aria-label={activeNavItem?.label ?? ui.shell.noPageAccessTitle}
              className={cn(
                "app-main-stage flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto p-3 focus-visible:outline-none sm:p-4 lg:overflow-y-auto lg:p-5",
                isMobileHeaderVisible && "mobile-header-spacer",
                hasBottomNav && "mobile-bottom-nav-space",
              )}
              id="main-content"
              data-glisse-backdrop={refractWorkspace ? "" : undefined}
              ref={mainContentRef}
              tabIndex={-1}
            >
              <PageViewContext.Provider key={visit.entry.key} value={visit.view}>
                <ChartIndicatorContext.Provider value={indicatorPreferences}>
                <AppErrorBoundary key={activePage ?? "none"} inline>
                <Suspense fallback={<PageFallback />}>
                  {!activePage ? (
                    <section className="grid min-h-[min(32rem,70dvh)] place-items-center" role="status">
                      <div className="apple-material-thick max-w-md rounded-2xl border border-border/60 px-6 py-7 text-center shadow-xl">
                        <span className="mx-auto grid size-11 place-items-center rounded-xl bg-muted text-muted-foreground">
                          <ShieldCheck className="size-5" />
                        </span>
                        <h1 className="mt-4 text-xl font-semibold tracking-[-0.02em] text-foreground">{ui.shell.noPageAccessTitle}</h1>
                        <p className="mt-2 text-sm leading-6 text-muted-foreground">{ui.shell.noPageAccessBody}</p>
                      </div>
                    </section>
                  ) : null}
                  {activePage === "overview" ? (
                    <DashboardPage
                      userId={userId}
                      canPermission={auth.can}
                      chatExpanded={dashboardChatExpanded}
                      onCollapseChat={() => setDashboardChatExpanded(false)}
                      chatPanel={desktopDashboardChatPanel}
                      isMobileViewport={isMobileViewport}
                      language={language}
                      onBackToOverview={returnToOverviewFromFullWatchlist}
                      onOpenCompany={canPage("company") ? openCompany : undefined}
                      onOpenFullWatchlist={auth.can("watchlist:read") ? openFullWatchlist : undefined}
                      marketConfig={marketSettings.savedConfig}
                      onOpenMarketConfig={canPage("config") ? () => openConfig("market") : undefined}
                      onOpenPortfolio={() => handleNavigate("portfolio")}
                      onOpenWatchlist={() => handleNavigate("watchlist")}
                      refreshInterval={marketSettings.savedConfig?.refresh_interval ?? 60}
                      watchlistFullView={isFullWatchlistView}
                    />
                  ) : null}

                  {activePage === "tracing" ? (
                    <TracingPage
                      activeSessionId={activeConvId}
                      onOpenConfig={() => openConfig()}
                      tracingEnabled={Boolean(config?.tracing_enabled)}
                    />
                  ) : null}

                  {activePage === "company" ? (
                    <CompanyWorkspacePage
                      canPermission={auth.can}
                      language={language}
                      onSymbolChange={(symbol) => openCompany(symbol, "chart")}
                      onNavigateTab={(tab) => openCompany(companyRoute.symbol, tab)}
                      onOpenPortfolio={() => handleNavigate("portfolio")}
                      onReturnToMovers={(visit.entry.moversDepth > 0 || legacyMover) && canPage("overview") && auth.can("watchlist:read") ? returnToMovers : undefined}
                      refreshInterval={marketSettings.savedConfig?.refresh_interval ?? 60}
                      symbol={companyRoute.symbol}
                      tab={companyRoute.tab}
                    />
                  ) : null}

                  {activePage === "watchlist" ? (
                    <WatchlistPage
                      canReadMarket={auth.can("market:read")}
                      canViewPriceAlerts={auth.can("watchlist:read") && auth.can("market:read")}
                      canEditPriceAlerts={auth.can("watchlist:write")}
                      language={language}
                      selectedSymbol={selectedSymbol}
                      onSelectedSymbolChange={setSelectedSymbol}
                      onOpenFinancials={(symbol) => {
                        openCompany(symbol, "financials");
                      }}
                    />
                  ) : null}

                  {activePage === "news" ? <NewsPage initialSymbol={selectedSymbol || undefined} language={language} /> : null}

                  {activePage === "portfolio" ? (
                    <PortfolioPage
                      confirmAction={confirmDialog.confirm}
                      language={language}
                      refreshInterval={marketSettings.savedConfig?.refresh_interval ?? 60}
                      onOpenFinancials={(symbol) => {
                        openCompany(symbol, "financials");
                      }}
                    />
                  ) : null}

                  {activePage === "earnings" ? <EarningsRadarPage language={language} onOpenConfig={() => openConfig()} /> : null}

                  {activePage === "fundamentals" ? <FinancialReportsPage language={language} initialSymbol={selectedSymbol || undefined} /> : null}

                  {activePage === "skills" ? <SkillsPage confirmAction={confirmDialog.confirm} language={language} /> : null}

                  {activePage === "subagents" ? (
                    <SubAgentsPage
                      config={config}
                      confirmAction={confirmDialog.confirm}
                      language={language}
                      onSaved={applySavedConfig}
                      onOpenConfig={() => openConfig()}
                    />
                  ) : null}

                  {activePage === "memory" ? <MemoryPage confirmAction={confirmDialog.confirm} language={language} /> : null}

                  {activePage === "knowledge" ? <KnowledgePage language={language} /> : null}

                  {activePage === "scheduler" ? <SchedulerPage confirmAction={confirmDialog.confirm} language={language} telegramEnabled={Boolean(config?.telegram_enabled)} /> : null}

                  {activePage === "mcp" ? <MCPPage config={config} language={language} onSaved={applySavedConfig} /> : null}

                  {activePage === "security" ? <SecurityPage confirmAction={confirmDialog.confirm} language={language} /> : null}

                  {activePage === "users" ? <UsersPage language={language} /> : null}

                  {activePage === "quant" ? <QuantPage language={language} onOpenConfig={() => handleNavigate("config")} /> : null}

                  {activePage === "config" ? (
                    <ConfigPage
                      canManageSystem={auth.can("config:write")}
                      canReadMarket={auth.can("market:read")}
                      canWriteMarket={auth.can("market:write")}
                      config={config}
                      configError={configError}
                      configState={configState}
                      draft={draft}
                      enabledCount={enabledCount}
                      handleSaveConfig={handleSaveConfig}
                      onConfigBlur={handleConfigBlur}
                      onConfigCompositionStart={() => configAutosaveRef.current?.compositionStart()}
                      onConfigCompositionEnd={() => configAutosaveRef.current?.compositionEnd()}
                      onLongbridgeAuthChanged={applyLongbridgeOAuthStatus}
                      initialTab={visit.view.values.configTab as ConfigTab | undefined}
                      language={language}
                      marketSettings={marketSettings.editor}
                      patchDraft={patchDraft}
                      setDraft={() => {
                        setConfigError(null);
                        configAutosaveRef.current?.reset();
                        marketSettings.reset();
                      }}
                    />
                  ) : null}
                </Suspense>
                </AppErrorBoundary>
                </ChartIndicatorContext.Provider>
              </PageViewContext.Provider>
            </main>
          </div>
          {hasBottomNav ? (
            <MobileBottomNav
              canChat={canReadChat}
              chatOpen={dashboardChatDrawerOpen}
              chatTriggerRef={bottomChatTriggerRef}
              language={language}
              onNavigate={stableNavigate}
              onOpenChat={handleOpenBottomChat}
              page={activePage}
              refractWorkspace={refractWorkspace}
              tabSignature={quickTabSignature}
            />
          ) : null}
          {isMobileViewport && canReadChat ? (
            <DashboardMobileChatDock
              chatPanel={renderDashboardChatPanel}
              fullscreen={dashboardChatFullscreen}
              isOpen={dashboardChatDrawerOpen}
              language={language}
              onOpenChange={setDashboardChatDrawerOpen}
              onFullscreenChange={setDashboardChatFullscreen}
              returnFocusRef={lastChatTriggerRef}
            />
          ) : null}
        </div>
      </div>
      </ScreenWakeLockProvider>
    </I18nProvider>
  );
}

export default App;
