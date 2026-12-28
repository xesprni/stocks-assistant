"""文件写入工具

向工作空间中写入或创建文件，带有路径安全检查。
"""

import logging
from pathlib import Path
from typing import Any

from app.constants.tools import MAX_WORKSPACE_FILE_BYTES
from app.core.safe_fs import safe_write_text
from app.core.tools.base_tool import BaseTool, ToolResult
from app.core.tools.paths import resolve_workspace_path

logger = logging.getLogger("stocks-assistant.tools.write_file")


class WriteFileTool(BaseTool):
    name: str = "write_file"
    description: str = "Write content to a file in the workspace."
    params: dict = {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "File path relative to workspace"},
            "content": {"type": "string", "description": "Content to write"},
        },
        "required": ["path", "content"],
    }

    def __init__(self, workspace_dir: str = ".", config: dict | None = None):
        super().__init__()
        self.config = config or {}
        self.workspace_dir = Path(workspace_dir).resolve()

    def execute(self, params: dict[str, Any]) -> ToolResult:
        path = params.get("path", "").strip()
        content = params.get("content", "")
        if not path:
            return ToolResult.fail("Error: path is required")
        try:
            file_path = resolve_workspace_path(self.workspace_dir, path)
            rel_path = file_path.relative_to(self.workspace_dir)
            # 经 dir_fd + O_NOFOLLOW 写入普通文件，阻止软链接重定向写越界。
            safe_write_text(
                self.workspace_dir,
                rel_path,
                content,
                max_bytes=MAX_WORKSPACE_FILE_BYTES,
                create_parents=True,
                mode=0o644,
            )
            return ToolResult.success(f"Written {len(content)} chars to {path}")
        except (ValueError, PermissionError) as exc:
            return ToolResult.fail(str(exc))
        except Exception as e:
            return ToolResult.fail(f"Error writing file: {e}")
