"""Accumulate provider chunks without performing I/O or mutating chat history."""

from __future__ import annotations

import copy
import json
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any
from uuid import uuid4


def _merge_nested_dict(target: dict[str, Any], incoming: dict[str, Any]) -> None:
    """深合并上游扩展字段（如 Gemini extra_content.google.thought_signature），不覆盖已有同级键。"""
    for key, value in incoming.items():
        if isinstance(value, dict) and isinstance(target.get(key), dict):
            _merge_nested_dict(target[key], value)
        else:
            target[key] = copy.deepcopy(value)


def _extract_extra_content(payload: dict[str, Any]) -> dict[str, Any] | None:
    """提取 OpenAI 兼容扩展字段，兼容官方 extra_content 与部分网关的顶层 thought_signature。"""
    merged: dict[str, Any] = {}
    extra = payload.get("extra_content")
    if isinstance(extra, dict) and extra:
        _merge_nested_dict(merged, extra)

    signature = payload.get("thought_signature")
    if not isinstance(signature, str) or not signature:
        function = payload.get("function")
        if isinstance(function, dict):
            fn_sig = function.get("thought_signature")
            if isinstance(fn_sig, str) and fn_sig:
                signature = fn_sig
    if isinstance(signature, str) and signature:
        google_block = merged.get("google")
        if not isinstance(google_block, dict):
            google_block = {}
            merged["google"] = google_block
        google_block.setdefault("thought_signature", signature)

    return merged or None


@dataclass
class StreamState:
    content: str = ""
    reasoning: str = ""
    stop_reason: str | None = None
    extra_content: dict[str, Any] = field(default_factory=dict)
    tool_calls: dict[int, dict[str, Any]] = field(default_factory=dict)

    def _resolve_tool_call_index(self, item: dict[str, Any]) -> int:
        """定位流式 tool_call 槽位；兼容 Gemini 省略 index 字段的并行工具调用。"""
        raw_index = item.get("index")
        if isinstance(raw_index, int) and not isinstance(raw_index, bool):
            return raw_index

        item_id = item.get("id")
        if isinstance(item_id, str) and item_id:
            for existing_index, existing in self.tool_calls.items():
                if existing.get("id") == item_id:
                    return existing_index
            return (max(self.tool_calls) + 1) if self.tool_calls else 0

        if not self.tool_calls:
            return 0
        last_index = max(self.tool_calls)
        function = item.get("function")
        if (
            isinstance(function, dict)
            and isinstance(function.get("name"), str)
            and function["name"]
            and self.tool_calls[last_index].get("name")
        ):
            return last_index + 1
        return last_index

    def consume(self, chunk: dict[str, Any]) -> Iterator[tuple[str, dict[str, str]]]:
        """Merge one chunk and return public/internal deltas in their original order."""
        choices = chunk.get("choices")
        if not choices:
            return
        choice = choices[0]
        delta = choice.get("delta", {})
        if choice.get("finish_reason"):
            self.stop_reason = choice["finish_reason"]
        delta_extra = _extract_extra_content(delta) if isinstance(delta, dict) else None
        if delta_extra:
            _merge_nested_dict(self.extra_content, delta_extra)
        reasoning = delta.get("reasoning_content") or ""
        if reasoning:
            self.reasoning += reasoning
            yield "reasoning_update", {"delta": reasoning}
        content = delta.get("content") or ""
        if content:
            self.content += content
            yield "message_update", {"delta": content}
        # 工具参数可能跨 chunk 且交错到达，必须按 index 累积，再按原调用顺序输出。
        for item in delta.get("tool_calls") or []:
            slot_index = self._resolve_tool_call_index(item)
            buffer = self.tool_calls.setdefault(slot_index, {"id": "", "name": "", "arguments": ""})
            if item.get("id"):
                buffer["id"] = item["id"]
            if "function" in item:
                function = item["function"]
                if function.get("name"):
                    buffer["name"] = function["name"]
                if function.get("arguments"):
                    buffer["arguments"] += function["arguments"]
            item_extra = _extract_extra_content(item)
            if item_extra:
                existing_extra = buffer.setdefault("extra_content", {})
                if isinstance(existing_extra, dict):
                    _merge_nested_dict(existing_extra, item_extra)

    def parsed_tool_calls(self) -> list[dict[str, Any]]:
        result = []
        for index in sorted(self.tool_calls):
            call = self.tool_calls[index]
            tool_id = str(call.get("id") or "") or f"call_{uuid4().hex[:24]}"
            arguments_text = str(call.get("arguments") or "")
            parsed: dict[str, Any] = {
                "id": tool_id,
                "name": str(call.get("name") or ""),
                "arguments": {},
            }
            extra_content = call.get("extra_content")
            if isinstance(extra_content, dict) and extra_content:
                parsed["extra_content"] = copy.deepcopy(extra_content)
            try:
                arguments = json.loads(arguments_text) if arguments_text else {}
            except json.JSONDecodeError as exc:
                # 错误位置足够指导模型重试，原始参数可能包含凭据或内嵌图片。
                parsed["_parse_error"] = f"Invalid JSON at line {exc.lineno}, column {exc.colno}"
            else:
                if isinstance(arguments, dict):
                    parsed["arguments"] = arguments
                else:
                    parsed["_parse_error"] = "Tool arguments must be a JSON object"
            result.append(parsed)
        return result
