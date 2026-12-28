"""Small shared decoders for the two provider protocols."""

from __future__ import annotations

import json
from collections.abc import Iterable, Iterator
from typing import Any

import httpx


def iter_sse_objects(
    lines: Iterable[str], *, require_complete: bool = False
) -> Iterator[dict[str, Any]]:
    """Decode data events, ignoring keepalives and malformed upstream lines."""
    complete = False
    for line in lines:
        if not line.startswith("data: "):
            continue
        data = line[6:]
        if data.strip() == "[DONE]":
            return
        try:
            event = json.loads(data)
        except json.JSONDecodeError:
            continue
        if isinstance(event, dict):
            choices = event.get("choices") or []
            if (
                event.get("type")
                in {"response.completed", "response.failed", "response.incomplete", "error"}
                or event.get("error")
                or any(
                    isinstance(choice, dict) and choice.get("finish_reason") for choice in choices
                )
            ):
                complete = True
            yield event
    # HTTP 200 后仍可能正常 EOF；缺少协议结束标记时不能提交残缺文本或执行工具。
    if require_complete and not complete:
        raise httpx.RemoteProtocolError("LLM stream connection ended before completion")


def split_message_blocks(
    content: list[Any],
) -> tuple[list[str], list[dict[str, Any]], list[dict[str, Any]]]:
    """Keep text/tool blocks in order and omit provider-private thinking blocks."""
    texts: list[str] = []
    calls: list[dict[str, Any]] = []
    results: list[dict[str, Any]] = []
    for block in content:
        if not isinstance(block, dict):
            continue
        match block.get("type"):
            case "text":
                texts.append(block.get("text", ""))
            case "tool_use":
                calls.append(block)
            case "tool_result":
                results.append(block)
    return texts, calls, results


def image_data_urls(content: list[Any]) -> list[str]:
    """将内部图片块转换为原生视觉输入，禁止把无效附件静默当作已查看。"""
    urls = []
    for block in content:
        if not isinstance(block, dict) or block.get("type") != "image":
            continue
        source = block.get("source")
        if (
            not isinstance(source, dict)
            or source.get("type") != "base64"
            or source.get("media_type") not in {"image/png", "image/jpeg"}
            or not isinstance(source.get("data"), str)
            or not source["data"]
        ):
            raise ValueError("Invalid image attachment: expected base64 PNG or JPEG")
        urls.append(f"data:{source['media_type']};base64,{source['data']}")
    return urls


def text_only_chat_payload(payload: dict[str, Any]) -> dict[str, Any] | None:
    """纯文本网关明确拒绝图片后，复制传输消息并标明未完成视觉检查。"""
    messages = []
    omitted = 0
    for message in payload["messages"]:
        content = message.get("content")
        if not isinstance(content, list) or not any(
            isinstance(block, dict) and block.get("type") == "image_url" for block in content
        ):
            messages.append(message)
            continue
        # 只处理本地适配器生成的文本/图片组合，不能顺手丢弃未知类型或工具协议。
        if message.get("role") != "user" or any(
            not isinstance(block, dict) or block.get("type") not in {"text", "image_url"}
            for block in content
        ):
            return None
        text = [block["text"] for block in content if block["type"] == "text"]
        count = sum(block["type"] == "image_url" for block in content)
        omitted += count
        text.append(
            f"[Image input unavailable: the current model or gateway accepts text only. "
            f"{count} attached image(s) could not be inspected. Continue using the available "
            "text and tool results; do not infer image contents or claim visual inspection "
            "was completed. Calling view_image again on this endpoint cannot enable vision. "
            "If visual inspection is required, explain that an image-capable model or "
            "gateway is needed.]"
        )
        messages.append({**message, "content": "\n".join(text)})
    return {**payload, "messages": messages} if omitted else None


def extract_text_from_content(content: Any) -> str:
    """从字符串或内容块列表中提取可读纯文本。"""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for block in content:
            if isinstance(block, dict) and block.get("type") == "text":
                parts.append(str(block.get("text") or ""))
            elif isinstance(block, str):
                parts.append(block)
        return "\n".join(part for part in parts if part)
    return ""


def extract_response_text(response: Any, *, raise_on_error: bool = False) -> str:
    """从非流式 LLM 响应（dict 或 SDK 对象）中统一提取回复文本。"""
    if not response:
        return ""
    if isinstance(response, dict):
        if response.get("error"):
            if raise_on_error:
                raise RuntimeError(str(response.get("message") or "LLM call failed"))
            return ""
        content = response.get("content")
        if isinstance(content, list):
            text = extract_text_from_content(content)
            if text:
                return text
        choices = response.get("choices") or []
        if choices:
            message = choices[0].get("message") or {}
            msg_content = message.get("content")
            if isinstance(msg_content, str):
                return msg_content
            return extract_text_from_content(msg_content)
        return ""
    choices = getattr(response, "choices", None)
    if choices:
        message = getattr(choices[0], "message", None)
        msg_content = getattr(message, "content", None)
        if isinstance(msg_content, str):
            return msg_content
        return extract_text_from_content(msg_content)
    return ""
