import assert from "node:assert/strict";
import { test } from "node:test";
import { indicatorDraft, draftError, draftPreference } from "../src/components/charts/indicator-draft";
import { buildIntradayChartModel } from "../src/components/charts/intraday-model";
import { buildKLineChartModel } from "../src/components/charts/kline-model";
import type { NativeChartTheme } from "../src/components/charts/native/types";
import { MA_PERIODS, OVERLAY_INDICATORS, SUB_INDICATORS, type IndicatorKey } from "../src/components/charts/technical-settings";
import { INDICATOR_DEFINITIONS } from "../src/lib/chart-indicator-settings";
import { calcBBI, calcBBIBOLL, calcDMI, calcKDJ } from "../src/lib/indicators";
import type { ChartIndicatorKey, ChartIndicatorPreferences } from "../src/types/market";

const theme: NativeChartTheme = {
  background: "white", text: "black", mutedText: "gray", border: "gray", grid: "gray", crosshair: "gray",
  axisBackground: "white", up: "#11aa11", down: "#dd1111", blue: "#0022bb", orange: "#fe7300", purple: "#670099", yellow: "#e5aa22",
};
const bars = Array.from({ length: 320 }, (_, i) => {
  const close = 105 + Math.sin(i / 3) * 7 + Math.cos(i * 0.7) * 3;
  const open = close + (i % 2 ? 0.75 : -0.5);
  return { time: i, open, high: close + (i % 3) + 1, low: close - (i % 5) - 1, close, volume: 1000 + i % 17 };
});
const groups = [...OVERLAY_INDICATORS, ...SUB_INDICATORS].map(item => item.key);
const allMA = new Set(MA_PERIODS);
function modelFor(key: ChartIndicatorKey, preferences: ChartIndicatorPreferences = {}) {
  return buildKLineChartModel(bars, new Set<IndicatorKey>(key === "VOL" ? [] : [key]), allMA, theme, preferences);
}

test("every catalog output is drawn, can be recolored independently, and disappears with its own toggle", () => {
  assert.deepEqual([...groups, "VOL"].sort(), Object.keys(INDICATOR_DEFINITIONS).sort());
  for (const key of Object.keys(INDICATOR_DEFINITIONS) as ChartIndicatorKey[]) {
    const { lines } = INDICATOR_DEFINITIONS[key];
    const baseline = modelFor(key);
    for (const [id, spec] of Object.entries(lines)) {
      assert.ok(baseline.series.some(line => line.id === id), key + " " + id);
      const color = "#123abc", negative = "#bc321a";
      const style = spec.color === "signed" ? { color, negative_color: negative } : { color };
      const recolored = modelFor(key, { [key]: { lines: { [id]: style } } }).series.find(item => item.id === id);
      assert.ok(recolored && recolored.data.length, id);
      if (recolored.type === "histogram") {
        assert.ok(recolored.data.some(point => point.color?.startsWith(color)), id);
        assert.ok(recolored.data.some(point => point.color?.startsWith(negative)), id);
      } else assert.equal(recolored.color, color, id);
      const hidden = modelFor(key, { [key]: { lines: { [id]: { visible: false } } } });
      assert.deepEqual(hidden.series.map(item => item.id), baseline.series.filter(item => item.id !== id).map(item => item.id));
    }
  }
});

test("changing any single supported calculation parameter changes the numeric chart data", () => {
  for (const key of groups) {
    const original = modelFor(key).series.map(item => item.data);
    for (const [param, value] of Object.entries(INDICATOR_DEFINITIONS[key].params)) {
      const updated = modelFor(key, { [key]: { params: { [param]: value + 1 } } });
      assert.notDeepEqual(updated.series.map(item => item.data), original, key + "." + param);
    }
  }
});

