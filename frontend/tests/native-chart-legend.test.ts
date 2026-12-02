import assert from "node:assert/strict";
import { test } from "node:test";
import { drawLinePath, drawPaneLegend } from "../src/components/charts/native/drawing";
import { buildPaneLayouts, cacheSeries, createXMapper, paddedRange, valueToY, visiblePaneRange } from "../src/components/charts/native/geometry";
import { buildIntradayChartModel } from "../src/components/charts/intraday-model";
import { buildKLineChartModel } from "../src/components/charts/kline-model";
import { MA_PERIODS } from "../src/components/charts/technical-settings";
import type { NativeChartTheme } from "../src/components/charts/native/types";

const theme: NativeChartTheme = {
  background: "white", text: "black", mutedText: "gray", border: "gray", grid: "gray",
  crosshair: "gray", axisBackground: "white", up: "green", down: "red", blue: "blue",
  orange: "orange", purple: "purple", yellow: "yellow",
};
const bars = Array.from({ length: 500 }, (_, i) => ({ time: i, open: 100 + i, high: 103 + i, low: 98 + i, close: 101 + i, volume: 1000 }));
const model = buildKLineChartModel(bars, new Set(["MA"]), new Set(MA_PERIODS), theme);
const series = cacheSeries(bars.map((bar) => bar.time), model.series);

test("roundoff in a flat indicator stays level while genuine small movements retain their scale", () => {
  const layout = buildPaneLayouts(360, 152, [{ id: "atr", heightWeight: 1 }])[0];
  const almostFlat = { min: 5.99999999999999, max: 6.00000000000001 };
  const range = paddedRange(almostFlat);
  assert.ok(valueToY(almostFlat.min, range, layout) - valueToY(almostFlat.max, range, layout) < 1);
  const moving = { min: 0.000001, max: 0.0000011 };
  const small = paddedRange(moving);
  assert.ok(valueToY(moving.min, small, layout) - valueToY(moving.max, small, layout) > 80);
});

function canvasProbe() {
  const text: { value: string; x: number; y: number; width: number }[] = [];
  const points: { x: number; y: number }[] = [];
  const curves: { startControlY: number; endControlY: number; x: number; y: number }[] = [];
  const ctx = {
    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, stroke() {}, setLineDash() {}, fillRect() {},
    measureText: (value: string) => ({ width: value.length * 6 }),
    fillText(value: string, x: number, y: number) { text.push({ value, x, y, width: value.length * 6 }); },
    moveTo(x: number, y: number) { points.push({ x, y }); },
    lineTo(x: number, y: number) { points.push({ x, y }); },
    bezierCurveTo(_x1: number, startControlY: number, _x2: number, endControlY: number, x: number, y: number) {
      curves.push({ startControlY, endControlY, x, y });
    },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, text, points, curves };
}

test("smooth intraday lines pass through every sample and preserve peaks, troughs and flats", () => {
  const samples = [102, 108, 108, 94, 103, 105, 101].map((price, index) => ({
    time: 9 * index, price, volume: 100, avg_price: (price + 100) / 2,
  }));
  const chart = buildIntradayChartModel(samples, theme);
  const series = cacheSeries(samples.map((bar) => bar.time), chart.series);
  const layout = buildPaneLayouts(360, 220, chart.panes)[0];
  const { indexToX } = createXMapper(layout, { from: 0, to: samples.length - 1 });
  const range = visiblePaneRange(series, layout, 0, samples.length - 1);

  for (const id of ["price", "avg"]) {
    const line = series.find((item) => item.id === id);
    assert.ok(line?.type === "line");
    const ys = samples.map((bar) => valueToY(id === "price" ? bar.price : bar.avg_price, range, layout));
    const { ctx, points, curves } = canvasProbe();
    drawLinePath(ctx, layout, range, indexToX, line, 0, samples.length - 1);
    assert.deepEqual(points, [{ x: indexToX(0), y: ys[0] }]);
    assert.equal(curves.length, samples.length - 1);
    curves.forEach(({ startControlY, endControlY, x, y }, index) => {
      assert.equal(x, indexToX(index + 1));
      assert.equal(y, ys[index + 1]);
      const min = Math.min(ys[index], y);
      const max = Math.max(ys[index], y);
      assert.ok([startControlY, endControlY].every((control) => control >= min && control <= max));
      if (index > 0) {
        const leftSlope = ys[index] - curves[index - 1].endControlY;
        assert.ok(Math.abs(startControlY - ys[index] - leftSlope) < 1e-9, "smooth tangent at the shared point");
      }
    });
    const cropped = canvasProbe();
    drawLinePath(cropped.ctx, layout, range, indexToX, line, 2, 4);
    assert.deepEqual(cropped.curves, curves.slice(2, 4));
  }
});

