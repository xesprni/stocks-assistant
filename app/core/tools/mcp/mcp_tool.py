"""MCP（Model Context Protocol）工具适配器。

将外部 MCP 服务器提供的工具包装为内部 BaseTool 实例，
支持 streamable_http、SSE、stdio 三种传输模式及 OAuth 鉴权。
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import shutil
import threading
import time
from pathlib import Path
from typing import Any

from mcp.types import CallToolResult, ImageContent

from app.core.tools.base_tool import BaseTool, ToolResult
from app.core.tools.call_context import AgentCancelledError, CancellationSignal, ToolCallContext
from app.core.tools.mcp.config import (
    LEGACY_SSE_TRANSPORT,
    STANDARD_HTTP_TRANSPORT,
    STDIO_TRANSPORT,
    is_mcp_server_enabled,
    normalize_mcp_servers,
    normalize_transport,
)
from app.core.tools.mcp.errors import (
    format_call_tool_error_result,
    format_tool_error,
)
from app.core.tools.mcp.image_result import mcp_image_result
from app.core.tools.mcp.oauth import MCPOAuthMixin
from app.core.tools.mcp.token_store import MCPTokenStore
from app.core.tools.process_sandbox import sandboxed_argv

logger = logging.getLogger("stocks-assistant.mcp")


class MCPToolAdapter(BaseTool):
    """将单个 MCP 服务器工具包装为 BaseTool 实例。

    每个工具对应 MCP 服务器中的一个可调用工具。
    """

    name: str = "mcp_tool"
    description: str = "MCP tool adapter"
    params: dict = {"type": "object", "properties": {}}

    def __init__(
        self,
        server_name: str,
        tool_name: str,
        tool_description: str,
        tool_schema: dict,
        manager: MCPManager,
    ):
        super().__init__()
        self.server_name = server_name
        self.tool_name = tool_name
        # 工具名格式： mcp_{server_name}_{tool_name}
        self.name = f"mcp_{server_name}_{tool_name}"
        self.description = tool_description
        self.params = tool_schema.get("inputSchema", {"type": "object", "properties": {}})
        self._manager = manager
        self.admin_only = (
            getattr(manager, "server_configs", {}).get(server_name, {}).get("transport")
            == STDIO_TRANSPORT
        )

    def execute(self, params: dict) -> ToolResult:
        return self.invoke(params, ToolCallContext.from_legacy_tool(self))

    def invoke(self, params: dict, context: ToolCallContext) -> ToolResult:
        try:
            context.raise_if_cancelled()
            if context.cancel_event is None:
                result = self._manager.call_tool_sync(self.server_name, self.tool_name, params)
            else:
                result = self._manager.call_tool_sync(
                    self.server_name, self.tool_name, params, cancel_event=context.cancel_event
                )
            if isinstance(result, CallToolResult):
                # 解码在调用线程完成，避免阻塞所有 MCP 连接共用的事件循环。
                return mcp_image_result(
                    result, self._manager.workspace_dir, context.raise_if_cancelled
                )
            return ToolResult.success(result)
        except AgentCancelledError:
            raise
        except Exception as e:
            error = self._manager._format_tool_error(e)
            logger.warning(
                "MCP tool '%s' on server '%s' failed: %s",
                self.tool_name,
                self.server_name,
                error,
            )
            logger.debug("MCP tool exception detail", exc_info=True)
            return ToolResult.fail(f"MCP tool error: {error}")


class MCPManager(MCPOAuthMixin):
    """管理所有 MCP 服务器连接并内居已发现工具。

    内部在一个独立守护线程上运行一个持久异步事件循环，
    以实现长连接和工具调用。对外提供同步接口。
    """

    def _format_tool_error(self, exc: BaseException) -> str:
        return format_tool_error(exc)

    def _format_call_tool_error_result(self, result: Any) -> str:
        return format_call_tool_error_result(result)

    def __init__(
        self,
        server_configs: dict[str, dict[str, Any]],
        workspace_dir: str | None = None,
        tool_timeout_seconds: float = 60.0,
        user_id: str | None = None,
    ):
        # 对配置字典进行归一化处理
        self.server_configs = normalize_mcp_servers(server_configs)
        self.tool_timeout_seconds = self._normalize_tool_timeout(tool_timeout_seconds)
        # 持久化令牌存储（传入 workspace_dir 时启用）
        self._token_store = MCPTokenStore(workspace_dir, user_id=user_id) if workspace_dir else None
        self.user_id = user_id
        self.workspace_dir = Path(workspace_dir).expanduser() if workspace_dir else None
        # 已发现工具映射：工具全名 -> MCPToolAdapter
        self.tools: dict[str, MCPToolAdapter] = {}
        # 已建立的客户端会话：服务器名 -> ClientSession
        self._sessions: dict[str, Any] = {}
        # 连接错误信息：服务器名 -> 错误描述
        self._errors: dict[str, str] = {}
        # 连接状态：服务器名 -> connecting/connected/disconnected/error/auth_required
        self._states: dict[str, str] = {}
        # 各服务器异步连接任务
        self._tasks: dict[str, asyncio.Task] = {}
        # 各服务器连接超时监控任务
        self._timeout_tasks: dict[str, asyncio.Task] = {}
        # 后台连接/重连调度 Future
        self._background_futures: list[Any] = []
        # 用于优雅关闭连接的停止事件
        self._stop_events: dict[str, asyncio.Event] = {}
        # OAuth Client Credentials 令牌缓存：服务器名 -> (token, 过期时间戳)
        self._oauth_tokens: dict[str, tuple[str, float]] = {}
        # OAuth Authorization Code 登录令牌：服务器名 -> OAuthToken
        self._oauth_login_tokens: dict[str, Any] = {}
        # OAuth 已注册客户端信息
        self._oauth_client_infos: dict[str, Any] = {}
        # 待用户打开的 OAuth 授权 URL
        self._oauth_authorization_urls: dict[str, str] = {}
        # 等待 OAuth 授权 URL 就绪的 Future
        self._oauth_authorization_ready: dict[str, asyncio.Future] = {}
        # 等待 OAuth 回调的 Future
        self._oauth_callback_futures: dict[str, asyncio.Future] = {}
        # 后台异步事件循环
        self._loop: asyncio.AbstractEventLoop | None = None
        # 运行事件循环的守护线程
        self._thread: threading.Thread | None = None
        # 保护共享状态的可重入锁
        self._lock = threading.RLock()
        # 启动时从磁盘恢复令牌
        if self._token_store:
            self._token_store.bind_destinations(self.server_configs)
        self._restore_tokens()

    # ------------------------------------------------------------------ loop

    def _ensure_loop(self) -> asyncio.AbstractEventLoop:
        """确保后台事件循环已启动，双检加锁防止并发冷启动泄漏多余线程。"""
        loop = self._loop
        if loop and loop.is_running():
            return loop
        with self._lock:
            loop = self._loop
            if loop and loop.is_running():
                return loop
            ready = threading.Event()

            def run_loop():
                new_loop = asyncio.new_event_loop()
                asyncio.set_event_loop(new_loop)
                self._loop = new_loop
                ready.set()
                new_loop.run_forever()
                new_loop.close()

            self._thread = threading.Thread(target=run_loop, name="mcp-manager-loop", daemon=True)
            self._thread.start()
            ready.wait(timeout=5)
            if not self._loop:
                raise RuntimeError("failed to start MCP event loop")
            return self._loop

    def _run_sync(self, coro, timeout: float | None = None):
        """在后台循环中运行异步协程，并同步等待结果（限时可选）。"""
        loop = self._ensure_loop()
        future = asyncio.run_coroutine_threadsafe(coro, loop)
        return future.result(timeout=timeout)

    def _run_background(self, coro, label: str):
        """在后台循环中调度协程，不等待结果。"""
        loop = self._ensure_loop()
        future = asyncio.run_coroutine_threadsafe(coro, loop)
        with self._lock:
            self._background_futures.append(future)

        def log_result(done):
            with self._lock:
                if done in self._background_futures:
                    self._background_futures.remove(done)
            if done.cancelled():
                return
            try:
                done.result()
            except Exception as exc:
                logger.warning("%s failed: %s", label, exc)

        future.add_done_callback(log_result)
        return future

    # ------------------------------------------------------------------ public

    def connect_all_sync(self, wait: bool = False, timeout: float | None = None):
        """同步地对所有已配置的 MCP 服务器发起连接。wait=True 时限时等待连接就绪。"""
        return self._run_sync(self.connect_all(wait=wait, timeout=timeout), timeout=timeout)

    def connect_all_background(self, wait: bool = False, timeout: float | None = None):
        """后台发起所有 MCP 服务器连接，不阻塞调用方。"""
        with self._lock:
            for name, config in self.server_configs.items():
                self._states[name] = "connecting" if is_mcp_server_enabled(config) else "disabled"
                self._errors.pop(name, None)
        return self._run_background(
            self.connect_all(wait=wait, timeout=timeout),
            "Background MCP connection",
        )

    def _replace_servers(self, configs: dict[str, dict[str, Any]]) -> None:
        updated = normalize_mcp_servers(configs)
        with self._lock:
            if self.server_configs != updated:
                self._oauth_tokens.clear()
                self._oauth_login_tokens.clear()
                self._oauth_client_infos.clear()
                self.server_configs = updated
                if self._token_store:
                    self._token_store.bind_destinations(updated)
                    self._restore_tokens()

    def reconnect_sync(
        self,
        server_configs: dict[str, dict[str, Any]],
        wait: bool = False,
        timeout: float | None = None,
    ):
        """更新服务器配置并重新建立所有连接。"""
        self._replace_servers(server_configs)
        return self.connect_all_sync(wait=wait, timeout=timeout)

    def reconnect_background(
        self,
        server_configs: dict[str, dict[str, Any]],
        wait: bool = False,
        timeout: float | None = None,
    ):
        """后台更新服务器配置并重新连接，不阻塞调用方。"""
        self._replace_servers(server_configs)
        return self.connect_all_background(wait=wait, timeout=timeout)

    def close_sync(self):
        """同步关闭所有连接并停止后台事件循环。"""
        if not self._loop:
            return
        with self._lock:
            background_futures = list(self._background_futures)
        for future in background_futures:
            future.cancel()
        try:
            self._run_sync(self.close(), timeout=5)
        except Exception:
            logger.warning("Timed out while closing MCP manager")
        finally:
            if self._loop and self._loop.is_running():
                self._loop.call_soon_threadsafe(self._loop.stop)

    def get_server_state(self, server_name: str) -> tuple[str, str | None, int, str | None]:
        """返回指定服务器的状态元组：(state, error_msg, tool_count, oauth_url)。"""
        with self._lock:
            prefix = f"mcp_{server_name}_"
            tools_count = sum(1 for name in self.tools if name.startswith(prefix))
            config = self.server_configs.get(server_name)
            if config is not None and not is_mcp_server_enabled(config):
                return "disabled", None, 0, None
            state = self._states.get(
                server_name,
                "connected" if server_name in self._sessions else "disconnected",
            )
            return (
                state,
                self._errors.get(server_name),
                tools_count,
                self._oauth_authorization_urls.get(server_name),
            )

    def call_tool_sync(
        self,
        server_name: str,
        tool_name: str,
        params: dict,
        *,
        cancel_event: CancellationSignal | None = None,
    ):
        """同步等待异步调用；本地取消不能保证远端副作用已回滚。"""
        timeout = self._get_tool_timeout(server_name)
        if cancel_event is None:
            return self._run_sync(
                self._call_tool(server_name, tool_name, params), timeout=timeout + 5
            )
        loop = self._ensure_loop()
        future = asyncio.run_coroutine_threadsafe(
            self._call_tool(server_name, tool_name, params), loop
        )
        deadline = time.monotonic() + timeout + 5
        try:
            while True:
                if cancel_event.is_set():
                    raise AgentCancelledError(
                        "MCP call cancelled; external effects may have completed"
                    )
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("MCP call timed out; external effects may have completed")
                try:
                    return future.result(timeout=min(0.1, remaining))
                except TimeoutError:
                    if future.done():
                        raise
        finally:
            if not future.done():
                future.cancel()

    def set_tool_timeout_seconds(self, timeout: float) -> None:
        """更新默认 MCP 工具调用超时，用于运行时配置热更新。"""
        self.tool_timeout_seconds = self._normalize_tool_timeout(timeout)

    def start_oauth_authorization_sync(
        self, server_name: str, redirect_uri: str, timeout: float = 20
    ) -> str:
        """为指定服务器启动 OAuth Authorization Code 授权流程，返回授权 URL。"""
        return self._run_sync(
            self.start_oauth_authorization(server_name, redirect_uri, timeout=timeout),
            timeout=timeout + 5,
        )

    def complete_oauth_callback_sync(
        self,
        server_name: str,
        code: str | None,
        state: str | None,
        error: str | None = None,
    ) -> None:
        """将 OAuth 回调参数注入持待的 Future，完成授权流程。"""
        return self._run_sync(self.complete_oauth_callback(server_name, code, state, error))

    def clear_oauth_credentials_sync(self, server_name: str) -> None:
        """停止指定服务器并清除 OAuth 相关缓存和持久化数据。"""
        return self._run_sync(self.clear_oauth_credentials(server_name))

    async def connect_all(self, wait: bool = False, timeout: float | None = None):
        """异步关闭并重建所有 MCP 服务器连接。"""
        await self.close()

        with self._lock:
            # 重置所有共享状态
            self.tools = {}
            self._sessions = {}
            self._errors = {}
            self._oauth_authorization_urls = {}
            self._states = {
                name: "disconnected" if is_mcp_server_enabled(config) else "disabled"
                for name, config in self.server_configs.items()
            }

        for server_name, config in self.server_configs.items():
            if not is_mcp_server_enabled(config):
                continue
            try:
                await self._connect_server(server_name, config, wait=wait, timeout=timeout)
            except Exception as e:
                error = self._format_connect_error(e)
                with self._lock:
                    self._errors[server_name] = error
                    self._states[server_name] = "error"
                logger.warning("Failed to connect MCP server '%s': %s", server_name, error)

    async def _connect_server(
        self,
        server_name: str,
        config: dict,
        wait: bool = False,
        timeout: float | None = None,
    ):
        """为单个 MCP 服务器创建异步连接任务。

        wait=True 时则限时异步等待连接就绪；
        否则后台启动一个连接超时监联任务。
        """
        if not is_mcp_server_enabled(config):
            await self._stop_server(server_name)
            with self._lock:
                self._errors.pop(server_name, None)
                self._states[server_name] = "disabled"
            return
        stop_event = asyncio.Event()
        ready: asyncio.Future = asyncio.get_running_loop().create_future()
        ready.add_done_callback(
            lambda future: future.exception() if not future.cancelled() else None
        )
        task = asyncio.create_task(self._run_server(server_name, config, stop_event, ready))
        with self._lock:
            self._tasks[server_name] = task
            self._stop_events[server_name] = stop_event
            self._states[server_name] = "connecting"
            self._errors.pop(server_name, None)
        connect_timeout = timeout or float(config.get("connect_timeout", 10))
        if wait:
            try:
                await asyncio.wait_for(ready, timeout=connect_timeout)
            except TimeoutError:
                with self._lock:
                    self._states[server_name] = "error"
                    self._errors[server_name] = (
                        f"MCP connection timed out after {connect_timeout:.0f}s"
                    )
                task.cancel()
        else:
            # 默认异步连接：后台启动超时监联协程
            timeout_task = asyncio.create_task(
                self._connection_timeout(server_name, ready, task, connect_timeout)
            )
            with self._lock:
                old_timeout_task = self._timeout_tasks.get(server_name)
                if old_timeout_task and not old_timeout_task.done():
                    old_timeout_task.cancel()
                self._timeout_tasks[server_name] = timeout_task

    async def _stop_server(self, server_name: str):
        """优雅停止指定服务器的连接任务，并清理其相关状态。"""
        stop_event = self._stop_events.pop(server_name, None)
        task = self._tasks.pop(server_name, None)
        timeout_task = self._timeout_tasks.pop(server_name, None)
        if stop_event:
            stop_event.set()
        if timeout_task and not timeout_task.done():
            timeout_task.cancel()
            await asyncio.gather(timeout_task, return_exceptions=True)
        if task:
            try:
                await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), timeout=3)
            except TimeoutError:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

        with self._lock:
            self._sessions.pop(server_name, None)
            for name in [name for name in self.tools if name.startswith(f"mcp_{server_name}_")]:
                self.tools.pop(name, None)
            self._oauth_authorization_urls.pop(server_name, None)
            ready = self._oauth_authorization_ready.pop(server_name, None)
            if ready and not ready.done():
                ready.cancel()
            callback = self._oauth_callback_futures.pop(server_name, None)
            if callback and not callback.done():
                callback.cancel()
            self._states[server_name] = "disconnected"

    async def _connection_timeout(
        self,
        server_name: str,
        ready: asyncio.Future,
        task: asyncio.Task,
        timeout: float,
    ):
        """异步连接超时监联：超时后将状态设为 error 并取消任务。"""
        try:
            await asyncio.sleep(timeout)
            if ready.done():
                return
            with self._lock:
                if self._states.get(server_name) == "connecting":
                    self._states[server_name] = "error"
                    self._errors[server_name] = f"MCP connection timed out after {timeout:.0f}s"
            if not ready.done():
                ready.set_exception(RuntimeError(f"MCP connection timed out after {timeout:.0f}s"))
            task.cancel()
        finally:
            try:
                current = asyncio.current_task()
            except RuntimeError:
                current = None
            with self._lock:
                if self._timeout_tasks.get(server_name) is current:
                    self._timeout_tasks.pop(server_name, None)

    async def _run_server(
        self,
        server_name: str,
        config: dict,
        stop_event: asyncio.Event,
        ready: asyncio.Future,
    ):
        """运行单个服务器连接入口，处理常规成功/失败及连接清理。"""
        try:
            await self._run_server_connection(server_name, config, stop_event, ready)
            if not ready.done():
                ready.set_result(None)
        except Exception as exc:
            error = self._format_connect_error(exc)
            with self._lock:
                self._errors[server_name] = error
                self._states[server_name] = "error"
                self._sessions.pop(server_name, None)
            authorization_ready = self._oauth_authorization_ready.get(server_name)
            if authorization_ready and not authorization_ready.done():
                authorization_ready.set_exception(RuntimeError(error))
            if not ready.done():
                ready.set_exception(RuntimeError(error))
            logger.warning("MCP connect error for '%s': %s", server_name, error)
        finally:
            with self._lock:
                self._sessions.pop(server_name, None)
                if self._states.get(server_name) == "connected":
                    self._states[server_name] = "disconnected"

    async def _run_server_connection(
        self,
        server_name: str,
        config: dict,
        stop_event: asyncio.Event,
        ready: asyncio.Future,
    ):
        """根据传输类型建立具体的 MCP 客户端连接并持续到 stop_event 被设置。"""
        transport = normalize_transport(config.get("transport"), config)
        if transport == STANDARD_HTTP_TRANSPORT:
            # 标准可流式 HTTP 连接
            from mcp.client.streamable_http import streamablehttp_client

            headers = await self._build_http_headers(server_name, config)
            auth = self._build_oauth_authorization_provider(server_name, config, ready)
            async with streamablehttp_client(config["url"], headers=headers or None, auth=auth) as (
                read,
                write,
                _get_session_id,
            ):
                await self._serve_session(server_name, read, write, stop_event, ready)
        elif transport == LEGACY_SSE_TRANSPORT:
            # 旧式 SSE 连接
            from mcp.client.sse import sse_client

            headers = await self._build_http_headers(server_name, config)
            auth = self._build_oauth_authorization_provider(server_name, config, ready)
            async with sse_client(config["url"], headers=headers or None, auth=auth) as (
                read,
                write,
            ):
                await self._serve_session(server_name, read, write, stop_event, ready)
        elif transport == STDIO_TRANSPORT:
            # 本地进程标准输入输出连接
            from mcp.client.stdio import StdioServerParameters, stdio_client

            if self.workspace_dir is None:
                raise ValueError("Local MCP servers require a workspace")
            # 给每个已批准的本地服务单独的数据目录，避免挂载应用数据库、密钥或其他用户文件。
            server_dir = (
                self.workspace_dir.resolve()
                / ".mcp-work"
                / hashlib.sha256(server_name.encode()).hexdigest()
            )
            server_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
            if server_dir.resolve() != server_dir:
                raise ValueError("Invalid MCP working directory")
            cwd = (server_dir / (config.get("cwd") or ".")).resolve()
            if not cwd.is_relative_to(server_dir):
                raise ValueError("MCP cwd must be inside its isolated server directory")
            command = config["command"]
            argv = sandboxed_argv(
                [shutil.which(command) or command, *config.get("args", [])], str(cwd)
            )
            # SDK 拼接少量默认环境；显式覆盖 HOME/PATH，仅传入管理员批准的附加变量。
            server_params = StdioServerParameters(
                command=argv[0],
                args=argv[1:],
                env={"PATH": "/usr/bin:/bin", **(config.get("env") or {}), "HOME": str(cwd)},
                cwd=str(cwd),
            )
            async with stdio_client(server_params) as (read, write):
                await self._serve_session(server_name, read, write, stop_event, ready)
        else:
            raise ValueError(f"unsupported MCP transport: {transport}")

    async def _serve_session(
        self,
        server_name: str,
        read: Any,
        write: Any,
        stop_event: asyncio.Event,
        ready: asyncio.Future[None],
    ) -> None:
        """Keep all transports on the same initialized-session lifecycle."""
        from mcp import ClientSession

        # session 必须在 transport 上下文内退出；先完成工具发现，再公布连接就绪。
        async with ClientSession(read, write) as session:
            await session.initialize()
            await self._discover_tools(server_name, session)
            with self._lock:
                self._sessions[server_name] = session
                self._states[server_name] = "connected"
                self._errors.pop(server_name, None)
            if not ready.done():
                ready.set_result(None)
            await stop_event.wait()

    def _format_connect_error(self, exc: BaseException) -> str:
        """将连接异常转换为简洁的错误描述字符串，对常见情况返回可读提示。"""

        def collect_messages(error: BaseException, seen: set[int]) -> list[str]:
            if id(error) in seen:
                return []
            seen.add(id(error))
            messages: list[str] = []
            if isinstance(error, BaseExceptionGroup):
                for item in error.exceptions:
                    messages.extend(collect_messages(item, seen))
            for linked in (getattr(error, "__cause__", None), getattr(error, "__context__", None)):
                if linked is not None:
                    messages.extend(collect_messages(linked, seen))
            message = str(error).strip()
            if message:
                messages.append(message)
            return messages

        messages = list(dict.fromkeys(collect_messages(exc, set())))
        message = "; ".join(messages) if messages else str(exc)
        lower = message.lower()
        if "401" in message or "unauthorized" in lower or "token" in lower:
            return "MCP authorization failed. Click Login to complete OAuth, or check the configured Bearer token."
        if "state parameter mismatch" in lower:
            return "MCP OAuth callback state mismatch. Restart OAuth login and try again."
        if "no pending oauth login" in lower:
            return message
        if "jsonrpcmessage" in lower or "non-json" in lower or "field required" in lower:
            return (
                "MCP server returned a non JSON-RPC response. Check the MCP URL and authorization."
            )
        if "unhandled errors in a taskgroup" in lower:
            return "MCP connection failed before the OAuth authorization URL was returned. Check the MCP URL and server authorization settings."
        if len(message) > 500:
            return message[:500] + "..."
        return message

    async def _discover_tools(self, server_name: str, session):
        """向 MCP 服务器查询工具列表，将发现的工具包装为 MCPToolAdapter 并更新注册表。"""
        if not is_mcp_server_enabled(self.server_configs.get(server_name)):
            with self._lock:
                for name in [name for name in self.tools if name.startswith(f"mcp_{server_name}_")]:
                    self.tools.pop(name, None)
                self._states[server_name] = "disabled"
            return
        result = await session.list_tools()
        discovered: dict[str, MCPToolAdapter] = {}
        for tool in result.tools:
            adapter = MCPToolAdapter(
                server_name=server_name,
                tool_name=tool.name,
                tool_description=tool.description or "",
                tool_schema={"inputSchema": tool.inputSchema}
                if hasattr(tool, "inputSchema")
                else {},
                manager=self,
            )
            discovered[adapter.name] = adapter
            logger.debug("Discovered MCP tool: %s", adapter.name)

        with self._lock:
            # 删除该服务器的旧工具，再写入新发现的工具
            for name in [name for name in self.tools if name.startswith(f"mcp_{server_name}_")]:
                self.tools.pop(name, None)
            self.tools.update(discovered)
        logger.info("Discovered %s MCP tool(s) from '%s'", len(discovered), server_name)

    async def _call_tool(self, server_name: str, tool_name: str, params: dict):
        """异步调用指定服务器的工具，解析并返回文本内容或对象数据。"""
        session = self._sessions.get(server_name)
        if not session:
            raise RuntimeError(f"MCP server '{server_name}' is not connected")
        timeout = self._get_tool_timeout(server_name)
        try:
            result = await asyncio.wait_for(session.call_tool(tool_name, params), timeout=timeout)
        except TimeoutError as exc:
            raise RuntimeError(
                f"MCP tool '{tool_name}' on server '{server_name}' timed out after {timeout:g}s"
            ) from exc
        if getattr(result, "isError", False):
            detail = self._format_call_tool_error_result(result)
            raise RuntimeError(
                f"MCP tool '{tool_name}' on server '{server_name}' returned an error: {detail}"
            )
        if hasattr(result, "content"):
            if isinstance(result, CallToolResult) and any(
                isinstance(item, ImageContent) for item in result.content
            ):
                return result
            # 提取所有文本内容
            texts = [
                text for c in result.content if isinstance(text := getattr(c, "text", None), str)
            ]
            if texts:
                return "\n".join(texts)
            if not result.content and getattr(result, "structuredContent", None) is not None:
                return result.structuredContent
            # 无文本时保留结构化内容列表。
            return [getattr(c, "model_dump", lambda c=c: str(c))() for c in result.content]
        if hasattr(result, "model_dump"):
            return result.model_dump()
        return str(result)

    @staticmethod
    def _normalize_tool_timeout(value: Any) -> float:
        try:
            timeout = float(value)
        except (TypeError, ValueError):
            timeout = 60.0
        return max(0.001, timeout)

    def _get_tool_timeout(self, server_name: str) -> float:
        config = self.server_configs.get(server_name, {}) or {}
        server_timeout = (
            config.get("tool_timeout_seconds")
            or config.get("tool_timeout")
            or config.get("call_timeout_seconds")
            or config.get("call_timeout")
        )
        if server_timeout is not None:
            return self._normalize_tool_timeout(server_timeout)
        return self._normalize_tool_timeout(self.tool_timeout_seconds)

    async def close(self):
        timeout_tasks = list(self._timeout_tasks.values())
        for timeout_task in timeout_tasks:
            if not timeout_task.done():
                timeout_task.cancel()

        tasks = list(self._tasks.values()) + timeout_tasks
        for stop_event in self._stop_events.values():
            stop_event.set()
        if tasks:
            try:
                await asyncio.wait_for(asyncio.gather(*tasks, return_exceptions=True), timeout=3)
            except TimeoutError:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
        with self._lock:
            self.tools = {}
            self._sessions = {}
            self._tasks = {}
            self._timeout_tasks = {}
            self._background_futures = []
            self._stop_events = {}
            self._oauth_tokens = {}
            self._oauth_authorization_urls = {}
            for future in self._oauth_authorization_ready.values():
                if not future.done():
                    future.cancel()
            for future in self._oauth_callback_futures.values():
                if not future.done():
                    future.cancel()
            self._oauth_authorization_ready = {}
            self._oauth_callback_futures = {}
            self._states = {
                name: "disconnected" if is_mcp_server_enabled(config) else "disabled"
                for name, config in self.server_configs.items()
            }

    def get_tools(self) -> list[MCPToolAdapter]:
        with self._lock:
            return list(self.tools.values())
