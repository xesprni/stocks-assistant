import { useToast } from "@/components/common/Toast";
import { Button } from "@/components/ui/button";
import { ChartIndicatorContext } from "@/lib/chart-indicator-context";
import { useI18n } from "@/i18n/react";
import { CapitalFlowChart } from "@/components/CapitalFlowChart";
import { IntradayCharts } from "@/components/charts/IntradayCharts";
import { IndicatorToolbar } from "@/components/charts/IndicatorToolbar";
import { KLineChart } from "@/components/charts/KLineChart";
import { SymbolSideNav } from "@/components/charts/SymbolSideNav";
import { StockMetrics } from "@/components/dashboard/StockMetrics";
import { ScreenWakeLockButton } from "@/components/shell/ScreenWakeLock";
import { TECHNICAL_ACTIVE_TAB_STORAGE_KEY } from "@/components/charts/technical-data";
import { readMAPeriods, MA_PERIODS, MA_SELECTION_STORAGE_KEY, OVERLAY_INDICATORS, SUB_INDICATORS, technicalCopy, type IndicatorKey, type MAPeriod, type Props } from "@/components/charts/technical-settings";
import { useIsDark } from "@/components/charts/useNativeChartTheme";
import { readStoredValue, writeStoredValue } from "@/lib/local-storage";
import type { ChartSession } from "@/types/market";
import { ArrowLeft, BarChart2 } from "lucide-react";
import {
  useContext,
  useEffect,
  useState
} from "react";

// ── Main ──────────────────────────────────────────────────────────────────────

