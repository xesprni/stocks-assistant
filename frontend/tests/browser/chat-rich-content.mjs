import assert from "node:assert/strict";

export async function checkRichChat(page, { origin, session }) {
  const saved = structuredClone(session);
  const id = "a".repeat(32);
  const file = `artifacts/renderings/${id}/image.png`;
  const artifact = { artifact_id: id, width: 1, height: 1, files: { image: file } };
  const priorCrop = `/api/v1/tools/render-image/${"b".repeat(32)}/top.png`;
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1xkAAAAASUVORK5CYII=";
  const report = [
    '研究 **摘要**，<mark>已复核</mark>。',
    '<table><caption>期间对比</caption><tr><th>季度</th><td>第三季度</td></tr></table>',
    '```html\n<h3>利润明细</h3><ul><li>经营利润</li></ul>\n```',
    `![季度走势](${file})`,
    `历史截图 <img src="${priorCrop}" alt="上次的截取区域">。`,
    `<img src="data:image/png;base64,${png}" alt="内嵌图">`,
    '![市场快照](https://images.example.test/chart.png)',
    '<script type="application/json">{"unused":true}</script><style>p { color: red }</style><iframe title="unused"></iframe>',
    '- [x] 复核完成',
    '```js\nconst value = 1;\n  value + 2;\n```',
    '```finance-chart\n{"title":"趋势图","series":[{"symbol":"TEST","points":[["Q1",1],["Q2",2]]}]}\n```',
  ].join("\n\n");
  const question = "<strong>按季度展示</strong>";
  const stream = `${origin}/api/v1/agent/stream`;
  const download = `${origin}/api/v1/tools/render-image/${id}/image.png`;
  const remote = "https://images.example.test/chart.png";
  const servePrivateImage = (route) => {
    assert.equal(route.request().headers().authorization, "Bearer fixture");
    return route.fulfill({ contentType: "image/png", body: Buffer.from(png, "base64") });
  };
  await page.route(download, servePrivateImage);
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
      assert.equal(await content.locator("img").count(), 4);
      for (const img of await content.locator("img").all()) {
        await img.scrollIntoViewIfNeeded();
        assert.equal(await img.evaluate(async (el) => { await el.decode(); return el.naturalWidth; }), 1);
      }
    }
  } finally {
    for (const pattern of [stream, download, remote, `${origin}${priorCrop}`]) await page.unroute(pattern);
    Object.assign(session, saved);
  }
}
