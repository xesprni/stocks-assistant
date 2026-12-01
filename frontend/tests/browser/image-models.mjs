import assert from "node:assert/strict";

export async function checkImageModels(page, { origin, config }) {
  const analyst = {
    description: "Research", system_prompt: "Summarize findings.", max_steps: 3,
    tool_allowlist: [], allow_dangerous_tools: false, allow_all_mcp_tools: false,
  };
  config.multi_agent_default_max_steps = 5;
  config.multi_agent_roles = { analyst };
  config.multi_agent_role_templates = {
    image_specialist: { ...analyst, tool_allowlist: ["generate_image", "ocr_image"], allow_dangerous_tools: true },
  };
  await page.goto(`${origin}/settings`);
  await page.getByRole("tab", { name: "模型", exact: true }).click();
  for (const [section, key, model] of [
    ["图片生成", "image_generation_model", "cover-fixture"],
    ["图片文字识别（OCR）", "ocr_model", "reader-fixture"],
  ]) {
    const form = page.locator("section.config-section").filter({ has: page.getByRole("heading", { name: section, exact: true }) });
    const saved = page.waitForResponse((res) => res.url().endsWith("/api/v1/config")
      && res.request().method() === "PATCH" && res.request().postDataJSON()[key] === model);
    await form.getByRole("textbox", { name: "模型名称", exact: true }).fill(model);
    await saved;
    assert.equal(config[key], model);
  }
  await page.goto(`${origin}/subagents`);
  await page.getByRole("button", { name: "从内置角色模板新建", exact: true }).click();
  await page.getByRole("option", { name: /image_specialist/ }).click();
  const roleId = page.getByRole("textbox", { name: "智能体 ID", exact: true });
  const save = page.getByRole("button", { name: "保存", exact: true });
  assert.equal(await roleId.inputValue(), "image_specialist");
  await page.getByText("图片生成 · cover-fixture", { exact: true }).waitFor();
  await page.getByText("OCR · reader-fixture", { exact: true }).waitFor();
  await save.click();
  await page.getByText("智能体配置已保存。", { exact: true }).waitFor();
  assert.equal(await roleId.inputValue(), "image_specialist");
  await roleId.fill("analyst");
  await save.click();
  await page.getByText("已有同名智能体，请使用其他 ID。", { exact: true }).waitFor();
  assert.deepEqual(Object.keys(config.multi_agent_roles).sort(), ["analyst", "image_specialist"]);

  const artifactId = "1234567890abcdef".repeat(2);
  const task = { id: "cover", name: "Fixture cover", prompt: "Draw a cover", schedule: "0 9 * * *", enabled: true, run_count: 1 };
  const run = {
    id: "run", task_id: task.id, task_name: task.name, trigger: "schedule", status: "success",
    started_at: "2026-09-30T09:00:00Z", ended_at: "2026-09-30T09:00:03Z", duration_ms: 3000, output_preview: "done",
    rendered_images: [{ artifact_id: artifactId, width: 1, height: 1, files: { image: `artifacts/renderings/${artifactId}/image.png` } }],
  };
  const tasks = "**/api/v1/scheduler/tasks";
  const runs = "**/api/v1/scheduler/tasks/cover/runs*";
  const image = `**/api/v1/tools/render-image/${artifactId}/image.png`;
  let requests = 0;
  await page.route(tasks, (route) => route.fulfill({ json: { tasks: [task], total: 1 } }));
  await page.route(runs, (route) => route.fulfill({ json: { runs: [run], total: 1 } }));
  await page.route(image, (route) => {
    requests++;
    assert.equal(route.request().headers().authorization, "Bearer fixture");
    return route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1xkAAAAASUVORK5CYII=", "base64") });
  });
  try {
    await page.goto(`${origin}/scheduler`);
    await page.getByRole("button", { name: "History", exact: true }).click();
    const files = page.getByText("查看图片（1）", { exact: true });
    await files.waitFor();
    assert.equal(requests, 0);
    await files.click();
    await page.getByRole("link", { name: "下载原图", exact: true }).waitFor();
    const preview = page.locator("details[open] img");
    await preview.evaluate((img) => img.decode());
    assert.equal(await preview.evaluate((img) => img.naturalWidth), 1);
  } finally {
    for (const pattern of [tasks, runs, image]) await page.unroute(pattern);
  }
}
