import assert from "node:assert/strict";
import { test } from "node:test";
import { planBlockImageArtifacts } from "../src/components/chat/chat-markup.ts";
import type { RenderedImage } from "../src/types/app.ts";

function makeArtifact(char: string): RenderedImage {
  const id = char.repeat(32);
  return {
    artifact_id: id,
    width: 800,
    height: 1200,
    files: { image: `artifacts/renderings/${id}/image.png` },
  };
}

test("multi-block markdown assigns referenced artifact only once and never duplicates across blocks", () => {
  const first = makeArtifact("a");
  const blocks = [
    "第一段文字摘要。",
    `![季度走势](artifacts/renderings/${first.artifact_id}/image.png)`,
    "第三段结论分析。",
    "第四段风险提示。",
  ];

  const plan = planBlockImageArtifacts(blocks, [first]);

  assert.deepEqual(plan.unplacedImages, []);
  assert.deepEqual(plan.blockImages.map((items) => items.map((item) => item.artifact_id)), [
    [],
    [first.artifact_id],
    [],
    [],
  ]);
});

test("unreferenced artifacts are returned once in unplacedImages and ignored inside code blocks", () => {
  const first = makeArtifact("a");
  const second = makeArtifact("b");
  const blocks = [
    "结论如下。",
    `\`\`\`md\n![示例代码](artifacts/renderings/${first.artifact_id}/image.png)\n\`\`\``,
    `补充说明：<img src="/api/v1/tools/render-image/${second.artifact_id}/image.png" alt="图表">`,
  ];

  const plan = planBlockImageArtifacts(blocks, [first, second]);

  assert.deepEqual(plan.unplacedImages.map((item) => item.artifact_id), [first.artifact_id]);
  assert.deepEqual(plan.blockImages.map((items) => items.map((item) => item.artifact_id)), [
    [],
    [],
    [second.artifact_id],
  ]);
});

test("empty markdown still preserves image artifacts in unplacedImages", () => {
  const first = makeArtifact("c");
  const plan = planBlockImageArtifacts([], [first]);

  assert.deepEqual(plan.blockImages, []);
  assert.deepEqual(plan.unplacedImages, [first]);
});
