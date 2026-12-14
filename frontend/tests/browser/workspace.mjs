// Smoke-test the built workspace, theme preferences and removed-feature boundaries.
// Every request uses fixtures. No real account, backend or external service is contacted.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { checkRichChat } from "./chat-rich-content.mjs";
import { checkImageModels } from "./image-models.mjs";
import { checkIndicatorSettings } from "./indicator-settings.mjs";
import { checkLandscapeControls } from "./landscape-controls.mjs";
import { checkMarketTemperature } from "./market-temperature.mjs";
import { checkMarketTurnover, marketTurnoverFixture } from "./market-turnover.mjs";
import { checkMobileChat } from "./mobile-chat.mjs";
import { checkMobileScroll } from "./mobile-scroll.mjs";
import { checkWebKit } from "./retina.mjs";
import { checkScreenWakeLock } from "./screen-wake-lock.mjs";
import { checkWatchlistDetail } from "./watchlist-detail.mjs";
import { stockMetricsFixture } from "./stock-metrics.mjs";
const { chromium, webkit, devices } = await import(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const useWebKit = process.argv.includes("--webkit");
const dist = new URL("../../dist/", import.meta.url);
const origin = "http://127.0.0.1:4178";
const failures = [], errors = [], calls = [];
const user = { id: "fixture", username: "fixture", display_name: "Fixture", roles: ["admin"], permissions: ["*"], is_active: true };
const config = {
  chart_indicators: {}, app_glass_intensity: 55,
  app_language: "zh", app_theme_color: "blue", workspace_dir: "/fixture", llm_provider: "openai_compatible", llm_auth_mode: "api_key", llm_model: "fixture",
  llm_api_base: "https://example.invalid/v1", llm_temperature: 0, llm_max_output_tokens: 4096,
  llm_reasoning_effort: "medium", llm_tool_choice: "auto", agent_max_steps: 20, agent_max_context_tokens: 50000, agent_max_context_turns: 20,
  agent_tool_allowlist: [], embedding_provider: "openai", embedding_model: "fixture", embedding_api_base: "", embedding_api_key_masked: "",
  memory_enabled: true, memory_auto_curate_enabled: false, memory_curator_min_importance: 0.5, multi_agent_roles: {}, multi_agent_enabled: true,
  multi_agent_max_parallel_agents: 3, multi_agent_max_depth: 1, multi_agent_max_tasks_per_batch: 12, multi_agent_task_timeout_seconds: 180,
  telegram_enabled: false, telegram_chat_id: "", mcp_servers: {}, product_analytics_enabled: false, tracing_enabled: false,
  debug: false, log_level: "INFO", auth_max_devices_per_user: 5,
};
const marketConfig = { refresh_interval: 60, indices: Array.from({ length: 8 }, (_, i) => ({ symbol: `FIXTURE${i + 1}.US`, name: `Fixture index ${i + 1}`, enabled: true })) };
const secondUser = { ...user, id: "second", username: "second", roles: ["user"], permissions: ["config:read", "chat:read"] };
const secondConfig = structuredClone(config);
const marketWrites = [], configWrites = [];
let marketSaveGate = null;
let oauthStatus = "disconnected";
const callbackBodies = [];
const marketModule = () => ({ available: true, error: null, stale: false, source: "live", fetched_at: "2026-09-30", indices: marketConfig.indices.filter((item) => item.enabled).map((item) => ({ ...item, last_done: "100", change_rate: "1" })) });
const closingSnapshots = [
  { market: "US", date: "2026-09-28", total_assets: "1800.00", total_capital: "500", equity_value: "1300", scheduled_at: "2026-09-28T16:00:00-04:00", captured_at: "2026-09-28T20:05:00Z", source: "fixture close" },
  { market: "US", date: "2026-09-29", total_assets: "2000.00", total_capital: "500", equity_value: "1500", scheduled_at: "2026-09-29T16:00:00-04:00", captured_at: "2026-09-29T20:05:00Z", source: "fixture close" },
];
let portfolioQuotesComplete = true;
const symbol = "AAPL.US";
const position = { id: 1, symbol, name: "Apple", market: "US", shares: "12", cost_price: "100", currency: "USD", current_price: "110", stock_value: "1320", note: "", change_rate: "1%", valuation_price_source: "live" };
const session = { id: "session", title: "Fixture chat", created_at: "2026-09-30T00:00:00Z", updated_at: "2026-09-30T00:00:00Z", messages: [], inputs: [], message_count: 0, active_run: null };
const browser = useWebKit ? await webkit.launch() : await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}) });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce", deviceScaleFactor: useWebKit ? 2 : 1 });
await context.addInitScript(() => {
  localStorage.setItem("stocks-assistant.news.mode", "guardian"); // Old preferences must not revive removed features.
});
await context.addCookies([{ name: "stocks_refresh", value: "fixture", domain: new URL(origin).hostname, path: "/api/v1/auth", httpOnly: true, sameSite: "Strict" }]);
const routeFixture = async (route) => {
  const request = route.request(), url = new URL(request.url()), path = url.pathname;
  const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  if (url.origin !== origin) { failures.push(request.url()); return route.abort(); }
  if (url.protocol === "blob:") return route.continue();
  if (path === "/fixture-authorize") {
    return route.fulfill({ contentType: "text/html", body: '<a href="/callback?code=fixture-code&amp;state=fixture-state">Authorize fixture account</a>' });
  }
  if (!path.startsWith("/api/")) {
    const asset = (path.startsWith("/assets/") || path === "/theme-init.js") ? path.slice(1) : "index.html";
    return route.fulfill({ body: await readFile(new URL(asset, dist)), contentType: asset.endsWith(".css") ? "text/css" : asset.endsWith(".js") ? "application/javascript" : "text/html" });
  }
  calls.push(path);
  // WebKit 的拦截请求在附加 Cookie 头之前进入路由，从相应浏览器上下文读取同路径的凭据。
  const refreshCookie = async () => (await request.frame().page().context().cookies(request.url())).find(item => item.name === "stocks_refresh")?.value;
  if (path === "/api/v1/auth/setup/status") return json({ setup_required: false, browser_session: Boolean(await refreshCookie()), app_glass_intensity: config.app_glass_intensity });
  const currentUser = request.headers().authorization === "Bearer second" ? secondUser : user;
  if (path === "/api/v1/auth/me") return json(currentUser);
  const sessionReply = (account) => route.fulfill({ contentType: "application/json",
    headers: { "Set-Cookie": "stocks_refresh=" + account.id + "; Path=/api/v1/auth; HttpOnly; SameSite=Strict" },
    body: JSON.stringify({ access_token: account.id, refresh_token: "", token_type: "bearer", user: account }) });
  if (path === "/api/v1/auth/refresh") {
    const id = await refreshCookie();
    return id ? sessionReply(id === "second" ? secondUser : user) : json({ detail: "Signed out" }, 401);
  }
  if (path === "/api/v1/auth/login") {
    const account = request.postDataJSON().username === "second" ? secondUser : user;
    return sessionReply(account);
  }
  if (path === "/api/v1/auth/logout") return route.fulfill({ contentType: "application/json", headers: { "Set-Cookie": "stocks_refresh=; Max-Age=0; Path=/api/v1/auth; HttpOnly" }, body: "{}" });
  if (path === "/api/v1/auth/device/heartbeat") return json({ status: "ok" });
  if (path === "/api/v1/config") {
    const accountConfig = currentUser.id === "second" ? secondConfig : config;
    if (request.method() === "PATCH" || request.method() === "PUT") {
      configWrites.push(request.postDataJSON());
      Object.assign(accountConfig, request.postDataJSON());
    }
    return json({ ...accountConfig, app_glass_intensity: config.app_glass_intensity });
  }
  if (path === "/api/v1/tools") return json({ tools: [], total: 0 });
  if (path === "/api/v1/config/readiness") return json({ ready: true, checks: [] });
  if (path === "/api/v1/config/longbridge/oauth/start") {
    assert.equal(request.postDataJSON().browser_origin, origin);
    oauthStatus = "pending";
    return json({ auth_mode: "oauth", status: oauthStatus, callback_url: `${origin}/callback`, authorization_url: `${origin}/fixture-authorize` });
  }
  if (path === "/api/v1/config/longbridge/oauth/callback") {
    assert.equal(request.method(), "POST");
    callbackBodies.push(request.postDataJSON());
    oauthStatus = "connected";
    return json({ status: "ok" });
  }
  if (path === "/api/v1/config/longbridge/oauth/status") return json({ auth_mode: oauthStatus === "connected" ? "oauth" : "apikey", status: oauthStatus, client_id: "", error: null, authorization_url: oauthStatus === "pending" ? `${origin}/fixture-authorize` : null });
  if (path === "/api/v1/market/config") {
    if (request.method() === "PUT") {
      const submitted = request.postDataJSON();
      marketWrites.push(submitted);
      if (marketSaveGate) await marketSaveGate;
      Object.assign(marketConfig, submitted);
    }
    return json(marketConfig);
  }
  if (path === "/api/v1/agent/sessions") {
    const { id, title, created_at, updated_at, message_count } = session;
    return json({ sessions: [{ id, title, created_at, updated_at, message_count }], total: 1 });
  }
  if (path === "/api/v1/agent/sessions/session") {
    const before = url.searchParams.has("before_seq") ? Number(url.searchParams.get("before_seq")) : session.messages.length;
    const start = Math.max(0, before - 50);
    return json({ ...session, messages: session.messages.slice(start, before), next_before_seq: start || null });
  }
  if (path === "/api/v1/agent/stream") {
    const message = request.postDataJSON().message;
    session.messages = [{ id: "question", role: "user", content: message, created_at: session.created_at }, { id: "answer", role: "assistant", content: "Fixture reply", created_at: session.created_at }];
    session.message_count = 2;
    const data = [{ type: "run_started", data: {} }, { type: "message_update", data: { delta: "Fixture reply" } }, { type: "agent_end", data: { message_id: "answer", final_response: "Fixture reply", sources: [] } }];
    return route.fulfill({ contentType: "text/event-stream", body: data.map((event, i) => `data: ${JSON.stringify({ ...event, event_id: i + 1, run_id: "run" })}\n\n`).join("") });
  }
  if (path === "/api/v1/watchlist") return json({ items: [], total: 0 });
  if (path === "/api/v1/dashboard/symbol-metrics") return json(stockMetricsFixture(url.searchParams.get("symbol")));
  if (path === "/api/v1/market/candlesticks") return json({ symbol, bars: Array.from({ length: 500 }, (_, i) => ({ timestamp: 1720000000 + i * 86400, open: String(100 + i / 10), high: String(103 + i / 10), low: String(98 + i / 10), close: String(101 + i / 10), volume: "10000", turnover: "1000000" })) });
  if (path === "/api/v1/news") return json({ symbol, news: [{ id: "story", title: "Fixture company news", description: "Longbridge news remains available", published_at: "2026-09-30", url: "https://example.invalid/story", likes_count: 0, comments_count: 0, shares_count: 0 }], total: 1 });
  if (path === "/api/v1/fundamentals/financial-reports") return json({ symbol, kind: "All", statements: [] });
  if (path === "/api/v1/portfolio") {
    assert.equal(request.method(), "GET", "Viewing snapshots must never write portfolio data");
    return json({ market: "US", total_capital: "2000", total_assets: "2120", cash_ratio: "30%", items: [position], total: 1, valuation_complete: portfolioQuotesComplete, unpriced_symbols: portfolioQuotesComplete ? [] : [symbol], asset_snapshots: closingSnapshots });
  }
  if (path === "/api/v1/portfolio/transactions") return json({ market: "US", transactions: [], total: 0 });
  if (path === "/api/v1/knowledge/tree") return json({ tree: { root_files: [{ name: "note.md", title: "Fixture note", size: 20 }], tree: [], stats: { pages: 1, size: 20 }, enabled: true } });
  if (path === "/api/v1/knowledge/graph") return json({ nodes: [], links: [] });
  if (path === "/api/v1/knowledge/read") return json({ path: "note.md", content: "Knowledge is retained", size: 20 });
  if (path === "/api/v1/scheduler/tasks") return json({ tasks: [], total: 0 });
  if (path === "/api/v1/market/temperature") return json({ market: url.searchParams.get("market"), source: "longbridge", temperature: 50, valuation: 50, sentiment: 50, description: "Fixture", updated_at: 1780000000 });
  if (path === "/api/v1/market/turnover") return json(marketTurnoverFixture(url.searchParams.get("market"), Number(url.searchParams.get("limit") ?? 20)));
  if (path === "/api/v1/market/capital-flow") {
    const flowSymbol = url.searchParams.get("symbol");
    const lines = [0, 1, 2].map((n) => ({ timestamp: 1780000000 + n * 60, inflow: String(n * (flowSymbol === "700.HK" ? 20 : -10)) }));
    return json({ symbol: flowSymbol, source: "Longbridge QuoteContext.capital_flow", lines, total: lines.length });
  }
  if (path === "/api/v1/dashboard") return json({
    market: marketModule(),
    watchlist: { status: "ok", items: [], views: { movers: [], gainers: [], losers: [], active: [] }, total: 0, counts_by_category: {} },
    portfolio: { status: "ok", markets: [] },
  });
  if (path === "/api/v1/dashboard/market") return json(marketModule());
  if (path === "/api/v1/dashboard/watchlist") return json({ status: "ok", items: [], views: { movers: [], gainers: [], losers: [], active: [] }, total: 0, counts_by_category: {} });
  if (path === "/api/v1/dashboard/portfolio") return json({ status: "ok", markets: [] });
  failures.push(`${request.method()} ${path}`); return json({ detail: "Unexpected request" }, 500);
};
await context.route("**/*", routeFixture);
const page = await context.newPage();
page.setDefaultTimeout(10000);
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
async function navigate(href) {
  await page.getByRole("button", { name: "打开导航", exact: true }).click();
  await page.locator(`a[href="${href}"]`).first().click();
}
async function checkChatHistoryPages() {
  const previous = session.messages;
  const count = session.message_count;
  session.messages = Array.from({ length: 55 }, (_, seq) => ({
    id: "page-" + seq, role: "user", content: "fixture history " + seq, seq, created_at: session.created_at,
  }));
  session.message_count = session.messages.length;
  try {
    await page.goto(origin + "/dashboard");
    const older = page.getByRole("button", { name: "加载更早的消息" });
    await older.waitFor();
    assert.equal(await page.locator(".message-bubble").count(), 50);
    await older.click();
    await page.getByText("fixture history 0", { exact: true }).waitFor();
    assert.equal(await page.locator(".message-bubble").count(), 55);
    assert.deepEqual(await page.getByText(/^fixture history \d+$/).allTextContents(), session.messages.map(message => message.content));
    assert.equal(await older.count(), 0);
  } finally {
    session.messages = previous;
    session.message_count = count;
  }
}

