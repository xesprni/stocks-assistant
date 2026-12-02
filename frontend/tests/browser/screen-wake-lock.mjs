import assert from "node:assert/strict";

export async function checkScreenWakeLock(context, origin) {
  const page = await context.newPage();
  try {
    await page.addInitScript(() => {
      const fixture = window.wakeFixture = { locks: [], delay: false, deny: false };
      Object.defineProperty(navigator, "wakeLock", { value: sessionStorage.wakeUnsupported ? undefined : {
        async request(type) {
          if (type !== "screen" || fixture.deny) throw new Error("Wake lock denied");
          if (fixture.delay) await new Promise(resolve => { fixture.resume = resolve; });
          const lock = Object.assign(new EventTarget(), {
            released: false,
            async release() { this.released = true; this.dispatchEvent(new Event("release")); },
          });
          fixture.locks.push(lock);
          return lock;
        },
      } });
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin + "/security/AAPL.US/chart");
    const button = page.locator(".technical-tab-bar").getByRole("button", { name: "屏幕常亮" });
    const live = () => page.waitForFunction(() => window.wakeFixture.locks.filter(lock => !lock.released).length === 1);
    const released = () => page.waitForFunction(() => window.wakeFixture.locks.every(lock => lock.released));
    const visibility = state => page.evaluate(state => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);

    assert.equal(await button.getAttribute("aria-pressed"), "false");
    await button.click();
    await live();
    await page.getByRole("button", { name: "持仓", exact: true }).click();
    await page.getByRole("button", { name: "图表", exact: true }).click();
    assert.equal(await button.getAttribute("aria-pressed"), "true");
    assert.equal(await page.evaluate(() => window.wakeFixture.locks.length), 1);
    await visibility("hidden");
    await released();
    await visibility("visible");
    await live();
    assert.equal(await page.evaluate(() => window.wakeFixture.locks.length), 2);
    await page.evaluate(() => window.wakeFixture.locks.at(-1).release());
    await button.getByText("已暂停").waitFor();
    await visibility("hidden");
    await visibility("visible");
    await live();
    await page.reload();
    await live();
    await page.getByRole("button", { name: "打开账号菜单" }).click();
    const accountButton = page.getByRole("dialog", { name: "账号" }).getByRole("button", { name: "屏幕常亮" });
    assert.equal(await accountButton.getAttribute("aria-pressed"), "true");
    await accountButton.click();
    await released();
    await page.keyboard.press("Escape");
    assert.equal(await button.getAttribute("aria-pressed"), "false");

    // 关闭后才完成的请求也必须立即释放，下一次开启仍可正常使用。
    await page.evaluate(() => { window.wakeFixture.delay = true; });
    await button.click();
    await page.waitForFunction(() => !!window.wakeFixture.resume);
    await button.click();
    await page.evaluate(() => { window.wakeFixture.delay = false; window.wakeFixture.resume(); });
    await page.waitForFunction(() => window.wakeFixture.locks.length === 2);
    await released();
    await page.evaluate(() => { window.wakeFixture.deny = true; });
    await button.click();
    await page.getByRole("alert").filter({ hasText: "系统未允许屏幕常亮" }).waitFor();
    assert.equal(await button.getAttribute("aria-pressed"), "false");
    await page.evaluate(() => { window.wakeFixture.deny = false; });
    await button.click();
    await live();
    await button.click();
    await released();
    await page.evaluate(() => { sessionStorage.wakeUnsupported = "true"; });
    await page.reload();
    assert.ok(await button.isDisabled());
    assert.match(await button.getAttribute("title"), /HTTPS/);
  } finally {
    await page.close();
  }
}
