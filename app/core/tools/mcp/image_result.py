"""将 MCP 图片结果投影为当前用户可预览的 PNG 引用。"""

import base64
import io
from collections.abc import Callable
from contextlib import ExitStack
from pathlib import Path

from mcp.types import CallToolResult, ImageContent, TextContent
from PIL import Image, ImageOps

from app.constants.mcp import MAX_MCP_RESULT_IMAGES
from app.constants.tools import MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS
from app.core.rendering.raster import inspect_raster
from app.core.tools.base_tool import ToolResult
from app.core.tools.render_artifacts import new_image_artifact
from app.schemas.image_models import ImageArtifact


def mcp_image_result(
    result: CallToolResult, workspace: Path | None, check_cancelled: Callable[[], None]
) -> ToolResult:
    if workspace is None:
        raise ValueError("MCP image results require a workspace")
    images = [item for item in result.content if isinstance(item, ImageContent)]
    if len(images) > MAX_MCP_RESULT_IMAGES:
        raise ValueError("MCP result contains too many images")

    remaining_bytes = remaining_output = MAX_IMAGE_BYTES
    remaining_pixels = MAX_IMAGE_PIXELS
    artifacts: list[ImageArtifact] = []
    # 全批共用大小与像素预算；后续图片无效或调用取消时，一并丢弃暂存文件。
    with ExitStack() as pending:
        for item in images:
            check_cancelled()
            if item.mimeType not in {"image/png", "image/jpeg"}:
                raise ValueError("MCP image preview supports PNG and JPEG")
            if len(item.data) > ((remaining_bytes + 2) // 3) * 4:
                raise ValueError("MCP images exceed the size limit")
            try:
                data = base64.b64decode(item.data, validate=True)
            except ValueError:
                raise ValueError("MCP image contains invalid base64") from None
            remaining_bytes -= len(data)
            if remaining_bytes < 0:
                raise ValueError("MCP images exceed the size limit")
            image = inspect_raster(data, remaining_pixels)
            if image.mime_type != item.mimeType:
                raise ValueError("MCP image content does not match its MIME type")
            width, height = image.width, image.height
            remaining_pixels -= width * height
            work, final = pending.enter_context(new_image_artifact(workspace))
            target = work / "image.png"
            if image.mime_type == "image/png":
                target.write_bytes(data)
            else:
                with Image.open(io.BytesIO(data)) as original:
                    picture = ImageOps.exif_transpose(original).convert("RGB")
                    width, height = picture.size
                    picture.save(target, format="PNG")
            remaining_output -= target.stat().st_size
            if remaining_output < 0:
                raise ValueError("MCP image previews exceed the size limit")
            path = (final / target.name).relative_to(workspace.resolve()).as_posix()
            artifacts.append(
                ImageArtifact(
                    artifact_id=final.name, width=width, height=height, files={"image": path}
                )
            )
        check_cancelled()

    # 保留同行文字，二进制仅存私有目录；模型、SSE、追踪和会话共用同一组引用。
    text = "\n".join(item.text for item in result.content if isinstance(item, TextContent))
    return ToolResult.success(
        text or [item.files["image"] for item in artifacts],
        ext_data={"rendered_images": artifacts},
    )