async function checkMarketConfigSaves() {
  const priorConfigWrites = configWrites.length;
  await page.goto(`${origin}/market/config`);
  const interval = page.getByRole("spinbutton", { name: "自动刷新间隔（秒）" });
  await interval.waitFor();
  assert.equal(await page.locator(".app-toast, .config-toast").count(), 0, "Loading settings must not announce a save");
  let releaseSave;
  marketSaveGate = new Promise((resolve) => { releaseSave = resolve; });
  await page.getByPlaceholder("输入名称、代码或关键词搜索指数，如 恒生、SPX、上证...").fill("HSTECH");
  await page.getByRole("button", { name: /恒生科技指数.*HSTECH.HK/ }).click();
  await page.getByRole("button", { name: "保存中", exact: true }).last().waitFor();
  await page.getByRole("tab", { name: "模型", exact: true }).click();
  await page.getByRole("tab", { name: "行情", exact: true }).click();
  await page.getByText("HSTECH.HK", { exact: true }).waitFor();
  await navigate("/dashboard");
  await page.locator(".finance-index-item").first().waitFor();
  releaseSave();
  marketSaveGate = null;
  await page.locator(".finance-index-item").filter({ hasText: "HSTECH.HK" }).waitFor();
  assert.equal(await page.locator(".finance-index-item").count(), 9, "All configured indices must be rendered, including the ninth");
  await page.locator(".app-toast").filter({ hasText: "行情配置" }).getByText("已保存", { exact: true }).waitFor();
  assert.equal(marketWrites.length, 1, "One add must produce one write under StrictMode");
  await page.getByRole("button", { name: "设置指数" }).click();
  const move = (direction, symbol) => page.getByRole("button", { name: direction + " " + symbol, exact: true });
  const moveAndSave = (direction, symbol) => Promise.all([
    page.waitForResponse(response => response.url().endsWith("/market/config") && response.request().method() === "PUT"),
    move(direction, symbol).click(),
  ]);
  assert.ok(await move("上移", "FIXTURE1.US").isDisabled());
  assert.ok(await move("下移", "HSTECH.HK").isDisabled());
  await moveAndSave("上移", "HSTECH.HK");
  await page.getByPlaceholder("搜索指数名称或代码...").fill("Fixture");
  await moveAndSave("下移", "FIXTURE7.US");
  // The filtered-out HSTECH index stays between the two moved rows.
  const expected = [...Array.from({ length: 6 }, (_, i) => `FIXTURE${i + 1}.US`), "FIXTURE8.US", "HSTECH.HK", "FIXTURE7.US"];
  assert.deepEqual(marketConfig.indices.map(index => index.symbol), expected);
  await navigate("/dashboard");
  await page.reload();
  const strip = page.locator(".finance-index-strip .index-symbol");
  await strip.nth(8).waitFor();
  assert.deepEqual(await strip.allTextContents(), expected);
  await page.getByRole("button", { name: "设置指数" }).click();
  await page.reload();
  await page.getByRole("tab", { name: "行情", exact: true }).click();
  await page.getByText("HSTECH.HK", { exact: true }).waitFor();
  await interval.fill("90");
  await page.waitForResponse((response) => response.url().endsWith("/market/config") && response.request().method() === "PUT");
  await page.locator(".app-toast").getByText("已保存", { exact: true }).waitFor();
  assert.equal(marketConfig.refresh_interval, 90);
  await page.locator(".app-toast").getByRole("button", { name: "Close" }).click();
  await page.locator(".app-toast").waitFor({ state: "detached" });
  await interval.fill("120");
  await page.getByRole("button", { name: "立即保存", exact: true }).click();
  await page.locator(".app-toast").getByText("已保存", { exact: true }).waitFor();
  assert.equal(marketConfig.refresh_interval, 120, "Header save must also flush market settings");
  await page.getByRole("tab", { name: "模型", exact: true }).click();
  await page.getByRole("textbox", { name: "LLM Model", exact: true }).fill("auto-model");
  await page.locator(".app-toast").filter({ hasText: "配置管理" }).getByText("已保存", { exact: true }).waitFor();
  assert.equal(config.llm_model, "auto-model");
  await page.locator(".app-toast").filter({ hasText: "配置管理" }).getByRole("button", { name: "Close" }).click();
  await page.locator(".app-toast").filter({ hasText: "配置管理" }).waitFor({ state: "detached" });
  await page.getByRole("textbox", { name: "LLM Model", exact: true }).fill("manual-model");
  await page.getByRole("button", { name: "立即保存", exact: true }).click();
  await page.locator(".app-toast").filter({ hasText: "配置管理" }).getByText("已保存", { exact: true }).waitFor();
  assert.equal(config.llm_model, "manual-model");
  assert.equal(configWrites.length - priorConfigWrites, 2);
}
async function checkAgentParameterSaves() {
  const tab = page.getByRole("tab", { name: "Agent", exact: true });
  await tab.click();
  const temperature = page.getByRole("spinbutton", { name: "采样温度", exact: true });
  assert.equal(await temperature.inputValue(), "0");
  for (const value of [null, 0]) {
    const saved = page.waitForResponse((response) => response.url().endsWith("/api/v1/config")
      && response.request().method() === "PATCH" && response.request().postDataJSON().llm_temperature === value);
    await temperature.fill(value === null ? "" : String(value));
    await saved;
    await page.reload();
    await tab.click();
    assert.equal(await temperature.inputValue(), value === null ? "" : "0");
  }
  const budget = page.getByRole("spinbutton", { name: "上下文输入预算（token）", exact: true });
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/v1/config")
    && response.request().method() === "PATCH" && response.request().postDataJSON().agent_max_context_tokens === 0);
  await budget.fill("0");
  assert.equal(await budget.evaluate((input) => input.checkValidity()), true);
  await saved;
}
async function checkClosingSnapshots() {
  const legacyKey = "stocks-assistant.portfolio.asset-snapshots.v2.fixture";
  const legacy = JSON.stringify([{ market: "US", date: "2026-09-30", total_assets: "999999" }]);
  await page.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: legacyKey, value: legacy });
  await page.goto(`${origin}/portfolio`);
  await page.getByRole("radio", { name: "图表", exact: true }).click();
  const chart = page.getByRole("group", { name: "资产快照图，左右方向键查看各日期" });
  await chart.waitFor();
  const panel = chart.locator("../../..");
  await panel.getByText("2026-09-29", { exact: true }).first().waitFor();
  assert.ok((await panel.innerText()).includes("2,000"), "Chart must show the saved closing value");
  assert.ok(!(await panel.innerText()).includes("999,999"), "Legacy intraday browser data must not masquerade as closes");
  await chart.focus();
  await page.keyboard.press("ArrowLeft");
  await panel.getByText("2026-09-28", { exact: true }).first().waitFor();
  portfolioQuotesComplete = false;
  await page.reload();
  await page.getByRole("radio", { name: "图表", exact: true }).click();
  await chart.waitFor();
  assert.ok((await panel.innerText()).includes("2,000"), "Missing current quotes must not hide saved history");
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), legacyKey), legacy, "Page visits must not overwrite legacy snapshots");
  portfolioQuotesComplete = true;
}
async function checkAShareHoldingLabels() {
  const route = /\/api\/v1\/portfolio\?market=A$/;
  const named = { ...position, market: "A", symbol: "600000.SH", name: "浦发银行", currency: "CNY" };
  const unnamed = { ...named, id: 2, symbol: "000001.SZ", name: "", stock_value: "880" };
  await page.route(route, request => request.fulfill({ json: {
    market: "A", total_capital: "0", total_assets: "2200", items: [named, unnamed], total: 2,
    valuation_complete: true, unpriced_symbols: [], asset_snapshots: [],
  } }));
  const originalSize = page.viewportSize();
  try {
    await page.getByRole("radio", { name: "A股", exact: true }).click();
    await page.getByRole("radio", { name: "总览", exact: true }).click();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const row = page.getByRole("button", { name: "浦发银行 · 查看详情", exact: true });
      await row.waitFor();
      assert.equal(await row.innerText(), named.name);
      await page.getByRole("button", { name: "000001.SZ · 查看详情", exact: true }).waitFor();
    }
    await page.getByRole("radio", { name: "图表", exact: true }).click();
    await page.getByRole("button", { name: /^浦发银行 60\.00%/ }).click();
    const detail = page.getByRole("dialog", { name: "浦发银行", exact: true });
    await detail.getByText("600000.SH", { exact: true }).waitFor();
    await detail.getByText("31.26", { exact: true }).waitFor();
    await detail.getByRole("button", { name: "全部指标" }).click();
    await detail.getByText("流通股本", { exact: true }).waitFor();
    await detail.getByText("52 周区间", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "隐藏敏感数据" }).click();
    await page.getByRole("button", { name: /^浦发银行 60\.00%/ }).click();
    await detail.getByText("31.26", { exact: true }).waitFor();
    await detail.getByRole("button", { name: "全部指标" }).click();
    const metrics = detail.locator(".stock-metrics-details");
    await metrics.getByText("流通股本", { exact: true }).waitFor();
    assert.equal(await metrics.locator("dd").first().innerText(), "***");
    assert.equal(await metrics.locator("dd").first().getAttribute("title"), null);
    assert.equal(await metrics.getByText("52 周区间").count(), 0);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "显示敏感数据" }).click();
    await page.getByRole("radio", { name: "美股", exact: true }).click();
  } finally {
    await page.unroute(route);
    await page.setViewportSize(originalSize);
  }
}
async function absentRemovedUI() {
  assert.equal(await page.getByRole("button", { name: /^(AI 研究|Thesis|估值|Guardian|实验室|保存为证据|保存证据)$/i }).count(), 0);
  assert.equal(await page.locator('a[href="/labs"],a[href$="/thesis"],a[href$="/ai-research"]').count(), 0);
}
async function readTheme() {
  // Reduced motion still uses a short color transition; inspect its final colors.
  await page.locator(".app-mark").evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => {})));
  });
  return page.evaluate(() => {
    const styles = getComputedStyle(document.documentElement);
    const mark = getComputedStyle(document.querySelector(".app-mark"));
    return {
      color: document.documentElement.dataset.themeColor,
      dark: document.documentElement.classList.contains("dark"),
      materialTheme: document.documentElement.dataset.theme,
      primary: styles.getPropertyValue("--primary").trim(),
      accent: styles.getPropertyValue("--accent").trim(),
      ring: styles.getPropertyValue("--ring").trim(),
      background: mark.backgroundColor, foreground: mark.color,
      workspaceBackground: getComputedStyle(document.querySelector(".app-main-stage")).backgroundColor,
      market: ["--color-up", "--color-down", "--color-up-chart", "--color-down-chart", "--chart-blue"].map((key) => styles.getPropertyValue(key).trim()),
    };
  });
}
function contrast(a, b) {
  const luminance = (rgb) => rgb.match(/[\d.]+/g).slice(0, 3).map((channel) => {
    const value = Number(channel) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}
async function checkGlassIntensity(page) {
  await page.goto(origin + "/settings");
  const preferences = page.getByRole("tab", { name: "偏好与能力", exact: true });
  await preferences.click();
  const sliderName = { name: "玻璃液化程度", exact: true };
  const setting = page.locator("main").getByRole("slider", sliderName);
  assert.equal(await setting.inputValue(), "55");
  const navigationButton = page.getByRole("button", { name: "打开导航", exact: true });
  await navigationButton.press("ArrowDown");
  const navigation = page.getByRole("navigation", { name: "主导航" });
  assert.ok(await navigation.locator('[aria-current="page"]').evaluate(link => link === document.activeElement));
  assert.equal(await navigation.getByRole("slider").count(), 0);
  await page.keyboard.press("Escape");
  assert.ok(await navigationButton.evaluate(button => button === document.activeElement));
  await setting.press("End");
  assert.equal(await page.locator("html").evaluate(el => getComputedStyle(el).getPropertyValue("--lg-glass-bend").trim()), "3");
  const committed = page.waitForResponse(r => r.url().endsWith("/api/v1/config") &&
    r.request().method() === "PATCH" && r.request().postDataJSON().app_glass_intensity === 0);
  await setting.press("Home");
  assert.equal(await page.locator("html").getAttribute("data-glisse-refraction"), "off");
  await committed;
  await page.waitForLoadState("networkidle");
  await page.reload();
  await preferences.click();
  assert.equal(await setting.inputValue(), "0");
  assert.equal(await page.locator("html").getAttribute("data-glisse-refraction"), "off");

  const reader = await browser.newContext();
  try {
    await reader.route("**/*", routeFixture);
    const tab = await reader.newPage();
    await tab.goto(origin + "/settings");
    await tab.locator('input[autocomplete="current-password"]').waitFor();
    assert.equal(await tab.locator("html").getAttribute("data-glisse-refraction"), "off");
    await signIn(tab, "second");
    const shared = tab.getByRole("slider", sliderName);
    assert.ok(await shared.isDisabled());
    assert.equal(await shared.inputValue(), "0");
  } finally { await reader.close(); }
  const restored = page.waitForResponse(r => r.url().endsWith("/api/v1/config") &&
    r.request().method() === "PATCH" && r.request().postDataJSON().app_glass_intensity === 55);
  for (let step = 0; step < 11; step++) await setting.press("ArrowRight");
  await restored;
  await page.waitForLoadState("networkidle");
}

async function checkThemePreferences() {
  await page.getByRole("tab", { name: "偏好与能力", exact: true }).click();
  const colors = { blue: "蓝色", violet: "紫色", teal: "青色", green: "绿色", orange: "橙色", rose: "玫红" };
  assert.equal(await page.getByRole("group", { name: "主题色", exact: true }).getByRole("radio").count(), 6);
  for (const mode of ["亮色", "黑暗"]) {
    await page.locator(".theme-toggle").getByRole("radio", { name: `切换到 ${mode}`, exact: true }).click();
    await page.waitForFunction((dark) => document.documentElement.classList.contains("dark") === dark, mode === "黑暗");
    const baseline = await readTheme();
    assert.equal(baseline.materialTheme, baseline.dark ? "dark" : "light");
    const backgrounds = new Set();
    for (const [color, label] of Object.entries(colors)) {
      const radio = page.getByRole("radio", { name: label, exact: true });
      await radio.locator("..").click();
      await page.waitForFunction((value) => document.documentElement.dataset.themeColor === value, color);
      assert.ok(await radio.isChecked());
      await page.getByRole("button", { name: "保存中", exact: true }).waitFor({ state: "hidden" });
      assert.equal(config.app_theme_color, color, "Every theme choice must persist to the account API");
      const current = await readTheme();
      if (current.dark) assert.equal(current.workspaceBackground, "rgb(0, 0, 0)", `${color} must keep the dark workspace pure black`);
      assert.equal(current.primary, current.accent);
      assert.equal(current.primary, current.ring);
      assert.deepEqual(current.market, baseline.market, "Theme accents must not recolor market directions or indicators");
      assert.ok(contrast(current.background, current.foreground) >= 4.5, `${color} ${mode} must keep primary text readable`);
      backgrounds.add(current.background);
    }
    assert.equal(backgrounds.size, 6, "Every swatch must apply a distinct accent");
  }
  const violet = page.getByRole("radio", { name: "紫色", exact: true });
  await violet.locator("..").click();
  await violet.focus();
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction(() => document.documentElement.dataset.themeColor === "teal");
  await page.keyboard.press("ArrowLeft");
  await page.waitForFunction(() => document.documentElement.dataset.themeColor === "violet");
  const selected = await readTheme();
  await page.getByRole("button", { name: "保存中", exact: true }).waitFor({ state: "hidden" });
  await page.screenshot({ path: "/tmp/stocks-theme-dark.png" });
  await page.reload();
  await page.getByRole("tab", { name: "偏好与能力", exact: true }).click();
  assert.ok(await violet.isChecked(), "Selected accent must survive reload");
  assert.deepEqual(await readTheme(), selected, "Accent and dark mode must both survive reload");
  await page.locator(".theme-toggle").getByRole("radio", { name: "切换到 亮色", exact: true }).click();
  await page.waitForFunction(() => !document.documentElement.classList.contains("dark"));
  assert.equal((await readTheme()).color, "violet");
  await page.screenshot({ path: "/tmp/stocks-theme-light.png" });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole("radio", { name: "橙色", exact: true }).locator("..").click();
    await page.getByRole("button", { name: "保存中", exact: true }).waitFor({ state: "hidden" });
    for (const label of Object.values(colors)) {
      const box = await page.getByRole("radio", { name: label, exact: true }).locator("..").boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.width >= 44 && box.height >= 44, `Swatch ${label} must fit and remain touchable at ${width}px`);
    }
  }
  await readTheme();
  await page.screenshot({ path: "/tmp/stocks-theme-mobile.png" });
  await page.evaluate(() => localStorage.setItem("stocks-assistant-theme-color", "rose"));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.reload();
  await page.getByRole("tab", { name: "偏好与能力", exact: true }).click();
  assert.ok(await page.getByRole("radio", { name: "橙色", exact: true }).isChecked(), "Legacy browser preference must not override the account");
  await checkThemeAccounts();
  config.app_theme_color = "unknown-old-value";
  await page.reload();
  await page.getByRole("tab", { name: "偏好与能力", exact: true }).click();
  assert.ok(await page.getByRole("radio", { name: "蓝色", exact: true }).isChecked());
  assert.equal((await readTheme()).color, "blue", "Invalid saved colors must recover to the default");
  config.app_theme_color = "blue";
}

