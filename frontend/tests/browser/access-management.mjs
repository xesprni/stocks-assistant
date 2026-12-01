// Exercises the built pages. All accounts, devices, and requests stay inside this fixture.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
});
const dist = new URL("../../dist/", import.meta.url);
const origin = "http://127.0.0.1:4191";
const users = [
  { id: "me", username: "lin", display_name: "林澄", roles: ["admin"], permissions: ["*"], is_active: true, two_factor_enabled: true },
  { id: "peer", username: "research", display_name: "研究员", roles: ["user"], permissions: ["config:read"], is_active: true },
  { id: "off", username: "observer", display_name: "观察员", roles: ["readonly"], permissions: [], is_active: false },
];
const catalog = {
  roles: users.map(({ roles: [name], permissions }) => ({ id: name, name, description: "", permissions, builtin: true })),
  permissions: { "*": "All permissions", "config:read": "Read configuration", "users:manage": "Manage users", "roles:manage": "Manage roles" },
  page_permissions: { users: "users:manage", security: "config:read" },
};
const at = (days) => new Date(Date.now() + days * 86_400_000).toISOString();
function device(id, owner, agent, current = false) {
  const login = {
    id, user_id: owner.id, device_id: id, username: owner.username, display_name: owner.display_name,
    is_current: current, is_online: current, is_active: true, user_agent: agent,
    ip_address: "192.0.2.8", last_ip_address: "192.0.2.8", created_at: at(-1), last_seen_at: at(0), expires_at: at(5),
    active_refresh_tokens: 1, session_count: 1,
  };
  return { ...login, records: [{ ...login, id: id + "-record" }] };
}
const devices = [
  device("desktop", users[0], "Macintosh Chrome/130.0", true),
  device("phone", users[0], "iPhone Mobile Safari/605.1"),
  device("desktop", users[1], "Windows Firefox/132.0"),
];
const calls = [];
const problems = [];
let account = users[0];
let failUpdate = false;
let language = "zh";
const context = await browser.newContext({ viewport: { width: 1280, height: 840 }, reducedMotion: "reduce" });
await context.addInitScript(() => {
  localStorage.setItem("stocks_assistant_access_token", "fixture");
  localStorage.setItem("stocks_assistant_refresh_token", "fixture");
});
await context.route("**/*", async (route) => {
  const req = route.request();
  const url = new URL(req.url());
  const path = url.pathname;
  if (url.origin !== origin) { problems.push(req.url()); return route.abort(); }
  if (!path.startsWith("/api/")) {
    const asset = (path.startsWith("/assets/") || path === "/theme-init.js") ? path.slice(1) : "index.html";
    return route.fulfill({ body: await readFile(new URL(asset, dist)), contentType: asset.endsWith(".js") ? "application/javascript" : asset.endsWith(".css") ? "text/css" : "text/html" });
  }
  const method = req.method();
  const payload = req.postData() ? req.postDataJSON() : null;
  calls.push({ path, method, payload, owner: url.searchParams.get("user_id") });
  const json = (body, status = 200) => route.fulfill({ json: body, status });
  if (path.endsWith("/setup/status")) return json({ setup_required: false });
  if (path.endsWith("/auth/refresh")) return json({ access_token: account.id, refresh_token: "", user: account });
  if (path.endsWith("/auth/me")) return json(account);
  if (path.endsWith("/auth/device/heartbeat")) return json({ status: "ok" });
  if (path === "/api/v1/config") return json({ app_language: language, app_theme_color: "blue", mcp_servers: {}, multi_agent_roles: {}, agent_tool_allowlist: [] });
  if (path.endsWith("/config/readiness")) return json({ ready: true, checks: [] });
  if (path.endsWith("/market/config")) return json({ indices: [], refresh_interval: 60 });
  if (path.endsWith("/agent/sessions")) return json({ sessions: [], total: 0 });
  if (path.endsWith("/auth/sessions")) return json({ sessions: devices, max_devices_per_user: 5, max_lifetime_days: 30, refresh_token_days: 7 });
  if (path.endsWith("/auth/sessions/desktop") && method === "DELETE") {
    const target = devices.find((item) => item.id === "desktop" && item.user_id === url.searchParams.get("user_id"));
    for (const entry of [target, ...target.records]) { entry.revoked_at = at(0); entry.is_active = false; entry.is_online = false; }
    return json({ revoked_current: false });
  }
  if (path === "/api/v1/users" && method === "GET") return json({ users, total: users.length, role_names: catalog.roles.map((role) => role.name) });
  if (path === "/api/v1/users" && method === "POST") {
    const { password, ...fields } = payload;
    const created = { ...fields, id: "new-account", permissions: [] };
    users.push(created);
    return json(created);
  }
  if (path === "/api/v1/users/peer" && method === "PATCH") {
    if (failUpdate) { failUpdate = false; return json({ detail: "Fixture save failed" }, 409); }
    const { password, ...fields } = payload;
    Object.assign(users[1], fields);
    return json(users[1]);
  }
  if (path === "/api/v1/roles") return json(catalog);
  if (path === "/api/v1/roles/analyst" && method === "PUT") {
    assert.equal(url.searchParams.get("create_only"), "true");
    const saved = { ...payload, id: "analyst", builtin: false };
    catalog.roles.push(saved);
    return json(saved);
  }
  if (path.endsWith("/roles/pages/security") && method === "PUT") {
    catalog.page_permissions.security = payload.permission;
    return json(catalog);
  }
  problems.push(method + " " + path);
  return json({ detail: "Unexpected fixture request" }, 500);
});
const page = await context.newPage();
page.on("pageerror", (error) => problems.push(error.message));
page.setDefaultTimeout(8000);
const btn = (name, scope = page) => scope.getByRole("button", { name, exact: true });
const tab = (name) => page.getByRole("tab", { name, exact: true });
const dialog = page.getByRole("dialog");
const writes = () => calls.filter(({ method, path }) => method !== "GET" && !path.endsWith("/heartbeat") && !path.endsWith("/auth/refresh"));
async function choose(name, option, scope = page) {
  await btn(name, scope).click();
  await scope.getByRole("option", { name: option }).click();
}
async function shot(name) {
  if (process.env.ACCESS_SCREENSHOT_DIR) await page.screenshot({ animations: "disabled", path: join(process.env.ACCESS_SCREENSHOT_DIR, name + ".png") });
}
async function closeEditor() {
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
}
async function fits() {
  assert.ok(await page.locator("main").evaluate((main) => main.scrollWidth <= main.clientWidth + 1));
}

