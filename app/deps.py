"""FastAPI 依赖注入模块

使用 lru_cache 实现各核心组件的单例管理，
避免重复初始化并统一组件间依赖关系。
"""

import hashlib
import json
import logging
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from functools import lru_cache, update_wrapper
from pathlib import Path
from threading import Event, Lock, RLock
from typing import Any
from weakref import finalize

from app.config import Settings, get_effective_settings, get_settings
from app.constants.configuration import (
    _LLM_PROVIDER_CACHE_TTL as _LLM_PROVIDER_CACHE_TTL,
)
from app.constants.configuration import (
    MAX_LLM_PROVIDER_CACHE_ENTRIES,
)
from app.core.configuration.resources import ManagedResource
from app.schemas.scheduler import ScheduledAgentOutput


class _CachedProvider[**P, R]:
    """带显式 cache_clear 方法的依赖工厂包装器，避免动态给函数对象挂属性。"""

    def __init__(self, func: Callable[P, R], cache_clear: Callable[..., None]) -> None:
        self._func = func
        self.cache_clear = cache_clear
        update_wrapper(self, func)

    def __call__(self, *args: P.args, **kwargs: P.kwargs) -> R:
        return self._func(*args, **kwargs)


def _resource_signature(settings: Settings, fields: tuple[str, ...]) -> str:
    # 签名只留摘要，不把凭据或 MCP headers 作为可观察的缓存键。
    payload = {field: getattr(settings, field, None) for field in fields}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()


def _memory_resource_signature(settings: Settings) -> str:
    return _resource_signature(
        settings,
        (
            "workspace_dir",
            "embedding_auth_mode",
            "embedding_provider",
            "embedding_model",
            "embedding_api_key",
            "embedding_api_base",
            "embedding_codex_auth_file",
            "embedding_codex_api_base",
            "embedding_codex_model",
            "llm_api_key",
            "llm_api_base",
            "llm_model",
            "llm_codex_auth_file",
        ),
    )


def _mcp_resource_signature(settings: Settings) -> str:
    return _resource_signature(
        settings, ("workspace_dir", "mcp_servers", "mcp_tool_timeout_seconds")
    )


def _settings_for_resource(user_id: str | None) -> Settings:
    return get_effective_settings(user_id) if user_id else get_settings()


def _active_embedding_model(settings: Settings) -> str:
    return (
        settings.embedding_codex_model
        if settings.embedding_auth_mode == "codex"
        else settings.embedding_model
    )


def _embedding_signature(settings: Settings) -> str:
    api_base = (
        settings.embedding_codex_api_base
        if settings.embedding_auth_mode == "codex"
        else (settings.embedding_api_base or settings.llm_api_base)
    )
    if settings.embedding_auth_mode == "codex":
        credential_state = (
            settings.embedding_codex_auth_file or settings.llm_codex_auth_file or "codex-default"
        )
    else:
        credential_state = "configured" if (settings.effective_embedding_key) else "missing"
    return ":".join(
        [
            settings.embedding_auth_mode or "api_key",
            settings.embedding_provider or "openai",
            _active_embedding_model(settings) or "",
            (api_base or "").rstrip("/"),
            credential_state,
        ]
    )


@lru_cache
def get_memory_manager():
    """获取记忆管理器单例

    初始化流程：
    1. 从全局配置创建 MemoryConfig
    2. 获取 LLM Provider（用于摘要生成和 Deep Dream）
    3. 创建 MemoryManager（含 SQLite 存储、向量搜索、分块器）
    """
    return _create_user_memory_manager(None, settings=get_settings())


_user_memory_managers: dict[str, Any] = {}
_user_memory_lock = RLock()
_user_memory_creation_locks: dict[str, Lock] = {}
_memory_manager_signatures: dict[int, str] = {}