async function signIn(target, username) {
  await target.getByLabel(/^(Username|用户名)$/).fill(username);
  await target.getByLabel(/^(Password|密码)$/).fill("FixturePassword!");
  await target.getByRole("button", { name: /^(Sign in|登录)$/ }).click();
  await target.getByRole("tab", { name: "偏好与能力", exact: true }).click();
}

async function signOut() {
  await page.getByRole("button", { name: "打开账号菜单", exact: true }).click();
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await page.getByRole("button", { name: /^(Sign in|登录)$/ }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.themeColor), undefined, "Signing out must clear the previous account's color");
}

async function checkInterruptedLogout() {
  const profile = await browser.newContext();
  await profile.route("**/*", routeFixture);
  let attempts = 0;
  await profile.route("**/api/v1/auth/logout", route => {
    attempts += 1;
    return attempts <= 2 ? route.fulfill({ status: 503, body: "{}" }) : route.fallback();
  });
  try {
    const tab = await profile.newPage();
    await tab.goto(origin + "/settings");
    await signIn(tab, "fixture");
    await tab.getByRole("button", { name: "打开账号菜单", exact: true }).click();
    const firstLogout = tab.waitForResponse(response => response.url().endsWith("/api/v1/auth/logout"));
    await tab.getByRole("button", { name: "退出登录", exact: true }).click();
    assert.equal((await firstLogout).status(), 503);
    const signedOut = tab.getByRole("button", { name: /^(Sign in|登录)$/ });
    await signedOut.waitFor();
    assert.equal(await tab.evaluate(() => localStorage.getItem("stocks-assistant-logout-pending")), "1");
    for (const expected of [2, 3]) {
      const retry = tab.waitForResponse(response => response.url().endsWith("/api/v1/auth/logout"), { timeout: 10000 });
      await tab.reload();
      assert.equal((await retry).status(), expected === 2 ? 503 : 200);
      await signedOut.waitFor();
      assert.equal(attempts, expected);
      assert.equal((await profile.cookies(origin + "/api/v1/auth/refresh")).some(cookie => cookie.name === "stocks_refresh"), expected === 2);
    }
  } finally {
    await profile.close();
  }
}

