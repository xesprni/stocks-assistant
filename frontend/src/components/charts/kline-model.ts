import {
  type NativeChartPane,
  type NativeChartSeries,
  type NativeChartTheme
} from "@/components/charts/NativeStockChart";
import { parseBars } from "@/components/charts/technical-data";
import { OVERLAY_INDICATORS, type IndicatorKey, type MAPeriod } from "@/components/charts/technical-settings";
import { EMPTY_CHART_PREFERENCES, INDICATOR_DEFINITIONS, resolveIndicator } from "@/lib/chart-indicator-settings";
import type { ChartIndicatorKey, ChartIndicatorPreferences } from "@/types/market";
import {
  calcATR,
  calcBBI,
  calcBBIBOLL,
  calcBollinger,
  calcCCI,
  calcDMI,
  calcEMAValues,
  calcKDJ,
  calcMA,
  calcMACD,
  calcOBV,
  calcOSC,
  calcROC,
  calcRSI,
  calcWR,
} from "@/lib/indicators";

// ── Native chart data helpers ─────────────────────────────────────────────────

export type ParsedKLineBar = ReturnType<typeof parseBars>[number];

export function colorWithAlpha(color: string, opacity: number) {
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    return `${color}${Math.round(Math.min(1, Math.max(0, opacity)) * 255)
      .toString(16)
      .padStart(2, "0")}`;
  }
  if (color.startsWith("hsl(") && !color.includes("/")) {
    return color.replace(/\)$/, ` / ${opacity})`);
  }
  return color;
}

export function toLinePoints(
  bars: { time: number }[],
  values: (number | null)[],
): Extract<NativeChartSeries, { type: "line" }>["data"] {
  return bars
    .map((bar, index) => (values[index] == null ? null : { time: bar.time, value: values[index]! }))
    .filter((point): point is { time: number; value: number } => point != null);
}

export function makeLineSeries(
  id: string,
  paneId: string,
  title: string,
  color: string,
  bars: { time: number }[],
  values: (number | null)[],
  dashed = false,
): Extract<NativeChartSeries, { type: "line" }> {
  return {
    id,
    paneId,
    title,
    type: "line",
    color,
    lineWidth: 1.35,
    dashed,
    data: toLinePoints(bars, values),
  };
}

export function makeHistogramSeries(
  id: string,
  paneId: string,
  title: string,
  bars: { time: number }[],
  values: (number | null)[],
  colorForValue: (value: number, index: number) => string,
): NativeChartSeries {
  return {
    id,
    paneId,
    title,
    type: "histogram",
    baseline: 0,
    data: bars
      .map((bar, index) => {
        const value = values[index];
        return value == null ? null : { time: bar.time, value, color: colorForValue(value, index) };
      })
      .filter((point): point is { time: number; value: number; color: string } => point != null),
  };
}

// 一条输出只有在显示时才进入 series，图例、十字光标和坐标范围都使用同一份结果。
function indicatorPlot(
  key: ChartIndicatorKey, paneId: string, bars: { time: number }[], theme: NativeChartTheme,
  preferences: ChartIndicatorPreferences, legacyMA?: ReadonlySet<number>,
) {
  const { params, lines } = resolveIndicator(key, preferences, theme, legacyMA);
  const series: NativeChartSeries[] = [];
  function line(id: string, values: (number | null)[], dashed = false) {
    const style = lines[id];
    if (style.visible) series.push(makeLineSeries(id, paneId, style.title, style.color, bars, values, dashed));
  }
  function histogram(id: string, values: (number | null)[]) {
    const style = lines[id];
    if (style.visible) series.push(makeHistogramSeries(id, paneId, style.title, bars, values,
      value => colorWithAlpha(value >= 0 ? style.color : style.negativeColor!, 0.62)));
  }
  return { params, lines, series, line, histogram };
}

function addMacd(plot: ReturnType<typeof indicatorPlot>, closes: number[]) {
  const { fast, slow, signal } = plot.params;
  const macd = calcMACD(closes, fast, slow, signal);
  plot.histogram("macd-hist", macd.map(point => point?.histogram ?? null));
  plot.line("macd", macd.map(point => point?.macd ?? null));
  plot.line("macd-signal", macd.map(point => point?.signal ?? null));
}

export function macdChartSeries(
  bars: { time: number }[], closes: number[], theme: NativeChartTheme, preferences: ChartIndicatorPreferences,
) {
  const plot = indicatorPlot("MACD", "macd", bars, theme, preferences);
  addMacd(plot, closes);
  return plot.series;
}

const INDICATOR_ORDER: IndicatorKey[] = [
  "MA", "VOLMA", "BOLL", "BBI", "BBIBOLL", "EMA", "MACD", "KDJ", "RSI", "CCI", "WR", "DMI", "OSC", "ATR", "OBV", "ROC",
];

