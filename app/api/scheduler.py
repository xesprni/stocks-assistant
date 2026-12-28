"""调度系统 API

提供定时任务的 CRUD 接口和启用/禁用切换。
支持三种调度类型：cron 表达式、固定间隔、一次性执行。
"""

import uuid
from datetime import datetime
from http import HTTPStatus
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query

from app.constants.common import DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT
from app.constants.security import Permission
from app.core.security import CurrentUser, require_permissions
from app.core.tools.scheduler.helpers import (
    calculate_next_run,
    notification_metadata,
    parse_schedule_expression,
    run_to_response,
    task_to_response,
)
from app.deps import get_scheduler_service
from app.schemas.common import StatusResponse, ToggleResponse
from app.schemas.scheduler import (
    TaskCreateRequest,
    TaskListResponse,
    TaskResponse,
    TaskRunListResponse,
    TaskRunResponse,
    TaskUpdateRequest,
)

router = APIRouter()


def _task_to_response(task: dict) -> TaskResponse:
    return task_to_response(task)


def _run_to_response(run: dict[str, Any] | TaskRunResponse) -> TaskRunResponse:
    return run_to_response(run)


@router.get("/tasks", response_model=TaskListResponse)
def list_tasks(
    current_user: CurrentUser = Depends(require_permissions(Permission.SCHEDULER_READ)),
) -> TaskListResponse:
    service = get_scheduler_service()
    tasks = service.task_store.for_user(current_user.id).list_tasks()
    return TaskListResponse(
        tasks=[_task_to_response(t) for t in tasks],
        total=len(tasks),
    )


@router.post("/tasks", response_model=TaskResponse)
def create_task(
    request: TaskCreateRequest,
    current_user: CurrentUser = Depends(require_permissions(Permission.SCHEDULER_WRITE)),
) -> TaskResponse:
    service = get_scheduler_service()
    task_store = service.task_store.for_user(current_user.id)
    task_id = str(uuid.uuid4())[:8]

    schedule = parse_schedule_expression(request.schedule)
    now = datetime.now().isoformat()
    try:
        metadata = notification_metadata(
            request.metadata,
            notify_telegram=request.notify_telegram,
            telegram_photos=request.telegram_photos,
        )
    except ValueError as exc:
        raise HTTPException(status_code=HTTPStatus.UNPROCESSABLE_ENTITY, detail=str(exc)) from exc

    task = {
        "id": task_id,
        "user_id": current_user.id,
        "name": request.name,
        "prompt": request.prompt,
        "schedule": schedule.model_dump(),
        "enabled": request.enabled,
        "created_at": now,
        "updated_at": now,
        "run_count": 0,
        "metadata": metadata,
    }
    next_run = calculate_next_run(task, datetime.now())
    if next_run:
        task["next_run_at"] = next_run.isoformat()

    try:
        task_store.add_task(task)
        return _task_to_response(task)
    except Exception as e:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(e)) from e


@router.get("/tasks/{task_id}", response_model=TaskResponse)
def get_task(
    task_id: str,
    current_user: CurrentUser = Depends(require_permissions(Permission.SCHEDULER_READ)),
) -> TaskResponse:
    service = get_scheduler_service()
    task = service.task_store.for_user(current_user.id).get_task(task_id)
    if not task:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="Task not found")
    return _task_to_response(task)


