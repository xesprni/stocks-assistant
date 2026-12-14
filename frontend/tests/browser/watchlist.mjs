// Real chart/layout regression with deterministic local fixtures; no live account or network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { build } from "esbuild";
import { swipe } from "./mobile-scroll.mjs";
import { waitForChartPixels } from "./retina.mjs";
import { checkStackedIndicators } from "./stacked-indicators.mjs";
import { stockMetricsFixture } from "./stock-metrics.mjs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const assets = new URL("../../dist/assets/", import.meta.url);
const cssName = (await readdir(assets)).find((name) => /^index-.*\.css$/.test(name));
assert.ok(cssName, "Run npm run build before the browser regression");
const css = await readFile(new URL(cssName, assets), "utf8");
const compiled = await build({ entryPoints: [new URL("./watchlist-fixture.tsx", import.meta.url).pathname], bundle: true,
  write: false, format: "esm", platform: "browser", jsx: "automatic", define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"development"' },
  tsconfig: new URL("../../tsconfig.app.json", import.meta.url).pathname });
const bundle = compiled.outputFiles[0].text;
const stock = (id, symbol, category, name, rate) => ({ id, symbol, category, name, name_en: name, name_cn: name, name_hk: "", exchange: "", currency: "USD",
  last_done: "123.45", change_rate: rate, change_value: "2", note: "", created_at: "2026-09-01", updated_at: "2026-09-01" });
const initialItems = [stock(1, "AAPL.US", "US", "苹果 Apple", "2.50%"), stock(2, "MSFT.US", "US", "微软 Microsoft", null),
  stock(3, "NVDA.US", "US", "英伟达 Nvidia", "-1.23%"), stock(4, "700.HK", "H", "腾讯控股", "0.42%")];
let items = [...initialItems], groups = [{ id: 1, name: "核心关注", item_ids: [1, 4] }], flowMode = "data", candleCountLimit = 1000, candleMode = "data";
let failReorder = false;
let historyMode = "data";
const sessionOpen = Date.parse("2026-11-30T09:30:00-05:00") / 1000;
const openingPrices = [126.62, 127.49, 127.58, 128.32, 128.12, 128.89, 128.72, 128.65,
  128.30, 128.68, 128.38, 128.04, 127.61, 128.03, 128.12, 127.98, 128.46, 128.41,
  128.28, 127.99, 128.14, 127.82, 127.41];