def _memory_creation_lock(user_id: str) -> Lock:
    with _user_memory_lock:
        if user_id not in _user_memory_creation_locks and len(_user_memory_creation_locks) >= 512:
            # 清理已不再缓存的用户创建锁，避免长期运行无界增长。
            for stale_uid in list(_user_memory_creation_locks):
                if stale_uid not in _user_memory_managers:
                    _user_memory_creation_locks.pop(stale_uid, None)
        return _user_memory_creation_locks.setdefault(user_id, Lock())


def _own_memory_manager(manager, settings: Settings):
    # 最后一个请求引用消失时再关闭 SQLite，缓存失效不打断正在进行的索引。
    key, storage = id(manager), manager.storage
    with _user_memory_lock:
        _memory_manager_signatures[key] = _memory_resource_signature(settings)

    def close() -> None:
        try:
            storage.close()
        finally:
            with _user_memory_lock:
                _memory_manager_signatures.pop(key, None)

    finalize(manager, close)
    return manager


def _get_memory_manager_for_user(user_id: str | None):
    if not user_id:
        return get_memory_manager()
    with _user_memory_lock:
        cached = _user_memory_managers.get(user_id)
        if cached is not None:
            return cached
    # 冷启动 SQLite 移出全局锁，按用户细粒度串行化，避免单用户初始化阻塞全站。
    with _memory_creation_lock(user_id):
        with _user_memory_lock:
            cached = _user_memory_managers.get(user_id)
            if cached is not None:
                return cached
        manager = _create_user_memory_manager(user_id)
        with _user_memory_lock:
            _user_memory_managers[user_id] = manager
        return manager


def clear_user_memory_managers(user_id: str | None = None) -> None:
    with _user_memory_lock:
        if user_id is None:
            _user_memory_managers.clear()
        else:
            _user_memory_managers.pop(user_id, None)


get_memory_manager_for_user = _CachedProvider(
    _get_memory_manager_for_user, clear_user_memory_managers
)


@contextmanager
def lease_memory_manager_for_user(
    user_id: str | None, settings: Settings | None = None
) -> Iterator[Any]:
    # 持有强引用跨越异步等待；退休实例由 finalizer 在最后一次使用后关闭。
    if settings is None:
        manager = get_memory_manager_for_user(user_id)
    else:
        requested = _memory_resource_signature(settings)
        with _user_memory_lock:
            current = _memory_resource_signature(_settings_for_resource(user_id))
            cached = (
                _user_memory_managers.get(user_id)
                if user_id
                else get_memory_manager()
                if requested == current
                else None
            )
            if cached is not None and _memory_manager_signatures.get(id(cached)) == requested:
                manager = cached
            else:
                manager = _create_user_memory_manager(user_id, settings=settings)
                # 旧快照仍可完成当前请求，但不能覆盖新配置的共享实例。
                if user_id and requested == current:
                    _user_memory_managers[user_id] = manager
    yield manager


def _create_user_memory_manager(user_id: str | None, settings: Settings | None = None):
    """Get a MemoryManager using a user's effective embedding config."""
    from app.core.memory.config import MemoryConfig
    from app.core.memory.manager import MemoryManager

    settings = settings if settings is not None else _settings_for_resource(user_id)
    user_index = (
        Path(settings.workspace_dir).expanduser()
        / "memory"
        / "users"
        / (user_id or "")
        / "long-term"
        / "index.db"
    )
    config = MemoryConfig(
        workspace_root=settings.workspace_dir,
        index_db_path=str(user_index) if user_id else None,
        owner_user_id=user_id,
        embedding_provider=settings.embedding_provider,
        embedding_model=_active_embedding_model(settings),
        embedding_signature=_embedding_signature(settings),
    )
    return _own_memory_manager(
        MemoryManager(
            config=config,
            embedding_provider=create_embedding_provider_from_settings(settings),
            llm_provider=create_memory_llm_provider(settings),
        ),
        settings,
    )


