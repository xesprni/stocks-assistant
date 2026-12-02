import assert from "node:assert/strict";
import { swipe } from "./mobile-scroll.mjs";
import { waitForChartPixels } from "./retina.mjs";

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
      if (width > height) {
        const fingers = distance => [-1, 1].map((side, id) => ({ x: visible.x + side * distance, y: lastY, id }));
        const count = await canvas.evaluate(el => el.drawnLines[0].points.length);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(36) });
        for (const distance of [44, 56, 72, 90]) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(distance) });
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForFunction(count => document.querySelector(".technical-native-chart canvas").drawnLines[0].points.length < count / 1.5, count);
        const firstDate = await canvas.evaluate(el => el.drawnLabels.find(label => /^\d\d-\d\d$/.test(label)));
        await swipe(cdp, visible.x, lastY, 86, 0);
        await page.waitForFunction(first => document.querySelector(".technical-native-chart canvas").drawnLabels
          .find(label => /^\d\d-\d\d$/.test(label)) !== first, firstDate);
        assert.equal((await visiblePlot()).offset, visible.offset, "Horizontal pan and pinch must keep the indicator in view");
      }
      for (const toggle of toggles) await toggle.tap();
      await page.waitForFunction(() => !document.querySelector(".technical-native-chart canvas").drawnLabels.includes("ROC"));
    }
  } finally { await cdp.detach(); }
}
