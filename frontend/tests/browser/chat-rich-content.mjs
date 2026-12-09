import assert from "node:assert/strict";

export async function checkRichChat(page, { origin, session }) {
  const saved = structuredClone(session);
  const id = "a".repeat(32);
  const file = `artifacts/renderings/${id}/image.png`;
  const top = `artifacts/renderings/${id}/top.png`;
  const artifact = { artifact_id: id, width: 800, height: 2400, files: { image: file, top } };
  const priorCrop = `/api/v1/tools/render-image/${"b".repeat(32)}/top.png`;
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQD2v4DwADggH1E3+02wAAAABJRU5ErkJggg==";
  const tallPng = await page.evaluate(({ width, height }) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas.toDataURL("image/png").split(",")[1];
  }, artifact);
  const report = [
    '研究 **摘要**，<mark>已复核</mark>。',
    '<table><caption>期间对比</caption><tr><th>季度</th><td>第三季度</td></tr></table>',
    '```html\n<h3>利润明细</h3><ul><li>经营利润</li></ul>\n```',
    `![季度走势](${file})`,
    `历史截图 <img src="${priorCrop}" alt="上次的截取区域">。`,
    `<img src="data:image/png;base64,${png}" alt="内嵌图">`,
    '[*![市场快照](https://images.example.test/chart.png)* 资料来源](https://reports.example.test/quarter)',
    `[查看历史截图](${priorCrop})`,
    '<script type="application/json">{"unused":true}</script><style>p { color: red }</style><iframe title="unused"></iframe>',
    '- [x] 复核完成',
    '```js\nconst value = 1;\n  value + 2;\n```',
    '```finance-chart\n{"title":"趋势图","series":[{"symbol":"TEST","points":[["Q1",1],["Q2",2]]}]}\n```',
  ].join("\n\n");
  const question = "<strong>按季度展示</strong>";
  const stream = `${origin}/api/v1/agent/stream`;
  const download = `${origin}/api/v1/tools/render-image/${id}/image.png`;
  const topUrl = `${origin}/api/v1/tools/render-image/${id}/top.png`;
  const remote = "https://images.example.test/chart.png";
  const servePrivateImage = (route) => {
    assert.equal(route.request().headers().authorization, "Bearer fixture");
    const body = Buffer.from(route.request().url() === download ? tallPng : png, "base64");
    return route.fulfill({ contentType: "image/png", body });
  };
  await page.route(download, servePrivateImage);
  await page.route(topUrl, servePrivateImage);
  await page.route(`${origin}${priorCrop}`, servePrivateImage);
  await page.route(remote, (route) => {
    assert.equal(route.request().headers().authorization, undefined);
    assert.equal(route.request().headers().referer, undefined);
    return route.fulfill({ contentType: "image/png", body: Buffer.from(png, "base64") });
  });
  await page.route(stream, (route) => {
    session.messages = [
      { id: "question", role: "user", content: question, created_at: session.created_at },
      { id: "answer", role: "assistant", content: report, created_at: session.created_at, metadata: { rendered_images: [artifact] } },
    ];
    session.message_count = session.messages.length;
    const events = [
      ["run_started", {}],
      ["tool_execution_end", { tool_name: "mcp_reports_chart", tool_call_id: "chart", status: "success", rendered_images: [artifact] }],
      ["message_update", { delta: report.slice(0, 36) }], ["message_update", { delta: report.slice(36) }],
      ["agent_end", { message_id: "answer", final_response: report, rendered_images: [artifact] }],
    ];
    return route.fulfill({ contentType: "text/event-stream", body: events.map(([type, data], i) =>
      `data: ${JSON.stringify({ type, data, event_id: i + 1, run_id: "rich-chat" })}\n\n`
    ).join("") });
  });
  const viewport = page.viewportSize();
  const tabCount = page.context().pages().length;
  try {
    await page.goto(`${origin}/dashboard`);
    await page.locator("textarea").first().fill(question);
    await page.getByRole("button", { name: "发送", exact: true }).click();
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      const content = page.locator(".chat-bubble-assistant .chat-message-content");
      await content.getByRole("heading", { name: "利润明细" }).waitFor();
      assert.equal(await page.locator(".chat-bubble-user .chat-message-content").innerText(), question);
      assert.equal(await content.locator("strong").innerText(), "摘要");
      assert.equal(await content.locator("mark").innerText(), "已复核");
      assert.equal(await content.getByRole("table", { name: "期间对比" }).getByRole("cell").innerText(), "第三季度");
      await content.getByText("查看 HTML 源码", { exact: true }).click();
      assert.match(await content.locator("details[open] code").innerText(), /<h3>利润明细<\/h3>/);
      assert.match(await content.locator("pre code.language-js").innerText(), /\n  value/);
      assert.equal(await content.locator("script,style,iframe").count(), 0);
      assert.ok(await content.getByRole("checkbox").isChecked());
      await content.getByText("趋势图", { exact: true }).waitFor();
      await content.getByRole("link", { name: "下载原图" }).waitFor();
      await content.getByRole("img", { name: "上次的截取区域" }).waitFor();
      const source = content.getByRole("link", { name: "资料来源" });
      assert.equal(await source.getAttribute("href"), "https://reports.example.test/quarter");
      if (!reload) await content.getByRole("button", { name: "顶部", exact: true }).click();
      await content.getByRole("img", { name: reload ? "季度走势 · 完整图" : "季度走势 · 顶部" }).waitFor();
      assert.equal(await content.locator("img").count(), 4);
      for (const img of await content.locator("img").all()) {
        await img.scrollIntoViewIfNeeded();
        const alt = await img.getAttribute("alt");
        const expectedWidth = alt === "季度走势 · 完整图" ? artifact.width : 1;
        assert.equal(await img.evaluate(async (el) => { await el.decode(); return el.naturalWidth; }), expectedWidth);
        await img.click();
        const dialog = page.getByRole("dialog", { name: alt, exact: true });
        const enlarged = dialog.getByRole("img", { name: alt, exact: true });
        await enlarged.evaluate((el) => el.decode());
        assert.equal(await enlarged.getAttribute("src"), await img.getAttribute("src"));
        if (reload) await page.keyboard.press("Escape");
        else await dialog.getByRole("button", { name: "关闭", exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
        assert.ok(await img.evaluate((el) => document.activeElement === el.closest("button")));
      }
      const cropLink = content.getByRole("button", { name: "查看历史截图", exact: true });
      await cropLink.press("Enter");
      const cropDialog = page.getByRole("dialog", { name: "查看历史截图" });
      assert.match(await cropDialog.getByRole("img").getAttribute("src"), /^blob:/);
      await page.locator(".apple-dialog-backdrop").click({ position: { x: 1, y: 1 } });
      await cropDialog.waitFor({ state: "hidden" });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin}/dashboard`);
    await page.getByRole("button", { name: "搜索或提问", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "搜索或提问" });
    await drawer.getByRole("img", { name: "季度走势 · 完整图" }).click();
    const preview = page.getByRole("dialog", { name: "季度走势 · 完整图" });
    await preview.getByRole("button", { name: "关闭", exact: true }).waitFor();
    assert.ok(await preview.getByRole("img").evaluate(async (el) => {
      await el.decode();
      const scroller = el.parentElement;
      scroller.scrollTop = scroller.scrollHeight;
      return scroller.scrollWidth === scroller.clientWidth && scroller.scrollTop > 0;
    }), "Tall images must fit the phone width and scroll inside the dialog");
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "hidden" });
    assert.ok(await drawer.isVisible());
    assert.equal(page.context().pages().length, tabCount);
  } finally {
    Object.assign(session, saved);
    await page.reload();
    await page.setViewportSize(viewport);
    for (const pattern of [stream, download, topUrl, remote, `${origin}${priorCrop}`]) await page.unroute(pattern);
  }
}