def create_embedding_provider_from_settings(settings: Settings):
    """Create an embedding provider from a concrete Settings object.

    Embedding 使用自己的 invocation mode，不跟随主对话模型。
    """
    from app.core.memory.embedding import create_embedding_provider

    if settings.embedding_auth_mode == "codex":
        try:
            from app.config import CODEX_OAUTH_API_BASE, EMBEDDING_DEFAULT_MODEL
            from app.core.llm.codex_auth import resolve_codex_oauth

            credentials = resolve_codex_oauth(
                settings.embedding_codex_auth_file or settings.llm_codex_auth_file or None
            )
            api_base = settings.embedding_codex_api_base.rstrip("/") or CODEX_OAUTH_API_BASE
            model = settings.embedding_codex_model or EMBEDDING_DEFAULT_MODEL
            return create_embedding_provider(
                provider=settings.embedding_provider,
                model=model,
                api_key=credentials.access_token,
                api_base=api_base,
                extra_headers={
                    "ChatGPT-Account-Id": credentials.account_id,
                    "OpenAI-Beta": "responses=experimental",
                    "Origin": "https://chatgpt.com",
                    "Referer": "https://chatgpt.com/",
                },
            )
        except Exception:
            return None

    api_key = settings.effective_embedding_key
    if not api_key:
        return None
    api_base = settings.embedding_api_base or settings.llm_api_base
    try:
        return create_embedding_provider(
            provider=settings.embedding_provider,
            model=settings.embedding_model,
            api_key=api_key,
            api_base=api_base,
        )
    except Exception:
        return None


@lru_cache
def get_embedding_provider():
    """获取全局向量化 provider。"""
    return create_embedding_provider_from_settings(get_settings())


@lru_cache
def get_memory_llm_provider():
    """获取记忆整理用的兼容 LLM provider。

    Memory curator / flush 不使用主对话 Codex OAuth，避免后台任务打到 Codex
    ChatGPT backend。为空时记忆摘要会降级或跳过。
    """
    settings = get_settings()
    return create_memory_llm_provider(settings)


def create_memory_llm_provider(settings: Settings):
    """Create the LLM provider used for memory curation."""
    from app.core.llm.provider import OpenAICompatibleProvider

    if not settings.llm_api_key:
        return None
    return OpenAICompatibleProvider(
        api_key=settings.llm_api_key,
        api_base=settings.llm_api_base,
        model=settings.llm_model,
    )


@lru_cache
def get_llm_provider():
    """获取 LLM 提供商单例

    支持 OpenAI 兼容 Chat Completions、Responses API，以及 Codex ChatGPT OAuth 登录态。
    """
    return create_llm_provider(get_settings())


def create_llm_provider(settings: Settings, *, user_id: str | None = None):
    """Create an LLM provider from a concrete Settings object.

    带签名 + TTL 缓存。每次 chat 请求都会调用此函数，缓存可避免重复创建
    Provider 实例。Codex OAuth token 会定期刷新，TTL 300s 确保过期后重建。
    """
    sig = _llm_provider_signature(settings)
    now = datetime.now(UTC).timestamp()
    with _llm_provider_cache_lock:
        entry = _llm_provider_cache.get(sig)
        if entry is not None and entry[0] > now:
            if user_id is not None:
                _llm_provider_user_sigs.setdefault(user_id, set()).add(sig)
            return entry[1]
        generation = _llm_provider_cache_generation

    provider = _create_llm_provider_impl(settings)
    with _llm_provider_cache_lock:
        # 构造可能跨越配置更新；旧请求可使用其快照，但不能回填已失效的缓存。
        if generation != _llm_provider_cache_generation:
            return provider
        completed_at = datetime.now(UTC).timestamp()
        entry = _llm_provider_cache.get(sig)
        if entry is not None and entry[0] > completed_at:
            if user_id is not None:
                _llm_provider_user_sigs.setdefault(user_id, set()).add(sig)
            return entry[1]
        if (
            sig not in _llm_provider_cache
            and len(_llm_provider_cache) >= MAX_LLM_PROVIDER_CACHE_ENTRIES
        ):
            expired = [k for k, (exp, _) in _llm_provider_cache.items() if exp <= completed_at]
            for k in expired or [next(iter(_llm_provider_cache))]:
                _llm_provider_cache.pop(k, None)
        _llm_provider_cache[sig] = (completed_at + _LLM_PROVIDER_CACHE_TTL, provider)
        if user_id is not None:
            _llm_provider_user_sigs.setdefault(user_id, set()).add(sig)
    return provider


