import assert from "node:assert/strict";

export function marketTurnoverFixture(market, limit = 20) {
  const source = { US: "Cboe", HK: "HKEX", CN: "同花顺" }[market];
  const multiplier = { US: 120, HK: 20, CN: 200 }[market];
  const currency = { US: "USD", HK: "HKD", CN: "CNY" }[market];
  assert.ok(source);
  const points = Array.from({ length: 20 }, (_, i) => ({
    trade_date: new Date(Date.UTC(2026, 5, 1 + i + Math.floor(i / 5) * 2)).toISOString().slice(0, 10),
    turnover: String((i % 3 + i % 7 + 3) * 1e9 * multiplier),
  }));
  if (market === "US") points.at(-1).turnover = "1141532347700.388563";
  return { market, source, source_url: "https://example.invalid/turnover", currency, stale: false, points: points.slice(-limit) };
}

export async function checkMarketTurnover(browser, { origin, routeFixture }) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: "America/Los_Angeles" });
  let releaseHK;
  const pendingHK = new Promise(resolve => { releaseHK = resolve; });
  let releaseHistory;
  const pendingHistory = new Promise(resolve => { releaseHistory = resolve; });
  try {
    await context.addInitScript(() => localStorage.setItem("stocks_assistant_access_token", "fixture"));
    await context.route("**/*", routeFixture);
    const page = await context.newPage();
    let failCN = false;
    let preliminaryUS = true;
    await page.route(/\/api\/v1\/market\/turnover\?/, async route => {
      const query = new URL(route.request().url()).searchParams;
      const market = query.get("market");
      const limit = query.get("limit");
      assert.deepEqual([...query.keys()], limit ? ["market", "limit"] : ["market"]);
      if (market === "HK") await (limit ? pendingHK : pendingHistory);
      if (market === "CN" && failCN) return route.fulfill({ status: 503, json: {} });
      const history = marketTurnoverFixture(market, limit ? Number(limit) : undefined);
      if (market === "US" && preliminaryUS) history.preliminary_as_of = "2026-06-26T19:44:00-04:00";
      return route.fulfill({ json: history });
    });
    await page.goto(`${origin}/dashboard`);
    const section = page.locator("section").filter({ has: page.getByRole("heading", { name: "市场成交额", exact: true }) });
    await section.getByRole("link", { name: "Cboe" }).waitFor();
    const dailyTable = section.getByRole("table", { name: "每日市场成交额" });
    assert.equal(await dailyTable.locator("tbody tr").count(), 20);
    assert.equal(await section.locator("tbody tr").last().locator("td").last().innerText(), "1,141,532,347,700.39");
    assert.match(await section.locator("strong").innerText(), /美元/);
    assert.match(await section.locator("time").innerText(), /6月26日/);
    assert.equal(await section.locator("time").getAttribute("datetime"), "2026-06-26");
    const preliminary = section.getByText("盘后初值 · 截至美东 19:44");
    await preliminary.waitFor();
    preliminaryUS = false;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await preliminary.waitFor({ state: "detached" });
    assert.equal(await dailyTable.locator("tbody tr").count(), 20);
    await section.getByRole("button", { name: "港股", exact: true }).click();
    await section.getByRole("button", { name: "A股", exact: true }).click();
    await section.getByRole("link", { name: "同花顺" }).waitFor();
    releaseHK();
    await section.locator("canvas").hover();
    assert.equal(await section.locator("tbody tr").last().locator("td").last().innerText(), "1,800,000,000,000");
    assert.match(await section.locator("strong").innerText(), /人民币/);
    failCN = true;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await section.getByText("刷新失败，显示上次数据").waitFor();
    assert.equal(await section.locator("time").getAttribute("datetime"), "2026-06-26");
    await section.getByRole("button", { name: "港股", exact: true }).click();
    await section.getByRole("link", { name: "HKEX" }).waitFor();
    await section.getByText("正在加载更早的交易日").waitFor();
    assert.equal(await section.locator("tbody tr").count(), 5);
    releaseHistory();
    await section.getByText("近 20 个交易日").waitFor();
    assert.match(await section.locator("strong").innerText(), /港元/);
    assert.equal(await section.locator("tbody tr").count(), 20);
    for (const [width, reducedMotion] of [[1440, "no-preference"], [1440, "reduce"], [390, "reduce"], [320, "no-preference"]]) {
      await page.emulateMedia({ reducedMotion });
      await page.setViewportSize({ width, height: 844 });
      await section.scrollIntoViewIfNeeded();
      const plot = await section.locator("canvas").boundingBox();
      assert.ok(plot && plot.width > 160 && plot.x >= 0 && plot.x + plot.width <= width + 1);
      if (process.env.MARKET_TURNOVER_SCREENSHOTS) await section.screenshot({ path: `/tmp/stocks-market-turnover-${width}.png` });

      const desktop = width === 1440;
      const bounds = await page.getByRole("main").evaluate((main, desktop) => {
        const root = document.scrollingElement;
        const column = main.querySelector(".dashboard-secondary-column");
        const scroller = desktop ? column : main;
        scroller.scrollTop = scroller.scrollHeight;
        const bottom = scroller.getBoundingClientRect().bottom - parseFloat(getComputedStyle(scroller).paddingBottom);
        return {
          rootOverflow: root.scrollHeight - root.clientHeight,
          mainOverflow: main.scrollHeight - main.clientHeight,
          scrollTop: scroller.scrollTop,
          bottomGap: bottom - column.lastElementChild.getBoundingClientRect().bottom,
        };
      }, desktop);
      assert.equal(bounds.rootOverflow, 0, "The chart must not extend the document");
      if (desktop) assert.equal(bounds.mainOverflow, 0, "Desktop dashboard scrolling belongs to its columns");
      assert.ok(bounds.scrollTop > 0, "Dashboard content must remain scrollable");
      assert.ok(Math.abs(bounds.bottomGap) <= 1, `Unexpected space after the last panel: ${bounds.bottomGap}px`);
    }
    console.log("PASS market turnover, currencies, switching, stale data, trading dates and mobile chart");
  } finally {
    releaseHK();
    releaseHistory();
    await context.close();
  }
}
