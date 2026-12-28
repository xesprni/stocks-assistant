"""MCP 图文结果通过真实适配器进入聊天，传输替身只提供内存数据。"""

import base64
import io
import json
from unittest.mock import AsyncMock

import pytest
from mcp.types import CallToolResult, ImageContent, TextContent
from PIL import Image

from app.constants.mcp import MAX_MCP_RESULT_IMAGES
from app.core.agent.executor import AgentStreamExecutor
from app.core.tools.mcp.mcp_tool import MCPManager, MCPToolAdapter
from app.core.tools.render_artifacts import rendered_image_path


def image_block(format="PNG"):
    data = io.BytesIO()
    Image.new("RGB", (7, 3), "teal").save(data, format=format)
    return ImageContent(
        type="image",
        mimeType=f"image/{format.lower()}",
        data=base64.b64encode(data.getvalue()).decode(),
    )


@pytest.fixture
def image_call(tmp_path):
    manager = MCPManager({}, workspace_dir=str(tmp_path))
    session = AsyncMock()
    manager._sessions["reports"] = session
    tool = MCPToolAdapter("reports", "figure", "A figure", {}, manager)
    events = []
    executor = AgentStreamExecutor(None, None, "", [tool], on_event=events.append)

    def run(blocks, **kwargs):
        session.call_tool.return_value = CallToolResult(content=blocks, **kwargs)
        return executor._execute_tool({"id": "report", "name": tool.name, "arguments": {}})

    try:
        yield run, events
    finally:
        manager.close_sync()


@pytest.mark.parametrize("with_text", [False, True])
def test_mcp_images_are_downloadable_private_artifacts(image_call, tmp_path, with_text):
    run, events = image_call
    png, jpeg = image_block(), image_block("JPEG")
    blocks: list[ImageContent | TextContent] = [png, jpeg]
    if with_text:
        blocks.insert(1, TextContent(type="text", text="Report caption"))
    result = run(blocks)
    assert result["status"] == "success"
    artifacts = result["rendered_images"]
    assert len(artifacts) == 2
    assert result["result"] == (
        "Report caption" if with_text else [item["files"]["image"] for item in artifacts]
    )
    assert events[-1]["data"]["rendered_images"] == artifacts
    public = json.dumps([result, events])
    for item, block in zip(artifacts, [png, jpeg], strict=True):
        assert block.data not in public
        path = rendered_image_path(str(tmp_path), item["artifact_id"], "image.png")
        assert path == tmp_path / item["files"]["image"]
        with Image.open(path) as picture:
            assert picture.format == "PNG" and picture.size == (item["width"], item["height"]) == (
                7,
                3,
            )


def test_invalid_mcp_batch_leaves_no_published_images(image_call, tmp_path):
    run, events = image_call
    png = image_block()
    result = run([png, png.model_copy(update={"mimeType": "image/jpeg"})])
    assert result["status"] == "error" and "MIME" in result["result"]
    assert not result["rendered_images"]
    assert list((tmp_path / "artifacts/renderings").iterdir()) == []
    assert png.data not in json.dumps(events)
    assert run([png] * (MAX_MCP_RESULT_IMAGES + 1))["status"] == "error"


def test_mcp_errors_omit_image_bytes_and_structured_only_success_keeps_fields(image_call):
    run, events = image_call
    png = image_block()
    result = run([png], isError=True)
    assert result["status"] == "error" and png.data not in json.dumps([events, result])
    assert run([], structuredContent={"rows": 2})["result"] == {"rows": 2}