try {
  await page.goto(origin + "/admin/security");
  await tab("安全概览").waitFor();
  assert.equal(await tab("安全概览").getAttribute("aria-selected"), "true");
  await btn("查看详情 · Chrome · macOS").waitFor();
  await shot("security-overview");
  await btn("查看详情 · Chrome · macOS").click();
  await dialog.getByRole("heading", { name: "登录历史" }).waitFor();
  assert.equal(await dialog.getByRole("button", { name: /删除|退出/ }).count(), 0);
  await closeEditor();
  assert.equal(await btn("修改密码").count(), 0);
  await choose("筛选用户", "所有用户");
  await btn("查看详情 · Firefox · Windows · research").waitFor();
  assert.equal(writes().length, 0);
  await tab("安全操作").click();
  await shot("security-operations");
  await btn("修改密码").click();
  await dialog.waitFor();
  await closeEditor();
  await choose("筛选用户", "所有用户");
  await btn("管理设备 · Firefox · Windows · research").click();
  await btn("退出登录", dialog).click();
  const confirm = page.getByRole("alertdialog");
  await btn("取消", confirm).click();
  await confirm.waitFor({ state: "detached" });
  assert.equal(writes().length, 0);
  await btn("退出登录", dialog).click();
  await btn("退出登录", confirm).click();
  await confirm.waitFor({ state: "detached" });
  await dialog.getByText("已退出", { exact: true }).first().waitFor();
  assert.deepEqual(writes().map(({ method, path, owner }) => [method, path, owner]), [["DELETE", "/api/v1/auth/sessions/desktop", "peer"]]);
  await closeEditor();
  await page.locator(".app-toast").getByRole("button").click();
  await page.locator(".app-toast").waitFor({ state: "detached" });
  await page.setViewportSize({ width: 320, height: 568 });
  await tab("安全概览").click();
  await shot("security-mobile");
  await fits();

  await page.goto(origin + "/users");
  await btn("编辑用户 · research").waitFor();
  assert.equal(await tab("账号").getAttribute("aria-selected"), "true");
  assert.equal(calls.filter(({ path }) => path === "/api/v1/roles").length, 0);
  await fits();
  await shot("users-mobile");
  await page.setViewportSize({ width: 1280, height: 840 });
  await shot("users-directory");
  await page.setViewportSize({ width: 320, height: 568 });
  await btn("新建用户").click();
  await dialog.getByLabel("用户名", { exact: true }).fill("junior");
  await dialog.getByLabel("密码", { exact: true }).fill(" fixture-pass ");
  await btn("创建", dialog).click();
  await btn("编辑用户 · junior").waitFor();
  assert.equal(writes().at(-1).payload.password, " fixture-pass ");
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.getByRole("searchbox").fill("research");
  await btn("编辑用户 · research").click();
  await dialog.getByLabel("显示名称", { exact: true }).fill("Research lead");
  failUpdate = true;
  await btn("保存修改", dialog).click();
  await dialog.getByRole("alert").waitFor();
  assert.equal(await dialog.getByLabel("显示名称", { exact: true }).inputValue(), "Research lead");
  await btn("保存修改", dialog).click();
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(writes().at(-1).payload, { display_name: "Research lead" });
  await btn("编辑用户 · research").click();
  await dialog.getByRole("checkbox", { name: "只读用户" }).check();
  await dialog.getByRole("switch").click();
  await btn("重置密码", dialog).click();
  await dialog.getByLabel("新密码", { exact: true }).fill(" changed password ");
  await btn("保存修改", dialog).click();
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(writes().at(-1).payload, { roles: ["user", "readonly"], is_active: false, password: " changed password " });
  await page.getByRole("searchbox").fill("");
  await btn("编辑用户 · lin").click();
  assert.ok(await dialog.getByRole("switch").isDisabled());
  assert.ok(await dialog.getByRole("checkbox", { name: "管理员" }).isDisabled());
  await closeEditor();

  await tab("角色").click();
  await btn("新建角色").click();
  await dialog.getByLabel("角色名", { exact: true }).fill("admin");
  assert.ok(await btn("创建", dialog).isDisabled());
  await dialog.getByLabel("角色名", { exact: true }).fill("analyst");
  await dialog.getByRole("checkbox", { name: /查看脱敏配置/ }).check();
  await btn("创建", dialog).click();
  await btn("编辑角色 · analyst").waitFor();
  assert.deepEqual(writes().at(-1).payload.permissions, ["config:read"]);
  await tab("页面访问").click();
  await btn("编辑页面访问 · 安全").click();
  const beforeMapping = writes().length;
  await dialog.getByRole("radio", { name: /管理角色/ }).check();
  await btn("取消", dialog).click();
  await dialog.waitFor({ state: "detached" });
  assert.equal(writes().length, beforeMapping);
  await btn("编辑页面访问 · 安全").click();
  await dialog.getByRole("searchbox").fill("roles:manage");
  await dialog.getByRole("radio", { name: /管理角色/ }).check();
  await btn("保存修改", dialog).click();
  await dialog.waitFor({ state: "detached" });
  assert.equal(catalog.page_permissions.security, "roles:manage");

  account = { ...users[1], is_active: true, permissions: ["config:read", "users:manage"] };
  const beforeLimited = calls.length;
  await page.goto(origin + "/users");
  await btn("编辑用户 · lin").waitFor();
  assert.equal(await tab("角色").count(), 0);
  await btn("新建用户").click();
  await dialog.getByRole("checkbox", { name: "analyst" }).waitFor();
  await closeEditor();
  assert.equal(calls.slice(beforeLimited).some(({ path }) => path === "/api/v1/roles"), false);
  await page.goto(origin + "/admin/security");
  await page.getByRole("heading", { name: "登录设备" }).waitFor();
  assert.equal(await btn("筛选用户").count(), 0);
  await choose("状态", "全部 (1)");
  await btn("查看详情 · Firefox · Windows").waitFor();
  assert.equal(await page.getByText("Chrome · macOS", { exact: true }).count(), 0);
  await tab("安全操作").click();
  assert.ok(await btn("退出其他设备").isDisabled());
  account = { ...users[1], is_active: true, permissions: ["config:read", "roles:manage"], page_permissions: { users: "roles:manage" } };
  language = "en";
  const beforeRoles = calls.length;
  await page.goto(origin + "/users");
  await tab("Roles").waitFor();
  await btn("Edit role · analyst").waitFor();
  assert.equal(await tab("Accounts").count(), 0);
  assert.equal(calls.slice(beforeRoles).some(({ path }) => path === "/api/v1/users"), false);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.documentElement.classList.contains("dark"));
  await page.setViewportSize({ width: 390, height: 844 });
  await tab("Page access").click();
  await btn("Edit page access · Security").click();
  await dialog.getByRole("radio", { name: /View masked configuration/ }).check();
  assert.ok(await btn("Save changes", dialog).isEnabled());
  await shot("page-access-dark-mobile");
  await closeEditor();
  assert.deepEqual(problems, []);
  console.log("Security overview/actions, account editing, permission assignments and mobile layouts passed.");
} catch (error) {
  await shot("access-failure");
  throw error;
} finally {
  await browser.close();
}
