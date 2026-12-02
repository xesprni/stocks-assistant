import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPaneLayouts, createXMapper, viewportCount, zoomViewport } from "../src/components/charts/native/geometry";
import type { NativeChartPane } from "../src/components/charts/native/types";

test("pinching and translating keeps the same fractional bar under the midpoint in either plot layout", () => {
  const panes: NativeChartPane[] = [
    { id: "candles", heightWeight: 1 },
    { id: "intraday", heightWeight: 1, intraday: { previousClose: 10, priceSeriesId: "price" } },
  ];
  for (const pane of panes) {
    const [layout] = buildPaneLayouts(320, 400, [pane]);
    const viewport = { from: 200.25, to: 699.25 };
    const startX = layout.x + 84;
    const endX = startX + 37;
    const anchor = createXMapper(layout, viewport).xToIndex(startX);
    const zoomed = zoomViewport(layout, viewport, 1000, { input: "pinch", startX, endX, scale: 2.25 });
    assert.ok(Math.abs(createXMapper(layout, zoomed).xToIndex(endX) - anchor) < 1e-9);
    assert.ok(Math.abs(viewportCount(zoomed) * 2.25 - viewportCount(viewport)) < 1e-9);

    const restored = zoomViewport(layout, zoomed, 1000, { input: "pinch", startX: endX, endX: startX, scale: 1 / 2.25 });
    assert.ok(Math.abs(restored.from - viewport.from) < 1e-9 && Math.abs(restored.to - viewport.to) < 1e-9);
  }
});

test("short histories can zoom, reverse at the pinch limit and fit all bars again", () => {
  const [layout] = buildPaneLayouts(390, 400, []);
  for (const total of [1, 2, 8, 24, 500]) {
    const full = { from: 0, to: total - 1 };
    const options = { startX: layout.width / 2, input: "pinch" } as const;
    const zoomed = zoomViewport(layout, full, total, { ...options, scale: 1000 });
    if (total <= 2) {
      assert.deepEqual(zoomed, full);
      continue;
    }
    assert.ok(viewportCount(zoomed) >= 2 && viewportCount(zoomed) <= total / 2);
    const reversed = zoomViewport(layout, zoomed, total, { ...options, scale: 0.9 });
    assert.ok(viewportCount(reversed) > viewportCount(zoomed));
    assert.deepEqual(zoomViewport(layout, reversed, total, { ...options, scale: 0.001 }), full);
  }
});