const calls = [], errors = [], failures = [];
const origin = "https://watchlist.test";
const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}) });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: "Asia/Hong_Kong" });
async function route(route) {
  const request = route.request(), url = new URL(request.url());
  const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  if (url.origin !== origin) { failures.push(request.url()); await route.abort(); return; }
  if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="zh"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>' });
  if (url.pathname === "/app.css") return route.fulfill({ contentType: "text/css", body: css });
  if (url.pathname === "/app.js") return route.fulfill({ contentType: "application/javascript", body: bundle });
  if (url.pathname === "/favicon.ico") return route.fulfill({ status: 204 });
  const payload = request.postDataJSON();
  calls.push({ path: url.pathname, method: request.method(), payload, params: Object.fromEntries(url.searchParams) });
  if (url.pathname === "/api/v1/watchlist/search") {
    const results = url.searchParams.get("q") === "Moutai" && url.searchParams.get("category") === "A"
      ? [{ category: "A", symbol: "600519.SH", name: "贵州茅台", name_cn: "贵州茅台", name_en: "Kweichow Moutai",
        name_hk: "貴州茅台", exchange: "SSE", currency: "CNY", last_done: null, change_rate: null, change_value: null }] : [];
    return json({ results, total: results.length });
  }
  if (url.pathname === "/api/v1/watchlist") {
    if (request.method() === "POST") {
      const item = { ...payload, id: Math.max(...items.map((entry) => entry.id)) + 1, created_at: "", updated_at: "" };
      items = [...items, item];
      return json(item);
    }
    return json({ items, total: items.length });
  }
  if (url.pathname === "/api/v1/watchlist/overview") return json({ items, quote_error: null, error: null });
  if (url.pathname === "/api/v1/dashboard/symbol-metrics") return json(stockMetricsFixture(url.searchParams.get("symbol")));
  if (url.pathname === "/api/v1/market/candlesticks" && url.searchParams.get("count") === "364") {
    return json({ symbol: url.searchParams.get("symbol"), period: "1D", bars: [
      { timestamp: 1795068800, open: "100", high: "152.46", low: "82.68", close: "150", volume: "10000", turnover: "1000000" },
    ] });
  }
  if (url.pathname === "/api/v1/watchlist/reorder") {
    if (failReorder) return json({ detail: "Fixture save failed" }, 503);
    items = payload.ids.map((id) => items.find((item) => item.id === id)); return json({ status: "ok" });
  }
  if (url.pathname === "/api/v1/watchlist/groups") {
    if (request.method() === "POST") groups = [...groups, { id: Math.max(0, ...groups.map((group) => group.id)) + 1, name: payload.name, item_ids: [] }];
    return json({ groups });
  }
  const groupRoute = url.pathname.match(/^\/api\/v1\/watchlist\/groups\/(\d+)(\/members)?$/);
  if (groupRoute) {
    const id = Number(groupRoute[1]);
    if (request.method() === "DELETE") groups = groups.filter((group) => group.id !== id);
    else groups = groups.map((group) => group.id !== id ? group : { ...group, ...(groupRoute[2] ? { item_ids: payload.item_ids } : { name: payload.name }) });
    return json({ groups });
  }
  if (url.pathname === "/api/v1/market/candlesticks") return json({ time_zone: url.searchParams.get("symbol")?.endsWith(".HK") ? "Asia/Hong_Kong" : "America/New_York", bars: Array.from({ length: Math.min(Number(url.searchParams.get("count")), candleCountLimit) }, (_, i) => {
    if (candleMode === "flat") return { timestamp: 1720000000 + i * 86400, open: "100", high: "100", low: "100", close: "100", volume: "10000", turnover: "1000000" };
    const close = 100 + Math.sin(i / 7) * 8 + i / 10;
    return { timestamp: 1720000000 + i * 86400, open: String(close - 1), high: String(close + 3), low: String(close - 3), close: String(close), volume: candleMode === "zero" ? "0" : String(10000 + i * 700), turnover: "1000000" };
  }) });
  if (url.pathname === "/api/v1/market/intraday/history") {
    if (historyMode === "error") return json({ detail: "Minute history unavailable" }, 503);
    const day = url.searchParams.get("trading_date");
    const start = Date.parse(`${day}T15:00:00Z`) / 1000;
    return json({ symbol: url.searchParams.get("symbol"), trading_date: day, prev_close: "100",
      session: { time_zone: "America/New_York", periods: [] }, bars: historyMode === "empty" ? [] :
        [102, 103, 104].map((price, i) => ({ timestamp: start + i * 60, price: String(price), volume: "10",
          turnover: String(price * 10), avg_price: String(102 + i / 2), trade_session: "intraday" })) });
  }
  if (url.pathname === "/api/v1/market/intraday") {
    let amount = 0, shares = 0;
    const bars = openingPrices.map((price, i) => {
      const volume = Math.round(60000 / (1 + i / 6));
      amount += volume * price;
      shares += volume;
      return { timestamp: sessionOpen + i * 60, price: String(price), avg_price: String(amount / shares),
        volume: String(volume), turnover: String(price * volume) };
    });
    const since = Number(url.searchParams.get("since"));
    if (url.searchParams.get("trade_sessions") === "all") {
      const sessions = [
        ["overnight", -810, -340, 125, 125.58], ["pre", -330, 0, 125.58, 126.58],
        ["intraday", 0, 390, 126.58, 127.41], ["post", 390, 630, 127.41, 130.58],
      ];
      for (const [kind, start, end, first, last] of sessions) {
        for (let i = kind === "intraday" ? openingPrices.length : 0; i < end - start; i++) {
          const progress = i / (end - start - 1);
          const price = first + (last - first) * progress + Math.sin(progress * Math.PI * 6) * .45;
          bars.push({ timestamp: sessionOpen + (start + i) * 60, price: price.toFixed(3),
            avg_price: String((first + price) / 2), volume: "80", turnover: (80 * price).toFixed(2), trade_session: kind });
        }
      }
      return json({ prev_close: "119.500", trading_date: "2026-11-30", bars: bars.filter((bar) => bar.timestamp >= since),
        quote: { last_done: "127.410", change_rate: "6.62%",
          active_session: { trade_session: "post", opens_at: sessionOpen + 390 * 60, closes_at: sessionOpen + 630 * 60 },
          overnight_quote: { last_done: "125.58", prev_close: "125", change_rate: "0.46%" },
          pre_market_quote: { last_done: "126.58", prev_close: "125.58", change_rate: "0.80%" },
          post_market_quote: { last_done: "130.58", prev_close: "127.410", change_rate: "2.49%", timestamp: sessionOpen + 400 * 60 } },
        session: since ? null : { time_zone: "America/New_York", periods: sessions.map(([trade_session, start, end]) =>
          ({ opens_at: sessionOpen + start * 60, closes_at: sessionOpen + end * 60, trade_session })) },
      });
    }
    return json({ symbol: url.searchParams.get("symbol"), prev_close: "119.500", bars: bars.filter((bar) => bar.timestamp >= since),
      session: since ? null : { time_zone: "America/New_York", periods: [{ opens_at: sessionOpen, closes_at: sessionOpen + 390 * 60 }] } });
  }
  if (url.pathname === "/api/v1/market/capital-flow") {
    if (flowMode === "error") return json({ detail: "Fixture unavailable" }, 503);
    const lines = flowMode === "empty" ? [] : Array.from({ length: 100 }, (_, i) => ({ timestamp: 1720000000 + i * 60, inflow: String(Math.sin(i / 12) * 1e7) }));
    return json({ symbol: "AAPL.US", source: "fixture", lines, total: lines.length });
  }
  failures.push(`${request.method()} ${url.pathname}`); return json({ detail: "Unexpected request" }, 500);
}
await context.route("**/*", route);
function installCanvasProbe() {
  const clear = CanvasRenderingContext2D.prototype.clearRect;
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  const begin = CanvasRenderingContext2D.prototype.beginPath;
  const move = CanvasRenderingContext2D.prototype.moveTo;
  const line = CanvasRenderingContext2D.prototype.lineTo;
  const curve = CanvasRenderingContext2D.prototype.bezierCurveTo;
  const stroke = CanvasRenderingContext2D.prototype.stroke;
  CanvasRenderingContext2D.prototype.clearRect = function (...args) {
    this.canvas.drawnLabels = [];
    this.canvas.drawnText = [];
    this.canvas.drawnLines = [];
    this.canvas.curveSegments = 0;
    return clear.apply(this, args);
  };
  CanvasRenderingContext2D.prototype.fillText = function (...args) {
    (this.canvas.drawnLabels ??= []).push(args[0]);
    (this.canvas.drawnText ??= []).push({ text: args[0], x: args[1], y: args[2], width: this.measureText(args[0]).width });
    return fillText.apply(this, args);
  };
  CanvasRenderingContext2D.prototype.beginPath = function () { this.probePath = []; return begin.call(this); };
  CanvasRenderingContext2D.prototype.moveTo = function (x, y) { this.probePath?.push({ x, y }); return move.call(this, x, y); };
  CanvasRenderingContext2D.prototype.lineTo = function (x, y) { this.probePath?.push({ x, y }); return line.call(this, x, y); };
  CanvasRenderingContext2D.prototype.bezierCurveTo = function (...args) {
    this.canvas.curveSegments++;
    return curve.apply(this, args);
  };
  CanvasRenderingContext2D.prototype.stroke = function (...args) {
    if (Math.abs(this.lineWidth - 1.35) < 1e-6 && this.probePath?.length > 1) (this.canvas.drawnLines ??= []).push({ color: this.strokeStyle, points: [...this.probePath] });
    return stroke.apply(this, args);
  };
}
await context.addInitScript(installCanvasProbe);
let page;
const rows = () => page.locator(".watchlist-sortable-row");
async function select(label, option) { await page.getByRole("button", { name: label, exact: true }).click(); await page.getByRole("option", { name: option, exact: true }).click(); }
async function waitRows(count) { await page.waitForFunction((count) => document.querySelectorAll(".watchlist-sortable-row").length === count, count); }
const reorders = () => calls.filter((call) => call.path.endsWith("/reorder"));
const editSwitch = () => page.getByRole("switch", { name: "编辑模式", exact: true });
async function finishEdit() {
  await editSwitch().click();
  await page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="编辑模式"]')?.getAttribute("aria-checked") === "false");
  assert.equal(await page.locator(".watchlist-drag-handle").count(), 0);
  assert.equal(await page.getByRole("button", { name: "公司排序", exact: true }).count(), 0);
}
async function moveFirstDown(symbol) {
  const handle = page.locator(".watchlist-drag-handle").first();
  await handle.press("Space");
  await page.locator('[data-dragging="true"]').waitFor();
  // KeyboardSensor attaches its document listeners after activation; let layout settle first.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.keyboard.press("ArrowDown");
  await page.locator('[data-drop-target="true"]').waitFor();
  await page.keyboard.press("Space");
  await page.waitForFunction((symbol) => document.querySelector(".watchlist-sortable-row")?.textContent.includes(symbol), symbol);
}
async function maLines(expected) {
  await page.waitForFunction((expected) => {
    const labels = document.querySelector(".technical-native-chart canvas")?.drawnLabels ?? [];
    const actual = labels.filter((label) => /^MA\d+$/.test(label));
    return JSON.stringify(actual) === JSON.stringify(expected.map((period) => `MA${period}`));
  }, expected);
}
async function painted(selector) {
  await page.waitForFunction((selector) => {
    const canvas = document.querySelector(selector);
    if (!canvas?.width || !canvas.height) return false;
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    const colors = new Set();
    for (let index = 0; index < data.length; index += 40) colors.add(`${data[index]},${data[index + 1]},${data[index + 2]},${data[index + 3]}`);
    return colors.size > 8;
  }, selector);
}
async function contained(selector, minimumHeight = 0) {
  const rect = await page.locator(selector).boundingBox();
  assert.ok(rect && rect.height > minimumHeight, `${selector} must have usable height`);
  assert.ok(rect.x >= -1 && rect.y >= -1 && rect.x + rect.width <= page.viewportSize().width + 1 && rect.y + rect.height <= page.viewportSize().height + 1,
    `${selector} clipped: ${JSON.stringify(rect)} / ${JSON.stringify(page.viewportSize())}`);
}
async function checkVisibleIntradayIndicators(canvas) {
  const labels = await canvas.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return el.drawnText.filter(({ x, y }) => document.elementFromPoint(rect.left + x, rect.top + y) === el)
      .map(({ text }) => text.split(" ")[0]);
  });
  for (const label of ["成交量", "HIST", "DIF", "DEA"]) {
    assert.ok(labels.includes(label), `${label} must be visible on the intraday canvas at ${page.viewportSize().width}px`);
  }
}
async function checkTouchMarketFilter(mobile) {
  await page.setViewportSize({ width: 390, height: 844 });
  const markets = page.getByRole("radiogroup", { name: "全部市场", exact: true });
  await markets.scrollIntoViewIfNeeded();
  const all = markets.getByRole("radio", { name: "全部市场", exact: true });
  const hk = markets.getByRole("radio", { name: "港股", exact: true });
  const from = await all.boundingBox(), to = await hk.boundingBox();
  const x = from.x + from.width / 2, y = from.y + from.height / 2;
  const dx = to.x + to.width / 2 - x;
  const cdp = await mobile.newCDPSession(page);
  try {
    for (const end of ["touchCancel", "touchEnd"]) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let step = 1; step <= 8; step++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx * step / 8, y }] });
      }
      await page.waitForFunction(target => {
        const lens = target.closest('[role="radiogroup"]').querySelector(".lg-tab-lens").getBoundingClientRect();
        const slot = target.getBoundingClientRect();
        return Math.abs((lens.left + lens.width / 2) - (slot.left + slot.width / 2)) < slot.width / 2;
      }, await hk.elementHandle());
      assert.equal(await markets.locator('.lg-tab-labels[role="none"]').evaluate(el => getComputedStyle(el).maskImage),
        "none", "Touch dragging must keep the original labels visible without a per-frame lens mask");
      assert.ok(await all.isChecked(), "Touch movement previews without changing the filter");
      await cdp.send("Input.dispatchTouchEvent", { type: end, touchPoints: [] });
      await waitRows(end === "touchCancel" ? 4 : 1);
      assert.ok(await (end === "touchCancel" ? all : hk).isChecked());
    }
    await all.tap();
    await waitRows(4);
  } finally {
    await cdp.detach();
    await page.setViewportSize({ width: 844, height: 390 });
  }
}
async function checkMobileMAs(mobile) {
  for (const period of [60, 120, 250]) {
    const toggle = page.getByRole("button", { name: `MA${period}`, exact: true });
    await toggle.tap();
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  }
  const cdp = await mobile.newCDPSession(page);
  try {
    for (const [width, height] of [[390, 844], [320, 568], [568, 320], [844, 390]]) {
      await page.setViewportSize({ width, height });
      const canvas = page.locator(".technical-native-chart canvas");
      await canvas.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => document.querySelector(".technical-native-chart canvas")?.drawnLines?.length === 6);
      const paths = await canvas.evaluate((element) => element.drawnLines);
      assert.deepEqual(paths.map((path) => path.points.length), [496, 491, 481, 441, 381, 251], "All six real MA paths must retain their warmup windows on mobile");
      const box = await canvas.boundingBox();
      const point = { x: box.x + (box.width - 60) * 0.85, y: box.y + box.height * 0.35 };
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      try {
        await page.waitForFunction(() => document.querySelector(".technical-native-chart canvas")?.drawnLabels?.some((label) => /^MA250 \d/.test(label)));
        const labels = await canvas.evaluate((element) => element.drawnText.filter((entry) => /^MA\d+ /.test(entry.text)));
        assert.equal(labels.length, 6, `Long-press at ${width}px must keep every MA value`);
        for (const label of labels) assert.ok(label.x >= 0 && label.x + label.width < box.width - 54, `MA text must not enter the price axis: ${label.text}`);
        await page.screenshot({ path: `/tmp/stocks-ma-mobile-${width}.png` });
      } finally { await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); }
      await page.waitForFunction(() => {
        const chart = document.querySelector(".technical-native-chart canvas");
        return !chart.nextElementSibling && !chart.drawnLabels.some(label => /^MA250 \d/.test(label));
      });
    }
  } finally { await cdp.detach(); }
}

