import assert from "node:assert/strict";
import { test } from "node:test";
import { buildIntradayChartModel, buildIntradayTimeline } from "../src/components/charts/intraday-model";
import { formatIntradayPrice, formatTimeLabel, intradayPercentLabel } from "../src/components/charts/native/format";
import { cacheSeries, visiblePaneRange } from "../src/components/charts/native/geometry";
import type { NativeChartTheme } from "../src/components/charts/native/types";
import { mergeIntradayBars, parseBars, parseIntraday } from "../src/components/charts/technical-data";

const theme: NativeChartTheme = {
  background: "white", text: "black", mutedText: "gray", border: "gray", grid: "gray",
  crosshair: "gray", axisBackground: "white", up: "green", down: "red", blue: "blue",
  orange: "orange", purple: "purple", yellow: "yellow",
};
const open = Date.parse("2026-11-30T09:30:00-05:00") / 1000;

test("daily candles use the same exchange date on the axis and for historical drilldown", () => {
  for (const [timeZone, raw, day] of [
    ["Asia/Hong_Kong", "2026-11-29T16:00:00Z", "2026-11-30"],
    ["America/New_York", "2026-11-30T21:00:00Z", "2026-11-30"],
    ["America/New_York", "2026-03-09T04:00:00Z", "2026-03-09"],
  ]) {
    const [bar] = parseBars([{ timestamp: Date.parse(raw) / 1000, open: "1", high: "1",
      low: "1", close: "1", volume: "1", turnover: "1" }], timeZone);
    assert.equal(new Date(bar.time * 1000).toISOString().slice(0, 10), day);
    assert.equal(formatTimeLabel(bar.time, false), day.slice(5));
  }
});
function samples(prices: number[]) {
  return prices.map((price, i) => ({ time: open + i * 60, price, avg_price: price, volume: 100 }));
}
function rangeFor(prices: number[], close: number | null, from = 0) {
  const bars = samples(prices);
  const model = buildIntradayChartModel(bars, theme, close);
  return visiblePaneRange(cacheSeries(bars.map((b) => b.time), model.series), model.panes[0], from, bars.length - 1);
}

test("both gap directions fit the visible prices and keep the previous close as percentage base", () => {
  const close = 119.5;
  const up = rangeFor([close, 125.58, 128.89, 127.41], close, 1);
  assert.ok(up.min > close && up.min < 125.58 && up.max > 128.89 && up.max - up.min < 4);
  const down = rangeFor([107.2, 108.7, 107.9], close);
  assert.ok(down.max < close && down.max > 108.7 && down.min < 107.2 && down.max - down.min < 2);
  assert.equal(intradayPercentLabel(127.41, close), "+6.62%");
  assert.equal(intradayPercentLabel(107.9, close), "-9.71%");
  assert.equal(intradayPercentLabel(close, close), "0.00%");
  assert.equal(intradayPercentLabel(127.41, null), null);
});

test("near-close prices stay symmetric, a flat gap is legible, and a missing average stays blank", () => {
  const near = rangeFor([99.8, 100.3], 100);
  assert.equal((near.min + near.max) / 2, 100);
  const flat = rangeFor([125], 100);
  assert.ok(flat.min > 100 && flat.min < 125 && flat.max > 125);
  const penny = rangeFor([0.0061, 0.0063], null);
  assert.notEqual(formatIntradayPrice(penny.min), formatIntradayPrice(penny.max));
  const rows = ["127.4", "0", "bad", "128"].map((price, i) => ({
    price, timestamp: open + i * 60, avg_price: i === 3 ? "125" : "0", volume: "1", turnover: price,
  }));
  const bars = parseIntraday([...rows, { ...rows[0], price: "127.41" }]);
  assert.equal(bars.length, 2);
  assert.equal(bars[0].price, 127.41);
  const model = buildIntradayChartModel(bars, theme, 119.5);
  const lines = cacheSeries(bars.map((b) => b.time), model.series);
  const avg = lines.find((s) => s.id === "avg");
  assert.ok(avg?.type === "line");
  assert.equal(avg.points[0], null);
  const range = visiblePaneRange(lines, model.panes[0], 0, 1);
  assert.ok(range.min > 119.5 && range.min < 125 && range.max > 128);
});