# --- LLM Provider 签名缓存 ---
_llm_provider_cache: dict[str, tuple[float, Any]] = {}
_llm_provider_user_sigs: dict[str, set[str]] = {}
_llm_provider_cache_lock = Lock()
_llm_provider_cache_generation = 0


def _llm_provider_signature(settings: Settings) -> str:
    """根据影响 Provider 的配置字段生成 SHA-256 缓存摘要，避免在字典键中留存明文密钥。"""
    return _resource_signature(
        settings,
        (
            "llm_provider",
            "llm_auth_mode",
            "llm_api_key",
            "llm_api_base",
            "llm_model",
            "llm_codex_auth_file",
            "llm_codex_api_base",
            "llm_codex_model",
        ),
    )


def track_llm_provider_user(user_id: str, settings: Settings) -> None:
    """记录用户使用过的 LLM Provider 签名，供个人配置变更时精确失效旧缓存。"""
    sig = _llm_provider_signature(settings)
    with _llm_provider_cache_lock:
        _llm_provider_user_sigs.setdefault(user_id, set()).add(sig)


def clear_llm_provider_cache() -> None:
    """清除 LLM Provider 缓存。配置变更后调用。"""
    global _llm_provider_cache_generation
    with _llm_provider_cache_lock:
        _llm_provider_cache_generation += 1
        _llm_provider_cache.clear()
        _llm_provider_user_sigs.clear()


def invalidate_llm_providers(user_id: str | None) -> None:
    global _llm_provider_cache_generation
    if user_id is None:
        clear_llm_provider_cache()
    else:
        # 记录该用户曾命中的历史签名，避免配置更新后再用新签名 pop 踢不掉旧 Provider。
        current_sig = _llm_provider_signature(get_effective_settings(user_id))
        with _llm_provider_cache_lock:
            _llm_provider_cache_generation += 1
            stale_sigs = _llm_provider_user_sigs.pop(user_id, set())
            stale_sigs.add(current_sig)
            for sig in stale_sigs:
                _llm_provider_cache.pop(sig, None)


def _create_llm_provider_impl(settings: Settings):
    """实际创建 LLM provider 的实现。"""
    from app.config import CODEX_OAUTH_API_BASE
    from app.core.llm.provider import OpenAICompatibleProvider, OpenAIResponsesProvider

    provider_cls = (
        OpenAIResponsesProvider
        if settings.llm_provider == "openai_responses"
        else OpenAICompatibleProvider
    )
    if settings.llm_provider == "openai_responses" and settings.llm_auth_mode == "codex":
        from app.core.llm.codex_auth import resolve_codex_oauth

        credentials = resolve_codex_oauth(settings.llm_codex_auth_file or None)
        api_base = settings.llm_codex_api_base.rstrip("/") or CODEX_OAUTH_API_BASE
        if api_base == "https://api.openai.com/v1":
            api_base = CODEX_OAUTH_API_BASE
        return OpenAIResponsesProvider(
            api_key=credentials.access_token,
            api_base=api_base,
            model=settings.active_llm_model,
            extra_headers={
                "ChatGPT-Account-Id": credentials.account_id,
                "OpenAI-Beta": "responses=experimental",
                "Origin": "https://chatgpt.com",
                "Referer": "https://chatgpt.com/",
            },
            store_response=False,
        )
    return provider_cls(
        api_key=settings.llm_api_key,
        api_base=settings.llm_api_base,
        model=settings.active_llm_model,
    )


@lru_cache
def get_skill_manager():
    """获取技能管理器单例

    从工作空间 skills/ 目录加载 Markdown 格式的技能定义。
    """
    from app.core.skills.manager import SkillManager

    settings = get_settings()
    custom_dir = str(Path(settings.workspace_dir).expanduser() / "skills")
    return SkillManager(custom_dir=custom_dir)


