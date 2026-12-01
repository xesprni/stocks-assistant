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
import type { ChartSession } from "@/types/market";
import type { TechnicalCopy } from "./technical-settings";

// ── Intraday chart ────────────────────────────────────────────────────────────

export function buildIntradayTimeline(
  bars: ParsedIntradayBar[], session?: IntradaySession | null, selection: ChartSession = "all",
): { times: number[]; sessionAxis?: NativeSessionAxis } {
  const observed = bars.map((bar) => bar.time);
  if (!bars.length || !session) return { times: observed };
  const kinds = new Set(bars.map((bar) => bar.session ?? "intraday"));
  const periods = session.periods.filter((period) => {
    const kind = period.trade_session ?? "intraday";
    return (selection === "all" || selection === kind) && (kind === "intraday" || kinds.has(kind));
  });
  // 休市回看的时段表可能为空。延长时段按真实样本首尾保留分钟间距。
  if ([...kinds].some((kind) => kind !== "intraday")) {
    for (const kind of kinds) {
      if (session.periods.some((period) => (period.trade_session ?? "intraday") === kind)) continue;
      const group = bars.filter((bar) => (bar.session ?? "intraday") === kind);
      periods.push({ opens_at: group[0].time, closes_at: group[group.length - 1].time });
    }
    periods.sort((a, b) => a.opens_at - b.opens_at);
  }
  const observedAxis = { times: observed, sessionAxis: { timeZone: session.time_zone, ticks: [] } };
  if (!periods.length) return observedAxis;
  const open = periods[0].opens_at;
  const close = periods[periods.length - 1].closes_at;
  const slots = new Set(observed);
  // 时间槽只承载刻度。午休不占宽度，未来分钟和停牌时段都没有行情点。
  for (const { opens_at, closes_at } of periods) {
    if (!Number.isSafeInteger(opens_at) || !Number.isSafeInteger(closes_at) ||
        closes_at < opens_at || closes_at - opens_at > 86_400) return observedAxis;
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
    sessionAxis: { timeZone: session.time_zone, ticks: [...new Set(
      kinds.size > 1 ? [...periods.map((period) => period.opens_at), close] : [open, middle, close],
    )] },
  };
}

export const sessionOrder = ["overnight", "pre", "intraday", "post", "unknown"] as const;

export function sessionColor(kind: typeof sessionOrder[number], theme: NativeChartTheme) {
  if (kind === "intraday") return theme.blue;
  if (kind === "overnight") return theme.purple;
  if (kind === "post") return theme.text;
  return theme.mutedText;
}

type IntradayOptions = {
  price?: string; average?: string; volume?: string; showMacd?: boolean;
  sessions?: TechnicalCopy["sessions"];
};

export function buildIntradayChartModel(
  bars: ParsedIntradayBar[],
  theme: NativeChartTheme,
  prevClose?: number | null,
  { price = "PRICE", average = "AVG", volume = "VOL", showMacd = true, sessions }: IntradayOptions = {},
): { panes: NativeChartPane[]; series: NativeChartSeries[] } {
  const closes = bars.map((bar) => bar.price);
  const previousClose = positivePrice(prevClose);
  const priceLines = sessionOrder.flatMap((kind) => {
    const group = bars.filter((bar) => (bar.session ?? "intraday") === kind);
    if (!group.length) return [];
    const regular = kind === "intraday";
    const title = regular ? price : sessions?.[kind] ?? kind;
    return [{
      ...makeLineSeries(regular ? "price" : kind, "price", title, sessionColor(kind, theme), group, group.map((bar) => bar.price), !regular),
      smooth: true, lineWidth: regular ? 2 : 1.5,
    }];
  });
  const latestSession = bars[bars.length - 1]?.session;
  const primary = priceLines.find((line) => line.id === "price") ?? priceLines.find((line) => line.id === latestSession);
  const panes: NativeChartPane[] = [
    { id: "price", heightWeight: 3, intraday: {
      previousClose, priceSeriesId: primary?.id ?? "price", priceSeriesIds: priceLines.map((line) => line.id),
    } },
    { id: "volume", heightWeight: 0.8, zeroBased: true },
  ];
  const series: NativeChartSeries[] = [
    ...priceLines,
    {
      ...makeLineSeries("avg", "price", average, theme.orange, bars, bars.map((bar) =>
        priceLines.length === 1 || (bar.session ?? "intraday") === "intraday" ? positivePrice(bar.avg_price) : null)),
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
