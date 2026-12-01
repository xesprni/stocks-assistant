import assert from "node:assert/strict";

export async function checkMarketTemperature(browser, { origin, routeFixture }) {
  const context = await browser.newContext({ timezoneId: "UTC", reducedMotion: "reduce" });
  let releaseUS;
  const slowUS = new Promise(resolve => { releaseUS = resolve; });
  try {
    await context.addInitScript(() => localStorage.setItem("stocks_assistant_access_token", "fixture"));
    await context.route("**/*", routeFixture);
    const page = await context.newPage();
    await page.clock.install();
    let cnResponse = { source: "index_estimate", temperature: 93 };
    const publishedAt = 1796044806;
    await page.route(/\/api\/v1\/market\/temperature\?/, async route => {
      const market = new URL(route.request().url()).searchParams.get("market");
      if (market === "US") await slowUS;
      if (market === "CN" && cnResponse === null) {
        return route.fulfill({ status: 503, json: { detail: "Unavailable" } });
      }
      return route.fulfill({ json: {
        market, source: "longbridge", temperature: 55, valuation: 38, sentiment: 73,
        description: "适中且保持稳定", updated_at: publishedAt,
        ...(market === "CN" ? cnResponse : {}),
      } });
    });
    await page.goto(`${origin}/dashboard`);
    const pulse = page.locator(".market-pulse");
    const hk = pulse.getByRole("button", { name: /港股/ });
    const cn = pulse.getByRole("button", { name: /A股/ });
    // 慢市场仍在等待时，港股已经可以读取；旧版 API 的 93 不能混入温度栏。
    await hk.getByText("55", { exact: true }).waitFor();
    await hk.click();
    await pulse.getByText("市场情绪 73", { exact: true }).waitFor();
    await pulse.getByText("市场估值 38", { exact: true }).waitFor();
    await pulse.getByText("适中且保持稳定", { exact: true }).waitFor();
    assert.match(await pulse.locator("time").innerText(), /21:20:06/);
    releaseUS();
    await cn.click();
    await pulse.getByText("长桥暂未提供该市场的温度", { exact: true }).waitFor();
    assert.equal(await cn.locator("strong").innerText(), "—");

    cnResponse = { temperature: 61, valuation: 67, sentiment: 56 };
    await page.clock.fastForward(60_000);
    await pulse.getByText("温度 61", { exact: true }).waitFor();
    await pulse.getByText("市场情绪 56", { exact: true }).waitFor();
    await pulse.getByText("市场估值 67", { exact: true }).waitFor();

    cnResponse = null;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await cn.getByText(/上次官方读数/).waitFor();
    assert.equal(await cn.locator("strong").innerText(), "61");
    assert.equal(await pulse.locator("time").getAttribute("datetime"), new Date(publishedAt * 1000).toISOString());
    assert.doesNotMatch(await hk.innerText(), /上次官方读数/);

    cnResponse = { temperature: 0, sentiment: 0, updated_at: publishedAt + 60 };
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await pulse.getByText("温度 0", { exact: true }).waitFor();
    assert.doesNotMatch(await cn.innerText(), /上次官方读数/);
    console.log("PASS official temperatures, independent market loading, polling and recovery");
  } finally {
    releaseUS();
    await context.close();
  }
}