@lru_cache
def get_knowledge_service():
    """获取知识库服务单例

    提供知识文件的目录树、内容读取和知识图谱功能。
    """
    from app.core.knowledge.service import KnowledgeService

    settings = get_settings()
    return KnowledgeService(workspace_root=settings.workspace_dir)


@lru_cache
def get_tool_manager():
    """获取工具管理器单例

    加载所有内置工具（bash、搜索、文件操作、记忆、调度等），
    可选注入 MemoryManager 以支持记忆相关工具。
    """
    from app.core.tools.tool_manager import ToolManager

    settings = get_settings()
    memory_mgr = get_memory_manager() if settings.memory_enabled else None
    manager = ToolManager(workspace_dir=str(Path(settings.workspace_dir).expanduser()))
    manager.load_builtin_tools(memory_manager=memory_mgr)
    return manager


@lru_cache
def get_scheduler_service():
    """装配 SQLite 调度服务；执行与通知编排由独立应用服务负责。"""
    from app.core.tools.scheduler.execution import ScheduledTaskExecutor
    from app.core.tools.scheduler.service import SchedulerService
    from app.core.tools.scheduler.store import SQLiteRunStore, SQLiteTaskStore

    return SchedulerService(
        task_store=SQLiteTaskStore(),
        run_store=SQLiteRunStore(),
        execute_callback=ScheduledTaskExecutor(
            lambda prompt, user_id=None, **options: _run_scheduled_agent(
                prompt, user_id=user_id, **options
            ),
            get_effective_settings,
        ),
    )


def _build_scheduled_agent_prompt(prompt: str, task: dict | None = None) -> str:
    from app.core.tools.scheduler.execution import build_scheduled_agent_prompt

    return build_scheduled_agent_prompt(prompt, task)


def _run_scheduled_agent(
    prompt: str, user_id: str | None = None, cancel_event=None
) -> str | ScheduledAgentOutput:
    """通过共享工厂执行一次不携带聊天历史的调度任务。"""
    from app.core.agent.factory import create_agent
    from app.core.tools.result_metadata import parse_image_artifacts

    options = {"cancel_event": cancel_event} if cancel_event is not None else {}
    agent = create_agent(user_id)
    text = agent.run_stream(user_message=prompt, clear_history=True, **options)
    # 使用执行器收集的结构化产物，长回复被截成预览或子 Agent 省略路径也可下载。
    images = parse_image_artifacts(getattr(agent, "last_rendered_images", []))
    return ScheduledAgentOutput(text=text, rendered_images=images) if images else text


@lru_cache
def get_watchlist_service():
    """获取本地自选股服务单例。"""
    from app.core.watchlist.service import WatchlistService

    settings = get_settings()
    return WatchlistService(workspace_dir=settings.workspace_dir)


@lru_cache
def get_market_service():
    """获取行情监控服务单例。"""
    from app.core.market.service import MarketService

    settings = get_settings()
    return MarketService(workspace_dir=settings.workspace_dir)


@lru_cache
def get_quant_service():
    """获取量化服务，复用行情服务和其长桥连接缓存。"""
    from app.core.quant.service import QuantService

    return QuantService(get_market_service())


@lru_cache
def get_quant_record_service():
    """获取量化审计记录查询服务。"""
    from app.core.app_store import get_app_store
    from app.core.quant.records import QuantRecordService

    return QuantRecordService(get_app_store())


@lru_cache
def get_quant_auto_runner():
    """获取按用户启动的自动量化调度器，进程启动时保持空闲。"""
    from app.core.quant.runner import QuantAutoRunner

    return QuantAutoRunner(get_quant_service(), settings_provider=get_effective_settings)


@lru_cache
def get_market_volume_service():
    from app.core.app_store import get_app_store
    from app.core.market.volume import MarketVolumeService

    return MarketVolumeService(store=get_app_store().config)


@lru_cache
def get_portfolio_service():
    """获取本地持仓服务单例。"""
    from app.core.portfolio.service import PortfolioService

    settings = get_settings()
    return PortfolioService(workspace_dir=settings.workspace_dir)