async function checkMobileCandleTaps(mobile, historyCalls) {
  const canvas = page.locator(".technical-native-chart canvas");
  const date = canvas.locator("..").getByText(/^\d{4}\/\d{2}\/\d{2}$/);
  const position = { x: 75, y: 45 };
  const before = historyCalls().length;

  await canvas.tap({ position });
  await date.waitFor({ timeout: 3000 });
  await page.getByRole("button", { name: "日K", exact: true }).tap();
  await date.waitFor({ state: "hidden" });

  const cdp = await mobile.newCDPSession(page);
  const touch = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  try {
    for (const gesture of ["drag", "pinch"]) {
      await canvas.tap({ position });
      await date.waitFor();
      const box = await canvas.boundingBox();
      const finger = { id: 1, x: box.x + position.x, y: box.y + position.y };
      const second = { ...finger, id: 2, x: finger.x + 40 };
      await touch("touchStart", gesture === "pinch" ? [finger, second] : [finger]);
      await touch("touchMove", gesture === "pinch"
        ? [{ ...finger, x: finger.x - 16 }, { ...second, x: second.x + 16 }]
        : [{ ...finger, x: finger.x + 32 }]);
      await touch("touchEnd", []);
      await date.waitFor({ state: "hidden" });
      assert.equal(historyCalls().length, before, `A tap followed by a ${gesture} must not open history`);
    }
  } finally { await cdp.detach(); }

  await canvas.tap({ position });
  const day = (await date.innerText()).replaceAll("/", "-");
  await canvas.tap({ position });
  const dialog = page.getByRole("dialog", { name: `AAPL.US · ${day} 盘中分时` });
  await dialog.getByRole("button", { name: "返回日K" }).waitFor({ timeout: 4000 });
  await painted('[role="dialog"] canvas');
  assert.equal(await page.getByRole("dialog", { name: /盘中分时/ }).count(), 1);
  // StrictMode can replay the dialog's data-loading effect for a single opening.
  const requests = historyCalls().slice(before);
  assert.ok(requests.length);
  for (const request of requests) assert.deepEqual(request.params, { symbol: "AAPL.US", trading_date: day });
  await dialog.getByRole("button", { name: "返回日K" }).tap();
  await page.getByRole("dialog", { name: /盘中分时/ }).waitFor({ state: "detached" });
}

