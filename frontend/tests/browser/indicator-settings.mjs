import assert from "node:assert/strict";

export async function checkIndicatorSettings(context, { origin, configWrites }) {
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(origin + "/security/AAPL.US/chart");
    const settings = page.getByRole("button", { name: "指标设置", exact: true });
    const dialog = page.getByRole("dialog", { name: "指标设置" });
    const indicator = dialog.getByRole("combobox", { name: "选择指标" });
    const fast = dialog.getByRole("spinbutton", { name: "MACD 短周期" });
    const slow = dialog.getByRole("spinbutton", { name: "MACD 长周期" });
    const signal = dialog.getByRole("spinbutton", { name: "MACD 信号线移动平均周期" });
    const save = dialog.getByRole("button", { name: "保存", exact: true });
    const bbiPeriod = dialog.getByRole("spinbutton", { name: "BBI 均线周期 1" });
    const reset = dialog.getByRole("button", { name: "恢复此指标默认设置" });
    const macdToggle = page.getByRole("button", { name: "MACD", exact: true });
    await macdToggle.click();
    const writesBefore = configWrites.length;
    await settings.click();
    assert.equal(await fast.inputValue(), "12");
    assert.equal(await slow.inputValue(), "26");
    assert.equal(await signal.inputValue(), "9");
    await fast.fill("26");
    assert.ok(await save.isDisabled());
    await dialog.getByText("短周期必须小于长周期。").waitFor();
    await fast.fill("8");
    await slow.fill("21");
    await signal.fill("5");
    await dialog.getByRole("switch", { name: "显示 DEA" }).click();
    await dialog.getByLabel("DIF 颜色", { exact: true }).fill("#2387ab");
    await dialog.getByLabel("HIST 负柱颜色", { exact: true }).fill("#aa1155");
    await indicator.selectOption("BBI");
    assert.equal(await bbiPeriod.inputValue(), "3");
    await bbiPeriod.fill("4");
    await page.route("**/api/v1/config", route => route.fulfill({
      status: 503, json: { detail: "Fixture save unavailable" },
    }), { times: 1 });
    await save.click();
    await dialog.getByRole("alert").filter({ hasText: "Fixture save unavailable" }).waitFor();
    assert.equal(await bbiPeriod.inputValue(), "4");
    await save.click();
    await dialog.waitFor({ state: "hidden" });
    const expected = {
      MACD: { params: { fast: 8, slow: 21, signal: 5 }, lines: {
        "macd-signal": { visible: false }, macd: { color: "#2387ab" }, "macd-hist": { negative_color: "#aa1155" },
      } },
      BBI: { params: { p1: 4 } },
    };
    assert.deepEqual(configWrites.slice(writesBefore), [{ chart_indicators: expected }]);

    const canvas = page.locator(".technical-native-chart canvas");
    const { width, height } = await canvas.boundingBox();
    await canvas.hover({ position: { x: width / 2, y: (height - 22) * 0.9 } });
    await page.getByText("DIF", { exact: true }).waitFor();
    assert.equal(await page.getByText("DEA", { exact: true }).count(), 0);
    await macdToggle.click();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin + "/market/config");
    await settings.click();
    await indicator.selectOption("MACD");
    assert.equal(await fast.inputValue(), "8");
    assert.equal(await dialog.getByRole("switch", { name: "显示 DEA" }).getAttribute("aria-checked"), "false");
    assert.equal(await dialog.getByLabel("DIF 颜色", { exact: true }).inputValue(), "#2387ab");
    await reset.click();
    assert.equal(await fast.inputValue(), "12");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await settings.click();
    await indicator.selectOption("MACD");
    assert.equal(await fast.inputValue(), "8");
    await reset.click();
    await save.click();
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(configWrites.at(-1), { chart_indicators: { BBI: expected.BBI } });

    await settings.click();
    await indicator.selectOption("BBI");
    assert.equal(await bbiPeriod.inputValue(), "4");
    await reset.click();
    await save.click();
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(configWrites.at(-1), { chart_indicators: {} });
    await page.goto(origin + "/security/AAPL.US/chart");
    await settings.click();
    await indicator.selectOption("MA");
    await dialog.getByRole("spinbutton", { name: "MA 均线周期 1" }).fill("7");
    const showMA7 = dialog.getByRole("switch", { name: "显示 MA7", exact: true });
    if (!await showMA7.isChecked()) await showMA7.click();
    await dialog.getByLabel("MA7 颜色", { exact: true }).fill("#336699");
    await save.click();
    await dialog.waitFor({ state: "hidden" });
    const quickMA = page.getByRole("button", { name: "MA7", exact: true });
    assert.equal(await quickMA.getAttribute("aria-pressed"), "true");
    await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/api/v1/config") && response.request().method() === "PATCH"),
      quickMA.click(),
    ]);
    assert.deepEqual(configWrites.at(-1).chart_indicators.MA.lines.ma5, { visible: false, color: "#336699" });
    await page.reload();
    assert.equal(await quickMA.getAttribute("aria-pressed"), "false");
    await settings.click();
    await indicator.selectOption("MA");
    assert.equal(await showMA7.isChecked(), false);
    assert.equal(await dialog.getByLabel("MA7 颜色", { exact: true }).inputValue(), "#336699");
    await reset.click();
    await save.click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await page.getByRole("button", { name: "MA5", exact: true }).getAttribute("aria-pressed"), "true");
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
