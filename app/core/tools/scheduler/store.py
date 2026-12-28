"""调度任务持久化存储（SQLite 仓储适配层）。"""

from typing import Protocol, Self

from app.constants.common import DEFAULT_PAGE_LIMIT


class TaskStoreProtocol(Protocol):
    def for_user(self, user_id: str) -> Self: ...

    def load_tasks(self) -> dict[str, dict]: ...

    def save_tasks(self, tasks: dict[str, dict]) -> None: ...

    def add_task(self, task: dict) -> bool: ...

    def update_task(self, task_id: str, updates: dict) -> bool: ...

    def delete_task(self, task_id: str) -> bool: ...

    def get_task(self, task_id: str) -> dict | None: ...

    def list_tasks(self, enabled_only: bool = False) -> list[dict]: ...

    def enable_task(self, task_id: str, enabled: bool = True) -> bool: ...


class RunStoreProtocol(Protocol):
    def for_user(self, user_id: str) -> Self: ...

    def add_run(self, run: dict) -> dict: ...

    def list_runs(
        self, task_id: str | None = None, limit: int = DEFAULT_PAGE_LIMIT
    ) -> list[dict]: ...


class SQLiteTaskStore:
    """SQLite-backed scheduler task store with optional user scoping."""

    def __init__(self, user_id: str | None = None):
        self.user_id = user_id

    def for_user(self, user_id: str) -> "SQLiteTaskStore":
        return SQLiteTaskStore(user_id=user_id)

    def load_tasks(self) -> dict[str, dict]:
        from app.core.app_store import get_app_store

        tasks = get_app_store().list_scheduler_tasks(user_id=self.user_id)
        return {task["id"]: task for task in tasks}

    def save_tasks(self, tasks: dict[str, dict]):
        from app.core.app_store import get_app_store

        for task in tasks.values():
            if self.user_id:
                task["user_id"] = self.user_id
            if not task.get("user_id"):
                raise ValueError("Scheduler task requires user_id")
            get_app_store().upsert_scheduler_task(task)

    def add_task(self, task: dict) -> bool:
        from app.core.app_store import get_app_store

        task_id = task.get("id")
        if not task_id:
            raise ValueError("Task id is required")
        if self.get_task(task_id):
            raise ValueError(f"Task '{task_id}' already exists")
        if self.user_id:
            task["user_id"] = self.user_id
        if not task.get("user_id"):
            raise ValueError("Scheduler task requires user_id")
        get_app_store().upsert_scheduler_task(task)
        return True

    def update_task(self, task_id: str, updates: dict) -> bool:
        from app.core.app_store import get_app_store

        updated = get_app_store().update_scheduler_task(task_id, updates, user_id=self.user_id)
        if updated is None:
            raise ValueError(f"Task '{task_id}' not found")
        return True

    def delete_task(self, task_id: str) -> bool:
        from app.core.app_store import get_app_store

        if not get_app_store().delete_scheduler_task(task_id, user_id=self.user_id):
            raise ValueError(f"Task '{task_id}' not found")
        return True

    def get_task(self, task_id: str) -> dict | None:
        from app.core.app_store import get_app_store

        return get_app_store().get_scheduler_task(task_id, user_id=self.user_id)

    def list_tasks(self, enabled_only: bool = False) -> list[dict]:
        from app.core.app_store import get_app_store

        return get_app_store().list_scheduler_tasks(user_id=self.user_id, enabled_only=enabled_only)

    def enable_task(self, task_id: str, enabled: bool = True) -> bool:
        return self.update_task(task_id, {"enabled": enabled})


class SQLiteRunStore:
    """SQLite-backed scheduler run store with optional user scoping."""

    def __init__(self, user_id: str | None = None, max_records: int = 500):
        self.user_id = user_id
        self.max_records = max_records

    def for_user(self, user_id: str) -> "SQLiteRunStore":
        return SQLiteRunStore(user_id=user_id, max_records=self.max_records)

    def add_run(self, run: dict) -> dict:
        from app.core.app_store import get_app_store

        if self.user_id:
            run["user_id"] = self.user_id
        if not run.get("user_id"):
            task_id = run.get("task_id")
            if task_id:
                task = get_app_store().get_scheduler_task(task_id)
                if task:
                    run["user_id"] = task.get("user_id")
        if not run.get("user_id"):
            raise ValueError("Scheduler run requires user_id")
        return get_app_store().add_scheduler_run(run, max_records=self.max_records)

    def list_runs(self, task_id: str | None = None, limit: int = DEFAULT_PAGE_LIMIT) -> list[dict]:
        from app.core.app_store import get_app_store

        return get_app_store().list_scheduler_runs(
            user_id=self.user_id, task_id=task_id, limit=limit
        )
