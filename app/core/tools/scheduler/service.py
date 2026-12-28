"""调度服务

基于 asyncio 的后台任务调度器，定期检查并执行到期任务。
支持三种调度类型：
- cron: Cron 表达式定时执行
- interval: 固定间隔重复执行
- once: 一次性延时执行
"""

import asyncio
import logging
import threading
import time
from collections.abc import Callable
from contextlib import suppress
from datetime import datetime

from app.constants.scheduler import MAX_CONCURRENT_SCHEDULED_TASKS, SCHEDULER_POLL_SECONDS
from app.core.tools.scheduler.store import RunStoreProtocol, TaskStoreProtocol
from app.schemas.scheduler import ScheduledAgentOutput, TaskRunResponse

logger = logging.getLogger("stocks-assistant.scheduler")


class SchedulerService:
    def __init__(
        self,
        task_store: TaskStoreProtocol,
        execute_callback: Callable,
        run_store: RunStoreProtocol | None = None,
    ):
        self.task_store = task_store
        self.run_store = run_store
        self.execute_callback = execute_callback
        self.running = False
        self._task: asyncio.Task | None = None
        self._executions: dict[asyncio.Task, tuple[threading.Event, threading.Event]] = {}
        self._execution_lock = threading.RLock()
        self._stopping = False

    async def start(self):
        if self.running:
            return
        self.running = True
        self._task = asyncio.create_task(self._run_loop())
        logger.info("Scheduler service started")

    async def stop(self):
        with self._execution_lock:
            self.running = False
            self._stopping = True
            executions = list(self._executions.values())
        try:
            for cancel_event, _finished in executions:
                cancel_event.set()
            task = self._task
            if task is not None and not task.done():

                async def stop_runner():
                    task.cancel()
                    with suppress(asyncio.CancelledError):
                        await task

                if task.get_loop() is asyncio.get_running_loop():
                    await stop_runner()
                else:
                    await asyncio.wrap_future(
                        asyncio.run_coroutine_threadsafe(stop_runner(), task.get_loop())
                    )
            if executions:
                # scheduler 工具可从独立事件循环运行。只等线程安全的完成信号，
                # 不能把其他 loop 的 Task 交给当前 loop 的 asyncio.wait。
                def wait_finished():
                    deadline = time.monotonic() + 5
                    for _cancel, finished in executions:
                        finished.wait(max(0, deadline - time.monotonic()))

                await asyncio.to_thread(wait_finished)
        finally:
            with self._execution_lock:
                self._stopping = False
        logger.info("Scheduler service stopped")

    async def _run_loop(self):
        while self.running:
            try:
                await self._check_and_execute()
            except Exception as e:
                logger.error("Scheduler loop error: %s", e)
            await asyncio.sleep(SCHEDULER_POLL_SECONDS)

    def _collect_due_tasks(self, now: datetime) -> list[dict]:
        due: list[dict] = []
        for task in self.task_store.list_tasks(enabled_only=True):
            try:
                if self._is_due(task, now):
                    due.append(task)
            except Exception as e:
                logger.error("Error processing task %s: %s", task.get("id"), e)
        return due

    async def _check_and_execute(self):
        now = datetime.now()
        # 同步数据库遍历与到期检查移出事件循环，到期任务按信号量限流并发执行，防止单任务阻塞队列。
        due_tasks = await asyncio.to_thread(self._collect_due_tasks, now)
        if not due_tasks:
            return
        semaphore = asyncio.Semaphore(MAX_CONCURRENT_SCHEDULED_TASKS)

        async def _run_bounded(task: dict) -> None:
            async with semaphore:
                try:
                    logger.info("Executing task: %s - %s", task["id"], task["name"])
                    await self._execute_due_task(task, now)
                except Exception as e:
                    logger.error("Error processing task %s: %s", task.get("id"), e)

        await asyncio.gather(*(_run_bounded(task) for task in due_tasks))

    async def _execute_due_task(self, task: dict, now: datetime):
        await self._execute_task(task, now, trigger="schedule", update_schedule=True)

    async def execute_task_now(self, task_id: str) -> TaskRunResponse:
        task = self.task_store.get_task(task_id)
        if not task:
            raise ValueError("Task not found")
        return await self._execute_task(
            task, datetime.now(), trigger="manual", update_schedule=False
        )

    async def _execute_task(
        self, task: dict, now: datetime, trigger: str, update_schedule: bool
    ) -> TaskRunResponse:
        with self._execution_lock:
            if self._stopping:
                raise RuntimeError("Scheduler is stopping; retry after shutdown completes")
            cancel_event, finished = threading.Event(), threading.Event()
            execution = asyncio.create_task(
                self._run_task(task, now, trigger, update_schedule, cancel_event)
            )
            self._executions[execution] = (cancel_event, finished)
            execution.add_done_callback(self._execution_finished)
        return await asyncio.shield(execution)

    def _execution_finished(self, execution: asyncio.Task) -> None:
        with self._execution_lock:
            state = self._executions.pop(execution, None)
        if state is not None:
            state[1].set()
        if not execution.cancelled() and execution.exception() is not None:
            logger.error(
                "Scheduled execution failed during finalization", exc_info=execution.exception()
            )

    @staticmethod
    def _verify_task_owner(task: dict) -> str | None:
        """执行用户归属定时任务前复核账号激活态与 scheduler:run 权限。"""
        user_id = task.get("user_id")
        if not user_id:
            return None
        from app.constants.security import Permission
        from app.core.app_store import get_app_store

        identity = get_app_store().identity.get_auth_identity(str(user_id))
        if not identity:
            return "Scheduled task owner is inactive or does not exist"
        perms = set(identity["permissions"])
        if "*" not in perms and Permission.SCHEDULER_RUN.value not in perms:
            return "Scheduled task owner lacks scheduler:run permission"
        return None

    async def _run_task(
        self,
        task: dict,
        now: datetime,
        trigger: str,
        update_schedule: bool,
        cancel_event: threading.Event,
    ) -> TaskRunResponse:
        task_id = task["id"]
        # 使用调用方注入的运行时间作为业务时间；另用墙钟差计算耗时，保证补跑和测试可复现。
        started = now
        wall_started = datetime.now()
        result: str | ScheduledAgentOutput | None = None
        error: str | None = await asyncio.to_thread(self._verify_task_owner, task)
        if error:
            logger.warning("Skipping scheduled task %s: %s", task_id, error)
            ended = started + (datetime.now() - wall_started)
            record = self._record_run(task, trigger, started, ended, None, error)
            if update_schedule:
                # 账号已停用或失去执行权限时自动暂停任务，避免每轮空转报错。
                self.task_store.update_task(
                    task_id,
                    {"enabled": False, "last_error": error, "last_run_at": now.isoformat()},
                )
            return record
        task_for_execution = self._with_execution_context(
            task, trigger=trigger, due_at=now, started_at=started
        )
        task_for_execution["_cancel_event"] = cancel_event
        try:
            output = await asyncio.to_thread(self.execute_callback, task_for_execution)
            result = output if isinstance(output, ScheduledAgentOutput) else str(output or "")
        except Exception as exc:
            error = str(exc)
            logger.error("Scheduled task failed %s: %s", task_id, exc)
        ended = started + (datetime.now() - wall_started)
        record = self._record_run(task, trigger, started, ended, result, error)
        self._complete_task(task, now, error=error, update_schedule=update_schedule)
        return record

    def _with_execution_context(
        self, task: dict, trigger: str, due_at: datetime, started_at: datetime
    ) -> dict:
        task_copy = dict(task)
        # 执行上下文只传给回调，不写回任务存储，避免后台 Agent 误把“今天”理解成旧会话日期。
        task_copy["_execution_context"] = {
            "trigger": trigger,
            "due_at": due_at.astimezone().isoformat(),
            "started_at": started_at.astimezone().isoformat(),
        }
        return task_copy

    def _complete_task(
        self, task: dict, now: datetime, error: str | None, update_schedule: bool = True
    ):
        updates = {
            "last_run_at": now.isoformat(),
            "run_count": int(task.get("run_count", 0) or 0) + 1,
            "last_error": error,
        }
        if not update_schedule:
            self.task_store.update_task(task["id"], updates)
            return

        next_run = self._calculate_next(task, now)
        if next_run:
            updates["next_run_at"] = next_run.isoformat()
            self.task_store.update_task(task["id"], updates)
        elif (task.get("schedule") or {}).get("type") == "once" and not error:
            self.task_store.delete_task(task["id"])
        else:
            updates["enabled"] = False
            self.task_store.update_task(task["id"], updates)

    def _record_run(
        self,
        task: dict,
        trigger: str,
        started: datetime,
        ended: datetime,
        result: str | ScheduledAgentOutput | None,
        error: str | None,
    ) -> TaskRunResponse:
        output = (result.text if isinstance(result, ScheduledAgentOutput) else result or "").strip()
        record = {
            "task_id": task.get("id", ""),
            "task_name": task.get("name", ""),
            "trigger": trigger,
            "status": "error" if error else "success",
            "started_at": started.isoformat(),
            "ended_at": ended.isoformat(),
            "duration_ms": int((ended - started).total_seconds() * 1000),
            "output_preview": output[:2000],
            "rendered_images": [image.model_dump() for image in result.rendered_images]
            if isinstance(result, ScheduledAgentOutput)
            else [],
            "error": error,
        }
        if self.run_store:
            return TaskRunResponse.model_validate(self.run_store.add_run(record))
        return TaskRunResponse(id="", **record)

    def _is_due(self, task: dict, now: datetime) -> bool:
        next_str = task.get("next_run_at")
        if not next_str:
            next_run = self._calculate_next(task, now)
            if next_run:
                self.task_store.update_task(task["id"], {"next_run_at": next_run.isoformat()})
            return False
        try:
            next_run = datetime.fromisoformat(next_str)
            if next_run < now:
                diff = (now - next_run).total_seconds()
                if diff > 300:
                    schedule = task.get("schedule", {})
                    if schedule.get("type") == "once":
                        self.task_store.delete_task(task["id"])
                        return False
                    next_next = self._calculate_next(task, now)
                    if next_next:
                        self.task_store.update_task(
                            task["id"], {"next_run_at": next_next.isoformat()}
                        )
                    return False
            return now >= next_run
        except Exception:
            return False

    def _calculate_next(self, task: dict, from_time: datetime) -> datetime | None:
        from app.core.tools.scheduler.helpers import calculate_next_run

        return calculate_next_run(task, from_time)