async function checkStartupRecovery() {
  for (const path of ["/api/v1/auth/setup/status", "/api/v1/auth/refresh"]) {
    const profile = await browser.newContext();
    try {
      await profile.addCookies([{ name: "stocks_refresh", value: "fixture", domain: new URL(origin).hostname,
        path: "/api/v1/auth", httpOnly: true, sameSite: "Strict" }]);
      await profile.route("**/*", routeFixture);
      const tab = await profile.newPage();
      await tab.clock.install();
      let attempts = 0;
      let pendingRotation;
      await tab.route(`**${path}`, (route) => {
        attempts += 1;
        if (attempts > 1) return route.fallback();
        if (path.endsWith("/refresh")) pendingRotation = route;
      });
      const pending = tab.waitForRequest(request => new URL(request.url()).pathname === path);
      await tab.goto(origin + "/settings");
      await pending;
      await tab.clock.fastForward(15_000);
      const retry = tab.getByRole("button", { name: "重试连接" });
      await retry.waitFor();
      assert.equal(await tab.locator('input[name="password"]').count(), 0);
      const nextStatus = tab.waitForResponse(response => response.url().endsWith("/auth/setup/status"));
      await retry.click();
      await nextStatus;
      // 已发出的刷新可能已轮换 cookie；重试应继续等同一个响应。
      if (pendingRotation) await pendingRotation.fallback();
      await tab.getByRole("tab", { name: "偏好与能力", exact: true }).waitFor();
      assert.equal(attempts, pendingRotation ? 1 : 2);
    } finally {
      await profile.close();
    }
  }
}

