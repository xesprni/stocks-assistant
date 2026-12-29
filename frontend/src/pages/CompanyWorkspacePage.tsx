import { getMessages, i18n } from "@/i18n";
import { ArrowLeft, BriefcaseBusiness, Building2, Loader2 } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { FinancialReportsPage } from "@/pages/FinancialReportsPage";
import { companyTabs } from "@/components/company-tabs";
import TechnicalAnalysis from "@/components/TechnicalAnalysis";
import { Button } from "@/components/ui/button";
import type { AppLanguage } from "@/i18n";
import { listPortfolio } from "@/lib/api";
import { CompanyPositionController } from "@/lib/company-position-controller";
import { followInternalLink, pathForPage, type CompanyTab } from "@/lib/routes";
import { NewsPage } from "@/pages/NewsPage";

export function CompanyWorkspacePage({
  canPermission, language, onNavigateTab, onOpenPortfolio, onReturnToMovers, onSymbolChange, refreshInterval, symbol, tab,
}: {
  canPermission: (permission: string) => boolean;
  language: AppLanguage;
  onNavigateTab: (tab: CompanyTab) => void;
  onOpenPortfolio: () => void;
  onReturnToMovers?: () => void;
  onSymbolChange: (symbol: string) => void;
  refreshInterval: number;
  symbol: string;
  tab: CompanyTab;
}) {
  const tabs = companyTabs.filter(({ permission }) => canPermission(permission));
  const allowed = tabs.some(({ id }) => id === tab);
  const isChartTab = tab === "chart" && allowed;
  const [showLandscapeChrome, setShowLandscapeChrome] = useState(false);

  useEffect(() => {
    setShowLandscapeChrome(false);
  }, [symbol, tab]);

  const dashboardCopy = getMessages(language).dashboard;
  const overviewCopy = i18n[language].overview;

  return (
    <section
      className="company-workspace-shell panel motion-panel page-enter finance-flat-page flex min-h-0 min-w-0 flex-1 flex-col rounded-md lg:h-full"
      data-landscape-view={isChartTab && !showLandscapeChrome ? "chart" : "list"}
    >
      <div className="page-toolbar watchlist-compact-toolbar flex items-center gap-2">
        <Building2 className="size-4 shrink-0 text-primary" />
        <h1 className="truncate text-base font-semibold">{symbol}</h1>
        {onReturnToMovers && (
          <Button asChild className="ml-auto shrink-0" size="sm" variant="ghost">
            <a href={pathForPage("overview")} onClick={(event) => followInternalLink(event, onReturnToMovers)}>
              <ArrowLeft />{dashboardCopy.backToWatchlist}
            </a>
          </Button>
        )}
      </div>
      <div className="company-workspace-tabs scrollbar-none flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border/60 px-2.5 py-1.5 sm:px-3">
        {tabs.map(({ id, icon: Icon }) => (
          <Button
            className="shrink-0"
            key={id}
            onClick={() => {
              if (id === "chart") setShowLandscapeChrome(false);
              onNavigateTab(id);
            }}
            size="sm"
            variant={tab === id ? "secondary" : "ghost"}
          >
            <Icon />{getMessages(language).company.tabs[id]}
          </Button>
        ))}
      </div>
      {allowed ? (
        isChartTab ? (
          // 与公司页共用同一套 .watchlist-analysis-shell 满宽容器、时段选择器和横屏全屏图表交互。
          <div
            className="watchlist-analysis-shell finance-module flex min-h-[560px] min-w-0 flex-1 flex-col overflow-hidden overscroll-x-contain bg-background sm:min-h-[640px] lg:min-h-0"
            data-history-scroll="company"
          >
            <TechnicalAnalysis
              backAriaLabel={onReturnToMovers ? dashboardCopy.backToWatchlist : undefined}
              backLabel={onReturnToMovers ? overviewCopy.backToDashboard : undefined}
              embedded
              language={language}
              metricsRefreshMs={refreshInterval * 1000}
              onBack={onReturnToMovers ?? (() => setShowLandscapeChrome(true))}
              onSymbolChange={onSymbolChange}
              showSessionPicker
              symbol={symbol}
            />
          </div>
        ) : (
          <div className="panel-body flex min-h-0 min-w-0 flex-1 flex-col lg:overflow-y-auto" data-history-scroll="company">
            {tab === "financials" && <FinancialReportsPage key={symbol} initialSymbol={symbol} language={language} />}
            {tab === "news" && <NewsPage key={symbol} initialSymbol={symbol} language={language} />}
            {tab === "position" && <PositionTab key={symbol} language={language} onOpenPortfolio={onOpenPortfolio} symbol={symbol} />}
          </div>
        )
      ) : (
        <p className="p-4 text-sm text-muted-foreground">{i18n[language].shell.pageAccessRestrictedTitle}</p>
      )}
    </section>
  );
}

function PositionTab({ language, onOpenPortfolio, symbol }: { language: AppLanguage; onOpenPortfolio: () => void; symbol: string }) {
  const controller = useMemo(() => new CompanyPositionController(listPortfolio), []);
  const { position, loading, error } = useSyncExternalStore(controller.subscribe, controller.snapshot);
  useEffect(() => { controller.activate(symbol); return () => controller.dispose(); }, [controller, symbol]);

  return (
    <div className="max-w-2xl rounded-md border border-border/80 bg-background/60 p-4">
      <h2 className="font-semibold">{symbol} · {getMessages(language).company.position}</h2>
      {loading ? <Loader2 className="mt-3 size-5 animate-spin" /> : error ? <p className="mt-3 text-sm text-destructive">{error}</p> : position ? (
        <dl className="mt-3 grid gap-3 sm:grid-cols-3">
          {[
            [getMessages(language).company.market, position.market],
            [getMessages(language).company.shares, position.shares],
            [getMessages(language).company.cost, position.cost_price],
          ].map(([label, value]) => <div className="rounded-md border border-border/70 bg-muted/15 p-2" key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 font-semibold">{value ?? "—"}</dd></div>)}
        </dl>
      ) : <p className="mt-3 text-sm text-muted-foreground">{getMessages(language).company.noPosition}</p>}
      <Button className="mt-4" onClick={onOpenPortfolio} variant="outline"><BriefcaseBusiness />{getMessages(language).company.openPortfolio}</Button>
    </div>
  );
}
