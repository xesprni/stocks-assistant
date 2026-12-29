import assert from "node:assert/strict";

const regularOpen = Date.parse("2026-11-30T09:30:00-05:00") / 1000;
const nightOpen = Date.parse("2026-11-30T20:00:00-05:00") / 1000;
const nightNow = nightOpen + 90 * 60;
const rows = [
  { symbol: "700.HK", name: "腾讯控股", category: "H", currency: "HKD", last_done: "600", change_rate: "1.5" },
  { symbol: "AAPL.US", name: "Apple", category: "US", currency: "USD", last_done: "207", change_rate: "-10%",
    pre_market_quote: { last_done: "222", change_rate: "-3.48%", timestamp: regularOpen - 60 },
    post_market_quote: { last_done: "210", change_rate: "1.45%", timestamp: nightOpen - 60 },
    overnight_quote: { last_done: "211.70", change_rate: "2.27%", timestamp: nightNow },
    active_session: { trade_session: "overnight", opens_at: nightOpen, closes_at: nightOpen + 470 * 60 } },
];
const section = (items = [], data = {}) => ({ items, data, available: true, total: items.length, error: null });
const source = "https://filings.example.invalid";

async function waitForCapitalFlowCurve(page, direction) {
  await page.waitForFunction(direction => {
    const canvas = document.querySelector(".dashboard-secondary-column .capital-flow-canvas canvas");
    if (!canvas || !canvas.clientHeight || !canvas.width || !canvas.height) return false;
    const color = getComputedStyle(canvas).getPropertyValue(`--color-${direction}-chart`).trim();
    const swatch = document.createElement("canvas").getContext("2d");
    swatch.fillStyle = color;
    swatch.fillRect(0, 0, 1, 1);
    const [red, green, blue] = swatch.getImageData(0, 0, 1, 1).data;
    // Both fixture curves cross the middle row, clear of the legend and axis labels.
    const pixels = canvas.getContext("2d").getImageData(0, Math.floor(canvas.height / 2), canvas.width, 1).data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] === red && pixels[i + 1] === green && pixels[i + 2] === blue && pixels[i + 3] === 255) return true;
    }
    return false;
  }, direction, { timeout: 10_000 });
}

function insights(symbol) {
  return {
    symbol, source: "longbridge", fetched_at: "2026-11-30T09:00:00Z",
    company: section([], { website: "www.example.invalid" }),
    institution_rating: section([], { summary: { ccy_symbol: "HK$", target: "680", recommend: "InstitutionRecommend.Buy" }, latest: {
      target: { lowest_price: "570.50", highest_price: "710.25" }, evaluate: { total: 18, sell: 0 },
    } }),
    dividends: section([{ id: "d1", desc: "每股派息 5.3 HKD", ex_date: "20261119", record_date: "20261120", payment_date: "20261202" }]),
    corporate_actions: section([{ id: "a1", action: "FinancialReport", act_desc: "业绩说明会", date: "20261130", date_zone: "香港时间", is_delay: true, delay_content: "顺延一日" }]),
    filings: section(symbol === "700.HK" ? [
      { id: "f1", title: "腾讯控股，腾讯控股－R", file_name: "季度报告", published_at: "2026-11-30T09:15:00+08:00", description: "截至九月的业绩", file_urls: [source + "/report.pdf"] },
      { id: "f2", title: "股东通函", file_urls: [source + "/a.pdf", source + "/b.pdf", source + "/a.pdf"] },
      { id: "f3", title: "只有标题", file_urls: ["javascript:void(0)", "/relative"] },
      { id: "f4", title: "摘要公告", description: "收到交易所批复" },
      { id: "f5", title: "较早公告" },
    ] : [{ id: "f1", title: "另一公司的公告" }]),
  };
}

