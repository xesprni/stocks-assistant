"""应用退出的资源编排，覆盖运行期间才启用的依赖。"""

import asyncio
from contextlib import AsyncExitStack


async def shutdown_runtime() -> None:
    """按依赖倒序释放后台调度、连接池与工作线程池；单个关闭失败不影响其余资源。"""
    from app import deps
    from app.api.agent import shutdown_memory_curator_pool
    from app.core.agent.run_service import chat_runs
    from app.core.llm.provider import close_llm_client_pool
    from app.core.market.longbridge_oauth import longbridge_oauth_service
    from app.core.market.volume import shutdown_volume_refresh_pool
    from app.core.memory.summarizer import shutdown_memory_flush_pool
    from app.core.tracing.recorder import shutdown_trace_writer_pool

    async with AsyncExitStack() as closing:
        # AsyncExitStack 按 LIFO 顺序执行回调，确保最先注册的底层池最后关闭。
        closing.callback(deps.get_quant_auto_runner.cache_clear)
        closing.callback(deps.get_scheduler_service.cache_clear)
        closing.callback(deps.get_memory_manager_for_user.cache_clear)
        closing.callback(deps.get_memory_manager.cache_clear)
        closing.callback(deps.get_memory_llm_provider.cache_clear)
        closing.callback(deps.get_llm_provider.cache_clear)
        closing.callback(deps.clear_llm_provider_cache)
        closing.callback(deps.get_portfolio_snapshot_service.cache_clear)

        closing.push_async_callback(asyncio.to_thread, shutdown_volume_refresh_pool)
        closing.push_async_callback(asyncio.to_thread, shutdown_memory_curator_pool)
        closing.push_async_callback(asyncio.to_thread, shutdown_memory_flush_pool)
        closing.push_async_callback(asyncio.to_thread, shutdown_trace_writer_pool)
        closing.push_async_callback(asyncio.to_thread, close_llm_client_pool)
        closing.push_async_callback(asyncio.to_thread, deps.close_mcp_managers)
        closing.push_async_callback(longbridge_oauth_service.shutdown)

        if deps.get_quant_auto_runner.cache_info().currsize:
            closing.push_async_callback(deps.get_quant_auto_runner().stop_all)
        if deps.get_scheduler_service.cache_info().currsize:
            closing.push_async_callback(deps.get_scheduler_service().stop)

        closing.push_async_callback(asyncio.to_thread, chat_runs.close)

        for factory in (
            deps.get_portfolio_snapshot_scheduler,
            deps.get_price_alert_dispatcher,
            deps.get_price_alert_monitor,
        ):
            closing.callback(factory.cache_clear)
            if factory.cache_info().currsize:
                closing.push_async_callback(factory().stop)