export function buildKLineChartModel(
  bars: ParsedKLineBar[],
  activeIndicators: ReadonlySet<IndicatorKey>,
  activeMAPeriods: ReadonlySet<MAPeriod>,
  theme: NativeChartTheme,
  preferences: ChartIndicatorPreferences = EMPTY_CHART_PREFERENCES,
): { panes: NativeChartPane[]; series: NativeChartSeries[] } {
  const closes = bars.map(bar => bar.close);
  const highs = bars.map(bar => bar.high);
  const lows = bars.map(bar => bar.low);
  const volumes = bars.map(bar => bar.volume);
  const panes: NativeChartPane[] = [
    { id: "price", label: "PRICE", heightWeight: 3 },
    { id: "volume", label: "VOL", heightWeight: 0.72, zeroBased: true },
  ];
  const series: NativeChartSeries[] = [{
    id: "candles", paneId: "price", title: "OHLC", type: "candlestick",
    data: bars.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })),
  }];
  const volume = resolveIndicator("VOL", preferences, theme).lines.volume;
  if (volume.visible) series.push(makeHistogramSeries("volume", "volume", volume.title, bars, volumes, (_, i) =>
    colorWithAlpha(bars[i].close >= bars[i].open ? volume.color : volume.negativeColor!, 0.36)));

  for (const key of INDICATOR_ORDER) {
    if (!activeIndicators.has(key)) continue;
    const overlay = OVERLAY_INDICATORS.some(item => item.key === key);
    const paneId = key === "VOLMA" ? "volume" : overlay ? "price" : key.toLowerCase();
    const plot = indicatorPlot(key, paneId, bars, theme, preferences, activeMAPeriods);
    if (!Object.values(plot.lines).some(style => style.visible)) continue;
    const { params, line, histogram } = plot;
    switch (key) {
      case "MA":
      case "EMA":
      case "VOLMA": {
        for (const [id, spec] of Object.entries(INDICATOR_DEFINITIONS[key].lines)) {
          const period = params[spec.period!];
          if (!plot.lines[id].visible || (key === "MA" && bars.length < period)) continue;
          line(id, key === "EMA" ? calcEMAValues(closes, period) : calcMA(key === "VOLMA" ? volumes : closes, period));
        }
        break;
      }
      case "BBI":
        line("bbi", calcBBI(closes, [params.p1, params.p2, params.p3, params.p4]));
        break;
      case "BOLL":
      case "BBIBOLL": {
        const bbi = key === "BBIBOLL";
        const bands = bbi
          ? calcBBIBOLL(closes, [params.p1, params.p2, params.p3, params.p4], params.multiplier, params.deviationPeriod)
          : calcBollinger(closes, params.period, params.multiplier);
        for (const band of ["upper", "middle", "lower"] as const) {
          line(key.toLowerCase() + "-" + band, bands.map(point => point?.[band] ?? null), bbi ? band !== "middle" : band === "middle");
        }
        break;
      }
      case "MACD":
        addMacd(plot, closes);
        break;
      case "KDJ": {
        const values = calcKDJ(highs, lows, closes, params.period, params.smoothK, params.smoothD);
        for (const name of ["k", "d", "j"] as const) line("kdj-" + name, values.map(point => point?.[name] ?? null));
        break;
      }
      case "RSI": line("rsi", calcRSI(closes, params.period)); break;
      case "CCI": line("cci", calcCCI(highs, lows, closes, params.period)); break;
      case "WR": line("wr", calcWR(highs, lows, closes, params.period)); break;
      case "DMI": {
        const values = calcDMI(highs, lows, closes, params.period, params.adxPeriod, params.adxrLag);
        for (const name of ["pdi", "mdi", "adx", "adxr"] as const) {
          line("dmi-" + name, values.map(point => point?.[name] ?? null), name === "adxr");
        }
        break;
      }
      case "OSC": {
        const values = calcOSC(closes, params.period, params.signal);
        histogram("osc-hist", values.map(point => point?.histogram ?? null));
        line("osc", values.map(point => point?.osc ?? null));
        line("maosc", values.map(point => point?.maosc ?? null));
        break;
      }
      case "ATR": line("atr", calcATR(highs, lows, closes, params.period)); break;
      case "OBV": line("obv", calcOBV(closes, volumes)); break;
      case "ROC": line("roc", calcROC(closes, params.period)); break;
    }
    if (!overlay) panes.push({ id: paneId, label: key, heightWeight: 0.9 });
    series.push(...plot.series);
  }
  return { panes: panes.filter(pane => series.some(item => item.paneId === pane.id)), series };
}