export async function checkWatchlistDetail(browser, { origin, routeFixture }) {
  for (const restricted of [false, true]) {
    const context = await browser.newContext({
      viewport: { width: restricted ? 390 : 1440, height: 900 }, reducedMotion: "reduce", timezoneId: "UTC",
    });
    try {
      await context.addInitScript(() => localStorage.setItem("stocks_assistant_access_token", "fixture"));
      await context.route("**/*", routeFixture);
      await context.route(source + "/**", route => route.fulfill({ contentType: "text/html", body: "Fixture original" }));
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date(nightNow * 1000));
      page.setDefaultTimeout(10_000);
      const errors = [], detailRequests = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", request => {
        const { pathname } = new URL(request.url());
        if (/market\/(?:capital-flow|intraday|candlesticks)|dashboard\/symbol-(?:metrics|insights)/.test(pathname)) detailRequests.push(pathname);
      });
      await page.route(/\/api\/v1\/dashboard(?:\?|$)/, route => route.fulfill({ json: {
        watchlist: { available: true, items: rows, views: { movers: rows, gainers: rows, losers: rows, active: rows }, total: rows.length, counts_by_category: { US: 1, A: 0, H: 1 } },
        portfolio: { available: true, markets: [] }, market: { available: true, indices: [] },
      } }));
      await page.route("**/api/v1/dashboard/symbol-insights?*", route => route.fulfill({ json: insights(new URL(route.request().url()).searchParams.get("symbol")) }));
      await page.route("**/api/v1/market/intraday?*", route => {
        const url = new URL(route.request().url());
        const symbol = url.searchParams.get("symbol");
        if (symbol !== "AAPL.US") return route.fulfill({ json: { symbol, bars: [] } });
        const tradeSessions = url.searchParams.get("trade_sessions");
        const windowMode = url.searchParams.get("window");
        const open = regularOpen;
        const sessions = tradeSessions === "intraday"
          ? [["intraday", 0, 390, 222, 207]]
          : [["intraday", 0, 390, 222, 207], ["post", 390, 630, 207, 210], ["overnight", 630, 721, 210, 211.70]];
        assert.ok(windowMode === null || windowMode === "regular_open" || windowMode === "trading_day");
        const bars = sessions.flatMap(([trade_session, begin, end, first, last]) =>
          Array.from({ length: end - begin }, (_, i) => {
            const progress = i / (end - begin - 1);
            const price = Number((first + (last - first) * progress + Math.sin(progress * Math.PI * 4) * 2).toFixed(2));
            return { timestamp: open + (begin + i) * 60, price: String(price), avg_price: String((first + price) / 2),
              volume: "100", turnover: String(100 * price), trade_session };
          }));
        return route.fulfill({ json: { symbol, bars, prev_close: "230", trading_date: "2026-11-30",
          session: { time_zone: "America/New_York", periods: sessions.map(([trade_session, begin, end]) =>
            ({ opens_at: open + begin * 60, closes_at: open + end * 60, trade_session })) },
        } });
      });
      if (restricted) {
        await page.route("**/api/v1/auth/me", route => route.fulfill({ json: {
          id: "viewer", username: "viewer", roles: ["user"], permissions: ["config:read", "watchlist:read", "knowledge:read", "portfolio:read"], is_active: true,
        } }));
      }
      await page.goto(origin + "/dashboard");
      const select = symbol => page.locator(".dashboard-quote-row button[aria-pressed]").filter({ hasText: symbol });
      const flow = page.locator(".dashboard-secondary-column .technical-capital-flow-panel");
      await select("700.HK").waitFor();
      assert.equal(await flow.count(), 0);
      assert.ok(!detailRequests.includes("/api/v1/market/capital-flow"));
      assert.ok(!detailRequests.includes("/api/v1/dashboard/symbol-metrics"));
      await select("700.HK").click();
      const nav = page.getByRole("navigation", { name: "个股详情" });
      await nav.waitFor();
      if (restricted) {
        assert.equal(await nav.getByRole("link").count(), 1);
        await nav.getByRole("link", { name: "我的持仓" }).click();
        await page.getByRole("heading", { name: "700.HK · 持仓" }).waitFor();
        assert.equal(await page.getByRole("button", { name: "图表", exact: true }).count(), 0);
        await page.getByRole("link", { name: "返回自选行情" }).click();
        await nav.waitFor();
        await page.getByText("当前账号无权限查看公司基本面").waitFor();
        assert.deepEqual(detailRequests, []);
      } else {
        const stats = page.locator(".dashboard-secondary-column .stock-metrics-inline");
        await stats.getByText("17.80", { exact: true }).waitFor();
        await stats.getByRole("button", { name: "全部指标" }).click();
        await stats.getByText("市盈率 (TTM)", { exact: true }).waitFor();
        await stats.getByText("流通市值（估）", { exact: true }).waitFor();
        await stats.getByRole("button", { name: "收起", exact: true }).click();
        await page.screenshot({ path: "/tmp/stocks-metrics-dashboard.png" });
        const chartSurfaces = await page.locator(".dashboard-symbol-chart").evaluate(chart =>
          [chart, chart.querySelector(".tabular-nums")].map(element => {
            const style = getComputedStyle(element);
            return [style.borderInlineStartWidth, style.borderRadius, style.boxShadow];
          }),
        );
        assert.deepEqual(chartSurfaces, [["0px", "0px", "none"], ["0px", "0px", "none"]], "The homepage inline chart and quote share the page surface");
        await flow.getByText("+40", { exact: true }).first().waitFor();
        const filings = page.getByRole("region", { name: "公告披露" });
        const annual = filings.getByRole("link", { name: /季度报告/ });
        await annual.waitFor();
        assert.match(await annual.innerText(), /1:15/);
        const opened = page.waitForEvent("popup");
        await annual.click();
        const original = await opened;
        await original.getByText("Fixture original").waitFor();
        assert.equal(original.url(), source + "/report.pdf");
        await original.close();
        await filings.getByText("公告摘要", { exact: true }).click();
        await filings.getByText("截至九月的业绩").waitFor();
        await filings.locator("summary").filter({ hasText: "股东通函" }).press("Enter");
        const attachments = filings.getByRole("link", { name: /股东通函 · 附件/ });
        assert.deepEqual(await attachments.evaluateAll(links => links.map(link => link.href)), [source + "/a.pdf", source + "/b.pdf"]);
        assert.equal(await filings.getByText("只有标题").locator("xpath=ancestor::li").locator("a, summary").count(), 0);
        await filings.getByText("摘要公告", { exact: true }).click();
        await filings.getByText("收到交易所批复").waitFor();
        assert.equal(await filings.getByText("较早公告").count(), 0);
        await filings.getByRole("button", { name: "查看其余 1 条" }).click();
        await filings.getByText("较早公告").waitFor();
        await filings.getByRole("button", { name: "收起列表" }).click();
        assert.equal(await filings.getByText("较早公告").count(), 0);
        await page.getByText("评级明细", { exact: true }).click();
        await page.getByRole("region", { name: "机构评级" }).getByText("买入", { exact: true }).waitFor();
        await page.getByText("HK$570.50").waitFor();
        await page.getByText("HK$710.25").waitFor();
        await page.getByText("每股派息 5.3 HKD", { exact: true }).click();
        await page.getByText("2026-11-20", { exact: true }).waitFor();
        await page.getByText("2026-12-02", { exact: true }).waitFor();
        await page.getByText("业绩说明会", { exact: true }).click();
        await page.getByText("顺延一日").waitFor();
        const reportLink = page.getByRole("region", { name: "公司行动" }).getByRole("link", { name: "财务报表" });
        assert.equal(await reportLink.getAttribute("href"), "/security/700.HK/financials");
        assert.equal(await page.getByRole("link", { name: "www.example.invalid" }).getAttribute("href"), "https://www.example.invalid/");
        for (const [name, tab, endpoint, key, value] of [
          ["技术图表", "chart", "market/candlesticks", "symbol", "700.HK"],
          ["财务报表", "financials", "fundamentals/financial-reports", "symbol", "700.HK"],
          ["相关新闻", "news", "news", "symbol", "700.HK"],
          ["我的持仓", "position", "portfolio", "market", "H"],
        ]) {
          const link = nav.getByRole("link", { name });
          assert.equal(await link.getAttribute("href"), "/security/700.HK/" + tab);
          await Promise.all([
            page.waitForRequest(request => {
              const url = new URL(request.url());
              return url.pathname === "/api/v1/" + endpoint && url.searchParams.get(key) === value;
            }),
            link.click(),
          ]);
          await page.getByRole("heading", { name: "700.HK", exact: true, level: 1 }).waitFor();
          assert.equal(new URL(page.url()).pathname, "/security/700.HK/" + tab);
          if (tab === "position") {
            await page.reload();
            await page.getByRole("link", { name: "返回自选行情" }).click();
          } else {
            await page.goBack();
          }
          await nav.waitFor();
          assert.equal(await select("700.HK").getAttribute("aria-pressed"), "true");
        }
        await select("AAPL.US").click();
        await stats.getByText("31.26", { exact: true }).waitFor();
        assert.equal(await stats.getByText("17.80", { exact: true }).count(), 0);
        await page.locator(".dashboard-secondary-column").getByText("207 (-10%)", { exact: true }).waitFor();
        const detail = page.locator(".dashboard-secondary-column");
        await detail.locator("dl").filter({ hasText: "夜盘" }).getByText("+2.27%", { exact: true }).waitFor();
        const priceColumn = select("AAPL.US").locator("div.text-right");
        assert.deepEqual(await priceColumn.locator("dl dt").allTextContents(), ["夜盘"]);
        assert.deepEqual(await detail.getByRole("group", { name: "交易时段" }).locator("span").allTextContents(), ["盘中", "盘后", "夜盘"]);
        assert.equal(await detail.getByRole("combobox", { name: "交易时段" }).count(), 0);
        await detail.getByRole("button", { name: "1天", exact: true }).scrollIntoViewIfNeeded();
        await detail.screenshot({ path: "/tmp/stocks-detail-extended-sessions.png" });
        await flow.getByText("-20", { exact: true }).first().waitFor();
        await waitForCapitalFlowCurve(page, "down");
        await filings.getByText("另一公司的公告").waitFor();
        assert.equal(await filings.getByRole("link", { name: /季度报告/ }).count(), 0);
        assert.equal(await nav.getByRole("link", { name: "相关新闻" }).getAttribute("href"), "/security/AAPL.US/news");
        await nav.getByRole("link", { name: "技术图表" }).click();
        await page.getByRole("button", { name: "分时", exact: true }).click();
        const sessionPicker = page.getByRole("combobox", { name: "交易时段" });
        await sessionPicker.waitFor();
        assert.equal(await sessionPicker.inputValue(), "intraday");
        await sessionPicker.selectOption("all");
        const chartSessions = page.getByRole("group", { name: "交易时段" });
        await chartSessions.getByText("夜盘", { exact: true }).waitFor();
        assert.deepEqual(await chartSessions.locator("span").allTextContents(), ["盘中", "盘后", "夜盘"]);
        await page.goBack();
        await nav.waitFor();
      }
      await page.locator(".dashboard-secondary-column").getByRole("button", { name: "返回", exact: true }).click();
      assert.equal(await flow.count(), 0);
      assert.equal(await nav.count(), 0);
      assert.ok(await select(restricted ? "700.HK" : "AAPL.US").evaluate(row => row === document.activeElement));
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
  for (const width of [1440, 390]) await checkWatchlistHistory(browser, { origin, routeFixture, width });
  console.log("PASS watchlist stock details, disclosures, scoped routes, desktop/mobile history restoration and mobile permissions");
}

