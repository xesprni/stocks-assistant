"""文件读取工具

从工作空间中读取指定文件的内容，支持行号范围和路径安全检查。
"""

import logging
from pathlib import Path
from typing import Any

from app.constants.tools import MAX_WORKSPACE_FILE_BYTES
from app.core.safe_fs import safe_read_text
from app.core.tools.base_tool import BaseTool, ToolResult
from app.core.tools.paths import resolve_workspace_path

logger = logging.getLogger("stocks-assistant.tools.read_file")


class ReadFileTool(BaseTool):
    read_only = True
    name: str = "read_file"
    description: str = "Read file content from workspace. Returns content with line numbers."
    params: dict = {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "File path relative to workspace"},
            "start_line": {"type": "integer", "description": "Start line (default: 1)"},
            "num_lines": {
                "type": "integer",
                "description": "Number of lines to read (default: all)",
            },
        },
        "required": ["path"],
    }

    def __init__(self, workspace_dir: str = ".", config: dict | None = None):
        super().__init__()
        self.config = config or {}
        self.workspace_dir = Path(workspace_dir).resolve()

    def execute(self, params: dict[str, Any]) -> ToolResult:
        path = params.get("path", "").strip()
        if not path:
            return ToolResult.fail("Error: path is required")
        start_line = params.get("start_line", 1)
        num_lines = params.get("num_lines")
        try:
            file_path = resolve_workspace_path(self.workspace_dir, path)
            rel_path = file_path.relative_to(self.workspace_dir)
            # 经 dir_fd + O_NOFOLLOW | O_NONBLOCK 读取普通文件，阻止软链接与管道阻塞。
            content = safe_read_text(
                self.workspace_dir, rel_path, max_bytes=MAX_WORKSPACE_FILE_BYTES
            )
        except FileNotFoundError:
            return ToolResult.fail(f"Error: file not found: {path}")
        except (ValueError, PermissionError) as exc:
            return ToolResult.fail(str(exc))
        except Exception as e:
            return ToolResult.fail(f"Error reading file: {e}")

        lines = content.split("\n")
        start_idx = max(0, start_line - 1)
        selected = lines[start_idx : start_idx + num_lines] if num_lines else lines[start_idx:]
        result = "\n".join(f"{start_idx + i + 1}: {line}" for i, line in enumerate(selected))
        return ToolResult.success(
            f"File: {path} (lines {start_idx + 1}-{start_idx + len(selected)} of {len(lines)})\n\n{result}"
        )