@router.put("/tasks/{task_id}", response_model=TaskResponse)
def update_task(
    task_id: str,
    request: TaskUpdateRequest,
    current_user: CurrentUser = Depends(require_permissions(Permission.SCHEDULER_WRITE)),
) -> TaskResponse:
    service = get_scheduler_service()
    task_store = service.task_store.for_user(current_user.id)
    task = task_store.get_task(task_id)
    if not task:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="Task not found")

    updates = {}
    if request.name is not None:
        updates["name"] = request.name
    if request.prompt is not None:
        updates["prompt"] = request.prompt
    if request.schedule is not None:
        updates["schedule"] = parse_schedule_expression(request.schedule).model_dump()
    if request.enabled is not None:
        updates["enabled"] = request.enabled

    if (
        request.metadata is not None
        or request.notify_telegram is not None
        or request.telegram_photos is not None
    ):
        metadata = dict(task.get("metadata") or {})
        if request.metadata is not None:
            metadata.update(request.metadata)
        try:
            updates["metadata"] = notification_metadata(
                metadata,
                notify_telegram=request.notify_telegram,
                telegram_photos=request.telegram_photos,
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=HTTPStatus.UNPROCESSABLE_ENTITY, detail=str(exc)
            ) from exc

    if "schedule" in updates or "enabled" in updates:
        next_task = {**task, **updates}
        next_run = calculate_next_run(next_task, datetime.now())
        updates["next_run_at"] = next_run.isoformat() if next_run else None

    try:
        task_store.update_task(task_id, updates)
    except ValueError:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="Task not found") from None
    except Exception as e:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(e)) from e

    updated = task_store.get_task(task_id)
    if not updated:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="Task not found")
    return _task_to_response(updated)


@router.post("/tasks/{task_id}/run", response_model=TaskRunResponse)
async def run_task_now(
    task_id: str, current_user: CurrentUser = Depends(require_permissions(Permission.SCHEDULER_RUN))
) -> TaskRunResponse:
    service = get_scheduler_service()
    try:
        if not service.task_store.for_user(current_user.id).get_task(task_id):
            raise ValueError("Task not found")
        run = await service.execute_task_now(task_id)
    except ValueError:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="Task not found") from None
    except Exception as e:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(e)) from e
    return _run_to_response(run)


@router.get("/tasks/{task_id}/runs", response_model=TaskRunListResponse)
def list_task_runs(
    task_id: str,
    limit: int = Query(default=DEFAULT_PAGE_LIMIT, ge=1, le=MAX_PAGE_LIMIT),
    current_user: CurrentUser = Depends(require_permissions(Permission.SCHEDULER_READ)),
) -> TaskRunListResponse:
    service = get_scheduler_service()
    task = service.task_store.for_user(current_user.id).get_task(task_id)
    if not task:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="Task not found")
    runs = (
        service.run_store.for_user(current_user.id).list_runs(task_id=task_id, limit=limit)
        if service.run_store
        else []
    )
    return TaskRunListResponse(runs=[_run_to_response(run) for run in runs], total=len(runs))


@router.get("/runs", response_model=TaskRunListResponse)
def list_runs(
    limit: int = Query(default=DEFAULT_PAGE_LIMIT, ge=1, le=MAX_PAGE_LIMIT),
    current_user: CurrentUser = Depends(require_permissions(Permission.SCHEDULER_READ)),
) -> TaskRunListResponse:
    service = get_scheduler_service()
    runs = (
        service.run_store.for_user(current_user.id).list_runs(limit=limit)
        if service.run_store
        else []
    )
    return TaskRunListResponse(runs=[_run_to_response(run) for run in runs], total=len(runs))


@router.delete("/tasks/{task_id}")
def delete_task(
    task_id: str,
    current_user: CurrentUser = Depends(require_permissions(Permission.SCHEDULER_WRITE)),
) -> StatusResponse:
    service = get_scheduler_service()
    try:
        service.task_store.for_user(current_user.id).delete_task(task_id)
        return StatusResponse()
    except ValueError:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="Task not found") from None


@router.post("/tasks/{task_id}/toggle")
def toggle_task(
    task_id: str,
    current_user: CurrentUser = Depends(require_permissions(Permission.SCHEDULER_WRITE)),
) -> ToggleResponse:
    service = get_scheduler_service()
    task_store = service.task_store.for_user(current_user.id)
    task = task_store.get_task(task_id)
    if not task:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="Task not found")
    new_enabled = not task.get("enabled", True)
    task_store.update_task(task_id, {"enabled": new_enabled})
    return ToggleResponse(enabled=new_enabled)