export default function TechnicalAnalysis({
  language,
  symbol,
  onSymbolChange,
  onBack,
  backLabel,
  backAriaLabel,
  embedded = false,
  showSessionPicker = false,
  metricsRefreshMs,
}: Props) {
  const copy = technicalCopy[language];
  const isDark = useIsDark();
  const [displayName, setDisplayName] = useState("");
  const [activeIndicators, setActiveIndicators] = useState<Set<IndicatorKey>>(() => {
    try {
      const stored: unknown = JSON.parse(window.localStorage.getItem("stocks-assistant.chart-indicators") ?? "null");
      const allowed = [...SUB_INDICATORS, ...OVERLAY_INDICATORS].map((item) => item.key);
      if (Array.isArray(stored)) return new Set(stored.filter((key): key is IndicatorKey => allowed.includes(key)));
    } catch { /* 存储不可用时保留默认均线。 */ }
    return new Set(["MA"]);
  });
  const [activeMAPeriods, setActiveMAPeriods] = useState(readMAPeriods);
  const { preferences, save, saving } = useContext(ChartIndicatorContext);
  const { showToast } = useToast();
  const { messages } = useI18n();
  const [activeTab, setActiveTab] = useState<"kline" | "intraday" | "capital">(() =>
    readStoredValue(TECHNICAL_ACTIVE_TAB_STORAGE_KEY, ["kline", "intraday", "capital"], "kline"),
  );
  const [selectedSession, setSelectedSession] = useState<ChartSession>("intraday");
  const supportsExtended = symbol.toUpperCase().endsWith(".US");
  const chartSession = supportsExtended ? (showSessionPicker ? selectedSession : "all") : "intraday";

  useEffect(() => {
    if (!displayName && symbol) setDisplayName(symbol);
  }, [symbol, displayName]);

  useEffect(() => {
    writeStoredValue(TECHNICAL_ACTIVE_TAB_STORAGE_KEY, activeTab);
  }, [activeTab]);

  useEffect(() => {
    writeStoredValue("stocks-assistant.chart-indicators", JSON.stringify([...activeIndicators]));
  }, [activeIndicators]);

  useEffect(() => {
    writeStoredValue(MA_SELECTION_STORAGE_KEY, JSON.stringify([...activeMAPeriods]));
  }, [activeMAPeriods]);

  async function toggleMA(period: MAPeriod) {
    if (saving) return;
    const enabled = activeIndicators.has("MA");
    // 稳定的槽位 ID 兼容旧浏览器的均线选择，第一次编辑后将整组显示状态保存到账号。
    const selected = new Set(MA_PERIODS.filter(slot =>
      enabled && (preferences.MA?.lines?.["ma" + slot]?.visible ?? activeMAPeriods.has(slot))));
    if (selected.has(period)) selected.delete(period);
    else selected.add(period);
    if (save) {
      const lines = { ...preferences.MA?.lines };
      for (const slot of MA_PERIODS) {
        const id = "ma" + slot;
        lines[id] = { ...lines[id], visible: selected.has(slot) };
      }
      try {
        await save({ ...preferences, MA: { ...preferences.MA, lines } });
      } catch (cause) {
        showToast({ kind: "error", message: cause instanceof Error ? cause.message : messages.marketConfig.saveFailed });
        return;
      }
    } else {
      setActiveMAPeriods(selected);
    }
    if (!enabled) setActiveIndicators(previous => new Set([...previous, "MA"]));
  }

  function toggleIndicator(key: IndicatorKey) {
    setActiveIndicators((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }


  return (
    <div className="technical-analysis-root flex min-h-0 flex-col bg-background text-foreground lg:h-full lg:overflow-hidden">
      {/* ── Header ── */}
      {!embedded ? (
        <header className="flex shrink-0 items-center gap-2 border-b border-border bg-card/90 px-4 py-2 backdrop-blur">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 ring-1 ring-primary/20">
            <BarChart2 size={14} className="text-primary" />
          </div>
          <div>
            <div className="text-sm font-semibold leading-tight">
              {displayName || symbol || copy.title}
            </div>
            {symbol && displayName && displayName !== symbol && (
              <div className="text-[10px] leading-tight text-muted-foreground">{symbol}</div>
            )}
          </div>
        </header>
      ) : null}

      {/* ── Body ── */}
      <div className={`technical-analysis-body flex min-h-0 flex-1 flex-col lg:overflow-hidden ${embedded ? "" : "md:flex-row"}`}>
        {/* Sidebar */}
        {!embedded ? (
          <SymbolSideNav
            active={symbol}
            copy={copy}
            language={language}
            onSelect={(s, name) => {
              setDisplayName(name);
              onSymbolChange(s);
            }}
          />
        ) : null}

        {/* Main content */}
        <div className="technical-main-content flex min-h-0 flex-1 flex-col lg:overflow-hidden">
          {/* Tab switch: 分时 / K线 */}
          <div className="technical-tab-bar flex shrink-0 flex-wrap items-center gap-x-1 gap-y-0.5 border-b border-border bg-background px-2 sm:gap-x-2 sm:px-3">
            {embedded && onBack && (
              <Button
                aria-label={backAriaLabel}
                className="watchlist-back-to-list hidden h-8 shrink-0 px-2"
                variant="ghost"
                size="sm"
                type="button"
                onClick={onBack}
              >
                <ArrowLeft />{backLabel ?? messages.ui.watchlist.companies}
              </Button>
            )}
            <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-border/70 sm:gap-1">
              <button
                onClick={() => { setActiveTab("kline"); setSelectedSession("intraday"); }}
                className={`h-9 whitespace-nowrap border-b-2 px-2 text-[11px] font-medium transition-colors sm:px-3 ${activeTab === "kline"
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
              >
                {copy.kline}
              </button>
              <button
                onClick={() => setActiveTab("intraday")}
                className={`h-9 whitespace-nowrap border-b-2 px-2 text-[11px] font-medium transition-colors sm:px-3 ${activeTab === "intraday"
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
              >
                {copy.intraday}
              </button>
              <button
                onClick={() => setActiveTab("capital")}
                className={`h-9 whitespace-nowrap border-b-2 px-2 text-[11px] font-medium transition-colors sm:px-3 ${activeTab === "capital"
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
              >
                {copy.capitalFlow}
              </button>
            </div>
            {metricsRefreshMs != null && symbol && (
              <StockMetrics key={symbol} layout="chart" symbol={symbol} language={language} refreshMs={metricsRefreshMs} />
            )}
            <div className="ms-auto flex shrink-0 items-center gap-1">
              {showSessionPicker && supportsExtended && activeTab !== "capital" && (
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="hidden sm:inline">{copy.sessionLabel}</span>
                  <select aria-label={copy.sessionLabel} value={chartSession}
                    className="h-7 rounded-md border border-border bg-background px-1.5 text-xs font-medium text-foreground focus-visible:outline-ring sm:h-8 sm:px-2"
                    onChange={(event) => {
                      setSelectedSession(event.currentTarget.value as ChartSession);
                      setActiveTab("intraday");
                    }}>
                    {(["intraday", "pre", "post", "overnight", "all"] as const).map((session) => (
                      <option key={session} value={session}>{copy.sessions[session]}</option>
                    ))}
                  </select>
                </label>
              )}
              <ScreenWakeLockButton compact />
            </div>
          </div>

          {activeTab === "kline" ? (
            <div className="technical-kline-layout flex min-h-[640px] flex-1 flex-col lg:min-h-0 lg:flex-row lg:overflow-hidden">
              {/* Left: indicator selector + chart */}
              <div className="technical-chart-column flex min-h-0 flex-1 flex-col lg:overflow-hidden">
                <IndicatorToolbar active={activeIndicators} copy={copy} onToggle={toggleIndicator} />

                {/* Chart area (flex-1 fills remaining space) */}
                <KLineChart
                  symbol={symbol}
                  activeIndicators={activeIndicators}
                  activeMAPeriods={activeMAPeriods}
                  onToggleMA={toggleMA}
                  copy={copy}
                  language={language}
                  isDark={isDark}
                />
              </div>

            </div>
          ) : activeTab === "intraday" ? (
            /* Intraday mode */
            <IntradayCharts
              key={symbol}
              selection={chartSession}
              fromRegularOpen={supportsExtended && !showSessionPicker}
              symbol={symbol}
              copy={copy}
              language={language}
              isDark={isDark}
            />
          ) : (
            <CapitalFlowChart
              chartClassName="technical-capital-flow-chart"
              className="flex min-h-[440px] flex-1 lg:min-h-0"
              language={language}
              symbol={symbol}
            />
          )}
        </div>
      </div>
    </div>
  );
}