@lru_cache
def get_portfolio_snapshot_service():
    from app.core.portfolio.snapshot_service import PortfolioSnapshotService

    return PortfolioSnapshotService(get_portfolio_service(), get_market_service())


def _capture_portfolio_snapshots(stop_event: Event) -> None:
    from app.constants.security import Permission
    from app.core.app_store import get_app_store
    from app.core.security import to_current_user

    # 每轮重新获取依赖；workspace 或个人凭据更新后下一轮使用新的配置快照。
    service = get_portfolio_snapshot_service()
    for record in get_app_store().list_users():
        if stop_event.is_set():
            return
        user = to_current_user(record)
        if not user.is_active or not user.can(Permission.PORTFOLIO_READ):
            continue
        try:
            service.capture_due(
                user.id, get_effective_settings(user.id), datetime.now(UTC), stop=stop_event
            )
        except Exception:
            logging.getLogger("stocks-assistant.portfolio.snapshots").exception(
                "Asset snapshot user poll failed: user=%s", user.id
            )


@lru_cache
def get_portfolio_snapshot_scheduler():
    from app.core.portfolio.snapshot_scheduler import PortfolioSnapshotScheduler

    return PortfolioSnapshotScheduler(_capture_portfolio_snapshots)


_price_alert_service_lock = Lock()
_price_alert_service_cache: tuple[int, Any] | None = None


def get_price_alert_service():
    """按当前 AppStore 实例复用 PriceAlertService，避免后台轮询高频重复构造。"""
    global _price_alert_service_cache
    from app.core.app_store import get_app_store
    from app.core.orm.repositories.price_alerts import PriceAlertRepository
    from app.core.price_alerts.service import PriceAlertService

    store = get_app_store()
    store_key = id(store)
    cached = _price_alert_service_cache
    if cached is not None and cached[0] == store_key:
        return cached[1]
    with _price_alert_service_lock:
        cached = _price_alert_service_cache
        if cached is not None and cached[0] == store_key:
            return cached[1]
        service = PriceAlertService(
            PriceAlertRepository(store.session_factory, store.config.cipher), get_market_service
        )
        _price_alert_service_cache = (store_key, service)
        return service


def _poll_price_alerts(stop: Event) -> None:
    get_price_alert_service().monitor_prices(stop)


def _dispatch_price_alerts(stop: Event) -> None:
    get_price_alert_service().deliver_pending(stop)


@lru_cache
def get_price_alert_monitor():
    from app.constants.price_alerts import ALERT_POLL_SECONDS, PUSH_TIMEOUT_SECONDS
    from app.core.polling import PollingWorker

    return PollingWorker(
        _poll_price_alerts,
        ALERT_POLL_SECONDS,
        PUSH_TIMEOUT_SECONDS,
        "stocks-assistant.price_alerts.monitor",
    )


@lru_cache
def get_price_alert_dispatcher():
    from app.constants.price_alerts import PUSH_DISPATCH_INTERVAL_SECONDS, PUSH_TIMEOUT_SECONDS
    from app.core.polling import PollingWorker

    return PollingWorker(
        _dispatch_price_alerts,
        PUSH_DISPATCH_INTERVAL_SECONDS,
        PUSH_TIMEOUT_SECONDS,
        "stocks-assistant.price_alerts.dispatcher",
    )


@lru_cache
def get_fundamental_service():
    """获取长桥基本面服务单例。"""
    from app.core.fundamentals.service import FundamentalService

    return FundamentalService()


@lru_cache
def get_news_service():
    """获取长桥内容新闻服务单例。"""
    from app.core.news import NewsService

    return NewsService()


@lru_cache
def get_session_store():
    """获取聊天会话存储单例。"""
    from app.core.session import ChatSessionStore

    settings = get_settings()
    return ChatSessionStore(workspace_dir=settings.workspace_dir)