test("BBI averages the four configured windows; BBIBOLL independently warms up its deviation window", () => {
  const closes = [1, 2, 3, 4, 5];
  const periods = [1, 2, 3, 4];
  assert.deepEqual(calcBBI(closes, periods), [null, null, null, 3.25, 4.25]);
  const bands = calcBBIBOLL(closes, periods, 1.5, 5);
  assert.deepEqual(bands[3], { middle: 3.25, upper: null, lower: null });
  assert.equal(bands[4]?.lower, 4.25 - 1.5 * Math.sqrt(2));
  assert.equal(bands[4]?.upper, 4.25 + 1.5 * Math.sqrt(2));
});

test("KDJ smoothing and DMI windows use the configured samples, including one-period windows", () => {
  const highs = [3, 4, 5, 6, 7], lows = [1, 2, 3, 4, 5], closes = [2, 4, 5, 6, 7];
  const kdj = calcKDJ(highs, lows, closes, 2, 1, 2);
  assert.deepEqual(kdj.slice(0, 2), [null, { k: 100, d: 75, j: 150 }]);
  const dmi = calcDMI(highs, lows, closes, 1, 2, 1);
  assert.deepEqual(dmi.slice(0, 4), [
    null, { pdi: 50, mdi: 0, adx: null, adxr: null },
    { pdi: 50, mdi: 0, adx: 100, adxr: null }, { pdi: 50, mdi: 0, adx: 100, adxr: 100 },
  ]);
});

test("K-line and intraday MACD share fast, slow, signal and line styles; fully hidden panels collapse", () => {
  const prefs: ChartIndicatorPreferences = {
    MACD: { params: { fast: 2, slow: 4, signal: 2 }, lines: { "macd-signal": { visible: false }, macd: { color: "#112233" } } },
    VOL: { lines: { volume: { visible: false } } },
  };
  const samples = [10, 14, 8].map((price, i) => ({ time: i, price, volume: 30 }));
  const candles = samples.map(bar => ({ ...bar, open: bar.price, high: bar.price, low: bar.price, close: bar.price }));
  function both() {
    return [
      buildKLineChartModel(candles, new Set(["MACD"]), allMA, theme, prefs),
      buildIntradayChartModel(samples, theme, null, { preferences: prefs }),
    ];
  }
  const [daily, minute] = both();
  const dailyMacd = daily.series.filter(series => series.paneId === "macd");
  assert.deepEqual(dailyMacd, minute.series.filter(series => series.paneId === "macd"));
  assert.deepEqual(dailyMacd.map(series => series.title), ["HIST", "DIF"]);
  const [hist, dif] = dailyMacd;
  assert.ok(hist.type === "histogram" && dif.type === "line");
  assert.equal(dif.color, "#112233");
  assert.ok(Math.abs(dif.data[1].value - 16 / 15) < 1e-12);
  assert.ok(Math.abs(hist.data[1].value - 16 / 45) < 1e-12);
  prefs.MACD!.lines = Object.fromEntries(Object.keys(INDICATOR_DEFINITIONS.MACD.lines).map(id => [id, { visible: false }]));
  for (const model of both()) assert.deepEqual(model.panes.map(pane => pane.id), ["price"]);
});

test("custom MA periods keep their stable slots and migrate browser selections without freezing theme colors", () => {
  const legacy = new Set([60, 120] as const);
  const draft = indicatorDraft("MA", { params: { p4: 8 } }, legacy);
  const prefs = { MA: draftPreference("MA", draft) };
  const daily = buildKLineChartModel(bars, new Set(["MA"]), new Set(), theme, prefs);
  const enabled = daily.series.filter(series => series.id.startsWith("ma"));
  assert.deepEqual(enabled.map(series => series.title), ["MA8", "MA120"]);
  assert.equal(enabled[0].data[0].time, 7);
  assert.equal(prefs.MA.lines?.ma60?.color, undefined);
  assert.deepEqual(draftPreference("MACD", indicatorDraft("MACD")), {});
  assert.equal(draftError("MACD", { params: { fast: "12", slow: "12" }, lines: {} }), "macdOrderError");
  assert.equal(draftError("BOLL", { params: { multiplier: "0.25" }, lines: {} }), null);
  assert.equal(draftError("BBI", { params: { p2: "" }, lines: {} }), "periodError");
});
