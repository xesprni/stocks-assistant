import { colorWithAlpha, makeHistogramSeries, makeLineSeries } from "@/components/charts/kline-model";
import {
  type NativeChartPane,
  type NativeChartSeries,
  type NativeChartTheme
} from "@/components/charts/NativeStockChart";
import { positivePrice, type ParsedIntradayBar } from "@/components/charts/technical-data";
import { formatTimeLabel } from "@/components/charts/native/format";
import type { NativeSessionAxis } from "@/components/charts/native/types";
import { calcMACD } from "@/lib/indicators";
import type { IntradaySession } from "@/types/app";

// ── Intraday chart ────────────────────────────────────────────────────────────

export function buildIntradayTimeline(
  bars: ParsedIntradayBar[], session?: IntradaySession | null,
): { times: number[]; sessionAxis?: NativeSessionAxis } {
  const observed = bars.map((bar) => bar.time);
  if (!bars.length || !session) return { times: observed };
  const periods = session.periods;
  const observedAxis = { times: observed, sessionAxis: { timeZone: session.time_zone, ticks: [] } };
  if (!periods.length) return observedAxis;
  const open = periods[0].opens_at;
  const close = periods[periods.length - 1].closes_at;
  const slots = new Set(observed);
  // 时间槽只承载刻度。午休不占宽度，未来分钟和停牌时段都没有行情点。
  for (const { opens_at, closes_at } of periods) {
    if (!Number.isSafeInteger(opens_at) || !Number.isSafeInteger(closes_at) ||
        closes_at <= opens_at || closes_at - opens_at > 86_400) return observedAxis;
    for (let time = opens_at; time <= closes_at; time += 60) slots.add(time);
    slots.add(closes_at);
  }
  let middle = periods[0].closes_at;
  if (periods.length === 1) {
    const [hour, minute] = formatTimeLabel(open, true, session.time_zone).split(":").map(Number);
    const noon = open + ((12 - hour) * 60 - minute) * 60;
    middle = noon > open && noon < close ? noon : open + Math.floor((close - open) / 120) * 60;
  }
  return {
    times: [...slots].sort((a, b) => a - b),
    sessionAxis: { timeZone: session.time_zone, ticks: [...new Set([open, middle, close])] },
  };
}

export function buildIntradayChartModel(
  bars: ParsedIntradayBar[],
  theme: NativeChartTheme,
  prevClose?: number | null,
  { price = "PRICE", average = "AVG", volume = "VOL", showMacd = true } = {},
): { panes: NativeChartPane[]; series: NativeChartSeries[] } {
  const closes = bars.map((bar) => bar.price);
  const previousClose = positivePrice(prevClose);
  const panes: NativeChartPane[] = [
    { id: "price", heightWeight: 3, intraday: { previousClose, priceSeriesId: "price" } },
    { id: "volume", heightWeight: 0.8, zeroBased: true },
  ];
  const series: NativeChartSeries[] = [
    { ...makeLineSeries("price", "price", price, theme.blue, bars, closes), smooth: true },
    {
      ...makeLineSeries("avg", "price", average, theme.orange, bars, bars.map((bar) => positivePrice(bar.avg_price))),
      smooth: true,
    },
    makeHistogramSeries("volume", "volume", volume, bars, bars.map((bar) => bar.volume), (_volume, i) => {
      const previous = i > 0 ? closes[i - 1] : previousClose;
      const delta = previous == null ? 0 : closes[i] - previous;
      return colorWithAlpha(delta > 0 ? theme.up : delta < 0 ? theme.down : theme.mutedText, 0.68);
    }),
  ];
  if (!showMacd) return { panes, series };
  const macd = calcMACD(closes);
  panes.push({ id: "macd", heightWeight: 0.85 });
  series.push(
    makeHistogramSeries("macd-hist", "macd", "HIST", bars, macd.map((point) => point?.histogram ?? null), (value) =>
      value >= 0 ? colorWithAlpha(theme.up, 0.62) : colorWithAlpha(theme.down, 0.62),
    ),
    makeLineSeries("macd", "macd", "MACD", theme.blue, bars, macd.map((point) => point?.macd ?? null)),
    makeLineSeries("signal", "macd", "SIGNAL", theme.orange, bars, macd.map((point) => point?.signal ?? null)),
  );
  return { panes, series };
}