@lru_cache
def get_trace_store():
    """获取 Agent 调用追踪存储单例，与 ChatSessionStore 共享同一 sessions.db 引擎。"""
    from app.core.tracing import TraceStore

    settings = get_settings()
    session_store = get_session_store()
    shared_engine = (
        session_store.repository.engine
        if Path(session_store.db_path).resolve()
        == (Path(settings.workspace_dir).expanduser() / "sessions" / "sessions.db").resolve()
        else None
    )
    return TraceStore(workspace_dir=settings.workspace_dir, engine=shared_engine)


# MCP manager 持有线程和连接，必须显式关闭，不能只丢弃 lru_cache 引用。
_mcp_managers: dict[str | None, Any] = {}
_mcp_managers_lock = RLock()
_mcp_creation_locks: dict[str | None, Lock] = {}
_mcp_resources: dict[int, ManagedResource[Any]] = {}
_mcp_manager_signatures: dict[int, str] = {}


def _mcp_creation_lock(user_id: str | None) -> Lock:
    with _mcp_managers_lock:
        if user_id not in _mcp_creation_locks and len(_mcp_creation_locks) >= 512:
            for stale_uid in list(_mcp_creation_locks):
                if stale_uid not in _mcp_managers:
                    _mcp_creation_locks.pop(stale_uid, None)
        return _mcp_creation_locks.setdefault(user_id, Lock())


def _get_mcp_manager():
    """获取应用级 MCP manager。"""
    return get_mcp_manager_for_user(None)


def _get_mcp_manager_for_user(user_id: str | None) -> Any:
    """获取当前用户的 MCP manager，连接创建与旧实例关闭均在全局锁外执行。"""
    settings = _authorized_mcp_settings(user_id, _settings_for_resource(user_id))
    target_sig = _mcp_resource_signature(settings)
    with _mcp_managers_lock:
        existing = _mcp_managers.get(user_id)
        if existing is not None and _mcp_manager_signatures.get(id(existing)) == target_sig:
            return existing

    retire_resource: ManagedResource[Any] | None = None
    with _mcp_creation_lock(user_id):
        settings = _authorized_mcp_settings(user_id, _settings_for_resource(user_id))
        target_sig = _mcp_resource_signature(settings)
        with _mcp_managers_lock:
            existing = _mcp_managers.get(user_id)
            if existing is not None and _mcp_manager_signatures.get(id(existing)) == target_sig:
                return existing
        manager = _create_mcp_manager(user_id, settings)
        with _mcp_managers_lock:
            previous = _mcp_managers.get(user_id)
            _mcp_managers[user_id] = manager
            _mcp_manager_signatures[id(manager)] = target_sig
            if previous is not None:
                retire_resource = _managed_mcp(previous)
    if retire_resource is not None:
        retire_resource.retire()
    return manager


def _authorized_mcp_settings(user_id: str | None, settings: Settings) -> Settings:
    if user_id and settings.mcp_servers:
        from app.constants.security import Permission
        from app.core.app_store import get_app_store

        identity = get_app_store().identity.get_auth_identity(user_id)
        if not identity or not {"*", Permission.MCP_WRITE}.intersection(identity["permissions"]):
            return settings.model_copy(update={"mcp_servers": {}})
        if "*" not in identity["permissions"] and "admin" not in identity["roles"]:
            remote = {
                name: server
                for name, server in settings.mcp_servers.items()
                if server.get("transport") != "stdio"
            }
            if len(remote) != len(settings.mcp_servers):
                return settings.model_copy(update={"mcp_servers": remote})
    return settings


def _create_mcp_manager(user_id: str | None, settings: Settings):
    import logging

    from app.core.security import user_workspace_dir
    from app.core.tools.mcp.mcp_tool import MCPManager

    manager = MCPManager(
        server_configs=settings.mcp_servers,
        workspace_dir=user_workspace_dir(settings.workspace_dir, user_id)
        if user_id
        else settings.workspace_dir,
        tool_timeout_seconds=settings.mcp_tool_timeout_seconds,
        user_id=user_id,
    )
    if user_id and settings.mcp_servers:
        try:
            manager.connect_all_background()
        except Exception:
            logging.getLogger("stocks-assistant.mcp").warning(
                "MCP background initialization failed", exc_info=True
            )
    return manager