try {
  page = await context.newPage(); page.on("pageerror", (error) => errors.push(error.message)); page.setDefaultTimeout(8000);
  await page.goto(origin); await waitRows(4);
  const metrics = page.locator(".stock-metrics-strip");
  await metrics.getByText("31.26", { exact: true }).waitFor();
  assert.deepEqual(await metrics.locator("dd").allTextContents().then(values => values.slice(0, 4)),
    ["31.26", "0.42%", "1.85万亿", "32.26亿"]);
  assert.ok(calls.filter(call => call.path.endsWith("/symbol-metrics")).every(call => call.params.symbol === "AAPL.US"));
  await page.getByRole("button", { name: "基础信息", exact: true }).click();
  const stats = page.getByRole("dialog", { name: "AAPL.US · 基础信息" });
  await stats.getByText("0.00%", { exact: true }).waitFor();
  await stats.getByText("-6.78%", { exact: true }).waitFor();
  await stats.getByText("1.23%", { exact: true }).waitFor();
  await stats.getByText("52 周区间", { exact: true }).waitFor();
  await stats.getByText(/152\.46/).waitFor();
  await page.waitForFunction(() => document.querySelector(".fluid-sheet-layer")?.style.getPropertyValue("--sheet-progress") === "1.0000");
  await page.screenshot({ path: "/tmp/stocks-metrics-desktop.png" });
  await page.setViewportSize({ width: 320, height: 568 });
  assert.ok(await stats.evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.screenshot({ path: "/tmp/stocks-metrics-mobile.png" });
  await page.keyboard.press("Escape");
  await stats.waitFor({ state: "detached" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    let subscription = null;
    window.pushGestures = [];
    const registration = { pushManager: {
      getSubscription: async () => subscription,
      subscribe: async (options) => {
        window.pushGestures.push(navigator.userActivation.isActive && options.userVisibleOnly);
        const endpoint = "https://web.push.apple.com/fixture";
        subscription = { endpoint, options, toJSON: () => ({ endpoint, keys: { p256dh: "fixture", auth: "fixture" } }),
          unsubscribe: async () => { subscription = null; return true; } };
        return subscription;
      },
    } };
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {
      register: async () => registration, ready: Promise.resolve(registration),
    } });
    Object.defineProperty(window, "Notification", { configurable: true, value: { permission: "default" } });
    if (!("PushManager" in window)) Object.defineProperty(window, "PushManager", { configurable: true, value: class {} });
  });
  const alertState = { rules: [], device_count: 0, device_fingerprint: null,
    public_key: Buffer.alloc(65).toString("base64url"), poll_seconds: 30 };
  const writes = [], deviceActions = [];
  await page.route("**/api/v1/price-alerts**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/device/test")) {
      deviceActions.push("test");
    } else if (path.endsWith("/device")) {
      deviceActions.push(req.method());
      alertState.device_count = req.method() === "PUT" ? 1 : 0;
      alertState.device_fingerprint = alertState.device_count ? createHash("sha256").update(req.postDataJSON().endpoint).digest("hex") : null;
    } else if (req.method() === "PUT") {
      const body = req.postDataJSON();
      writes.push(body);
      alertState.rules = [["target", body.target_price], ["stop_loss", body.stop_loss_price]].map(([kind, price], i) => ({
        id: i + 1, symbol: body.symbol, kind, price, quote_at: null, triggered_price: null, quote_error: false, push_state: null,
      }));
    } else if (req.method() === "DELETE") {
      alertState.rules = alertState.rules.filter((r) => !path.endsWith("/" + r.id));
    }
    await route.fulfill({ json: alertState });
  });
  await page.getByRole("button", { name: "股价提醒", exact: true }).click();
  const alertDrawer = page.getByRole("dialog", { name: "股价提醒" });
  await alertDrawer.getByText("还没有股价提醒。").waitFor();
  assert.deepEqual(await page.evaluate(() => window.pushGestures), []);
  await alertDrawer.getByRole("button", { name: "开启本机通知" }).click();
  await alertDrawer.getByText("本机已开启通知", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.pushGestures), [true]);
  await alertDrawer.getByRole("button", { name: "发送测试通知" }).click();
  await alertDrawer.getByText("推送服务已接收，请查看本机通知中心。").waitFor();
  await alertDrawer.getByRole("button", { name: "关闭本机通知" }).click();
  await alertDrawer.getByRole("button", { name: "开启本机通知" }).waitFor();
  assert.deepEqual(deviceActions, ["PUT", "test", "DELETE"]);
  await alertDrawer.getByLabel("股票代码").fill("AAPL.US");
  await alertDrawer.getByLabel("目标价 ≥").fill("215.50");
  await alertDrawer.getByLabel("止损价 ≤").fill("180");
  await alertDrawer.getByRole("button", { name: "保存提醒" }).click();
  await alertDrawer.getByText("目标价 ≥ 215.50", { exact: true }).waitFor();
  assert.ok(await alertDrawer.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.screenshot({ path: "/tmp/stocks-price-alerts-mobile.png" });
  assert.deepEqual(writes, [{ symbol: "AAPL.US", target_price: "215.50", stop_loss_price: "180" }]);
  await alertDrawer.getByRole("button", { name: /删除 AAPL.US 的止损价/ }).click();
  await alertDrawer.getByText("止损价 ≤ 180", { exact: true }).waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await alertDrawer.waitFor({ state: "detached" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await maLines([5, 10, 20]);
  const dailyCanvas = page.locator(".technical-native-chart canvas");
  const historyCalls = () => calls.filter((call) => call.path.endsWith("/intraday/history"));
  const point = { x: 110, y: 65 };
  await dailyCanvas.hover({ position: point });
  await page.mouse.wheel(0, -260);
  const hoveredDate = dailyCanvas.locator("..").locator(".pointer-events-none .font-mono").first();
  await hoveredDate.waitFor();
  const readDay = async () => (await hoveredDate.innerText()).replaceAll("/", "-");
  await dailyCanvas.click({ position: point });
  assert.equal(historyCalls().length, 0);
  const day = await readDay();
  const originalCanvas = await dailyCanvas.elementHandle();
  const historyDialog = page.getByRole("dialog", { name: `AAPL.US · ${day} 盘中分时` });
  await dailyCanvas.dblclick({ position: point });
  await historyDialog.getByRole("button", { name: "返回日K" }).waitFor();
  await painted('[role="dialog"] canvas');
  assert.deepEqual(historyCalls().at(-1).params, { symbol: "AAPL.US", trading_date: day });
  assert.equal(await historyDialog.getByRole("checkbox").count(), 0);
  assert.equal(calls.filter((call) => call.path.endsWith("/market/intraday")).length, 0);
  await page.keyboard.press("Escape");
  await historyDialog.waitFor({ state: "hidden" });
  assert.ok(await originalCanvas.evaluate((el) => el === document.querySelector(".technical-native-chart canvas")));
  await dailyCanvas.hover({ position: point });
  assert.equal(await readDay(), day, "closing the intraday chart keeps the same candle under the pointer");
  historyMode = "error";
  await dailyCanvas.dblclick({ position: point });
  await historyDialog.getByRole("alert").waitFor();
  historyMode = "empty";
  await historyDialog.getByRole("button", { name: "重试" }).click();
  await historyDialog.getByText("该交易日暂无盘中分时数据").waitFor();
  await historyDialog.getByRole("button", { name: "返回日K" }).click();
  historyMode = "data";
  await page.getByRole("button", { name: "日K", exact: true }).hover();
  // Keep the same fractional CSS size while moving the chart between displays.
  const chartSize = await page.addStyleTag({content: ".technical-native-chart { flex: none !important; width: 513.375px !important; height: 253.625px !important; min-height: 0 !important; }"});
  const display = await context.newCDPSession(page);
  try {
    for (const density of [1, 2, 1.5, 3, 1]) {
      await display.send("Emulation.setDeviceMetricsOverride", { ...page.viewportSize(), deviceScaleFactor: density, mobile: false });
      // CDP changes devicePixelRatio silently. Re-evaluate media queries as an OS display change would.
      await display.send("Emulation.setEmulatedMedia", { media: Number.isInteger(density) && density > 1 ? "screen" : "" });
      await waitForChartPixels(page, density);
    }
  } finally {
    await display.detach();
    await chartSize.evaluate(el => el.remove());
  }
  for (const period of [60, 120, 250]) {
    const toggle = page.getByRole("button", { name: `MA${period}`, exact: true });
    assert.equal(await toggle.getAttribute("aria-pressed"), "false", `MA${period} should be hidden by default`);
    await toggle.click();
  }
  await maLines([5, 10, 20, 60, 120, 250]);
  const chips = page.getByRole("complementary", { name: "筹码分布", exact: true });
  await chips.getByText("样本：120根日K", { exact: true }).waitFor();
  await chips.getByRole("radio", { name: "60根", exact: true }).click();
  await chips.getByText("样本：60根日K", { exact: true }).waitFor();
  await chips.getByRole("radio", { name: "250根", exact: true }).click();
  await chips.getByText("样本：250根日K", { exact: true }).waitFor();
  await chips.getByText("平均成本", { exact: true }).waitFor();
  await chips.getByText("70%成本区间", { exact: true }).waitFor();
  const profile = chips.getByRole("slider", { name: "查看筹码价位", exact: true });
  await profile.focus(); await profile.press("Home"); await profile.press("ArrowUp");
  assert.equal(await profile.getAttribute("aria-valuenow"), "1");
  assert.match(await chips.locator(".chip-profile-detail").textContent(), /占比 \d+\.\d+%/);
  await profile.press("End");
  assert.equal(await profile.getAttribute("aria-valuenow"), await profile.getAttribute("aria-valuemax"));
  await profile.press("Escape");
  const fullAxis = await chips.locator(".chip-profile-plot > div > span").allTextContents();
  await chips.getByRole("button", { name: "跟随K线", exact: true }).click();
  await page.waitForFunction((previous) => JSON.stringify([...document.querySelectorAll(".chip-profile-plot > div > span")].map((item) => item.textContent)) !== JSON.stringify(previous), fullAxis);
  await chips.getByRole("button", { name: "跟随K线", exact: true }).click();
  await page.evaluate(() => { document.documentElement.classList.add("dark"); document.documentElement.dataset.colorScheme = "cn"; document.documentElement.dataset.themeColor = "violet"; });
  await page.waitForFunction(() => document.querySelector(".chip-profile-bin > div")?.style.background === "rgb(255, 69, 58)");
  await page.screenshot({ path: "/tmp/stocks-chips-dark.png" });
  await page.evaluate(() => { document.documentElement.classList.remove("dark"); document.documentElement.dataset.colorScheme = "intl"; document.documentElement.dataset.themeColor = "blue"; });
  assert.equal(calls.find((call) => call.path.endsWith("/candlesticks")).params.count, "500");
  await page.getByRole("button", { name: "MA60", exact: true }).click();
  await maLines([5, 10, 20, 120, 250]);
  await page.getByRole("button", { name: "MA120", exact: true }).click();
  await maLines([5, 10, 20, 250]);
  await page.getByRole("button", { name: "MA120", exact: true }).click();
  await page.getByRole("button", { name: "MA", exact: true }).click();
  await maLines([]);
  await page.getByRole("button", { name: "MA", exact: true }).click();
  await maLines([5, 10, 20, 120, 250]);
  await page.getByRole("button", { name: "周K", exact: true }).click();
  await chips.getByText("样本：250根周K", { exact: true }).waitFor();
  const historyCount = historyCalls().length;
  await dailyCanvas.dblclick({ position: point });
  assert.equal(historyCalls().length, historyCount);
  assert.equal(await page.getByRole("dialog").count(), 0);
  await page.getByRole("button", { name: "周K", exact: true }).hover();
  assert.doesNotMatch(await page.getByRole("button", { name: "MA120", exact: true }).textContent(), /半年线/);
  await maLines([5, 10, 20, 120, 250]);
  await page.getByRole("button", { name: "日K", exact: true }).click();
  assert.match(await page.getByRole("button", { name: "MA250", exact: true }).textContent(), /年线/);
  await maLines([5, 10, 20, 120, 250]);
  const markets = page.getByRole("radiogroup", { name: "全部市场", exact: true });
  const allMarkets = markets.getByRole("radio", { name: "全部市场", exact: true });
  const hongKong = markets.getByRole("radio", { name: "港股", exact: true });
  const from = await allMarkets.boundingBox(), to = await hongKong.boundingBox();
  const y = from.y + from.height / 2;
  await page.mouse.move(from.x + from.width / 2, y);
  await page.mouse.down();
  const thumb = markets.locator(".lg-tab-lens");
  const before = await thumb.boundingBox();
  await page.mouse.move(to.x + to.width / 2, y, { steps: 8 });
  await page.waitForFunction(x => document.querySelector('.lg-segmented[data-lifted] .lg-tab-lens')?.getBoundingClientRect().left > x, before.x + from.width);
  assert.equal(await allMarkets.getAttribute("aria-checked"), "true", "Dragging previews before committing");
  await page.mouse.up();
  await waitRows(1);
  assert.equal(await hongKong.getAttribute("aria-checked"), "true", "Release chooses the destination once");
  await allMarkets.click();
  await markets.getByRole("radio", { name: "全部市场", exact: true }).press("ArrowLeft");
  await waitRows(1);
  const hk = markets.getByRole("radio", { name: "港股", exact: true });
  assert.equal(await hk.getAttribute("aria-checked"), "true");
  assert.ok(await hk.evaluate((button) => button === document.activeElement));
  assert.equal(await page.locator(".watchlist-drag-handle").count(), 0);
  assert.equal(await page.getByRole("button", { name: "公司排序", exact: true }).count(), 0);
  await page.getByRole("tab", { name: "核心关注", exact: true }).click(); await waitRows(1);
  await page.getByRole("radio", { name: "全部市场", exact: true }).click(); await waitRows(2);
  await page.getByRole("textbox", { name: "筛选自选" }).fill("aapl 苹果"); await waitRows(1);
  assert.equal(calls.filter((call) => call.path.endsWith("/search")).length, 0);
  await page.getByRole("textbox", { name: "筛选自选" }).fill("");
  await page.getByRole("tab", { name: "全部自选", exact: true }).click(); await waitRows(4);
  await page.getByRole("tab", { name: "全部自选", exact: true }).press("ArrowRight"); await waitRows(2);
  assert.equal(await page.getByRole("tab", { name: "未分组", exact: true }).getAttribute("aria-selected"), "true");
  await page.getByRole("tab", { name: "全部自选", exact: true }).click(); await waitRows(4);
  await editSwitch().click();
  await select("公司排序", "跌幅优先");
  assert.match(await rows().first().textContent(), /NVDA/);
  assert.match(await rows().last().textContent(), /MSFT/);
  assert.ok(await page.locator(".watchlist-drag-handle").first().isDisabled());
  assert.equal(reorders().length, 0, "sort selection only previews until edit mode closes");
  await finishEdit();
  assert.equal(reorders().length, 1);
  assert.deepEqual(items.map((item) => item.id), [3, 4, 1, 2]);
  await page.reload(); await waitRows(4);
  assert.match(await rows().first().textContent(), /NVDA/);
  assert.equal(await page.evaluate(() => localStorage.getItem("stocks-assistant.watchlist-sort")), "losers");
  await editSwitch().click();
  await select("公司排序", "自定义排序");
  await moveFirstDown("700.HK");
  assert.equal(reorders().length, 1, "keyboard drag is also a draft");
  await page.screenshot({ path: "/tmp/stocks-watchlist-editing.png" });
  failReorder = true;
  await editSwitch().click();
  await page.getByRole("alert").filter({ hasText: "修改已保留" }).waitFor();
  assert.equal(await editSwitch().getAttribute("aria-checked"), "true");
  assert.match(await rows().first().textContent(), /700.HK/);
  assert.equal(await page.evaluate(() => localStorage.getItem("stocks-assistant.watchlist-sort")), "losers", "failed save does not commit sort preference");
  failReorder = false; await finishEdit();
  assert.equal(reorders().length, 3);
  assert.deepEqual(items.map((item) => item.id), [4, 3, 1, 2]);
  await page.getByRole("tab", { name: "核心关注", exact: true }).click(); await waitRows(2);
  await editSwitch().click(); await moveFirstDown("AAPL.US");
  assert.equal(reorders().length, 3);
  await finishEdit();
  assert.deepEqual(items.map((item) => item.id), [1, 3, 4, 2], "group drag retains hidden companies' slots");
  await page.getByRole("tab", { name: "全部自选", exact: true }).click(); await waitRows(4);
  await page.reload(); await waitRows(4);
  assert.match(await rows().first().textContent(), /AAPL/);
  assert.equal(await page.evaluate(() => localStorage.getItem("stocks-assistant.watchlist-sort")), "manual");
  await editSwitch().click(); await finishEdit();
  assert.equal(reorders().length, 4, "unchanged order does not send a redundant mutation");
  await page.getByRole("button", { name: "管理分组", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "分组名称" }).fill("重点公司");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await dialog.getByRole("checkbox", { name: /英伟达/ }).check();
  await dialog.getByRole("button", { name: "保存成员", exact: true }).click();
  await dialog.getByRole("status").waitFor();
  assert.deepEqual(groups[0].item_ids, [1, 4, 3]);
  await dialog.getByRole("button", { name: "新建分组", exact: true }).click();
  await dialog.getByRole("textbox", { name: "分组名称" }).fill("观察池");
  await dialog.getByRole("button", { name: "新建分组", exact: true }).last().click();
  await dialog.getByRole("button", { name: "删除分组", exact: true }).waitFor();
  await dialog.getByRole("button", { name: "删除分组", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "删除", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[role="alertdialog"]'));
  await dialog.getByRole("button", { name: "关闭抽屉", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
  await page.getByRole("button", { name: "ATR(14)", exact: true }).click();
  await page.getByRole("button", { name: "OBV", exact: true }).click();
  await page.getByRole("button", { name: "ROC(12)", exact: true }).click();
  await page.getByRole("button", { name: "VOL MA", exact: true }).click();
  await page.reload(); await waitRows(4);
  await chips.getByText("样本：250根日K", { exact: true }).waitFor();
  assert.equal(await chips.getByRole("radio", { name: "250根", exact: true }).getAttribute("aria-checked"), "true");
  for (const name of ["ATR(14)", "OBV", "ROC(12)", "VOL MA"]) assert.equal(await page.getByRole("button", { name, exact: true }).getAttribute("aria-pressed"), "true");
  await painted(".technical-native-chart canvas");
  await maLines([5, 10, 20, 120, 250]);
  candleMode = "zero";
  await page.getByRole("button", { name: "周K", exact: true }).click();
  await chips.getByText("暂无有效成交量", { exact: true }).waitFor();
  assert.equal(await chips.locator(".chip-profile-ratio").count(), 0);
  candleMode = "flat";
  await page.getByRole("button", { name: "日K", exact: true }).click();
  await chips.getByText("100.0%", { exact: true }).waitFor();
  assert.equal(await chips.locator(".chip-profile-bin").count(), 1);
  assert.doesNotMatch(await chips.innerText(), /NaN|Infinity/);
  candleMode = "data";
  await page.getByRole("button", { name: "周K", exact: true }).click();
  await chips.getByText("样本：250根周K", { exact: true }).waitFor();
  await page.getByRole("button", { name: "日K", exact: true }).click();
  await chips.getByText("样本：250根日K", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "MA60", exact: true }).getAttribute("aria-pressed"), "false");
  for (const period of [120, 250]) assert.equal(await page.getByRole("button", { name: `MA${period}`, exact: true }).getAttribute("aria-pressed"), "true");
  candleCountLimit = 100;
  await page.getByRole("button", { name: "周K", exact: true }).click();
  await page.getByText("MA120 / MA250：历史数据不足，暂不绘制", { exact: true }).waitFor();
  await maLines([5, 10, 20]);
  candleCountLimit = 1000;
  await page.getByRole("button", { name: "日K", exact: true }).click();
  await maLines([5, 10, 20, 120, 250]);
  await page.screenshot({ path: "/tmp/stocks-watchlist-desktop.png" });
  const longGroupName = "长期观察公司与行业机会跟踪";
  groups = [...groups, { id: 9, name: longGroupName, item_ids: [] }];
  const mobile = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await mobile.addInitScript(installCanvasProbe);
  await mobile.route("**/*", route); page = await mobile.newPage(); page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin);
  await checkTouchMarketFilter(mobile);
  await page.getByRole("slider", { name: "查看筹码价位", exact: true }).waitFor();
  await checkMobileMAs(mobile);
  await checkStackedIndicators(page);
  await checkMobileCandleTaps(mobile, historyCalls);
  for (const [width, height] of [[844, 390], [667, 375], [568, 320]]) {
    await page.setViewportSize({ width, height });
    await contained(".technical-chip-panel", 150);
    await page.locator(".chip-profile-chart").scrollIntoViewIfNeeded();
    await contained(".chip-profile-chart", 100);
    await page.getByRole("slider", { name: "查看筹码价位", exact: true }).tap();
    assert.match(await page.locator(".chip-profile-detail").textContent(), /占比/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  }
  await page.screenshot({ path: "/tmp/stocks-chips-landscape.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".technical-chip-panel").scrollIntoViewIfNeeded();
  const portraitChart = await page.locator(".technical-native-chart").boundingBox();
  const portraitChips = await page.locator(".technical-chip-panel").boundingBox();
  assert.ok(portraitChart.y + portraitChart.height <= portraitChips.y + 1, "Portrait costs must be below the K-line chart");
  await page.screenshot({ path: "/tmp/stocks-chips-portrait.png" });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.getByRole("button", { name: "分时", exact: true }).click();
  const intraday = page.locator(".technical-intraday-panel canvas");
  await page.waitForFunction((count) => document.querySelector(".technical-intraday-panel canvas")?.curveSegments === count,
    2 * (openingPrices.length - 1));
  for (const [width, height] of [[568, 320], [667, 375], [844, 390]]) {
    await page.setViewportSize({ width, height });
    await waitForChartPixels(page, 2);
    await contained(".technical-intraday-panel canvas", 100);
    await checkVisibleIntradayIndicators(intraday);
  }
  const ticks = await intraday.evaluate((el) => el.drawnText);
  const openTick = ticks.find((tick) => tick.text === "09:30");
  const closeTick = ticks.find((tick) => tick.text === "16:00");
  assert.ok(openTick && closeTick && ticks.some((tick) => tick.text === "12:00"));
  const percents = ticks.filter((tick) => tick.text.endsWith("%"));
  assert.equal(percents.length, 3);
  assert.ok(percents.every((tick) => parseFloat(tick.text) > 0));
  const lastX = openTick.x + (closeTick.x - openTick.x) * (openingPrices.length - 1) / 390;
  await intraday.tap({ position: { x: (openTick.x + lastX) / 2, y: 45 } });
  const minuteReadout = intraday.locator("..").getByText(/^盘中 · .*09:/);
  await minuteReadout.waitFor({ timeout: 3000 });
  await intraday.tap({ position: { x: closeTick.x - 5, y: 45 } });
  await minuteReadout.waitFor({ state: "hidden" });
  await intraday.hover({ position: { x: lastX, y: 45 } });
  await page.locator(".technical-intraday-panel").getByText("+6.62%", { exact: true }).first().waitFor();
  await intraday.hover({ position: { x: closeTick.x - 5, y: 45 } });
  await page.locator(".technical-intraday-panel .pointer-events-none").waitFor({ state: "hidden" });
  await intraday.screenshot({ path: "/tmp/stocks-intraday-opening.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await intraday.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => {
    const canvas = document.querySelector(".technical-intraday-panel canvas");
    return canvas.clientWidth <= 390 && canvas.drawnLabels.includes("16:00") && canvas.drawnLabels.includes("均价 127.993");
  });
  await checkVisibleIntradayIndicators(intraday);
  await intraday.screenshot({ path: "/tmp/stocks-intraday-opening-mobile.png" });
  await intraday.evaluate(el => el.scrollIntoView({ block: "center" }));
  const intradayBox = await intraday.boundingBox();
  const scrollSession = await mobile.newCDPSession(page);
  // 前面用鼠标悬停检查了读数。后面的滑动与横屏布局使用手机的触控输入。
  await scrollSession.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await swipe(scrollSession, intradayBox.x + intradayBox.width / 2, intradayBox.y + intradayBox.height / 2, 2, 90);
  await page.waitForFunction(top => document.querySelector(".technical-intraday-panel canvas")
    .getBoundingClientRect().top > top + 32, intradayBox.y);
  const sessionPicker = page.getByRole("combobox", { name: "交易时段" });
  await page.clock.setFixedTime(new Date((sessionOpen + 410 * 60) * 1000));
  assert.equal(await sessionPicker.inputValue(), "intraday");
  const autoRefresh = page.locator(".technical-intraday-panel input[type=checkbox]");
  await autoRefresh.uncheck();
  for (const [kind, label] of [["pre", "盘前"], ["post", "盘后"], ["overnight", "夜盘"], ["all", "盘中"]]) {
    await sessionPicker.selectOption(kind);
    await page.waitForFunction((label) => document.querySelector(".technical-intraday-panel canvas")?.drawnLabels
      ?.some((text) => text.startsWith(label)), kind === "all" ? "价格" : label);
    const panel = page.locator(".technical-intraday-panel");
    assert.equal(await panel.locator("strong").textContent(), "127.41");
    assert.deepEqual(await panel.locator("dl dt").allTextContents(), ["盘后"]);
  }
  assert.equal(await autoRefresh.isChecked(), false);
  await page.locator(".technical-analysis-root").screenshot({ path: "/tmp/stocks-extended-company-mobile.png" });
  // 全时段报价和浏览器工具栏占用更多高度时，副图和时间轴仍须完整落在横屏内。
  for (const height of [320, 270]) {
    await page.setViewportSize({ width: 568, height });
    await waitForChartPixels(page, 2);
    await contained(".technical-intraday-panel canvas", 100);
    await checkVisibleIntradayIndicators(intraday);
  }
  await sessionPicker.selectOption("intraday");
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.setViewportSize({ width: 844, height: 390 });
  await page.getByRole("button", { name: "资金", exact: true }).tap();
  await page.locator(".capital-flow-canvas canvas").waitFor();
  await page.waitForFunction(() => document.querySelector(".capital-flow-canvas canvas")?.curveSegments === 99);
  for (const [width, height] of [[844, 390], [667, 375], [568, 320]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    await contained(".technical-capital-flow-panel"); await contained(".capital-flow-metrics");
    await contained(".capital-flow-canvas canvas", 100);
    await painted(".capital-flow-canvas canvas");
  }
  await page.screenshot({ path: "/tmp/stocks-capital-landscape.png" });
  flowMode = "empty"; await page.getByRole("button", { name: "刷新资金流向", exact: true }).click();
  await page.getByText("暂无资金流向数据", { exact: true }).waitFor(); await contained(".capital-flow-state", 100);
  flowMode = "error"; await page.getByRole("button", { name: "刷新资金流向", exact: true }).click();
  await page.getByText("Fixture unavailable", { exact: true }).waitFor(); await contained(".capital-flow-state", 100);
  flowMode = "data"; await page.getByRole("button", { name: "刷新资金流向", exact: true }).click();
  await page.locator(".capital-flow-canvas canvas").waitFor();
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(150);
  assert.ok(await page.locator(".watchlist-list-shell").isVisible());
  const listRect = await page.locator(".watchlist-list-shell").boundingBox();
  const analysisRect = await page.locator(".watchlist-analysis-shell").boundingBox();
  assert.ok(listRect.y + listRect.height <= analysisRect.y, "portrait list must not overlap the chart");
  assert.equal(await page.locator(".watchlist-sortable-row").count(), 4);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.getByRole("tab", { name: longGroupName, exact: true }).click(); await waitRows(0);
  const tabsRect = await page.locator(".watchlist-group-tabs").boundingBox();
  const activeTabRect = await page.getByRole("tab", { name: longGroupName, exact: true }).boundingBox();
  assert.ok(activeTabRect.x >= tabsRect.x - 1 && activeTabRect.x + activeTabRect.width <= tabsRect.x + tabsRect.width + 1, "selected tab stays within the horizontal scroller");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.getByRole("tab", { name: "全部自选", exact: true }).click(); await waitRows(4);
  await editSwitch().tap();
  assert.equal(await page.locator(".watchlist-drag-handle").count(), 4);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.screenshot({ path: "/tmp/stocks-watchlist-editing-mobile.png" });
  await finishEdit();
  await page.screenshot({ path: "/tmp/stocks-watchlist-portrait.png", fullPage: true });
  await page.getByRole("radio", { name: "A股", exact: true }).click();
  await page.getByRole("button", { name: "添加公司", exact: true }).click();
  const addDrawer = page.getByRole("dialog", { name: "添加公司" });
  const search = addDrawer.getByRole("textbox", { name: "搜索代码或名称" });
  await search.fill("不存在的公司");
  await addDrawer.getByText(/未找到匹配的公司/).waitFor();
  await search.fill("Moutai");
  await addDrawer.getByText("Kweichow Moutai", { exact: true }).waitFor();
  await addDrawer.getByText("600519.SH", { exact: true }).waitFor();
  await addDrawer.getByRole("button", { name: "添加", exact: true }).click();
  assert.ok(await addDrawer.getByRole("button", { name: "已添加", exact: true }).isDisabled());
  await scrollSession.detach();
  assert.equal(items.find((item) => item.symbol === "600519.SH")?.name, "贵州茅台");
  assert.deepEqual(errors, []); assert.deepEqual(failures, []);
  console.log("PASS: group tabs and keyboard/mobile overflow, draft drag/sort, save on edit close, failure retry, persisted order/preferences, filtered-slot preservation; group CRUD, chart indicators, chips and capital-flow/rotation regressions.");
} catch (error) {
  if (page) console.error(await page.evaluate(() => ({ width: innerWidth, height: innerHeight, clientWidth: document.documentElement.clientWidth, clientHeight: document.documentElement.clientHeight, landscape: matchMedia("(orientation: landscape)").matches, coarse: matchMedia("(pointer: coarse)").matches, touch: navigator.maxTouchPoints })));
  if (page) await page.screenshot({ path: "/tmp/stocks-watchlist-failure.png", fullPage: true });
  throw error;
} finally { await browser.close(); }
