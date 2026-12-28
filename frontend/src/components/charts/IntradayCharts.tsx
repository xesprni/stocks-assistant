import { formatTemplate } from "@/i18n";
import { IntradayPlot } from "@/components/charts/IntradayPlot";
import { SessionLegend } from "@/components/charts/IntradayReadout";
import { SessionQuotes, sessionQuoteField } from "@/components/charts/SessionQuotes";
import { formatNumeric, parseNumber, rateTone, toneClass } from "@/components/dashboard/model";
import {
  clampIntradayRefreshSeconds,
  INTRADAY_REFRESH_STORAGE_KEY,
  loadStoredIntradayRefreshSeconds,
  mergeIntradayBars,
  parseIntraday,
  positivePrice,
  sameLocalDate,
  type ParsedIntradayBar,
} from "@/components/charts/technical-data";
import { formatSignedPercent } from "@/components/charts/technical-format";
import { type TechnicalCopy } from "@/components/charts/technical-settings";
import { useNativeChartTheme } from "@/components/charts/useNativeChartTheme";
import { localeFor, type AppLanguage } from "@/i18n";
import { getIntraday } from "@/lib/api";
import { useChartColors } from "@/lib/color-scheme";
import type { IntradaySession } from "@/types/app";
import type { ChartSession, QuoteItem } from "@/types/market";
import { RefreshCw } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";

