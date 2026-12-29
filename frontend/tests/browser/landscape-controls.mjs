import assert from "node:assert/strict";
import { swipe } from "./mobile-scroll.mjs";

// 直接点屏幕坐标，避免 locator 自动滚动把被裁切的选项误判为可用。
async function tapInPlace(page, locator) {
  await locator.waitFor();
  const point = await locator.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  });
  assert.ok(point, `Control is clipped or covered: ${await locator.textContent()}`);
  await page.touchscreen.tap(point.x, point.y);
}

async function checkBounds(panel) {
  await panel.waitFor();
  // 旋转先更新视口，随后浏览器在下一帧通知 ResizeObserver 重新定位。
  await panel.page().waitForFunction(el => {
    const rect = el.getBoundingClientRect();
    const viewport = window.visualViewport;
    return rect.width > 0 && rect.height > 0 && rect.left >= viewport.offsetLeft - 1 &&
      rect.top >= viewport.offsetTop - 1 && rect.right <= viewport.offsetLeft + viewport.width + 1 &&
      rect.bottom <= viewport.offsetTop + viewport.height + 1;
  }, await panel.elementHandle(), { timeout: 3000 });
}

export async function checkLandscapeControls(browser, { origin, routeFixture, phoneProfile }) {
  const landscape = { width: 844, height: 390 };
  const phone = await browser.newContext({ ...phoneProfile, screen: landscape, viewport: landscape, reducedMotion: "reduce" });
  const groups = Array.from({ length: 15 }, (_, i) => ({ id: i + 1, name: "Group " + (i + 1), item_ids: [] }));
  let items = ["AAPL.US", "MSFT.US"].map((symbol, i) => ({ id: i + 1, symbol, name: symbol, category: "US", currency: "USD", last_done: "100" }));
  await phone.addCookies([{ name: "stocks_refresh", value: "fixture", url: origin }]);
  await phone.route("**/*", routeFixture);
  await phone.route(/\/api\/v1\/watchlist(?:\/(?:overview|groups))?(?:\?.*)?$/, route => {
    const isGroup = new URL(route.request().url()).pathname.endsWith("/groups");
    return route.fulfill({ json: isGroup ? { groups } : { items, total: items.length } });
  });
  await phone.route("**/api/v1/fundamentals/financial-reports?*", route =>
    route.fulfill({ json: { symbol: new URL(route.request().url()).searchParams.get("symbol"), kind: "All", statements: [] } }));
  const page = await phone.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(origin + "/watchlist");
    await page.locator(".watchlist-analysis-shell canvas").waitFor();
    const back = page.getByRole("button", { name: "公司列表", exact: true });
    await back.waitFor();
    await page.screenshot({ path: "/tmp/stocks-watchlist-landscape-navigation.png", scale: "css" });
    await tapInPlace(page, back);
    const nav = page.getByRole("button", { name: "打开导航", exact: true });
    await tapInPlace(page, nav);
    await checkBounds(page.locator(".app-navigation-popover"));
    await tapInPlace(page, page.getByRole("button", { name: "关闭导航", exact: true }));
    await tapInPlace(page, page.getByRole("button", { name: "管理分组", exact: true }));
    const dialog = page.getByRole("dialog", { name: "管理分组" });
    const trigger = dialog.getByRole("button", { name: "自选分组" });
    await tapInPlace(page, trigger);
    const list = dialog.getByRole("listbox");
    await checkBounds(list);
    const outerScroll = await dialog.locator(".sheet-scroll-edge").evaluate(el => el.scrollTop);
    if (browser.browserType().name() === "chromium") {
      const cdp = await phone.newCDPSession(page);
      try {
        const {x, y, width, height} = await list.boundingBox();
        await swipe(cdp, x + width / 2, y + height - 12, 0, 24 - height);
        await page.waitForFunction(() => document.querySelector('[role="listbox"]').scrollTop > 0);
      } finally { await cdp.detach(); }
    }
    await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await tapInPlace(page, list.getByRole("option", { name: /Group 15/ }));
    assert.match(await trigger.innerText(), /Group 15/);
    assert.equal(await dialog.locator(".sheet-scroll-edge").evaluate(el => el.scrollTop), outerScroll);
    await tapInPlace(page, trigger);
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "option");
    await page.keyboard.press("Escape");
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
    await tapInPlace(page, dialog.getByRole("button", { name: "关闭抽屉" }));
    await dialog.waitFor({ state: "hidden" });
    const row = page.locator(".watchlist-sortable-row").filter({ hasText: "MSFT.US" });
    await row.getByRole("button", { name: "查看财报" }).tap();
    await page.waitForURL(origin + "/security/MSFT.US/financials");
    await page.getByRole("button", { name: "报告期间" }).tap();
    await checkBounds(page.getByRole("listbox", { name: "报告期间" }));
    await page.goBack();
    await row.waitFor();
    await row.scrollIntoViewIfNeeded();
    await row.tap();
    await back.waitFor();
    assert.equal(await page.locator(".watchlist-list-shell").isVisible(), false);
    await page.setViewportSize({ width: 390, height: 844 });
    await row.waitFor();
    assert.equal(await row.getAttribute("data-selected"), "true");

    for (const viewport of [{ width: 667, height: 375 }, { width: 568, height: 320 }]) {
      await page.setViewportSize(viewport);
      await page.goto(origin + "/fundamentals");
      const stockPicker = page.getByRole("button", { name: "选择自选股" });
      await checkBounds(stockPicker);
      await tapInPlace(page, stockPicker);
      await tapInPlace(page, page.getByRole("option", { name: /MSFT/ }));
      await stockPicker.getByText(/MSFT/).waitFor();
      const period = page.getByRole("button", { name: "报告期间" });
      await period.scrollIntoViewIfNeeded();
      await tapInPlace(page, period);
      const periods = page.getByRole("listbox", { name: "报告期间" });
      await checkBounds(periods);
      await page.setViewportSize({ width: viewport.height, height: viewport.width });
      await checkBounds(periods);
      await page.setViewportSize(viewport);
      await checkBounds(periods);
      await periods.evaluate(el => { el.scrollTop = el.scrollHeight; });
      const last = periods.getByRole("option").last();
      const label = await last.innerText();
      await tapInPlace(page, last);
      assert.equal(await period.innerText(), label);
    }
    await page.goto(origin + "/dashboard");
    assert.equal(await page.locator(".mobile-bottom-nav-chat").getAttribute("data-glisse-refraction"), "off");
    assert.equal(await page.locator(".mobile-bottom-nav-tabs").getAttribute("data-glisse-refraction"), "off");
    assert.equal(await page.locator("main").evaluate(el => el.hasAttribute("data-glisse-backdrop")), false,
      "The touch workspace keeps glass sampling local to controls");
    // 首页打开的图表页在横屏下应与公司页一致进入全屏图表模式并隐藏顶栏与底栏。
    await page.goto(origin + "/security/AAPL.US/chart");
    await page.locator(".company-workspace-shell .watchlist-analysis-shell canvas").waitFor();
    assert.equal(await page.locator(".company-workspace-shell").getAttribute("data-landscape-view"), "chart");
    assert.equal(await page.locator(".mobile-bottom-nav-shell").evaluate(el => getComputedStyle(el).visibility), "hidden");
    await page.goto(origin + "/dashboard");
    await tapInPlace(page, nav);
    const navigation = page.locator(".app-navigation-popover");
    await navigation.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await tapInPlace(page, navigation.getByRole("link", { name: "配置", exact: true }));
    await page.waitForURL(origin + "/settings");

    await page.goto(origin + "/market/config");
    const search = page.getByPlaceholder("输入名称、代码或关键词搜索指数，如 恒生、SPX、上证...");
    await search.evaluate(el => el.scrollIntoView({ block: "end" }));
    await tapInPlace(page, search);
    const suggestions = page.locator('[popover="manual"]').filter({ has: page.getByRole("button", { name: /HSTECH.HK/ }) });
    await checkBounds(suggestions);
    const anchorBox = await search.boundingBox(), menuBox = await suggestions.boundingBox();
    assert.ok(menuBox.y + menuBox.height <= anchorBox.y, "Search near the bottom must open upwards");
    await search.evaluate(el => {
      const main = el.closest("main");
      main.scrollTop += el.getBoundingClientRect().bottom - 185;
      Object.defineProperty(visualViewport, "height", { configurable: true, value: 200 });
      visualViewport.dispatchEvent(new Event("resize"));
    });
    await checkBounds(suggestions);
    await search.fill("HSTECH");
    assert.equal(await suggestions.getByRole("button").count(), 1);
    await search.press("Escape");
    await suggestions.waitFor({ state: "hidden" });
    await page.evaluate(() => { delete visualViewport.height; visualViewport.dispatchEvent(new Event("resize")); });

    items = [];
    await page.goto(origin + "/watchlist");
    await tapInPlace(page, page.getByRole("button", { name: "添加公司", exact: true }));
    await checkBounds(page.getByRole("dialog", { name: "添加公司" }));
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(await page.evaluate(() => ({
      path: location.pathname, layout: [innerWidth, innerHeight], screen: [screen.width, screen.height],
      visual: [visualViewport.width, visualViewport.height, visualViewport.scale],
      landscape: matchMedia("(orientation: landscape)").matches,
    })));
    await page.screenshot({ path: `/tmp/stocks-landscape-controls-${browser.browserType().name()}-failure.png` });
    throw error;
  } finally { await phone.close(); }
}