async function checkWatchlistHistory(browser, { origin, routeFixture, width }) {
  const context = await browser.newContext({ viewport: { width, height: 760 }, reducedMotion: "reduce" });
  const stocks = [
    { symbol: "600000.SH", name: "浦发银行", category: "A", currency: "CNY", last_done: "10" },
    ...Array.from({ length: 10 }, (_, index) => ({ ...rows[0], symbol: `FIX${index}.HK` })),
    ...rows,
  ];
  try {
    await context.addInitScript(() => localStorage.setItem("stocks_assistant_access_token", "fixture"));
    await context.route("**/*", routeFixture);
    const page = await context.newPage();
    let items = stocks;
    await page.route(/\/api\/v1\/dashboard(?:\?|$)/, route => route.fulfill({ json: {
      watchlist: { available: true, items, views: { movers: [...items].reverse() }, total: items.length, counts_by_category: { A: 1, H: 11, US: 1 } },
      portfolio: { available: true, markets: [] }, market: { available: true, indices: [] },
    } }));
    await page.route("**/api/v1/market/intraday?*", route => route.fulfill({ json: { bars: [], symbol: "700.HK" } }));
    let insightGate;
    await page.route("**/api/v1/dashboard/symbol-insights?*", async route => {
      await insightGate;
      await route.fulfill({ json: insights("700.HK") });
    });
    await page.goto(origin + "/dashboard");
    const movers = page.locator(".dashboard-watchlist-section");
    const hk = movers.getByRole("button", { name: /港股/ });
    const all = movers.getByRole("button", { name: /^ALL\s*13$/ });
    assert.equal(await all.getAttribute("aria-pressed"), "true");
    const symbols = movers.locator(".dashboard-quote-row button[aria-pressed] p:first-child").filter({ hasText: /\.(HK|US|SH)$/ });
    const order = stocks.map(row => row.symbol);
    if (width < 800) {
      assert.deepEqual(await symbols.allTextContents(), order.slice(0, 5), "Mobile stacked homepage shows top 5 watchlist items by default");
      const viewFullButton = movers.getByRole("button", { name: /查看完整清单/ });
      await viewFullButton.waitFor();
      items = stocks.map((row, index) => index ? row : { ...row, last_done: "780", change_rate: "30%" });
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await movers.getByText("780", { exact: true }).waitFor();
      assert.deepEqual(await symbols.allTextContents(), order.slice(0, 5), "Quote refresh preserves watchlist order");
      await viewFullButton.click();
      await page.waitForURL(origin + "/dashboard/watchlist");
      await page.getByRole("button", { name: "返回今日", exact: true }).waitFor();
      assert.deepEqual(await symbols.allTextContents(), order, "Secondary full watchlist page shows all items");
    } else {
      assert.deepEqual(await symbols.allTextContents(), order);
      items = stocks.map((row, index) => index ? row : { ...row, last_done: "780", change_rate: "30%" });
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await movers.getByText("780", { exact: true }).waitFor();
      assert.deepEqual(await symbols.allTextContents(), order, "Quote refresh preserves watchlist order");
    }
    if (width === 1440) {
      const grid = page.locator(".dashboard-wide-grid");
      const columnShare = () => grid.evaluate(el => el.firstElementChild.clientWidth / el.clientWidth);
      const desktopShare = await columnShare();
      await page.setViewportSize({ width: 2560, height: 760 });
      assert.ok(await columnShare() <= 0.25 && await columnShare() < desktopShare);
      await page.setViewportSize({ width, height: 760 });
    }
    await hk.click();
    assert.equal(await all.getAttribute("aria-pressed"), "false");
    assert.deepEqual(await symbols.allTextContents(), order.filter(symbol => symbol.endsWith(".HK")));
    await all.click();
    assert.equal(await all.getAttribute("aria-pressed"), "true");
    assert.equal(await hk.getAttribute("aria-pressed"), "false");
    assert.deepEqual(await symbols.allTextContents(), order);
    await hk.click();
    const selectedRow = movers.locator("button[aria-pressed]").filter({ hasText: "700.HK" });
    await selectedRow.scrollIntoViewIfNeeded();
    const listScroller = page.locator(width < 800 ? "main" : ".dashboard-primary-column");
    const listTop = await listScroller.evaluate(el => el.scrollTop);
    assert.ok(listTop > 0, "The last HK row is reachable by scrolling down");
    await selectedRow.click();
    await waitForCapitalFlowCurve(page, "up");
    const details = page.locator(".dashboard-secondary-column");
    const range = details.getByRole("button", { name: "1个月", exact: true });
    await range.click();
    const filings = details.getByRole("region", { name: "公告披露" });
    await filings.getByRole("button", { name: "查看其余 1 条" }).click();
    await details.getByText("业绩说明会", { exact: true }).click();
    const report = details.getByRole("region", { name: "公司行动" }).getByRole("link", { name: "财务报表" });
    await report.scrollIntoViewIfNeeded();
    const sourcePosition = await page.evaluate(() => ({
      main: document.querySelector("main").scrollTop,
      primary: document.querySelector(".dashboard-primary-column").scrollTop,
      secondary: document.querySelector(".dashboard-secondary-column").scrollTop,
    }));
    assert.ok((width < 800 ? sourcePosition.main : sourcePosition.secondary) > 400, "Start deep in the real scroll container");
    await report.click();
    const financialsPath = "/security/700.HK/financials";
    await page.waitForURL(origin + financialsPath);
    const search = page.getByPlaceholder(/科目/);
    await search.fill("现金");

    // Reloading the destination drops React state. Hold the detail response on Back
    // so restoring against a short loading placeholder cannot pass the assertion.
    await page.reload();
    await search.waitFor();
    assert.equal(await search.inputValue(), "现金");
    let releaseInsights;
    insightGate = new Promise(resolve => { releaseInsights = resolve; });
    await page.goBack();
    await range.waitFor();
    await page.goForward();
    await search.waitFor();
    await page.goBack();
    await range.waitFor();
    releaseInsights();
    await report.waitFor();
    async function checkRestoredDetail() {
      await page.waitForFunction(({ main, primary, secondary }) => {
        const near = (selector, top) => Math.abs(document.querySelector(selector).scrollTop - top) <= 2;
        return near("main", main) && near(".dashboard-primary-column", primary) && near(".dashboard-secondary-column", secondary);
      }, sourcePosition, { timeout: 6000 });
      assert.ok(await report.evaluate(el => el === document.activeElement), "Focus returns to the report link inside the original event");
      assert.equal(await range.getAttribute("aria-pressed"), "true");
      assert.ok(await filings.getByText("较早公告").isVisible());
      assert.equal(await selectedRow.getAttribute("aria-pressed"), "true");
    }
    await checkRestoredDetail();
    await page.goForward();
    assert.equal(await search.inputValue(), "现金");
    await page.getByRole("button", { name: "新闻", exact: true }).click();
    await page.waitForURL(origin + "/security/700.HK/news");
    const entries = await page.evaluate(() => history.length);
    await page.getByRole("link", { name: "返回自选行情" }).click();
    await report.waitFor();
    await checkRestoredDetail();
    assert.equal(await page.evaluate(() => history.length), entries);
    await details.getByRole("button", { name: "返回", exact: true }).click();
    await hk.waitFor();
    assert.equal(await hk.getAttribute("aria-pressed"), "true");
    assert.ok(await selectedRow.evaluate(el => el === document.activeElement));
    assert.ok(Math.abs(await listScroller.evaluate(el => el.scrollTop) - listTop) <= 2);
    await page.goForward();
    await page.waitForURL(origin + financialsPath);
    assert.equal(await search.inputValue(), "现金", "Returning to movers kept the original Forward branch");
    await page.goBack();
    await movers.getByRole("button", { name: "打开图表 700.HK", exact: true }).click();
    await page.waitForURL(origin + "/security/700.HK/chart");
    const openNav = page.getByRole("button", { name: "打开导航", exact: true });
    await openNav.click();
    await page.locator('.app-navigation-popover a[href="/dashboard"]').click();
    await hk.waitFor();
    assert.equal(await hk.getAttribute("aria-pressed"), "false", "A new dashboard visit starts unfiltered");
    await page.goBack();
    await page.getByRole("link", { name: "返回自选行情" }).click();
    await hk.waitFor();
    assert.equal(await hk.getAttribute("aria-pressed"), "true");
    assert.equal(await selectedRow.getAttribute("aria-pressed"), "false", "A direct chart shortcut returns to the list");
    if (width < 800) {
      await page.getByRole("button", { name: "返回今日", exact: true }).click();
      await page.waitForURL(origin + "/dashboard");
      assert.equal(await symbols.count(), 5, "Returning from full watchlist keeps homepage truncated to 5 items");
    }
    if (width === 1440) {
      await page.route("**/api/v1/auth/me", route => route.fulfill({ json: {
        id: "another-viewer", username: "viewer", roles: ["user"], permissions: ["config:read", "watchlist:read"], is_active: true,
      } }));
      await page.reload();
      await hk.waitFor();
      assert.equal(await hk.getAttribute("aria-pressed"), "false");
    }
  } finally {
    await context.close();
  }
}
