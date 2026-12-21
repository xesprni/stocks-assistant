import assert from "node:assert/strict";
import { swipe } from "./mobile-scroll.mjs";
import { waitForChartPixels } from "./retina.mjs";

async function checkTouchGestures(page, canvas, cdp, x, y, tilt) {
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
      reading: !!el.nextElementSibling || el.drawnLabels.some(label => /^MA5 \d/.test(label)),
      top: el.getBoundingClientRect().top,
      pageScale: visualViewport.scale,
    };
  });
  const chart = canvas.locator("..");
  const date = chart.getByText(/^\d{4}\/\d{2}\/\d{2}$/);
  const anchor = { id: 1, x, y };
  await touch("touchStart", [{ ...anchor, x: x + 24 }]);
  try {
    await page.waitForTimeout(410);
    assert.equal((await readChart()).reading, false, "Briefly resting a finger must leave the chart free to pan");
    await touch("touchMove", [{ ...anchor, x: x + 30 }]);
    await page.waitForTimeout(300);
    assert.equal((await readChart()).reading, false, "Slow movement inside the pan threshold must cancel inspection");
  } finally { await touch("touchEnd", []); }

  let anchorDate;
  await touch("touchStart", [anchor]);
  try {
    await chart.getByText("ROC12 %", { exact: true }).waitFor({ timeout: 3000 });
    anchorDate = await date.innerText();
    const start = await readChart();
    const pair = fingers(1, 0);
    await touch("touchMove", [pair[0]]);
    assert.equal((await readChart()).firstDate, start.firstDate, "Deliberate inspection must keep the time axis still");
    assert.notEqual(await date.innerText(), anchorDate, "The long-press readout must follow the finger");
    await touch("touchStart", pair);
    assert.equal((await readChart()).reading, false, "The second finger must dismiss the long-press readout");
    for (const [scale, shift] of [[1.5, 15], [2.25, 34], [1.65, 12]]) {
      await touch("touchMove", fingers(scale, shift));
      const frame = await readChart();
      assert.ok(Math.abs(frame.spacing / start.spacing - scale) < 0.02, "Candle spacing must follow both zoom directions");
      assert.equal(frame.reading, false, "Pinching must not select a candle");
      assert.ok(Math.abs(frame.top - start.top) < 1 && frame.pageScale === start.pageScale, "Pinching must keep the page in place");
    }
    const beforeLift = await readChart();
    const [left, right] = fingers(1.65, 12);
    await touch("touchEnd", [right]);
    assert.equal((await readChart()).firstDate, beforeLift.firstDate, "Releasing one finger must preserve the viewport");
    await touch("touchMove", [{ ...left, x: left.x - 32 }]);
    const panned = await readChart();
    assert.equal(panned.firstDate, beforeLift.firstDate, "A remaining single finger must not pan the chart");
    assert.ok(Math.abs(panned.spacing - beforeLift.spacing) < 0.001, "One remaining finger must preserve the zoom level");
    assert.equal(panned.reading, false, "Panning must not display a fixed readout");
    await touch("touchMove", [{ ...left, x: left.x - 46 }]);
  } finally { await touch("touchEnd", []); }

  // 捏合结束后重新按下单指，只显示当前位置的读数，不改变刚才的缩放视窗。
  await touch("touchStart", [{ ...anchor, x: x + 12 - 46 }]);
  try {
    assert.match(await date.innerText({ timeout: 3000 }), /^\d{4}\/\d{2}\/\d{2}$/);
  } finally { await touch("touchCancel", []); }
  assert.equal((await readChart()).reading, false, "Cancelling a held touch must clear the crosshair and tooltip");

  // 单指横向移动也不应改变图表视窗。长按读数需要先进入 inspect 状态，普通触摸只交给页面滚动或取消轻点。
  const beforeTurn = await readChart();
  await touch("touchStart", [anchor]);
  try {
    await touch("touchMove", [{ ...anchor, x: x + 2, y: y + 10 }]);
    assert.equal((await readChart()).firstDate, beforeTurn.firstDate);
    for (const dx of [16, 28, 60]) await touch("touchMove", [{ ...anchor, x: x + dx, y: y + 10 }]);
    const afterTurn = await readChart();
    assert.equal(afterTurn.firstDate, beforeTurn.firstDate, "A single-finger drag must not move the chart viewport");
    assert.ok(Math.abs(afterTurn.top - beforeTurn.top) < 1, "Turning horizontally must keep the same indicator in view");
  } finally { await touch("touchEnd", []); }
  assert.equal((await readChart()).reading, false, "A redirected drag must not select a candle");

  await touch("touchStart", [anchor]);
  try {
    await touch("touchMove", [{ ...anchor, x: x + 2, y: y + 10 }]);
    await readChart();
    await touch("touchMove", [anchor]);
  } finally { await touch("touchEnd", []); }
  assert.equal((await readChart()).reading, false, "Returning to the start of a drag must not turn it into a tap");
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
      const tilt = Math.min(14, (lastY - visible.top) / 3, (visible.bottom - lastY) / 3);
      await checkTouchGestures(page, canvas, cdp, visible.x, lastY, tilt);
      for (const toggle of toggles) await toggle.tap();
      await page.waitForFunction(() => !document.querySelector(".technical-native-chart canvas").drawnLabels.includes("ROC"));
    }
  } finally { await cdp.detach(); }
}
