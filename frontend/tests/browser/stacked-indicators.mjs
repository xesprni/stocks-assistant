import assert from "node:assert/strict";
import { swipe } from "./mobile-scroll.mjs";
import { waitForChartPixels } from "./retina.mjs";

async function checkPinch(canvas, cdp, x, y, tilt) {
  const touch = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  const fingers = (scale, shift) => [-1, 1].map((side, id) => ({
    id: id + 1, x: x + shift + side * 28 * scale, y: y + side * tilt * scale,
  }));
  const readChart = () => canvas.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const [a, b] = el.drawnLines[0].points;
    return {
      spacing: b.x - a.x,
      firstDate: el.drawnLabels.find(label => /^\d\d-\d\d$/.test(label)),
      inspectedDate: el.nextElementSibling?.textContent.match(/^\d{4}\/\d{2}\/\d{2}/)?.[0],
      top: el.getBoundingClientRect().top,
      pageScale: visualViewport.scale,
    };
  });
  await touch("touchStart", fingers(1, 0));
  try {
    const start = await readChart();
    assert.ok(start.inspectedDate, "The pinch midpoint must identify a candle");
    for (const [scale, shift] of [[1.5, 15], [2.25, 34], [1.65, 12]]) {
      await touch("touchMove", fingers(scale, shift));
      const frame = await readChart();
      assert.ok(Math.abs(frame.spacing / start.spacing - scale) < 0.02, "Candle spacing must follow both zoom directions");
      assert.equal(frame.inspectedDate, start.inspectedDate, "The candle under a moving midpoint must stay under the fingers");
      assert.ok(Math.abs(frame.top - start.top) < 1 && frame.pageScale === start.pageScale, "Pinching must keep the page in place");
    }
    const beforeLift = await readChart();
    const [left, right] = fingers(1.65, 12);
    await touch("touchEnd", [right]);
    assert.equal((await readChart()).firstDate, beforeLift.firstDate, "Releasing one finger must preserve the viewport");
    await touch("touchMove", [{ ...left, x: left.x - 32 }]);
    const panned = await readChart();
    assert.notEqual(panned.firstDate, beforeLift.firstDate, "The remaining finger must pan immediately");
    assert.ok(Math.abs(panned.spacing - beforeLift.spacing) < 0.001, "One remaining finger must preserve the zoom level");
    await touch("touchMove", [{ ...left, x: left.x - 46 }]);
    assert.equal((await readChart()).inspectedDate, panned.inspectedDate, "The candle must follow the remaining finger");
  } finally { await touch("touchEnd", []); }
}

export async function checkStackedIndicators(page) {
  const canvas = page.locator(".technical-native-chart canvas");
  const toggles = ["MACD", "KDJ", "RSI", "DMI", "ATR(14)", "ROC(12)"].map(name => page.getByRole("button", { name, exact: true }));
  const volumeTop = () => canvas.evaluate(el => el.drawnText.find(entry => entry.text === "VOL").y);
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const [width, height] of [[390, 844], [844, 390]]) {
      await page.setViewportSize({ width, height });
      await waitForChartPixels(page, 2);
      const before = await volumeTop();
      for (const toggle of toggles) await toggle.tap();
      await page.waitForFunction(() => document.querySelector(".technical-native-chart canvas").drawnLabels.some(label => /^ROC12 % /.test(label)));
      await waitForChartPixels(page, 2);
      assert.equal(await volumeTop(), before, "Adding indicators must keep the candle pane at its original height");
      const rows = await canvas.evaluate(el => el.drawnText);
      const headers = ["MACD", "KDJ", "RSI", "DMI", "ATR", "ROC"].map(name => rows.find(row => row.text === name).y);
      assert.ok(headers.slice(1).every((y, i) => y - headers[i] >= 140));
      for (const label of ["PDI", "MDI", "ADX", "ADXR"]) {
        const readout = rows.find(row => row.text.startsWith(label + " "));
        assert.ok(readout && readout.y < headers[3] + 50, label + " must fit in the DMI legend");
      }
      await canvas.evaluate(el => el.scrollIntoView({ block: "start" }));
      const visiblePlot = () => canvas.evaluate(el => {
        const rect = el.getBoundingClientRect();
        const port = el.closest(".technical-chart-viewport");
        const frame = port.getBoundingClientRect();
        const top = Math.max(0, rect.top, frame.top);
        const bottom = Math.min(innerHeight, rect.bottom, frame.bottom);
        return { x: rect.x + rect.width / 2, top, bottom, offset: rect.top };
      });
      const first = await visiblePlot();
      let visible = first;
      for (let i = 0; i < 16 && visible.offset + headers.at(-1) + 60 > visible.top + (visible.bottom - visible.top) * 0.65; i++) {
        const y = visible.top + (visible.bottom - visible.top) * 0.55;
        await swipe(cdp, visible.x, y, 2, -Math.min(300, y - visible.top - 12));
        // 等待原生惯性滚动停止后再取长按坐标。
        await canvas.evaluate(el => new Promise(resolve => {
          let last = el.getBoundingClientRect().top, stable = 0;
          function check() {
            const next = el.getBoundingClientRect().top;
            stable = next === last ? stable + 1 : 0;
            last = next;
            if (stable >= 4) resolve();
            else requestAnimationFrame(check);
          }
          requestAnimationFrame(check);
        }));
        visible = await visiblePlot();
      }
      const lastY = visible.offset + headers.at(-1) + 60;
      assert.ok(visible.offset < first.offset - 80 && lastY > visible.top && lastY < visible.bottom,
        `Swiping must reach the last indicator at ${width}px: ${JSON.stringify({ first, visible, lastY })}`);
      await page.screenshot({ path: `/tmp/stocks-kline-indicators-${width}.png` });
      assert.ok(await canvas.evaluate((el, point) => document.elementFromPoint(point.x, point.y) === el, { x: visible.x, y: lastY }),
        "The last indicator must be touchable inside the scroll viewport");
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: visible.x, y: lastY }] });
      try {
        await page.locator(".technical-native-chart").getByText("ROC12 %", { exact: true }).waitFor({ timeout: 3000 });
      } finally {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      }
      const tilt = Math.min(14, (lastY - visible.top) / 3, (visible.bottom - lastY) / 3);
      await checkPinch(canvas, cdp, visible.x, lastY, tilt);
      const firstDate = await canvas.evaluate(el => el.drawnLabels.find(label => /^\d\d-\d\d$/.test(label)));
      await swipe(cdp, visible.x, lastY, 60, 0);
      await page.waitForFunction(first => document.querySelector(".technical-native-chart canvas").drawnLabels
        .find(label => /^\d\d-\d\d$/.test(label)) !== first, firstDate);
      assert.ok(Math.abs((await visiblePlot()).offset - visible.offset) < 1, "Horizontal pan must keep the indicator in view");
      for (const toggle of toggles) await toggle.tap();
      await page.waitForFunction(() => !document.querySelector(".technical-native-chart canvas").drawnLabels.includes("ROC"));
    }
  } finally { await cdp.detach(); }
}
