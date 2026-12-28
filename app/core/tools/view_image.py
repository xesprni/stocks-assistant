"""读取用户工作空间中的图片，供视觉模型实际检查渲染结果。"""

from __future__ import annotations

import base64
from pathlib import Path
from typing import Any

from app.constants.tools import (
    MAX_IMAGE_BYTES as MAX_IMAGE_BYTES,
)
from app.constants.tools import (
    MAX_IMAGE_PIXELS as MAX_IMAGE_PIXELS,
)
from app.core.rendering.raster import read_workspace_image
from app.core.tools.base_tool import BaseTool, ToolResult


class ViewImageTool(BaseTool):
    read_only = True
    name = "view_image"
    description = (
        "View a PNG or JPEG in your workspace using the current model's vision capability. "
        "Use after render_image to inspect the final image and its top/middle/bottom crops. "
        "Requires an image-capable model; reading metadata alone is not a visual inspection."
    )
    params = {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "Image path relative to your workspace"},
        },
        "required": ["path"],
        "additionalProperties": False,
    }

    def __init__(self, workspace_dir: str = "."):
        super().__init__()
        self.workspace_dir = Path(workspace_dir).expanduser().resolve()

    def execute(self, params: dict[str, Any]) -> ToolResult:
        path = params.get("path")
        if not isinstance(path, str) or not path.strip():
            return ToolResult.fail("path must be a non-empty string")
        try:
            relative_path, image = read_workspace_image(
                self.workspace_dir, path.strip(), MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS
            )
            return ToolResult.success(
                {
                    "path": relative_path,
                    "mime_type": image.mime_type,
                    "width": image.width,
                    "height": image.height,
                    "size_bytes": len(image.data),
                    "instruction": "Inspect the attached image visually before reporting findings.",
                },
                # 图片只沿模型私有通道传递，公共工具事件只保留上面的元数据。
                ext_data={
                    "image_blocks": [
                        {
                            "type": "image",
                            "source_path": relative_path,
                            "source": {
                                "type": "base64",
                                "media_type": image.mime_type,
                                "data": base64.b64encode(image.data).decode("ascii"),
                            },
                        }
                    ]
                },
            )
        except (OSError, RuntimeError, ValueError) as exc:
            return ToolResult.fail(f"Cannot view image: {exc}")
