"""Agent-facing scheduler management tool."""

import asyncio
import logging
import threading
import uuid
from datetime import datetime, timedelta
from typing import Any

from croniter import croniter

from app.constants.common import OperationStatus
from app.core.tools.base_tool import BaseTool, ToolResult
from app.core.tools.scheduler.helpers import (
    notification_metadata,
    parse_schedule_components,
    parse_schedule_expression,
    run_to_response,
    task_to_response,
)
from app.schemas.common import StatusResponse, ToggleResponse
from app.schemas.scheduler import (
    TaskListResponse,
    TaskResponse,
    TaskRunListResponse,
    TaskRunResponse,
    TaskSchedule,
)

logger = logging.getLogger("stocks-assistant.scheduler")


class SchedulerTool(BaseTool):
    name: str = "scheduler"
    description: str = (
        "Create, query, update, delete, toggle, run and inspect scheduled tasks. "
        "Actions: create, list, get, update, delete, toggle, run, list_runs, enable, disable. "
        "Use schedule for API-style expressions: cron, 'every 5 minutes', '+10m', ISO timestamps, or 'now'. "
        "Use notify_telegram and telegram_photos to deliver images with task results. "
        "For generated charts, set telegram_photos to workspace paths and ask the task to save there."
    )
    params: dict = {
        "type": "object",
        "properties": {
            "action": {
                "type": "string",
                "enum": [
                    "create",
                    "list",
                    "get",
                    "update",
                    "delete",
                    "toggle",
                    "run",
                    "run_now",
                    "list_runs",
                    "list_task_runs",
                    "enable",
                    "disable",
                ],
            },
            "task_id": {"type": "string"},
            "name": {"type": "string"},
            "prompt": {"type": "string"},
            "schedule": {"type": "string"},
            "enabled": {"type": "boolean"},
            "notify_telegram": {"type": "boolean"},
            "telegram_photos": {
                "type": "array",
                "maxItems": 10,
                "items": {"type": "string", "minLength": 1, "maxLength": 4096},
                "description": (
                    "Image HTTP(S) URLs or user-workspace paths (PNG/JPEG, max 10 MB each). "
                    "Sent when notify_telegram is true. Use [] to clear attachments. "
                    "Files must exist when the task finishes; Markdown images are not auto-sent."
                ),
            },
            "metadata": {"type": "object"},
            "limit": {"type": "integer", "minimum": 1, "maximum": 200},
            "enabled_only": {"type": "boolean"},
            "message": {
                "type": "string",
                "description": "Legacy alias for a send_message scheduled task.",
            },
            "ai_task": {"type": "string", "description": "Legacy alias for prompt."},
            "schedule_type": {"type": "string", "enum": ["cron", "interval", "once"]},
            "schedule_value": {"type": "string"},
        },
        "required": ["action"],
    }

    def is_read_only(self, params: dict[str, Any]) -> bool:
        return str(params.get("action") or "").strip().lower() in {
            "list_task_runs",
            "list_runs",
            "list",
            "get",
        }

    def __init__(
        self, scheduler_service=None, task_store=None, run_store=None, user_id: str | None = None
    ):
        super().__init__()
        self.scheduler_service = scheduler_service
        self.user_id = user_id
        self.task_store = self._scope_store(
            task_store or getattr(scheduler_service, "task_store", None), user_id
        )
        self.run_store = self._scope_store(
            run_store or getattr(scheduler_service, "run_store", None), user_id
        )

    def _require_task_store(self) -> Any:
        if not self.task_store:
            raise RuntimeError("Scheduler not initialized")
        return self.task_store

    def execute(self, params: dict) -> ToolResult:
        action = str(params.get("action") or "")
        if not self.task_store:
            return ToolResult.fail("Scheduler not initialized")
        try:
            handlers = {
                "create": self._create,
                "list": self._list,
                "get": self._get,
                "update": self._update,
                "delete": self._delete,
                "toggle": self._toggle,
                "run": self._run,
                "run_now": self._run,
                "list_runs": self._list_runs,
                "list_task_runs": self._list_task_runs,
                "enable": self._enable,
                "disable": self._disable,
            }
            handler = handlers.get(action)
            if not handler:
                return ToolResult.fail(f"Unknown action: {action}")
            return ToolResult.success(handler(params))
        except Exception as e:
            return ToolResult.fail(str(e))

    def _create(self, p: dict) -> TaskResponse:
        task_store = self._require_task_store()
        name = self._optional_str(p.get("name"))
        prompt = self._optional_str(p.get("prompt")) or self._optional_str(p.get("ai_task"))
        message = self._optional_str(p.get("message"))
        if not name:
            raise ValueError("Missing name")
        if not prompt and not message:
            raise ValueError("Provide prompt, ai_task, or message")
        if prompt and message:
            raise ValueError("Provide only one of prompt/ai_task or message")

        schedule = self._schedule_from_params(p, required=True)
        if not schedule:
            raise ValueError("Invalid schedule")

        metadata = self._metadata_from_params(p)
        task_id = uuid.uuid4().hex[:8]
        now = datetime.now().isoformat()
        task_data = {
            "id": task_id,
            "name": name,
            "prompt": prompt or message or "",
            "enabled": bool(p.get("enabled", True)),
            "created_at": now,
            "updated_at": now,
            "schedule": schedule.model_dump(),
            "run_count": 0,
            "metadata": metadata,
        }
        if self.user_id:
            task_data["user_id"] = self.user_id
        if message:
            task_data["action"] = {"type": "send_message", "content": message}

        next_run = self._calculate_next(task_data, datetime.now())
        if next_run:
            task_data["next_run_at"] = next_run.isoformat()
        task_store.add_task(task_data)
        return task_to_response(task_data)

    def _list(self, p: dict) -> TaskListResponse:
        task_store = self._require_task_store()
        tasks = task_store.list_tasks(enabled_only=bool(p.get("enabled_only", False)))
        return TaskListResponse(tasks=[task_to_response(task) for task in tasks], total=len(tasks))

    def _get(self, p: dict) -> TaskResponse:
        task_store = self._require_task_store()
        task = task_store.get_task(self._task_id(p))
        if not task:
            raise ValueError("Task not found")
        return task_to_response(task)

    def _update(self, p: dict) -> TaskResponse:
        task_store = self._require_task_store()
        task_id = self._task_id(p)
        task = task_store.get_task(task_id)
        if not task:
            raise ValueError("Task not found")

        updates: dict[str, Any] = {}
        if "name" in p and p.get("name") is not None:
            updates["name"] = str(p["name"])
        if "prompt" in p and p.get("prompt") is not None:
            updates["prompt"] = str(p["prompt"])
            updates["action"] = None
        elif "ai_task" in p and p.get("ai_task") is not None:
            updates["prompt"] = str(p["ai_task"])
            updates["action"] = None
        elif "message" in p and p.get("message") is not None:
            updates["prompt"] = str(p["message"])
            updates["action"] = {"type": "send_message", "content": str(p["message"])}
        if "enabled" in p and p.get("enabled") is not None:
            updates["enabled"] = bool(p["enabled"])

        schedule = self._schedule_from_params(p, required=False)
        if schedule:
            updates["schedule"] = schedule.model_dump()

        if "metadata" in p or "notify_telegram" in p or "telegram_photos" in p:
            metadata = dict(task.get("metadata") or {})
            metadata.update(self._metadata_from_params(p, base=metadata))
            updates["metadata"] = metadata

        if "schedule" in updates or "enabled" in updates:
            next_task = {**task, **updates}
            next_run = self._calculate_next(next_task, datetime.now())
            updates["next_run_at"] = next_run.isoformat() if next_run else None

        if not updates:
            return task_to_response(task)

        task_store.update_task(task_id, updates)
        updated = task_store.get_task(task_id)
        if not updated:
            raise ValueError("Task not found")
        return task_to_response(updated)

    def _delete(self, p: dict) -> StatusResponse:
        task_store = self._require_task_store()
        task_id = self._task_id(p)
        task = task_store.get_task(task_id)
        if not task:
            raise ValueError("Task not found")
        task_store.delete_task(task_id)
        return StatusResponse(status=OperationStatus.OK)

    def _toggle(self, p: dict) -> ToggleResponse:
        task_store = self._require_task_store()
        task_id = self._task_id(p)
        task = task_store.get_task(task_id)
        if not task:
            raise ValueError("Task not found")
        enabled = not task.get("enabled", True)
        task_store.update_task(task_id, {"enabled": enabled})
        return ToggleResponse(status=OperationStatus.OK, enabled=enabled)

    def _run(self, p: dict) -> TaskRunResponse:
        if not self.scheduler_service:
            raise ValueError("Scheduler service not initialized")
        task_store = self._require_task_store()
        task_id = self._task_id(p)
        task = task_store.get_task(task_id)
        if not task:
            raise ValueError("Task not found")

        if hasattr(self.scheduler_service, "_execute_task"):
            run = self._run_coro_sync(
                self.scheduler_service._execute_task(
                    task,
                    datetime.now(),
                    trigger="manual",
                    update_schedule=False,
                )
            )
        else:
            run = self._run_coro_sync(self.scheduler_service.execute_task_now(task_id))
        if run is None:
            raise RuntimeError("Scheduled task returned no run record")
        return run_to_response(run)

    def _list_runs(self, p: dict) -> TaskRunListResponse:
        if not self.run_store:
            return TaskRunListResponse(runs=[], total=0)

        task_store = self._require_task_store()
        task_id = self._optional_str(p.get("task_id"))
        if task_id and not task_store.get_task(task_id):
            raise ValueError("Task not found")
        limit = max(1, min(int(p.get("limit") or 50), 200))
        runs = self.run_store.list_runs(task_id=task_id, limit=limit)
        return TaskRunListResponse(runs=[run_to_response(run) for run in runs], total=len(runs))

    def _list_task_runs(self, p: dict) -> TaskRunListResponse:
        self._task_id(p)
        return self._list_runs(p)

    def _enable(self, p: dict) -> ToggleResponse:
        task_store = self._require_task_store()
        task_id = self._task_id(p)
        if not task_store.get_task(task_id):
            raise ValueError("Task not found")
        task_store.enable_task(task_id, True)
        return ToggleResponse(status=OperationStatus.OK, enabled=True)

    def _disable(self, p: dict) -> ToggleResponse:
        task_store = self._require_task_store()
        task_id = self._task_id(p)
        if not task_store.get_task(task_id):
            raise ValueError("Task not found")
        task_store.enable_task(task_id, False)
        return ToggleResponse(status=OperationStatus.OK, enabled=False)

    def _calculate_next(self, task: dict, from_time: datetime) -> datetime | None:
        if self.scheduler_service and hasattr(self.scheduler_service, "_calculate_next"):
            return self.scheduler_service._calculate_next(task, from_time)

        schedule = task.get("schedule", {})
        stype = schedule.get("type")
        if stype == "cron":
            try:
                return croniter(schedule["expression"], from_time).get_next(datetime)
            except Exception:
                return None
        if stype == "interval":
            seconds = schedule.get("seconds", 0)
            return from_time + timedelta(seconds=seconds) if seconds > 0 else None
        if stype == "once":
            try:
                run_at = datetime.fromisoformat(schedule["run_at"])
                return run_at if run_at > from_time else None
            except Exception:
                return None
        return None

    def _schedule_from_params(self, p: dict, required: bool) -> TaskSchedule | None:
        has_schedule = "schedule" in p and p.get("schedule") is not None
        has_legacy_schedule = (
            p.get("schedule_type") is not None or p.get("schedule_value") is not None
        )

        if has_schedule:
            return parse_schedule_expression(str(p["schedule"]))
        if has_legacy_schedule:
            schedule = parse_schedule_components(
                str(p.get("schedule_type") or ""), str(p.get("schedule_value") or "")
            )
            if required and not schedule:
                raise ValueError("Invalid schedule_type/schedule_value")
            return schedule
        if required:
            raise ValueError("Missing schedule")
        return None

    def _metadata_from_params(self, p: dict, base: dict[str, Any] | None = None) -> dict[str, Any]:
        metadata = dict(base or {})
        if isinstance(p.get("metadata"), dict):
            metadata.update(p["metadata"])
        if "notify_telegram" in p and p.get("notify_telegram") is not None:
            metadata["notify_telegram"] = bool(p["notify_telegram"])
        return notification_metadata(metadata, telegram_photos=p.get("telegram_photos"))

    def _task_id(self, p: dict) -> str:
        task_id = self._optional_str(p.get("task_id"))
        if not task_id:
            raise ValueError("Missing task_id")
        return task_id

    @staticmethod
    def _optional_str(value: Any) -> str | None:
        if value is None:
            return None
        text = str(value).strip()
        return text or None

    @staticmethod
    def _scope_store(store, user_id: str | None):
        if store is not None and user_id and hasattr(store, "for_user"):
            return store.for_user(user_id)
        return store

    @staticmethod
    def _run_coro_sync(coro):
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            return asyncio.run(coro)

        result: dict[str, Any] = {}

        def runner():
            try:
                result["value"] = asyncio.run(coro)
            except Exception as exc:
                result["error"] = exc

        thread = threading.Thread(target=runner, daemon=True)
        thread.start()
        thread.join()
        if "error" in result:
            raise result["error"]
        return result.get("value")