async function checkThemeAccounts() {
  // A new browser profile has no theme storage, but restores the same account preference.
  const fresh = await browser.newContext();
  await fresh.route("**/*", routeFixture);
  const otherDevice = await fresh.newPage();
  try {
    await otherDevice.goto(`${origin}/settings`);
    await signIn(otherDevice, "fixture");
    assert.ok(await otherDevice.getByRole("radio", { name: "橙色", exact: true }).isChecked());
    assert.equal(await otherDevice.evaluate(() => localStorage.getItem("stocks-assistant-theme-color")), null);
  } finally { await fresh.close(); }

  await signOut();
  await signIn(page, "second");
  assert.ok(await page.getByRole("radio", { name: "蓝色", exact: true }).isChecked(), "Another account must start with its own preference");
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/v1/config") && response.request().method() === "PATCH"),
    page.getByRole("radio", { name: "绿色", exact: true }).locator("..").click(),
  ]);
  await page.getByRole("button", { name: "保存中", exact: true }).waitFor({ state: "hidden" });
  assert.equal(secondConfig.app_theme_color, "green", "Regular users can save their theme without config:write");
  assert.equal(config.app_theme_color, "orange");
  await signOut();
  await signIn(page, "fixture");
  assert.ok(await page.getByRole("radio", { name: "橙色", exact: true }).isChecked());
}
async function checkWorkspace() {
  await checkMobileChat(page, { origin, session });
  await checkMobileScroll(page, { origin, config, signOut });
  // 移动端滚动测试以退出登录结束，后续设置回归从新的真实登录开始。
  await signIn(page, "fixture");
  await checkMarketConfigSaves();
  await checkIndicatorSettings(context, { origin, configWrites });
  await checkAgentParameterSaves();
  await checkImageModels(page, { origin, config });
  await checkClosingSnapshots();
  await checkAShareHoldingLabels();
  await page.goto(`${origin}/security/${symbol}`);
  await page.getByRole("button", { name: "MA250", exact: true }).waitFor();
  await page.waitForFunction(() => (document.querySelector(".technical-native-chart canvas")?.width ?? 0) > 300);
  await absentRemovedUI();
  await page.screenshot({ path: "/tmp/stocks-company-after-removal.png" });
  await page.getByRole("button", { name: "持仓", exact: true }).click();
  await page.getByText("12", { exact: true }).waitFor();
  await page.getByRole("button", { name: "新闻", exact: true }).click();
  await page.getByText("Fixture company news", { exact: true }).waitFor();
  await absentRemovedUI();
  await Promise.all([page.waitForResponse((response) => response.url().includes("/fundamentals/financial-reports")), page.getByRole("button", { name: "财务", exact: true }).click()]);
  await absentRemovedUI();
  await page.getByRole("button", { name: "打开导航", exact: true }).click();
  await page.locator('a[href="/knowledge"]').first().waitFor();
  assert.match(await page.locator('a[href="/knowledge"]').first().textContent(), /知识库/);
  await absentRemovedUI();
  await page.locator('a[href="/knowledge"]').first().click();
  await page.getByText("Fixture note", { exact: true }).click();
  await page.getByText("Knowledge is retained", { exact: true }).waitFor();
  const navButton = page.getByRole("button", { name: "打开导航", exact: true });
  await navButton.press("ArrowDown");
  const navigation = page.locator(".app-navigation-popover");
  assert.ok(await navigation.locator('[aria-current="page"]').evaluate((link) => link === document.activeElement));
  await page.keyboard.press("Escape");
  assert.ok(await navigation.evaluate((panel) => panel.inert));
  assert.ok(await navButton.evaluate((button) => button === document.activeElement));
  await page.goto(`${origin}/scheduler`);
  await page.getByText("暂无定时任务", { exact: true }).waitFor();
  await absentRemovedUI();
  await page.goto(`${origin}/settings`);
  await page.getByRole("tab", { name: "数据源", exact: true }).click();
  await page.getByPlaceholder("Longbridge app key", { exact: true }).waitFor();
  await absentRemovedUI();
  assert.doesNotMatch(await page.locator("body").innerText(), /Guardian|快速问答/);
  await checkThemePreferences();
  // Language selection uses the registry and persists through the existing account autosave.
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/v1/config") && response.request().method() === "PATCH"),
    page.getByRole("button", { name: "English", exact: true }).click(),
  ]);
  await page.waitForFunction(() => document.documentElement.lang === "en-US");
  await page.getByRole("tab", { name: "Preferences & features", exact: true }).waitFor();
  assert.equal(config.app_language, "en");
  assert.equal(await page.locator("html").getAttribute("dir"), "ltr");
  await page.reload();
  await page.getByRole("tab", { name: "Preferences & features", exact: true }).click();
  assert.equal(await page.locator("html").getAttribute("lang"), "en-US");
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/v1/config") && response.request().method() === "PATCH"),
    page.getByRole("button", { name: "简体中文", exact: true }).click(),
  ]);
  await page.waitForFunction(() => document.documentElement.lang === "zh-CN");
  assert.equal(config.app_language, "zh");
  await page.goto(`${origin}/dashboard`);
  assert.equal(await page.locator(".app-main-stage").evaluate(el => getComputedStyle(el).backgroundImage), "none");
  assert.equal(await page.locator(".market-board-header").evaluate(el => getComputedStyle(el).backgroundImage), "none");
  for (const selector of [".app-header", ".market-board", ".dashboard-wide-grid"]) {
    const surface = await page.locator(selector).evaluate(el => {
      const style = getComputedStyle(el);
      return [style.borderRadius, style.boxShadow, style.borderInlineStartWidth];
    });
    assert.deepEqual(surface, ["0px", "none", "0px"], `${selector} must keep the flat workspace layout`);
  }
  await page.emulateMedia({ contrast: "more" });
  assert.equal(await page.locator(".workspace-bar-glass").evaluate(el => getComputedStyle(el).backdropFilter), "none");
  await page.emulateMedia({ contrast: "no-preference" });
  await page.locator("textarea").first().fill("Hello fixture");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.getByText("Fixture reply", { exact: true }).waitFor();
  await absentRemovedUI();
  assert.ok(calls.includes("/api/v1/knowledge/read"));
  assert.equal(calls.filter((path) => /^\/api\/v1\/(research|labs|alerts)(\/|$)|\/guardian\//.test(path)).length, 0);
  assert.deepEqual(failures, []);
  assert.deepEqual(errors, []);
  console.log("PASS: backend closing snapshots, quote failures and legacy browser isolation; market autosave, tab/page navigation and reload persistence, ninth index, manual/automatic save toasts; company chart/position/news/financials, navigation, knowledge, scheduler, settings and general AI chat; theme colors, contrast, keyboard selection, persistence, mobile layout and fallback; locale switching and persistence; no retired feature requests or page errors.");
}
try {
  const settingsPage = await context.newPage();
  settingsPage.on("pageerror", (error) => errors.push(error.message));
  try { await checkGlassIntensity(settingsPage); }
  finally { await settingsPage.close(); }
  await checkLandscapeControls(browser, { origin, routeFixture, phoneProfile: devices["iPhone 13"] });
  await checkScreenWakeLock(context, origin);
  await checkStartupRecovery();
  await checkMarketTurnover(browser, { origin, routeFixture });
  await checkWatchlistDetail(browser, { origin, routeFixture });
  await checkMarketTemperature(browser, { origin, routeFixture });
  if (!useWebKit) await checkChatHistoryPages();
  await checkRichChat(page, { origin, session });
  if (useWebKit) {
    await page.goto(`${origin}/settings`);
    await page.getByRole("tab", { name: "数据源", exact: true }).click();
    await page.getByRole("button", { name: /OAuth 2.0/ }).click();
    await page.getByRole("button", { name: "连接长桥账户" }).click();
    const opened = context.waitForEvent("page");
    await page.getByRole("link", { name: "前往长桥授权" }).click();
    const callback = await opened;
    await callback.getByRole("link", { name: "Authorize fixture account" }).click();
    await callback.getByText(/Your Longbridge account is connected|长桥账户已连接/).waitFor();
    assert.equal(callback.url(), `${origin}/callback`);
    assert.deepEqual(callbackBodies, [{ state: "fixture-state", code: "fixture-code", error: null }]);
    await page.getByText("已授权", { exact: true }).waitFor();
    await callback.close();
    const beforeDashboard = calls.length;
    await page.goto(`${origin}/dashboard`);
    await page.getByRole("heading", { name: "Fixture index 1", exact: true }).waitFor();
    assert.equal(await page.locator(".technical-capital-flow-panel").count(), 0);
    assert.ok(!calls.slice(beforeDashboard).includes("/api/v1/market/capital-flow"));
    await checkWebKit(browser, page, { origin, symbol, routeFixture, phoneProfile: devices["iPhone 13"] });
    assert.deepEqual(failures, []);
    assert.deepEqual(errors, []);
    console.log("PASS WebKit desktop and iPhone Retina charts, rotation, keyboard viewport, safe areas and navigation");
  } else {
    await checkWorkspace();
    await checkInterruptedLogout();
  }
} catch (error) {
  await page.screenshot({ path: "/tmp/stocks-workspace-removal-failure.png", fullPage: true });
  console.error({ failures, errors });
  throw error;
} finally { await browser.close(); }
