/// <reference lib="es2023.intl" />
import { ChartColumn, Loader2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { ChartHoverCard } from "@/components/charts/ChartHoverCard";
import { NativeStockChart, type NativeChartSeries } from "@/components/charts/NativeStockChart";
import { useIsDark, useNativeChartTheme } from "@/components/charts/useNativeChartTheme";
import { FinanceSection } from "@/components/dashboard/shared";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useI18n } from "@/i18n/react";
import { getMarketTurnover } from "@/lib/api";
import { useChartColors } from "@/lib/color-scheme";
import { usePageViewState } from "@/lib/page-view";
import { publicHttpUrl } from "@/lib/url";
import type { MarketCurrency, MarketTurnoverResponse, VolumeMarket } from "@/types/app";

const marketCurrencies: Record<VolumeMarket, MarketCurrency> = { US: "USD", HK: "HKD", CN: "CNY" };

function TurnoverHistory({ market, refreshMs }: { market: VolumeMarket; refreshMs: number }) {
  const { messages, t, date, number, locale } = useI18n();
  const labels = messages.dashboard.marketTurnover;
  const currency = marketCurrencies[market];
  const currencyLabel = labels.currencies[currency];
  const { upColor, downColor } = useChartColors();
  const theme = useNativeChartTheme(useIsDark(), upColor, downColor);
  const [history, setHistory] = useState<MarketTurnoverResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    let showRecentFirst = market === "HK";
    async function refresh() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        if (showRecentFirst) {
          showRecentFirst = false;
          const recent = await getMarketTurnover(market, { signal: controller.signal, limit: 5 }).catch(() => null);
          if (controller.signal.aborted) return;
          if (recent?.market === market && recent.currency === currency && recent.points.length) {
            setHistory(recent);
            setLoadingHistory(true);
          }
        }
        const data = await getMarketTurnover(market, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (data.market !== market || data.currency !== currency) {
          setFailed(true);
          return;
        }
        setHistory(data);
        setFailed(false);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        pending = false;
        if (!controller.signal.aborted) setLoadingHistory(false);
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, refreshMs);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [market, currency, refreshMs]);

  const bars = useMemo(() => {
    const amounts = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
    return (history?.points ?? []).map((point) => ({
      time: Date.parse(point.trade_date) / 1000,
      value: Number(point.turnover),
      formatted: amounts.format(point.turnover),
    }));
  }, [history, locale]);
  const times = useMemo(() => bars.map((point) => point.time), [bars]);
  const series = useMemo<NativeChartSeries[]>(() => [{
    id: "turnover", paneId: "turnover", type: "histogram", baseline: 0, color: theme.blue, data: bars,
  }], [bars, theme.blue]);
  const panes = useMemo(() => {
    // 金额刻度与摘要共用本地化的亿、万亿等数量单位。
    const quarter = Math.max(1, ...bars.map((bar) => bar.value / 4));
    const magnitude = 10 ** Math.floor(Math.log10(quarter));
    const step = Math.ceil(quarter / magnitude) * magnitude;
    return [{
      id: "turnover", label: currencyLabel, heightWeight: 1,
      valueAxis: {
        range: { min: 0, max: step * 4 },
        format: (value: number) => number(value, { notation: "compact", maximumFractionDigits: 1 }),
      },
    }];
  }, [bars, currencyLabel, number]);
  const latest = bars.at(-1);
  if (!latest || !history) {
    const loading = !history && !failed;
    return <p className="pulse-state" role="status">
      {loading && <Loader2 className="size-4 animate-spin" />}
      {loading ? messages.ui.common.loading : failed ? labels.failed : labels.empty}
    </p>;
  }

  const formatDay = (time: number) => date(time * 1000, { dateStyle: "medium", timeZone: "UTC" });
  const preliminary = history.preliminary_as_of && t("dashboard.marketTurnover.preliminary", {
    time: date(new Date(history.preliminary_as_of), {
      hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "America/New_York",
    }),
  });
  return (
    <figure className="relative">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2 tabular-nums">
        <strong className="text-xl font-semibold">
          {number(latest.value, { notation: "compact", maximumFractionDigits: 2 })} <span className="text-xs font-medium">{currencyLabel}</span>
        </strong>
        <div className="text-right text-xs text-muted-foreground">
          <time dateTime={history.points.at(-1)?.trade_date} title={labels.latest}>{formatDay(latest.time)}</time>
          {preliminary && <p>{preliminary}</p>}
        </div>
      </div>
      <NativeStockChart
        className="h-44 w-full"
        fitKey={bars.length}
        panes={panes}
        primaryRangeSeriesId="turnover"
        renderTooltip={({ index }) => {
          const bar = bars[index];
          return bar ? <ChartHoverCard title={formatDay(bar.time)} metrics={[{ label: currencyLabel, value: bar.formatted }]} /> : null;
        }}
        series={series}
        theme={theme}
        times={times}
      />
      {/* 表格有固有行高，把读屏裁剪样式放在外层才能避免撑大页面滚动范围。 */}
      <div className="sr-only">
        <table>
          <caption>{labels.dailyData}</caption>
          <thead><tr><th>{labels.tradeDate}</th><th>{t("dashboard.marketTurnover.amountColumn", { currency: currencyLabel })}</th></tr></thead>
          <tbody>{bars.map((bar) => <tr key={bar.time}><td>{formatDay(bar.time)}</td><td>{bar.formatted}</td></tr>)}</tbody>
        </table>
      </div>
      <figcaption className="mt-2 flex flex-wrap items-baseline justify-between gap-x-2 text-xs text-muted-foreground">
        {publicHttpUrl(history.source_url) ? (
          <a className="underline underline-offset-2" href={publicHttpUrl(history.source_url)} rel="noopener noreferrer" target="_blank">{history.source}</a>
        ) : (
          <span>{history.source}</span>
        )}
        <span>{loadingHistory ? labels.loadingHistory : t("dashboard.marketTurnover.sessions", { count: bars.length })}</span>
        {(failed || history.stale) && <span className="w-full" role="status">{labels.cached}</span>}
      </figcaption>
    </figure>
  );
}

export function MarketTurnover({ refreshMs }: { refreshMs: number }) {
  const { messages } = useI18n();
  const dashboard = messages.dashboard;
  const labels = dashboard.marketTurnover;
  const [market, setMarket] = usePageViewState<VolumeMarket>("volumeMarket", "US");
  return (
    <FinanceSection
      action={<SegmentedControl<VolumeMarket> label={labels.market} onValueChange={setMarket} options={[
        { value: "US", label: dashboard.us }, { value: "HK", label: dashboard.hk }, { value: "CN", label: dashboard.aShare },
      ]} value={market} />}
      icon={<ChartColumn />}
      title={labels.title}
    >
      <p className="mb-2 text-xs leading-5 text-muted-foreground">{labels.scope[market]}</p>
      <TurnoverHistory key={market} market={market} refreshMs={refreshMs} />
    </FinanceSection>
  );
}
