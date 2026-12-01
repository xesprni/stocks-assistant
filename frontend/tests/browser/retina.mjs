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
    const row = ctx.getImageData(0, Math.floor(canvas.height / 3), canvas.width, 1);
    return new Set(new Uint32Array(row.data.buffer)).size > 2;
  }, density, { timeout: 10000 }).catch(async (cause) => {
    const info = await page.locator(".technical-native-chart canvas").first().evaluate(canvas => {
      const box = canvas.getBoundingClientRect();
      const transform = canvas.getContext("2d").getTransform();
      return { density: devicePixelRatio, css: [box.width, box.height], bitmap: [canvas.width, canvas.height], scale: [transform.a, transform.d] };
    });
    throw new Error(`Chart did not paint at ${density}×: ${JSON.stringify(info)}`, { cause });
  });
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
    assert.ok(await page.locator(".watchlist-analysis-shell canvas").evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 47 && box.right <= innerWidth - 47 && box.bottom <= innerHeight - 21;
    }));
    assert.deepEqual(errors, []);
  } finally {
    await phone.close();
  }
}
