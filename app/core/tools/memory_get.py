"""记忆文件读取工具

读取工作空间中的记忆文件（MEMORY.md、memory/、knowledge/ 目录下的 Markdown 文件）。
"""

from pathlib import Path

from app.constants.memory import MAX_MEMORY_FILE_BYTES, MEMORY_ALLOWED_SUFFIXES
from app.core.safe_fs import resolve_within_root, safe_read_text, validate_relative_path
from app.core.tools.base_tool import BaseTool, ToolResult
from app.core.tools.call_context import ToolCallContext


class MemoryGetTool(BaseTool):
    read_only = True
    name: str = "memory_get"
    description: str = (
        "Read cited content from memory or knowledge files. "
        "Use after memory_search when a result snippet is relevant but insufficient, especially to inspect the exact cited line range."
    )
    params: dict = {
        "type": "object",
        "properties": {
            "path": {
                "type": "string",
                "description": "Relative path returned by memory_search, e.g. 'MEMORY.md' or 'memory/2026-01-01.md'",
            },
            "start_line": {
                "type": "integer",
                "description": "Start line (default: 1)",
                "default": 1,
            },
            "num_lines": {"type": "integer", "description": "Number of lines to read"},
        },
        "required": ["path"],
    }

    def __init__(self, memory_manager=None, user_id: str | None = None):
        super().__init__()
        self.memory_manager = memory_manager
        self.user_id = user_id

    def execute(self, params: dict) -> ToolResult:
        return self.invoke(params, ToolCallContext.from_legacy_tool(self))

    def _resolve_target(
        self, workspace_dir: Path, raw_path: str, effective_user_id: str | None
    ) -> tuple[Path, Path, str]:
        """先规范化并按最终路径校验边界，阻止 ../ 与符号链接读取工作区密钥或其他用户文件。"""
        rel = validate_relative_path(raw_path)
        rel_str = rel.as_posix()
        if (
            not rel_str.startswith("memory/")
            and not rel_str.startswith("knowledge/")
            and rel_str != "MEMORY.md"
        ):
            rel = Path("memory") / rel
            rel_str = rel.as_posix()

        workspace_resolved = workspace_dir.resolve()
        if effective_user_id:
            if any(sep in effective_user_id for sep in ("/", "\\", "..")):
                raise PermissionError("Invalid user memory scope")
            user_root = (workspace_resolved / "memory" / "users" / effective_user_id).resolve()
            if not user_root.is_relative_to(workspace_resolved / "memory" / "users"):
                raise PermissionError("Invalid user memory scope")
            resolved_candidate = (workspace_resolved / rel).resolve()
            if not resolved_candidate.is_relative_to(user_root):
                raise PermissionError("Error: memory path is outside the current user's memory")
            sub_rel = resolved_candidate.relative_to(user_root)
            resolved, canonical_sub = resolve_within_root(
                user_root, sub_rel, allowed_suffixes=MEMORY_ALLOWED_SUFFIXES
            )
            return user_root, canonical_sub, resolved.relative_to(workspace_resolved).as_posix()

        resolved, canonical_rel = resolve_within_root(
            workspace_resolved, rel, allowed_suffixes=MEMORY_ALLOWED_SUFFIXES
        )
        canonical_str = canonical_rel.as_posix()
        # 共享/未限定用户模式下也只允许读取 MEMORY.md、memory/ 或 knowledge/ 中的 Markdown 文件。
        if canonical_str == "MEMORY.md":
            return workspace_resolved, Path("MEMORY.md"), canonical_str
        for subdir in ("memory", "knowledge"):
            allowed_root = (workspace_resolved / subdir).resolve()
            if resolved.is_relative_to(allowed_root):
                return allowed_root, resolved.relative_to(allowed_root), canonical_str
        raise PermissionError("Error: path outside allowed memory directories")

    def invoke(self, params: dict, context: ToolCallContext) -> ToolResult:
        mgr = self.memory_manager or context.memory_manager
        if not mgr:
            return ToolResult.fail("Memory not initialized")
        path = params.get("path")
        if not path or not isinstance(path, str):
            return ToolResult.fail("Error: path is required")
        try:
            workspace_dir = mgr.config.get_workspace()
            effective_user_id = self.user_id or context.user_id or mgr.owner_user_id
            allowed_root, sub_rel, display_path = self._resolve_target(
                workspace_dir, path, effective_user_id
            )
            content = safe_read_text(
                allowed_root,
                sub_rel,
                max_bytes=MAX_MEMORY_FILE_BYTES,
                allowed_suffixes=MEMORY_ALLOWED_SUFFIXES,
            )
            lines = content.split("\n")
            start_line = max(1, params.get("start_line", 1))
            start_idx = start_line - 1
            num_lines = params.get("num_lines")
            selected = lines[start_idx : start_idx + num_lines] if num_lines else lines[start_idx:]
            output = (
                f"File: {display_path}\nLines: {start_line}-{start_line + len(selected) - 1} (total: {len(lines)})\n\n"
                + "\n".join(selected)
            )
            return ToolResult.success(output)
        except FileNotFoundError:
            return ToolResult.fail(f"Error: file not found: {path}")
        except (PermissionError, ValueError) as e:
            msg = str(e)
            return ToolResult.fail(msg if msg.startswith("Error:") else f"Error: {msg}")
        except Exception as e:
            return ToolResult.fail(f"Error reading memory file: {e}")
