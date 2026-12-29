import {
  NativeStockChart,
  type NativeChartPane,
  type NativeChartSeries,
  type NativeChartTheme,
  type NativeChartTooltipState,
} from "@/components/charts/NativeStockChart";
import { buildIntradayChartModel, buildIntradayTimeline } from "@/components/charts/intraday-model";
import { IntradayTooltip, SessionLegend } from "@/components/charts/IntradayReadout";
import { parseIntraday, positivePrice, type ParsedIntradayBar } from "@/components/charts/technical-data";
import { changeRate } from "@/components/charts/technical-format";
import { useErrorToast } from "@/components/common/Toast";
import { DETAIL_CHART_RANGES, formatCompactNumeric, parseNumber, toneClass, type DetailChartRange, type Tone } from "@/components/dashboard/model";
import { InlineState } from "@/components/dashboard/shared";
import { getMessages, localeFor, type AppLanguage } from "@/i18n";
import {
  getCandlesticks,
  getIntraday
} from "@/lib/api";
import { ChartIndicatorContext } from "@/lib/chart-indicator-context";
import { resolveIndicator } from "@/lib/chart-indicator-settings";
import { useChartColors } from "@/lib/color-scheme";
import { usePageViewState } from "@/lib/page-view";
import { cn } from "@/lib/utils";
import type {
  CandlestickItem,
  DashboardWatchlistRow,
  IntradaySession,
} from "@/types/app";
import {
  Loader2
} from "lucide-react";
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

export type ParsedDetailChartBar = ParsedIntradayBar & {
  open?: number;
};

type DetailChartData = {
  bars: ParsedDetailChartBar[];
  previousClose?: number | null;
  session?: IntradaySession | null;
  tradingDate?: string | null;
};

export function detailRangeLabel(range: DetailChartRange, language: AppLanguage) {
  const labels: Record<DetailChartRange, string> = getMessages(language).dashboard.chartRanges;
  return labels[range];
}

export function ytdDailyCount() {
  const now = new Date();
  const start = new Date(now.getFullYear(), 0, 1);
  const elapsedDays = Math.ceil((now.getTime() - start.getTime()) / 86_400_000) + 5;
  return Math.min(260, Math.max(30, elapsedDays));
}

export function detailChartRequest(range: DetailChartRange): { kind: "intraday" } | { kind: "candlestick"; period: "1D" | "1W" | "1M"; count: number } {
  if (range === "1D") return { kind: "intraday" };
  if (range === "5D") return { kind: "candlestick", period: "1D", count: 5 };
  if (range === "1M") return { kind: "candlestick", period: "1D", count: 30 };
  if (range === "6M") return { kind: "candlestick", period: "1D", count: 126 };
  if (range === "YTD") return { kind: "candlestick", period: "1D", count: ytdDailyCount() };
  if (range === "1Y") return { kind: "candlestick", period: "1D", count: 252 };
  if (range === "5Y") return { kind: "candlestick", period: "1W", count: 260 };
  return { kind: "candlestick", period: "1M", count: 600 };
}

export function cssHsl(styles: CSSStyleDeclaration, name: string, alpha?: number) {
  const value = styles.getPropertyValue(name).trim();
  if (!value) return alpha == null ? "transparent" : `rgb(0 0 0 / ${alpha})`;
  return alpha == null ? `hsl(${value})` : `hsl(${value} / ${alpha})`;
}

