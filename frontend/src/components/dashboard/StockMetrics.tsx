import { ChevronDown, ChevronRight, ChevronUp, Loader2 } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { SideDrawer } from "@/components/common/SideDrawer";
import { intradayRangePosition, toneClass } from "@/components/dashboard/model";
import { stockMetric, stockMetricGroups, type StockMetric } from "@/components/dashboard/stock-metrics";
import { getMessages, localeFor, localizedSymbolName, type AppLanguage } from "@/i18n";
import { getCandlesticks, getStockMetrics } from "@/lib/api";
import { StockMetricsController } from "@/lib/stock-metrics-controller";
import { cn } from "@/lib/utils";
import { quoteNumber } from "@/lib/watchlist-view";
import type { StockMetricsQuote, StockMetricsResponse } from "@/types/app";

type Props = {
  symbol: string;
  language: AppLanguage;
  layout: "chart" | "dashboard" | "holding";
  refreshMs: number;
  hidePrices?: boolean;
  fallback?: Partial<StockMetricsQuote> & { currency?: string; pe_ttm_ratio?: string | null };
};

// 与首页报价缓存窗口对齐，分时图的秒级刷新无需反复拉取估值。
const MIN_REFRESH_MS = 8_000;

function useStockMetrics(symbol: string, refreshMs: number, open: boolean) {
  const [controller] = useState(() => new StockMetricsController(getStockMetrics, getCandlesticks));
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  useEffect(() => {
    controller.activate(symbol);
    const refresh = () => { if (!document.hidden) void controller.refresh(); };
    refresh();
    const timer = refreshMs > 0 ? window.setInterval(refresh, Math.max(MIN_REFRESH_MS, refreshMs)) : undefined;
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.dispose();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [controller, symbol, refreshMs]);
  useEffect(() => {
    if (open && state.symbol === symbol && state.data) void controller.loadRange();
  }, [controller, open, state.data, state.symbol, symbol]);
  return { ...(state.symbol === symbol ? state : undefined), retry: controller.refresh };
}

function MetricCells({ fields }: { fields: StockMetric[] }) {
  return fields.map(({ label, value, tone, raw }) => (
    <div key={label} className="min-w-0">
      <dt className="text-[11px] leading-4 text-muted-foreground">{label}</dt>
      <dd className={cn("font-semibold tabular-nums", tone && toneClass(tone))} title={raw}>{value}</dd>
    </div>
  ));
}

function MetricTime({ data, language }: { data: StockMetricsResponse; language: AppLanguage }) {
  const labels = getMessages(language).dashboard.metrics;
  const time = data.quote.timestamp;
  const date = time ? new Date(time * 1000) : new Date(data.fetched_at);
  if (!Number.isFinite(date.getTime())) return null;
  return (
    <time dateTime={date.toISOString()} className="text-[11px] text-muted-foreground">
      {time ? labels.quoteTime : labels.retrieved} {date.toLocaleString(localeFor(language), {
        month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
        timeZone: data.time_zone, timeZoneName: "short", hourCycle: "h23",
      })}
    </time>
  );
}

function PriceRange({ label, low, high, price, language }: {
  label: string; low?: string | null; high?: string | null; price?: string | null; language: AppLanguage;
}) {
  const position = intradayRangePosition({ low: low ?? null, high: high ?? null, last_done: price ?? null });
  const labels = getMessages(language).dashboard.quote;
  return (
    <div className="flex items-center gap-2 text-xs tabular-nums">
      <span className="min-w-[5.5em] text-muted-foreground">{label}</span>
      <span><span className="sr-only">{labels.low} </span>{stockMetric(labels.low, low, "price", language).value}</span>
      <div className="relative h-1 flex-1 rounded-full bg-muted-foreground/20">
        {position != null && <span className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary ring-2 ring-background" style={{ left: `${position}%` }} />}
      </div>
      <span><span className="sr-only">{labels.high} </span>{stockMetric(labels.high, high, "price", language).value}</span>
    </div>
  );
}

export function StockMetrics({ symbol, language, layout, refreshMs, fallback, hidePrices = false }: Props) {
  const [open, setOpen] = useState(false);
  const { data, failed, range, retry } = useStockMetrics(symbol, refreshMs, open && !hidePrices);
  const { dashboard: { metrics: labels }, ui } = getMessages(language);
  const currency = data?.static_info?.currency || fallback?.currency;
  const groups = stockMetricGroups(language, data, fallback, hidePrices);
  const quote = data?.quote ?? fallback;
  const low = quoteNumber(quote?.low);
  const high = quoteNumber(quote?.high);
  const status = failed ? (data ? labels.stale : labels.failed) : data?.partial ? labels.partial : null;
  const loading = !failed && !data;
  const feedback = status && (
    <p role="status" className="text-xs text-muted-foreground">
      {status}
      <button type="button" className="ms-1 px-1 py-1 text-primary hover:underline" onClick={retry}>{labels.retry}</button>
    </p>
  );
  const details = (
    <div className="stock-metrics-details space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span>{["Longbridge", labels.regular, currency].filter(Boolean).join(" · ")}</span>
        {data && <MetricTime data={data} language={language} />}
      </div>
      {feedback}
      {(["trading", "valuation", "returns"] as const).map(key => (
        <section key={key} aria-label={labels[key]}>
          <h3 className="mb-2 text-sm font-semibold">{labels[key]}</h3>
          <dl className="stock-metrics-grid grid gap-x-5 gap-y-2.5 border-t border-border/60 pt-2.5 text-sm">
            <MetricCells fields={groups[key]} />
          </dl>
          {key === "trading" && !hidePrices && (
            <div className="mt-3 space-y-2">
              <PriceRange label={labels.todayRange} low={quote?.low} high={quote?.high} price={quote?.last_done} language={language} />
              <PriceRange label={labels.yearRange} price={quote?.last_done} language={language}
                low={range && String(Math.min(range.low, low && low > 0 ? low : range.low))}
                high={range && String(Math.max(range.high, high ?? range.high))} />
              {range && <p className="text-[11px] text-muted-foreground">{labels.yearRangeHint}</p>}
            </div>
          )}
          {key === "valuation" && data?.estimated_float_value && <p className="mt-2 text-[11px] text-muted-foreground">{labels.floatHint}</p>}
        </section>
      ))}
    </div>
  );
  const summary = (
    <dl className="stock-metrics-summary grid gap-x-2 gap-y-2 text-[13px] leading-5" aria-label={labels.title} aria-busy={loading}>
      <MetricCells fields={groups.featured} />
      {layout !== "holding" && <MetricCells fields={groups.activity} />}
      {layout === "dashboard" && <MetricCells fields={groups.prices} />}
    </dl>
  );
  const spinner = loading && <Loader2 aria-label={ui.common.loading} className="size-3 animate-spin" />;
  if (layout === "chart") {
    const name = data?.static_info ? localizedSymbolName(data.static_info, language) : undefined;
    return (
      <>
        <button type="button" aria-haspopup="dialog" aria-label={labels.title} onClick={() => setOpen(true)}
          className="stock-metrics-trigger inline-flex h-9 items-center gap-1 rounded px-2 text-xs font-medium text-primary hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring">
          {labels.title}{spinner || <ChevronRight className="size-3.5" />}
        </button>
        {data && <span className="stock-metrics-context items-baseline gap-2 text-[11px] text-muted-foreground">
          {[labels.regular, currency].filter(Boolean).join(" · ")} <MetricTime data={data} language={language} />
        </span>}
        <div className="stock-metrics-strip order-last w-full border-t border-border/60 py-1.5">
          {summary}
          {feedback}
        </div>
        <SideDrawer title={`${symbol} · ${labels.title}`} subtitle={name !== symbol ? name : undefined} open={open} onClose={() => setOpen(false)}>
          {details}
        </SideDrawer>
      </>
    );
  }
  return (
    <section aria-label={labels.title} className="stock-metrics-inline">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">{labels.title}{spinner}</h3>
        <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}
          className="inline-flex min-h-8 items-center gap-1 rounded text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          {open ? <>{labels.collapse}<ChevronUp className="size-3.5" /></> : <>{labels.more}<ChevronDown className="size-3.5" /></>}
        </button>
      </div>
      {open ? details : <>{summary}{feedback}</>}
    </section>
  );
}
