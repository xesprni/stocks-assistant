import assert from "node:assert/strict";

export async function waitForChartPixels(page, density) {
  await page.waitForFunction((dpr) => {
    const canvas = document.querySelector(".technical-native-chart canvas");
    if (!canvas || devicePixelRatio !== dpr) return false;
    const box = canvas.getBoundingClientRect();
    if (box.width < 100 || box.height < 60 ||
        canvas.width !== Math.round(box.width * dpr) || canvas.height !== Math.round(box.height * dpr)) return false;
    const ctx = canvas.getContext("2d");
    const matrix = ctx.getTransform();
    if (Math.abs(matrix.a * box.width - canvas.width) > 0.01 ||
        Math.abs(matrix.d * box.height - canvas.height) > 0.01) return false;
    // A single row may land on the divider or in the legend of a stacked indicator.
    return [1 / 3, 0.08, 0.19, 0.61, 0.84].some(fraction => {
      const row = ctx.getImageData(0, Math.floor(canvas.height * fraction), canvas.width, 1);
      return new Set(new Uint32Array(row.data.buffer)).size > 2;
    });
  }, density, { timeout: 10000 }).catch(async (cause) => {
    const info = await page.locator(".technical-native-chart canvas").first().evaluate(canvas => {
      const box = canvas.getBoundingClientRect();
      const transform = canvas.getContext("2d").getTransform();
      return { density: devicePixelRatio, css: [box.width, box.height], bitmap: [canvas.width, canvas.height], scale: [transform.a, transform.d] };
    });
    throw new Error(`Chart did not paint at ${density}×: ${JSON.stringify(info)}`, { cause });
  });
}

async function checkIPhoneCandleTaps(page, chart, symbol) {
  await chart.evaluate(el => {
    const main = el.closest("#main-content");
    main.scrollTop += el.getBoundingClientRect().top - innerHeight / 4;
  });
  const positions = await chart.evaluate(el => {
    const box = el.getBoundingClientRect();
    return [0.24, 0.64].map(fraction => {
      const x = Math.round(box.left + box.width * fraction);
      const y = Math.round(box.top + 64);
      return { x, y, onCanvas: document.elementFromPoint(x, y) === el };
    });
  });
  assert.ok(positions.every(point => point.onCanvas), "The main chart must receive taps with the indicators expanded");
  const [first, second] = positions;
  const readout = chart.locator("..").getByText(/^\d{4}\/\d{2}\/\d{2}$/);
  const history = [];
  const historyRoute = "**/api/v1/market/intraday/history?*";
  await page.route(historyRoute, route => {
    const params = Object.fromEntries(new URL(route.request().url()).searchParams);
    history.push(params);
    const start = Date.parse(`${params.trading_date}T15:00:00Z`) / 1000;
    const bars = [102, 103, 104].map((price, i) => ({
      timestamp: start + i * 60, price: String(price), volume: "10", turnover: String(price * 10),
      avg_price: String(102 + i / 2), trade_session: "intraday",
    }));
    return route.fulfill({ json: { ...params, session: { time_zone: "America/New_York", periods: [] }, prev_close: "100", bars } });
  });
  try {
    await page.touchscreen.tap(first.x, first.y);
    const firstDate = await readout.innerText({ timeout: 3000 });
    await page.touchscreen.tap(second.x, second.y);
    assert.notEqual(await readout.innerText({ timeout: 3000 }), firstDate, "Tapping another candle must move the date readout");
    assert.deepEqual(history, [], "Two taps at different positions must only inspect the chart");

    await page.touchscreen.tap(first.x, first.y);
    await page.touchscreen.tap(first.x, first.y);
    const day = firstDate.replaceAll("/", "-");
    const dialog = page.getByRole("dialog", { name: `${symbol} · ${day} 盘中分时` });
    const minutes = dialog.locator("canvas");
    await minutes.waitFor({ timeout: 3000 });
    assert.deepEqual(history, [{ symbol, trading_date: day }], "Double tapping must load the selected date exactly once");
    const box = await minutes.boundingBox();
    await minutes.tap({ position: { x: Math.round(box.width / 2), y: Math.round(box.height / 4) } });
    await dialog.getByText(/盘中.*:01$/).waitFor({ timeout: 3000 });
    await dialog.getByText("103.000", { exact: true }).waitFor();
    const back = dialog.getByRole("button", { name: "返回日K" });
    const buttonBox = await back.boundingBox();
    const overlap = { x: Math.ceil(buttonBox.x + 5), y: Math.round(buttonBox.y + buttonBox.height / 2) };
    await back.tap();
    await dialog.waitFor({ state: "detached" });

    // 让下一次日 K 双点与即将出现的返回按钮重叠，检测 WebKit 补发 click 导致的穿透。
    await chart.evaluate((el, y) => {
      el.closest("#main-content").scrollTop += el.getBoundingClientRect().top + 96 - y;
    }, overlap.y);
    await page.waitForFunction(({ x, y }) => document.elementFromPoint(x, y) === document.querySelector(".technical-native-chart canvas"), overlap);
    await page.touchscreen.tap(overlap.x, overlap.y);
    const overlapDay = (await readout.innerText({ timeout: 3000 })).replaceAll("/", "-");
    await page.touchscreen.tap(overlap.x, overlap.y);
    const reopened = page.getByRole("dialog", { name: `${symbol} · ${overlapDay} 盘中分时` });
    const returnButton = reopened.getByRole("button", { name: "返回日K" });
    await returnButton.waitFor({ timeout: 3000 });
    assert.ok(await returnButton.evaluate((button, { x, y }) => button.contains(document.elementFromPoint(x, y)), overlap));
    await reopened.locator("canvas").waitFor();
    assert.deepEqual(history, [{ symbol, trading_date: day }, { symbol, trading_date: overlapDay }]);
    await returnButton.tap();
    await reopened.waitFor({ state: "detached" });
  } finally {
    await page.unroute(historyRoute);
  }
}