test("smooth paths restart at missing samples and mark isolated points", () => {
  const times = [0, 1, 2, 3, 4, 5, 6];
  const [line] = cacheSeries(times, [{
    type: "line", smooth: true, id: "flow", paneId: "flow",
    data: [0, 1, 3, 5, 6].map((time) => ({ time, value: time - 3 })),
  }]);
  assert.ok(line.type === "line");
  const layout = buildPaneLayouts(300, 150, [{ id: "flow", heightWeight: 1 }])[0];
  const { ctx, points, curves } = canvasProbe();
  drawLinePath(ctx, layout, { min: -3, max: 3 }, (index) => index, line, 0, 6);
  assert.deepEqual(curves.map(({ x }) => x), [1, 6]);
  assert.deepEqual(points.map(({ x }) => x), [0, 3, 3, 5]);
  assert.equal(ctx.lineCap, "round");
});

test("mobile crosshair legends keep all six MA values and OHLC metrics within the price pane", () => {
  for (const width of [294, 358, 363, 634]) {
    const layout = buildPaneLayouts(width, 198, model.panes)[0];
    const { ctx, text } = canvasProbe();
    drawPaneLegend(ctx, layout, series, 499, theme);
    for (const period of MA_PERIODS) {
      assert.ok(text.some((entry) => entry.value.startsWith(`MA${period} `)), `MA${period} value missing at ${width}px`);
    }
    const labels = text.map((entry) => entry.value).join(" ");
    for (const metric of ["O 599.00", "H 602.00", "L 597.00", "C 600.00"]) assert.ok(labels.includes(metric), metric);
    for (const entry of text) {
      assert.ok(entry.x >= layout.x && entry.x + entry.width <= layout.axisX, `Clipped text: ${entry.value}`);
      assert.ok(entry.y >= layout.y && entry.y < layout.y + layout.height, `Text overlaps the next pane: ${entry.value}`);
    }
  }
});

test("short panes retain every MA label when there is not enough room for values", () => {
  const layout = buildPaneLayouts(294, 100, model.panes)[0];
  const { ctx, text } = canvasProbe();
  drawPaneLegend(ctx, layout, series, 499, theme);
  for (const period of MA_PERIODS) assert.ok(text.some((entry) => entry.value === `MA${period}`));
  assert.ok(text.every((entry) => entry.y < layout.height && entry.x + entry.width <= layout.axisX));
});

test("long MA paths keep their warmup alignment and share the candle scale on narrow canvases", () => {
  for (const width of [294, 358]) {
    const layout = buildPaneLayouts(width, 198, model.panes)[0];
    const mapper = createXMapper(layout, { from: 0, to: 499 });
    const range = visiblePaneRange(series, layout, 0, 499);
    for (const period of [60, 120, 250]) {
      const line = series.find((item) => item.id === `ma${period}`);
      assert.ok(line?.type === "line");
      const { ctx, points } = canvasProbe();
      drawLinePath(ctx, layout, range, mapper.indexToX, line, 0, 499);
      assert.equal(points.length, 500 - period + 1);
      assert.equal(points[0].x, mapper.indexToX(period - 1));
      assert.equal(points.at(-1)!.x, mapper.indexToX(499));
      assert.ok(points.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x < layout.width && y >= 0 && y < layout.height));
    }
  }
});
