"""FastAPI 应用入口

服务启动时通过 lifespan 初始化工作空间目录和日志系统。
所有 API 路由通过 app.api.router 统一注册。
"""

import logging
import time
from contextlib import asynccontextmanager
from http import HTTPStatus
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from app.api import router
from app.config import get_settings
from app.constants.security import (
    PUBLIC_API_PATHS as PUBLIC_API_PATHS,
)
from app.core.app_store import get_app_store
from app.core.logging import OAuthAccessFilter, setup_logging
from app.core.security import (
    AuthError,
    bearer_from_header,
    decode_access_token,
    ensure_legacy_device_active,
)
from app.schemas.common import StatusResponse


@asynccontextmanager
async def lifespan(app: FastAPI):
    """应用生命周期管理

    启动时：
    - 初始化日志系统
    - 创建工作空间子目录（memory/knowledge/skills）
    - 确保 MEMORY.md 文件存在
    """
    settings = get_settings()
    setup_logging(debug=settings.debug)
    access = logging.getLogger("uvicorn.access")
    if not any(isinstance(item, OAuthAccessFilter) for item in access.filters):
        access.addFilter(OAuthAccessFilter())
    from app.core.agent.run_service import chat_runs

    chat_runs.open()

    # 确保工作空间子目录存在
    workspace = Path(settings.workspace_dir).expanduser()
    (workspace / "memory").mkdir(parents=True, exist_ok=True)  # 记忆文件目录
    (workspace / "knowledge").mkdir(parents=True, exist_ok=True)  # 知识库目录
    (workspace / "skills").mkdir(parents=True, exist_ok=True)  # 技能文件目录

    # 确保主记忆文件存在
    memory_file = workspace / "MEMORY.md"
    if not memory_file.exists():
        memory_file.write_text("")

    # 收盘快照属于基础数据采集，即使关闭 Agent 定时任务也需要持续运行。
    from app.deps import (
        get_portfolio_snapshot_scheduler,
        get_price_alert_dispatcher,
        get_price_alert_monitor,
    )

    await get_portfolio_snapshot_scheduler().start()
    await get_price_alert_monitor().start()
    await get_price_alert_dispatcher().start()

    # 量化自动交易默认关闭，仅为已经在设置中显式开启且配置了标的的用户启动任务。
    from app.deps import get_quant_auto_runner

    await get_quant_auto_runner().reconcile()

    # 启动定时任务调度器
    scheduler_service = None
    if settings.scheduler_enabled:
        from app.deps import get_scheduler_service

        scheduler_service = get_scheduler_service()
        await scheduler_service.start()

    # 初始化 MCP 服务器连接（只调度后台任务，不阻塞服务启动）
    mcp_manager = None
    if settings.mcp_servers:
        from app.deps import get_mcp_manager

        mcp_logger = logging.getLogger("stocks-assistant.mcp")
        mcp_manager = get_mcp_manager()
        # 更新 manager 的配置（可能在运行时被 config API 更新）
        mcp_manager.server_configs = settings.mcp_servers
        try:
            mcp_manager.connect_all_background()
            mcp_logger.info(
                "Scheduled MCP background connection for %s server(s)", len(settings.mcp_servers)
            )
        except Exception as exc:
            mcp_logger.warning("MCP background initialization failed: %s", exc)

    try:
        yield
    finally:
        from app.core.configuration.lifecycle import shutdown_runtime

        await shutdown_runtime()


app = FastAPI(
    title="Stocks Assistant",
    description="基于 FastAPI 的 AI Agent 服务，支持长期记忆、知识库、技能系统和工具调用",
    version="0.1.0",
    lifespan=lifespan,
)

# 注册所有 API 路由
app.include_router(router)


def _is_public_api_path(path: str) -> bool:
    if path in PUBLIC_API_PATHS:
        return True
    return path.startswith("/api/v1/mcp/oauth/callback/")


@app.middleware("http")
async def enforce_api_auth(request: Request, call_next):
    """Require JWT auth for all API routes except explicit public endpoints."""
    path = request.scope["path"]
    # 非 debug 模式下动态隐藏 Swagger/OpenAPI 文档路由，避免暴露内部接口结构。
    if path in {"/docs", "/redoc", "/openapi.json"} or path.startswith("/docs/"):
        if not await run_in_threadpool(lambda: get_settings().debug):
            return JSONResponse({"detail": "Not Found"}, status_code=HTTPStatus.NOT_FOUND)
        return await call_next(request)
    if request.method == "OPTIONS" or not path.startswith("/api/") or _is_public_api_path(path):
        return await call_next(request)

    token = bearer_from_header(request.headers.get("authorization"))
    if not token and not await run_in_threadpool(lambda: get_app_store().has_users()):
        return JSONResponse(
            {"detail": "Setup required", "setup_required": True},
            status_code=HTTPStatus.SERVICE_UNAVAILABLE,
        )

    if not token:
        return JSONResponse(
            {"detail": "Authentication required"},
            status_code=HTTPStatus.UNAUTHORIZED,
            headers={"WWW-Authenticate": "Bearer"},
        )
    try:
        current_user = await run_in_threadpool(decode_access_token, token)
        if not current_user.session_id:
            await run_in_threadpool(ensure_legacy_device_active, request, current_user)
        request.state.current_user = current_user
    except AuthError as exc:
        return JSONResponse(
            {"detail": str(exc) or "Invalid token"},
            status_code=HTTPStatus.UNAUTHORIZED,
            headers={"WWW-Authenticate": "Bearer"},
        )
    return await call_next(request)


@app.middleware("http")
async def log_api_requests(request: Request, call_next):
    """Log API request completion with status and latency."""
    path = request.scope["path"]
    if not path.startswith("/api/"):
        return await call_next(request)

    start = time.perf_counter()
    logger = logging.getLogger("stocks-assistant.http")
    try:
        response = await call_next(request)
        if path.startswith("/api/v1/mcp/oauth/callback/"):
            response.headers.update({"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
    except Exception:
        elapsed_ms = (time.perf_counter() - start) * 1000
        logger.exception("HTTP %s %s failed after %.1fms", request.method, path, elapsed_ms)
        raise

    if path != "/api/v1/health":
        elapsed_ms = (time.perf_counter() - start) * 1000
        logger.info(
            "HTTP %s %s -> %s %.1fms", request.method, path, response.status_code, elapsed_ms
        )
    return response


@app.get("/api/v1/health")
async def health() -> StatusResponse:
    """健康检查接口"""
    return StatusResponse()