export function IntradayCharts({
  symbol,
  selection = "intraday",
  fromRegularOpen = false,
  copy,
  language,
  isDark,
}: {
  symbol: string;
  selection?: ChartSession;
  fromRegularOpen?: boolean;
  copy: TechnicalCopy;
  language: AppLanguage;
  isDark: boolean;
}) {
  const { upColor, downColor } = useChartColors();
  const theme = useNativeChartTheme(isDark, upColor, downColor);

  const barsRef = useRef<ParsedIntradayBar[]>([]);
  const lastTimestampRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);
  const requestSeqRef = useRef(0);
  const symbolRef = useRef(symbol);
  const tradingDateRef = useRef<string | null>(null);
  const requestSessions = selection === "intraday" ? "intraday" : "all";

  const [loading, setLoading] = useState(false);
  const [lastUpdated, setLastUpdated] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [refreshSeconds, setRefreshSeconds] = useState(loadStoredIntradayRefreshSeconds);
  const [allBars, setBars] = useState<ParsedIntradayBar[]>([]);
  const [regularClose, setPrevClose] = useState<number | null>(null);
  const [quote, setQuote] = useState<QuoteItem | null>(null);
  const [error, setError] = useState("");
  const [session, setSession] = useState<IntradaySession | null>(null);
  const [fitKey, setFitKey] = useState(0);

  useEffect(() => { symbolRef.current = symbol; }, [symbol]);

  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      inFlightRef.current = false;
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(INTRADAY_REFRESH_STORAGE_KEY, String(refreshSeconds));
    } catch {
      // Ignore storage failures; the in-memory setting still works.
    }
  }, [refreshSeconds]);

  const applyBars = useCallback((incoming: ParsedIntradayBar[], replaceAll: boolean, timeZone?: string, sameTradingDate = false) => {
    const merged = replaceAll
      ? { bars: incoming, changedStart: 0, replace: true }
      : mergeIntradayBars(barsRef.current, incoming, timeZone, sameTradingDate);

    barsRef.current = merged.bars;
    const last = merged.bars[merged.bars.length - 1];
    lastTimestampRef.current = last ? Number(last.time) : null;

    if (merged.replace || merged.changedStart < merged.bars.length) {
      setBars(merged.bars);
      if (replaceAll || merged.replace) setFitKey((value) => value + 1);
    }
  }, []);

  const bars = useMemo(() => selection === "all" ? allBars :
    allBars.filter((bar) => bar.session === selection), [allBars, selection]);
  const prevClose = selection === "all" || selection === "intraday" ? regularClose :
    positivePrice(quote?.[sessionQuoteField[selection]]?.prev_close);

  const abortControllerRef = useRef<AbortController | null>(null);

  const load = useCallback((mode: "full" | "incremental" = "incremental") => {
    if (!symbol) return;
    if (mode === "incremental" && inFlightRef.current) return;

    const requestId = requestSeqRef.current + 1;
    requestSeqRef.current = requestId;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const requestSymbol = symbol;
    const since = mode === "incremental" ? lastTimestampRef.current : null;

    inFlightRef.current = true;
    setLoading(true);
    getIntraday(
      requestSymbol,
      since,
      requestSessions,
      fromRegularOpen ? "regular_open" : "trading_day",
      { signal: controller.signal },
    )
      .then((res) => {
        if (controller.signal.aborted || requestSeqRef.current !== requestId || symbolRef.current !== requestSymbol) return;
        if (fromRegularOpen && since != null && !res.trading_date) return;
        const bars = parseIntraday(res.bars);
        if (res.trading_date && tradingDateRef.current && res.trading_date < tradingDateRef.current) return;
        const zone = res.session?.time_zone ?? session?.time_zone;
        const newSession = since == null || (res.trading_date
          ? tradingDateRef.current !== res.trading_date
          : bars.length > 0 && !sameLocalDate(since, bars[0].time, zone));
        tradingDateRef.current = res.trading_date ?? null;
        applyBars(bars, mode === "full" || newSession, zone, Boolean(res.trading_date));
        if (newSession || res.quote) setQuote(res.quote ?? null);
        setError("");
        const close = positivePrice(res.prev_close);
        if (newSession || close != null) setPrevClose(close);
        if (newSession || res.session) setSession(res.session ?? null);
        setLastUpdated(new Date().toLocaleTimeString(localeFor(language), {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }));
      })
      .catch((caught) => {
        if (controller.signal.aborted) return;
        if (requestSeqRef.current === requestId) setError(caught instanceof Error ? caught.message : copy.noData);
      })
      .finally(() => {
        if (requestSeqRef.current === requestId) {
          inFlightRef.current = false;
          setLoading(false);
        }
      });
  }, [applyBars, copy.noData, fromRegularOpen, language, requestSessions, session, symbol]);

  useEffect(() => () => {
    abortControllerRef.current?.abort();
  }, []);

  useEffect(() => {
    barsRef.current = [];
    lastTimestampRef.current = null;
    setBars([]);
    setPrevClose(null);
    setSession(null);
    setQuote(null);
    setError("");
    tradingDateRef.current = null;
    setLastUpdated("");
    load("full");
  }, [symbol, requestSessions, fromRegularOpen]);

  useEffect(() => {
    if (!autoRefresh) return;
    const tick = () => {
      if (!document.hidden) load("incremental");
    };
    const timer = window.setInterval(tick, refreshSeconds * 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [autoRefresh, load, refreshSeconds]);

  return (
    <div className="technical-chart-panel technical-intraday-panel flex min-h-[560px] flex-1 flex-col bg-background lg:min-h-0">
      <div className="technical-intraday-header">
        {quote && (quote.pre_market_quote || quote.post_market_quote || quote.overnight_quote) && (
          <div className="technical-intraday-quotes border-b border-border px-3 py-2">
            <div className="flex items-baseline gap-2 tabular-nums">
              <span className="text-xs text-muted-foreground">{copy.sessions.intraday}</span>
              <strong>{formatNumeric(quote.last_done, language, 3)}</strong>
              <span className={`text-xs ${toneClass(rateTone(quote.change_rate))}`}>{formatSignedPercent(parseNumber(quote.change_rate), language)}</span>
            </div>
            <SessionQuotes quote={quote} language={language} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-background px-3 py-1.5">
          <span className="border-l-2 border-primary/60 pl-1.5 text-[10px] font-medium text-muted-foreground">VOL</span>
          <span className="border-l-2 border-secondary/70 pl-1.5 text-[10px] font-medium text-muted-foreground">MACD</span>
          <label className="ml-auto flex items-center gap-1 text-[10px] text-muted-foreground">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.currentTarget.checked)}
              className="size-3 accent-primary"
            />
            {copy.auto}
          </label>
          <input
            type="number"
            min={1}
            max={10}
            value={refreshSeconds}
            disabled={!autoRefresh}
            onChange={(e) => setRefreshSeconds(clampIntradayRefreshSeconds(e.currentTarget.valueAsNumber))}
            className="h-6 w-11 border border-border bg-background px-1 text-right text-[10px] text-foreground outline-none transition-colors focus:border-primary disabled:opacity-50"
            aria-label={copy.refreshIntervalAria}
          />
          <span className="text-[10px] text-muted-foreground">s</span>
          {lastUpdated && (
            <span className="text-[10px] text-muted-foreground">{formatTemplate(copy.updated, { time: lastUpdated })}</span>
          )}
          <button
            onClick={() => load("incremental")}
            disabled={loading}
            title={copy.refresh}
            className="p-1 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
          >
            <RefreshCw size={11} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
        {bars.some((bar) => bar.session !== "intraday") && <div className="px-3 py-1"><SessionLegend bars={bars} language={language} theme={theme} /></div>}
      </div>
      {error && bars.length > 0 && <p role="status" className="px-3 py-1 text-xs text-destructive">{error}</p>}
      {!bars.length ? <p role="status" className="grid flex-1 place-items-center p-6 text-sm text-muted-foreground">
        {loading ? copy.loading : error || (fromRegularOpen ? copy.regularSessionEmpty : copy.sessionEmpty)}
      </p> : <IntradayPlot
        bars={bars}
        prevClose={prevClose}
        session={session}
        selection={selection}
        language={language}
        theme={theme}
        fitKey={`${symbol}:${selection}:${fitKey}`}
        className="technical-native-chart min-h-[500px] w-full flex-1 lg:min-h-0"
      />}
    </div>
  );
}