export function useIsDarkTheme() {
  const [isDark, setIsDark] = useState(() =>
    typeof document !== "undefined" && document.documentElement.classList.contains("dark"),
  );

  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return undefined;
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains("dark"));
    });
    observer.observe(document.documentElement, { attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  return isDark;
}

export function useDashboardChartTheme(): NativeChartTheme {
  const isDark = useIsDarkTheme();
  const { upColor, downColor } = useChartColors();

  return useMemo(() => {
    if (typeof window === "undefined") {
      return {
        background: "transparent",
        text: "#e8eaed",
        mutedText: "#a6adb7",
        border: "rgb(255 255 255 / 0.14)",
        grid: "rgb(255 255 255 / 0.08)",
        crosshair: "rgb(255 255 255 / 0.5)",
        axisBackground: "rgb(0 0 0 / 0.9)",
        up: upColor,
        down: downColor,
        blue: "#8ab4f8",
        orange: "#fdd663",
        purple: "#c58af9",
        yellow: "#fdd663",
      };
    }

    const styles = window.getComputedStyle(document.documentElement);
    return {
      background: cssHsl(styles, "--card", isDark ? 0.42 : 0.58),
      text: cssHsl(styles, "--foreground"),
      mutedText: cssHsl(styles, "--muted-foreground"),
      border: cssHsl(styles, "--border", isDark ? 0.62 : 0.72),
      grid: styles.getPropertyValue("--grid-line").trim() || cssHsl(styles, "--border", isDark ? 0.24 : 0.32),
      crosshair: cssHsl(styles, "--muted-foreground", isDark ? 0.72 : 0.62),
      axisBackground: cssHsl(styles, "--background", isDark ? 0.94 : 0.9),
      up: upColor,
      down: downColor,
      upText: styles.getPropertyValue("--color-up").trim() || upColor,
      downText: styles.getPropertyValue("--color-down").trim() || downColor,
      blue: cssHsl(styles, "--chart-blue"),
      orange: cssHsl(styles, "--secondary"),
      purple: isDark ? "#c58af9" : "#7e57c2",
      yellow: isDark ? "#fdd663" : "#b7791f",
    };
  }, [isDark, upColor, downColor]);
}

export function colorWithAlpha(color: string, alpha: number) {
  const hex = color.trim();
  const normalized = hex.length === 4
    ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
    : hex;
  const match = /^#([0-9a-f]{6})$/i.exec(normalized);
  if (!match) return color;
  const value = Number.parseInt(match[1], 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return `rgb(${r} ${g} ${b} / ${alpha})`;
}

export { parseIntraday as parseDetailIntradayBars };

export function parseDetailCandlestickBars(bars: CandlestickItem[]): ParsedDetailChartBar[] {
  return bars
    .map((bar): ParsedDetailChartBar | null => {
      const price = parseNumber(bar.close);
      if (price === null) return null;
      return {
        time: bar.timestamp,
        price,
        volume: parseNumber(bar.volume) ?? 0,
        open: parseNumber(bar.open) ?? price,
      };
    })
    .filter((bar): bar is ParsedDetailChartBar => bar !== null)
    .sort((a, b) => a.time - b.time);
}

export function formatNumberValue(value: number | null | undefined, language: AppLanguage, maximumFractionDigits = 2) {
  if (value == null || !Number.isFinite(value)) return "-";
  return value.toLocaleString(localeFor(language), { maximumFractionDigits });
}

export function formatSignedPercentValue(value: number | null | undefined, language: AppLanguage) {
  if (value == null || !Number.isFinite(value)) return "-";
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  const absolute = Math.abs(value).toLocaleString(localeFor(language), { maximumFractionDigits: 2 });
  return `${sign}${absolute}%`;
}

export function chartChangePercent(bars: ParsedDetailChartBar[], row: DashboardWatchlistRow, range: DetailChartRange, previousClose = positivePrice(row.prev_close)) {
  if (range === "1D") {
    return changeRate(lastRegularBar(bars)?.price, previousClose) ?? parseNumber(row.change_rate);
  }
  const first = bars[0]?.price;
  const latest = bars[bars.length - 1]?.price;
  if (!first || latest == null) return null;
  return ((latest - first) / first) * 100;
}

function lastRegularBar(bars: ParsedDetailChartBar[]) {
  for (let i = bars.length - 1; i >= 0; i--) {
    if ((bars[i].session ?? "intraday") === "intraday") return bars[i];
  }
}

export const WatchlistSymbolChart = memo(function WatchlistSymbolChart({ language, row }: { language: AppLanguage; row: DashboardWatchlistRow }) {
  const [range, setRange] = usePageViewState<DetailChartRange>(`chartRange:${row.symbol}`, "1D");
  const [{ bars, previousClose: intradayClose, session, tradingDate }, setData] = useState<DetailChartData>({ bars: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const theme = useDashboardChartTheme();
  const { preferences } = useContext(ChartIndicatorContext);
  const labels = getMessages(language).dashboard.chart;
  const technical = getMessages(language).technicalAnalysis;
  const loadedView = useRef("");
  const quoteTime = range === "1D" ? Math.max(row.timestamp ?? 0,
    row.post_market_quote?.timestamp ?? 0, row.overnight_quote?.timestamp ?? 0) : 0;
  useErrorToast(error, row.symbol);

  useEffect(() => {
    let cancelled = false;
    const request = detailChartRequest(range);
    setLoading(true);
    setError("");
    const view = `${row.symbol}:${range}`;
    if (loadedView.current !== view) setData({ bars: [] });
    loadedView.current = view;

    const loader: Promise<DetailChartData> = request.kind === "intraday"
      ? getIntraday(row.symbol, null, row.symbol.endsWith(".US") ? "all" : "intraday",
          row.symbol.endsWith(".US") ? "regular_open" : "trading_day").then((response) => ({
        bars: parseIntraday(response.bars), previousClose: positivePrice(response.prev_close),
        session: response.session, tradingDate: response.trading_date,
      }))
      : getCandlesticks(row.symbol, request.period, request.count).then((response) => ({
        bars: parseDetailCandlestickBars(response.bars),
      }));

    loader
      .then((data) => {
        if (cancelled) return;
        setData(data);
      })
      .catch((caught) => {
        if (cancelled) return;
        setError(caught instanceof Error ? caught.message : labels.empty);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [labels.empty, range, row.symbol, quoteTime]);

  const prevClose = (range === "1D" ? intradayClose : null) ?? positivePrice(row.prev_close);
  const changePercent = chartChangePercent(bars, row, range, prevClose);
  const tone: Tone = changePercent == null || changePercent === 0 ? "flat" : changePercent > 0 ? "up" : "down";
  const latest = bars[bars.length - 1];
  const displayPrice = range === "1D"
    ? lastRegularBar(bars)?.price ?? parseNumber(row.last_done)
    : latest?.price ?? parseNumber(row.last_done);
  const displayVolume = parseNumber(row.volume) ?? (range === "1D" ? null : latest?.volume);
  const { times, sessionAxis } = useMemo(() => buildIntradayTimeline(bars, range === "1D" ? session : null), [bars, range, session]);
  const { panes, series } = useMemo(() => {
    if (range === "1D") return buildIntradayChartModel(bars, theme, prevClose, {
      price: labels.price, average: technical.averagePrice, volume: labels.volume, showMacd: false, sessions: technical.sessions, preferences,
    });
    const panes: NativeChartPane[] = [
      { id: "price", label: labels.price.toUpperCase(), heightWeight: 3 },
    ];
    const lineColor = tone === "up" ? theme.up : tone === "down" ? theme.down : theme.blue;
    const next: NativeChartSeries[] = [];
    if (prevClose !== null) {
      next.push({
        id: "prev-close",
        paneId: "price",
        type: "line",
        title: labels.prevClose,
        color: theme.mutedText,
        lineWidth: 1,
        dashed: true,
        data: bars.map((bar) => ({ time: bar.time, value: prevClose })),
      });
    }
    next.push({
      id: "price",
      paneId: "price",
      type: "line",
      title: labels.price,
      color: lineColor,
      lineWidth: 2,
      data: bars.map((bar) => ({ time: bar.time, value: bar.price })),
    });
    const volume = resolveIndicator("VOL", preferences, theme).lines.volume;
    if (volume.visible) {
      panes.push({ id: "volume", label: volume.title, heightWeight: 0.72 });
      next.push({
        id: "volume", paneId: "volume", type: "histogram", title: volume.title,
        data: bars.map((bar, index) => {
          const previous = index > 0 ? bars[index - 1].price : bar.open ?? bar.price;
          return {
            time: bar.time, value: bar.volume,
            color: colorWithAlpha(bar.price >= previous ? volume.color : volume.negativeColor!, 0.48),
          };
        }),
      });
    }
    return { panes, series: next };
  }, [bars, labels.prevClose, labels.price, labels.volume, technical, prevClose, range, theme, tone, preferences]);

  const barByTime = useMemo(() => new Map(bars.map((bar) => [bar.time, bar])), [bars]);
  const renderIntradayTooltip = useCallback(
    (state: NativeChartTooltipState) => (
      <IntradayTooltip
        bar={barByTime.get(state.time)}
        state={state}
        close={prevClose}
        language={language}
        timeZone={session?.time_zone}
      />
    ),
    [barByTime, prevClose, language, session?.time_zone],
  );

  return (
    <div className="dashboard-symbol-chart min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm tabular-nums">
          <span className="text-muted-foreground">{labels.price}：</span>
          <span className={cn("font-semibold", toneClass(tone))}>
            {formatNumberValue(displayPrice, language, 3)} ({formatSignedPercentValue(changePercent, language)})
          </span>
          <span className="text-muted-foreground">{labels.volume}：</span>
          <span className="font-medium text-foreground">{formatCompactNumeric(displayVolume == null ? null : String(displayVolume), language)}</span>
        </div>
        {range === "1D" && <SessionLegend bars={bars} language={language} theme={theme} />}
        {loading && bars.length > 0 ? (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Loader2 className="size-3 animate-spin" />
            {labels.loading}
          </span>
        ) : null}
      </div>

      <div className="h-[260px] border-t border-border/45">
        {loading && bars.length === 0 ? (
          <div className="flex h-full items-center justify-center p-3">
            <InlineState icon={<Loader2 className="size-4 animate-spin" />}>{labels.loading}</InlineState>
          </div>
        ) : bars.length === 0 ? (
          <div className="flex h-full items-center justify-center p-3">
            <InlineState>{range === "1D" && row.symbol.endsWith(".US") ? technical.regularSessionEmpty : labels.empty}</InlineState>
          </div>
        ) : (
          <NativeStockChart
            className="h-full w-full"
            enableTouchCrosshairHaptics
            fitKey={`${row.symbol}:${range}:${tradingDate ?? ""}`}
            panes={panes}
            primaryRangeSeriesId="price"
            series={series}
            theme={theme}
            times={times}
            sessionAxis={sessionAxis}
            renderTooltip={range === "1D" ? renderIntradayTooltip : undefined}
          />
        )}
      </div>

      <div className="dashboard-chart-ranges grid gap-1 border-t border-border/45 py-2">
        {DETAIL_CHART_RANGES.map((item) => (
          <button
            aria-pressed={range === item}
            className={cn(
              "h-9 whitespace-nowrap rounded-md px-1 text-sm font-semibold text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground",
              range === item && "bg-muted text-foreground shadow-sm",
            )}
            key={item}
            onClick={() => setRange(item)}
            type="button"
          >
            {detailRangeLabel(item, language)}
          </button>
        ))}
      </div>
    </div>
  );
});
