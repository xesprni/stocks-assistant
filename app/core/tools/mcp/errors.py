"""MCP error formatting and redaction helpers."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from app.constants.mcp import (
    _SENSITIVE_ERROR_KEYS as _SENSITIVE_ERROR_KEYS,
)
from app.constants.mcp import (
    _SENSITIVE_TEXT_PATTERNS as _SENSITIVE_TEXT_PATTERNS,
)
from app.constants.mcp import (
    MAX_MCP_ERROR_CHARS,
)


def format_tool_error(exc: BaseException) -> str:
    """格式化工具调用异常，优先展开 MCP JSON-RPC error.data 中的具体错误。"""
    mcp_error = find_mcp_error(exc)
    if mcp_error is not None:
        formatted = format_mcp_error_data(getattr(mcp_error, "error", None))
        if formatted:
            return formatted

    messages = list(dict.fromkeys(collect_exception_messages(exc, set())))
    message = "; ".join(messages).strip() if messages else str(exc).strip()
    if not message:
        message = exc.__class__.__name__
    return truncate_error_text(redact_sensitive_text(message))


def find_mcp_error(exc: BaseException) -> BaseException | None:
    """在异常链或 ExceptionGroup 中查找 MCP SDK 的 McpError。"""

    def has_mcp_error_data(error: BaseException) -> bool:
        data = getattr(error, "error", None)
        return data is not None and hasattr(data, "code") and hasattr(data, "message")

    def walk(error: BaseException, seen: set[int]) -> BaseException | None:
        if id(error) in seen:
            return None
        seen.add(id(error))
        if has_mcp_error_data(error):
            return error
        if isinstance(error, BaseExceptionGroup):
            for item in error.exceptions:
                found = walk(item, seen)
                if found is not None:
                    return found
        for linked in (getattr(error, "__cause__", None), getattr(error, "__context__", None)):
            if linked is not None:
                found = walk(linked, seen)
                if found is not None:
                    return found
        return None

    return walk(exc, set())


def format_mcp_error_data(error_data: Any) -> str:
    if error_data is None:
        return ""
    code = getattr(error_data, "code", None)
    message = redact_sensitive_text(str(getattr(error_data, "message", "")).strip())
    details = format_error_detail(getattr(error_data, "data", None))

    parts = ["MCP JSON-RPC error"]
    if code is not None:
        parts.append(f"code={code}")
    formatted = " ".join(parts)
    if message:
        formatted = f"{formatted}: {message}"
    if details:
        formatted = f"{formatted}; details: {details}"
    return truncate_error_text(formatted)


def format_call_tool_error_result(result: Any) -> str:
    parts: list[str] = []
    if hasattr(result, "content"):
        content_items = getattr(result, "content", []) or []
        texts = [c.text for c in content_items if hasattr(c, "text")]
        if texts:
            parts.append("\n".join(texts))
        else:
            # 失败响应也可能只有图片，错误摘要只记录格式，避免回显编码后的图片。
            content = [
                {"type": "image", "mimeType": c.mimeType}
                if getattr(c, "type", None) == "image"
                else getattr(c, "model_dump", lambda c=c: str(c))()
                for c in content_items
            ]
            detail = format_error_detail(content)
            if detail:
                parts.append(detail)
    structured_content = getattr(result, "structuredContent", None)
    if structured_content is not None:
        structured = format_error_detail(structured_content)
        if structured:
            parts.append(f"structuredContent: {structured}")
    message = "; ".join(part for part in parts if part).strip()
    return truncate_error_text(message or "tool result marked as error without details")


def collect_exception_messages(error: BaseException, seen: set[int]) -> list[str]:
    if id(error) in seen:
        return []
    seen.add(id(error))
    messages: list[str] = []
    if isinstance(error, BaseExceptionGroup):
        for item in error.exceptions:
            messages.extend(collect_exception_messages(item, seen))
    for linked in (getattr(error, "__cause__", None), getattr(error, "__context__", None)):
        if linked is not None:
            messages.extend(collect_exception_messages(linked, seen))
    message = str(error).strip()
    if message:
        messages.append(message)
    return messages


def format_error_detail(value: Any) -> str:
    if value is None:
        return ""
    sanitized = sanitize_error_detail(value)
    if isinstance(sanitized, str):
        text = sanitized
    else:
        try:
            text = json.dumps(sanitized, ensure_ascii=False, default=str)
        except TypeError:
            text = str(sanitized)
    return truncate_error_text(redact_sensitive_text(text).strip())


def sanitize_error_detail(value: Any) -> Any:
    if hasattr(value, "model_dump"):
        value = value.model_dump()
    if isinstance(value, Mapping):
        sanitized: dict[str, Any] = {}
        for key, item in value.items():
            key_text = str(key)
            if is_sensitive_error_key(key_text):
                sanitized[key_text] = "***"
            else:
                sanitized[key_text] = sanitize_error_detail(item)
        return sanitized
    if isinstance(value, list):
        return [sanitize_error_detail(item) for item in value]
    if isinstance(value, tuple):
        return [sanitize_error_detail(item) for item in value]
    if isinstance(value, str):
        return redact_sensitive_text(value)
    return value


def is_sensitive_error_key(key: str) -> bool:
    lower = key.lower()
    return any(keyword in lower for keyword in _SENSITIVE_ERROR_KEYS)


def redact_sensitive_text(text: str) -> str:
    redacted = text
    for pattern, replacement in _SENSITIVE_TEXT_PATTERNS:
        redacted = pattern.sub(replacement, redacted)
    return redacted


def truncate_error_text(text: str, limit: int = MAX_MCP_ERROR_CHARS) -> str:
    if len(text) <= limit:
        return text
    return text[:limit] + "..."