export async function checkWebKit(browser, desktop, { origin, symbol, routeFixture, phoneProfile }) {
  await desktop.goto(`${origin}/security/${symbol}`);
  await waitForChartPixels(desktop, 2);
  const trigger = desktop.getByRole("button", { name: "打开导航", exact: true });
  await trigger.press("ArrowDown");
  assert.ok(await desktop.locator(".app-navigation-popover").evaluate(el => el.contains(document.activeElement)));
  await desktop.keyboard.press("Escape");
  assert.ok(await trigger.evaluate(el => el === document.activeElement));

  const phone = await browser.newContext({ ...phoneProfile, reducedMotion: "reduce" });
  try {
    await phone.route("**/*", routeFixture);
    const page = await phone.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${origin}/security/${symbol}`);
    assert.match(await page.locator('meta[name="viewport"]').getAttribute("content"), /viewport-fit=cover/);
    const password = page.locator('input[autocomplete="current-password"]');
    await page.locator('input[autocomplete="username"]').fill("fixture");
    await password.fill("fixture-password");
    await page.getByRole("button", {name: "显示密码", exact: true}).tap();
    await page.getByRole("button", {name: "隐藏密码", exact: true}).waitFor();
    assert.equal(await password.getAttribute("type"), "text");
    assert.ok(await password.evaluate(el => document.activeElement === el));
    await page.getByRole("button", {name: "隐藏密码", exact: true}).tap();
    await page.getByRole("button", {name: "显示密码", exact: true}).waitFor();
    assert.equal(await password.getAttribute("type"), "password");
    // The emulated keyboard changes the visual viewport without rotating or resizing the layout.
    await page.evaluate(() => {
      Object.defineProperties(visualViewport, { height: { configurable: true, value: 240 }, offsetTop: { configurable: true, value: 32 } });
      visualViewport.dispatchEvent(new Event("resize"));
    });
    const area = page.locator(".auth-scroll-area");
    assert.ok(await area.evaluate(el => {
      el.scrollTop = el.scrollHeight;
      const bounds = el.getBoundingClientRect();
      const submit = el.querySelector('button[type="submit"]').getBoundingClientRect();
      return getComputedStyle(el).overflowY === "auto" && el.scrollTop > 0 && bounds.top === 32 &&
        bounds.height === 240 && submit.top >= bounds.top && submit.bottom <= bounds.bottom;
    }));
    await page.evaluate(() => {
      delete visualViewport.height;
      delete visualViewport.offsetTop;
      visualViewport.dispatchEvent(new Event("resize"));
    });
    await page.locator('button[type="submit"]').click();
    await page.locator(".app-frame").waitFor();
    await waitForChartPixels(page, phoneProfile.deviceScaleFactor);
    const indicators = page.locator(".technical-indicator-bar").getByRole("group", { name: "副图", exact: true }).getByRole("button");
    const chart = page.locator(".technical-native-chart canvas");
    const baseHeight = await chart.evaluate(el => el.clientHeight);
    for (const toggle of await indicators.all()) await toggle.tap();
    await waitForChartPixels(page, phoneProfile.deviceScaleFactor);
    assert.ok(await chart.evaluate(el => el.clientHeight) >= baseHeight + 140 * await indicators.count());
    await checkIPhoneCandleTaps(page, chart, symbol);
    const main = page.locator("#main-content");
    await main.evaluate(el => {
      const chartBottom = el.querySelector(".technical-native-chart").getBoundingClientRect().bottom;
      el.scrollTop += chartBottom - innerHeight + 42;
    });
    assert.ok(await chart.evaluate(el => {
      const box = el.getBoundingClientRect();
      const point = document.elementFromPoint(box.x + box.width / 2, box.bottom - 52);
      const chips = document.querySelector(".technical-chip-panel").getBoundingClientRect();
      return box.bottom <= innerHeight && chips.top >= box.bottom - 1 && point === el;
    }), "The company page must scroll to the last indicator above the chip distribution");
    for (const toggle of await indicators.all()) await toggle.tap();
    await page.setViewportSize({ width: 844, height: 390 });
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--safe-left", "47px");
      document.documentElement.style.setProperty("--safe-right", "47px");
      document.documentElement.style.setProperty("--safe-bottom", "21px");
    });
    await waitForChartPixels(page, phoneProfile.deviceScaleFactor);
    const nav = page.getByRole("button", { name: "打开导航", exact: true });
    await nav.tap();
    const panel = page.locator(".app-navigation-popover");
    assert.ok(await panel.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 47 && box.right <= innerWidth - 47 && box.bottom <= innerHeight - 21;
    }));
    const stock = { id: 1, symbol, category: "US", name: "Fixture", currency: "USD", last_done: "100" };
    await page.route(/\/api\/v1\/watchlist(?:\/(?:groups|overview))?$/, route => {
      const groups = new URL(route.request().url()).pathname.endsWith("/groups");
      return route.fulfill({ json: groups ? { groups: [] } : { items: [stock], total: 1 } });
    });
    await panel.locator('a[href="/watchlist"]').tap();
    await page.locator(".watchlist-analysis-shell canvas").waitFor();
    await waitForChartPixels(page, phoneProfile.deviceScaleFactor);
    const frame = await page.locator(".watchlist-analysis-shell canvas").evaluate(el => {
      const box = el.getBoundingClientRect();
      const port = el.closest(".technical-chart-viewport");
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: innerWidth, height: innerHeight,
        canvasHeight: box.height, portHeight: port.clientHeight, scrollTop: port.scrollTop };
    });
    assert.ok(frame.left >= 47 && frame.right <= frame.width - 47 && frame.bottom <= frame.height - 21, JSON.stringify(frame));
    assert.deepEqual(errors, []);
  } finally {
    await phone.close();
  }
}
