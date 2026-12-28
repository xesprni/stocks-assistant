"""Shared scheduler parsing and response helpers."""

from __future__ import annotations

import re
from datetime import datetime, timedelta
from typing import Any

from croniter import croniter  # type: ignore[import-untyped]

from app.schemas.notifications import validate_telegram_photos
from app.schemas.scheduler import (
    CronSchedule,
    IntervalSchedule,
    OnceSchedule,
    TaskResponse,
    TaskRunResponse,
    TaskSchedule,
)


def notification_metadata(
    metadata: dict[str, Any] | None,
    *,
    notify_telegram: bool | None = None,
    telegram_photos: list[str] | None = None,
) -> dict[str, Any]:
    result = dict(metadata or {})
    if notify_telegram is not None:
        result["notify_telegram"] = notify_telegram
    if telegram_photos is not None:
        result["telegram_photos"] = telegram_photos
    # metadata 也是公开入口，不能绕过显式附件字段的数量和类型约束。
    if "telegram_photos" in result:
        result["telegram_photos"] = validate_telegram_photos(result["telegram_photos"])
    return result


def task_to_response(task: dict[str, Any]) -> TaskResponse:
    return TaskResponse(
        id=task.get("id", ""),
        name=task.get("name", ""),
        prompt=task.get("prompt", ""),
        schedule=schedule_to_response_value(task.get("schedule", {})),
        enabled=task.get("enabled", True),
        last_run=task.get("last_run_at"),
        next_run=task.get("next_run_at"),
        run_count=task.get("run_count", 0),
        last_error=task.get("last_error"),
        metadata=task.get("metadata"),
    )


def run_to_response(run: dict[str, Any] | TaskRunResponse) -> TaskRunResponse:
    if isinstance(run, TaskRunResponse):
        return run
    return TaskRunResponse(
        id=run.get("id", ""),
        task_id=run.get("task_id", ""),
        task_name=run.get("task_name", ""),
        trigger=run.get("trigger", "schedule"),
        status=run.get("status", ""),
        started_at=run.get("started_at", ""),
        ended_at=run.get("ended_at"),
        duration_ms=int(run.get("duration_ms", 0) or 0),
        output_preview=run.get("output_preview", ""),
        rendered_images=run.get("rendered_images", []),
        error=run.get("error"),
    )


def schedule_to_response_value(schedule: dict[str, Any]) -> str:
    if schedule.get("type") == "cron":
        return str(schedule.get("expression", ""))
    return str(schedule)


def parse_schedule_expression(schedule_str: str) -> TaskSchedule:
    """Parse API-style schedule text into a named schedule model.

    Preserves the existing API behavior of falling back to an immediate one-shot
    schedule when the expression cannot be interpreted.
    """

    text = str(schedule_str or "").strip()
    if not text or text.lower() in {"once", "now"}:
        return OnceSchedule(type="once", run_at=datetime.now().isoformat())

    relative = _parse_relative_once(text)
    if relative:
        return relative

    try:
        croniter(text)
        return CronSchedule(type="cron", expression=text)
    except Exception:
        pass

    interval = _parse_interval(text)
    if interval:
        return interval

    try:
        datetime.fromisoformat(text)
        return OnceSchedule(type="once", run_at=text)
    except Exception:
        pass

    return OnceSchedule(type="once", run_at=datetime.now().isoformat())


def parse_schedule_components(schedule_type: str, schedule_value: str) -> TaskSchedule | None:
    """Parse the legacy tool schedule_type/schedule_value pair."""

    stype = str(schedule_type or "").strip().lower()
    svalue = str(schedule_value or "").strip()
    if stype == "cron":
        try:
            croniter(svalue)
        except Exception:
            return None
        return CronSchedule(type="cron", expression=svalue)
    if stype == "interval":
        try:
            seconds = int(svalue)
        except ValueError:
            return None
        return IntervalSchedule(type="interval", seconds=seconds) if seconds > 0 else None
    if stype == "once":
        parsed = _parse_relative_once(svalue)
        if parsed:
            return parsed
        try:
            datetime.fromisoformat(svalue)
        except Exception:
            return None
        return OnceSchedule(type="once", run_at=svalue)
    return None


def _parse_relative_once(text: str) -> TaskSchedule | None:
    match = re.fullmatch(r"\+(\d+)([smhd])", text)
    if not match:
        return None
    amount = int(match.group(1))
    unit = match.group(2)
    delta = {
        "s": timedelta(seconds=amount),
        "m": timedelta(minutes=amount),
        "h": timedelta(hours=amount),
        "d": timedelta(days=amount),
    }[unit]
    return OnceSchedule(type="once", run_at=(datetime.now() + delta).isoformat())


def _parse_interval(text: str) -> TaskSchedule | None:
    if text.isdigit():
        seconds = int(text)
        return IntervalSchedule(type="interval", seconds=seconds) if seconds > 0 else None

    if not text.startswith("every "):
        return None

    parts = text.split()
    if len(parts) < 2:
        return None
    try:
        value = int(parts[1])
    except ValueError:
        return None

    unit = parts[2].lower() if len(parts) > 2 else "seconds"
    multipliers = {
        "second": 1,
        "seconds": 1,
        "minute": 60,
        "minutes": 60,
        "hour": 3600,
        "hours": 3600,
        "day": 86400,
        "days": 86400,
    }
    multiplier = multipliers.get(unit, 1)
    seconds = value * multiplier
    return IntervalSchedule(type="interval", seconds=seconds) if seconds > 0 else None


def calculate_next_run(task: dict[str, Any], from_time: datetime | None = None) -> datetime | None:
    """根据任务调度配置计算下一次执行时间（cron / interval / once 统一逻辑）。"""
    base_time = from_time or datetime.now()
    schedule = task.get("schedule") or {}
    stype = schedule.get("type")
    if stype == "cron":
        try:
            nxt = croniter(schedule["expression"], base_time).get_next(datetime)
            return nxt if isinstance(nxt, datetime) else None
        except Exception:
            return None
    if stype == "interval":
        seconds = schedule.get("seconds", 0)
        return base_time + timedelta(seconds=seconds) if seconds > 0 else None
    if stype == "once":
        try:
            run_at = datetime.fromisoformat(schedule["run_at"])
            return run_at if run_at > base_time else None
        except Exception:
            return None
    return None