test("the session clock reserves untraded minutes, skips lunch and preserves real timestamps", () => {
  const close = open + 390 * 60;
  const bars = samples([126.62, 127.41]);
  const session = { time_zone: "America/New_York", periods: [{ opens_at: open, closes_at: close }] };
  const { times, sessionAxis } = buildIntradayTimeline(bars, session);
  assert.equal(times.length, 391);
  assert.deepEqual(sessionAxis?.ticks.map((t) => formatTimeLabel(t, true, session.time_zone)), ["09:30", "12:00", "16:00"]);
  const model = buildIntradayChartModel(bars, theme, 119.5);
  const cached = cacheSeries(times, model.series);
  assert.ok(cached.every((line) => line.points.slice(2).every((p) => p == null)));
  assert.deepEqual(visiblePaneRange(cached, model.panes[0], 100, 150), visiblePaneRange(cached, model.panes[0], 0, 1));
  const lunch = { ...session, periods: [
    { opens_at: open, closes_at: open + 150 * 60 }, { opens_at: open + 210 * 60, closes_at: close },
  ] };
  const split = buildIntradayTimeline(bars, lunch);
  assert.equal(split.times[150], open + 150 * 60);
  assert.equal(split.times[151], open + 210 * 60);
  const short = buildIntradayTimeline(bars, { ...session, periods: [{ opens_at: open, closes_at: open + 210 * 60 }] });
  assert.equal(short.times.length, 211);
  assert.deepEqual(buildIntradayTimeline(bars).times, bars.map((bar) => bar.time));
  const late = { ...bars[1], time: open + 5 * 3600 };
  assert.equal(mergeIntradayBars(bars, [late], session.time_zone).bars.length, 3);
  assert.equal(mergeIntradayBars(bars, [{ ...late, time: open + 86400 }], session.time_zone).bars.length, 1);
});

test("extended curves carry separate styles and keep real time slots across midnight", () => {
  const bars = [
    { time: open - 12 * 3600, price: 95, volume: 5, session: "overnight" as const },
    { time: open - 5 * 3600, price: 97, volume: 2, session: "pre" as const },
    { time: open, price: 102, volume: 50, session: "intraday" as const },
    { time: open + 390 * 60, price: 110, volume: 4, session: "post" as const },
  ];
  const data = { time_zone: "America/New_York", periods: [
    { opens_at: open, closes_at: open + 390 * 60, trade_session: "intraday" as const },
  ] };
  const { series, panes } = buildIntradayChartModel(bars, theme, 100);
  assert.equal(panes[0].intraday?.priceSeriesId, "price");
  assert.equal(buildIntradayChartModel(bars.slice(0, 2), theme, 100).panes[0].intraday?.priceSeriesId, "pre");
  const lines = series.filter((line) => panes[0].intraday?.priceSeriesIds?.includes(line.id));
  assert.deepEqual(lines.map((line) => [line.id, line.dashed, line.data.length]), [
    ["overnight", false, 1], ["pre", false, 1], ["price", false, 1], ["post", false, 1],
  ]);
  const full = buildIntradayTimeline(bars, data);
  assert.deepEqual(full.sessionAxis?.ticks, bars.map((bar) => bar.time));
  assert.equal(buildIntradayTimeline([bars[1]], data, "pre").times.length, 1);
  const afterMidnight = { ...bars[0], time: open - 8 * 3600 };
  assert.equal(mergeIntradayBars([bars[0]], [afterMidnight], data.time_zone, true).bars.length, 2);
});

test("a regular-open day plots Friday's post-market and Sunday night in sequence", () => {
  const friday = Date.parse("2026-11-27T09:30:00-05:00") / 1000;
  const afterClose = Date.parse("2026-11-27T13:00:00-05:00") / 1000;
  const night = Date.parse("2026-11-29T20:00:00-05:00") / 1000;
  const overnightEnd = Date.parse("2026-11-30T03:49:00-05:00") / 1000;
  const periods = [
    { trade_session: "intraday" as const, opens_at: friday, closes_at: afterClose - 60 },
    { trade_session: "post" as const, opens_at: afterClose, closes_at: afterClose + 60 },
    { trade_session: "overnight" as const, opens_at: night, closes_at: overnightEnd },
  ];
  const bars = periods.flatMap((period) => [period.opens_at, period.closes_at].map((time) => ({
    time, price: 102, volume: 10, session: period.trade_session,
  })));
  const { times, sessionAxis } = buildIntradayTimeline(bars, { time_zone: "America/New_York", periods });
  assert.deepEqual(sessionAxis?.ticks, [friday, afterClose, night, overnightEnd]);
  assert.equal(times[times.indexOf(night) - 1], afterClose + 60);
  assert.equal(times.at(-1), overnightEnd);
  const { series, panes } = buildIntradayChartModel(bars, theme, 100);
  const prices = series.filter((line) => panes[0].intraday?.priceSeriesIds?.includes(line.id));
  assert.deepEqual(prices.map(({ id, dashed }) => [id, dashed]), [["price", false], ["post", false], ["overnight", false]]);
  assert.notEqual(prices[1].color, prices[2].color);
});