def _managed_mcp(manager: Any) -> ManagedResource[Any]:
    key = id(manager)
    if key not in _mcp_resources:

        def close() -> None:
            import logging

            try:
                manager.close_sync()
            except Exception:
                logging.getLogger("stocks-assistant.mcp").warning(
                    "MCP cleanup failed", exc_info=True
                )
            finally:
                with _mcp_managers_lock:
                    _mcp_resources.pop(key, None)
                    _mcp_manager_signatures.pop(key, None)

        _mcp_resources[key] = ManagedResource(manager, close)
    return _mcp_resources[key]


@contextmanager
def lease_mcp_manager_for_user(
    user_id: str | None, settings: Settings | None = None
) -> Iterator[Any]:
    # 获取与租借共用工厂锁，避免配置更新在两步之间关闭刚获取的实例。
    with _mcp_managers_lock:
        retire = []
        if settings is None:
            manager = get_mcp_manager_for_user(user_id)
        else:
            settings = _authorized_mcp_settings(user_id, settings)
            requested = _mcp_resource_signature(settings)
            cached = _mcp_managers.get(user_id)
            if cached is not None and _mcp_manager_signatures.get(id(cached)) == requested:
                manager = cached
            else:
                publish = requested == _mcp_resource_signature(
                    _authorized_mcp_settings(user_id, _settings_for_resource(user_id))
                )
                manager = _create_mcp_manager(user_id, settings)
                _mcp_manager_signatures[id(manager)] = requested
                if publish:
                    _mcp_managers[user_id] = manager
                    if cached is not None:
                        retire.append(_managed_mcp(cached))
                else:
                    # 配置已经前进时，旧快照的连接只服务本次租约，不重新发布。
                    retire.append(_managed_mcp(manager))
        lease = _managed_mcp(manager).acquire()
    try:
        for resource in retire:
            resource.retire()
        yield manager
    finally:
        lease.close()


def close_mcp_managers(user_id: str | None = None, *, all_users: bool = True) -> None:
    """移除并关闭指定范围，个人配置变更不打断其他用户的连接。"""
    with _mcp_managers_lock:
        if all_users:
            managers = list(_mcp_managers.values())
            _mcp_managers.clear()
        else:
            manager = _mcp_managers.pop(user_id, None)
            managers = [manager] if manager is not None else []
        resources = [_managed_mcp(manager) for manager in managers]
    for resource in resources:
        resource.retire()


# 兼容测试和旧集成中的缓存清理入口，同时确保连接与后台线程被释放。
get_mcp_manager = _CachedProvider(_get_mcp_manager, close_mcp_managers)
get_mcp_manager_for_user = _CachedProvider(_get_mcp_manager_for_user, close_mcp_managers)


@lru_cache
def get_earnings_radar_service():
    """财报雷达复用行情服务及共享长桥连接。"""
    from app.core.earnings.service import EarningsRadarService

    return EarningsRadarService(get_market_service())


def _register_tool_services() -> None:
    """在组合根向工具注册表提供服务工厂，单向依赖消除 tools -> deps 循环导入。"""
    from app.core.tools.service_provider import register_tool_service_provider

    # 通过 lambda 动态查找模块属性，保持测试中 monkeypatch app.deps.get_* 的兼容性。
    register_tool_service_provider("fundamental", lambda: get_fundamental_service())
    register_tool_service_provider("market", lambda: get_market_service())
    register_tool_service_provider("news", lambda: get_news_service())
    register_tool_service_provider("portfolio", lambda: get_portfolio_service())
    register_tool_service_provider("price_alerts", lambda: get_price_alert_service())
    register_tool_service_provider("quant", lambda: get_quant_service())
    register_tool_service_provider("scheduler", lambda: get_scheduler_service())
    register_tool_service_provider("skills", lambda: get_skill_manager())
    register_tool_service_provider("watchlist", lambda: get_watchlist_service())


_register_tool_services()
