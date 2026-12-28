"""Bash 命令执行工具

允许 Agent 执行 shell 命令，带有安全限制和输出截断。
"""

import logging
import math
import os
import selectors
import signal
import subprocess
import time
from pathlib import Path
from typing import Any

from app.constants.tools import (
    BASH_MAX_FILE_BYTES,
    SHELL_MAX_TIMEOUT_SECONDS,
)
from app.constants.tools import (
    MAX_BYTES as MAX_BYTES,
)
from app.constants.tools import (
    MAX_LINES as MAX_LINES,
)
from app.core.tools.base_tool import BaseTool, ToolResult
from app.core.tools.call_context import AgentCancelledError, ToolCallContext
from app.core.tools.process_sandbox import sandboxed_argv

logger = logging.getLogger("stocks-assistant.tools.bash")


class BashTool(BaseTool):
    name: str = "bash"
    description: str = (
        "Execute a bash command. Returns stdout/stderr. Output truncated to last 500 lines or 30KB. "
        "Each call starts a new shell in the configured workspace: cd and environment changes "
        "do not persist between calls, but files saved in the workspace do. Save reusable "
        "artifacts there instead of temporary directories. "
        "For static chart/report images, follow image_rendering_policy and use render_image when "
        "available; do not default to Python/Matplotlib/Pillow or screenshot scripts, including "
        "scripts just to prepare the HTML. Data processing and calculations are still appropriate. "
        "A user-requested plotting script or different rendering workflow remains supported."
    )
    params: dict = {
        "type": "object",
        "properties": {
            "command": {"type": "string", "description": "Bash command to execute"},
            "timeout": {"type": "integer", "description": "Timeout in seconds (default: 30)"},
        },
        "required": ["command"],
    }

    def __init__(self, config: dict | None = None):
        super().__init__()
        self.config = config or {}
        self.cwd = self.config.get("cwd", os.getcwd())
        self.default_timeout = self.config.get("timeout", 30)

    def execute(self, params: dict[str, Any]) -> ToolResult:
        return self.invoke(params, ToolCallContext.from_legacy_tool(self))

    def invoke(self, params: dict[str, Any], context: ToolCallContext) -> ToolResult:
        command = params.get("command", "").strip()
        try:
            timeout = float(params.get("timeout", self.default_timeout))
            if not math.isfinite(timeout) or timeout <= 0 or timeout > SHELL_MAX_TIMEOUT_SECONDS:
                raise ValueError
        except (TypeError, ValueError):
            return ToolResult.fail("Error: timeout must be a finite positive number")
        if not command:
            return ToolResult.fail("Error: command is required")
        process = None
        try:
            context.raise_if_cancelled()
            cwd = str(Path(self.cwd).resolve(strict=True))
            argv = sandboxed_argv(["/bin/bash", "--noprofile", "--norc", "-c", command], cwd)
            cpu_limit = max(1, int(math.ceil(timeout)) + 5)

            def _apply_child_limits() -> None:
                if os.name != "posix":
                    return
                try:
                    import resource

                    resource.setrlimit(resource.RLIMIT_CPU, (cpu_limit, cpu_limit))
                    resource.setrlimit(
                        resource.RLIMIT_FSIZE, (BASH_MAX_FILE_BYTES, BASH_MAX_FILE_BYTES)
                    )
                except (ImportError, OSError, ValueError):
                    pass

            process = subprocess.Popen(
                argv,
                cwd=cwd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                env={"HOME": cwd, "PATH": "/usr/bin:/bin", "LANG": "C"},
                start_new_session=True,
                preexec_fn=_apply_child_limits if os.name == "posix" else None,
            )
            deadline = time.monotonic() + timeout
            retained = bytearray()
            total = 0
            assert process.stdout
            with process.stdout, selectors.DefaultSelector() as selector:
                selector.register(process.stdout, selectors.EVENT_READ)
                while True:
                    context.raise_if_cancelled()
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise subprocess.TimeoutExpired(command, timeout)
                    if not selector.select(min(remaining, 0.1)):
                        continue
                    chunk = os.read(process.stdout.fileno(), MAX_BYTES)
                    if not chunk:
                        break
                    total += len(chunk)
                    retained.extend(chunk)
                    del retained[:-MAX_BYTES]
            process.wait(timeout=max(0, deadline - time.monotonic()))
            output = retained.decode("utf-8", "replace")
            lines = output.splitlines(keepends=True)
            output = "".join(lines[-MAX_LINES:])
            if total > MAX_BYTES or len(lines) > MAX_LINES:
                output += "\n[Truncated output]"
            if process.returncode != 0:
                return ToolResult.fail({"output": output, "exit_code": process.returncode})
            return ToolResult.success({"output": output, "exit_code": process.returncode})
        except AgentCancelledError:
            raise
        except subprocess.TimeoutExpired:
            return ToolResult.fail(f"Command timed out after {timeout}s")
        except Exception as e:
            return ToolResult.fail(f"Error: {e}")

        finally:
            if process is not None:
                _stop_process_group(process)


def _stop_process_group(process: subprocess.Popen) -> None:
    """停止整个 shell 进程组，避免只杀 shell 后遗留继续写文件的子进程。"""
    try:
        if os.name == "posix":
            os.killpg(process.pid, signal.SIGTERM)
        else:
            process.terminate()
    except ProcessLookupError:
        pass
    try:
        process.wait(timeout=0.3)
    except subprocess.TimeoutExpired:
        pass
    finally:
        # shell 可能先退出但其子进程忽略 TERM；即便主进程已完成也回收整个组。
        try:
            if os.name == "posix":
                os.killpg(process.pid, signal.SIGKILL)
            elif process.poll() is None:
                process.kill()
        except ProcessLookupError:
            pass
        process.wait()
