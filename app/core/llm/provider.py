"""LLM providers backed by OpenAI-compatible HTTP APIs.

The default provider keeps the existing Chat Completions behavior for OpenAI
compatible gateways. The Responses provider is used for Codex/reasoning-style
models while adapting responses back to the chat-completion-shaped chunks the
agent executor already understands.
"""

import copy
import json
import logging
from collections.abc import Generator
from contextlib import closing, nullcontext
from typing import Any

import httpx

from app.constants.configuration import (
    CODEX_DEFAULT_MODEL,
    CODEX_OAUTH_API_BASE,
    DEFAULT_LLM_API_BASE,
    DEFAULT_LLM_MODEL,
    DEFAULT_LLM_REASONING_EFFORT,
)
from app.constants.llm import ENABLED_REASONING_EFFORT, OPENAI_NON_REASONING_BY_DEFAULT
from app.core.agent.models import LLMModel, LLMRequest
from app.core.llm.client_pool import LLMClientPool, default_llm_client_pool
from app.core.llm.client_pool import close_llm_client_pool as close_llm_client_pool
from app.core.llm.errors import ProviderErrorKind, ProviderHTTPError, error_from_chunk
from app.core.llm.message_codec import (
    image_data_urls,
    iter_sse_objects,
    split_message_blocks,
    text_only_chat_payload,
)
from app.core.llm.model_defaults import is_openai_reasoning_model, model_id

logger = logging.getLogger("stocks-assistant.llm")


def _response_error_detail(resp: httpx.Response) -> str:
    """Extract a concise upstream API error message without exposing request secrets."""
    try:
        resp.read()
    except httpx.StreamConsumed:
        pass
    except Exception as exc:
        return f"{resp.reason_phrase} (failed to read error response: {type(exc).__name__})"

    try:
        body = resp.json()
    except Exception:
        # 非 JSON 响应（如内网管理页 HTML）不回显正文，只返回状态短语。
        return resp.reason_phrase or "non-JSON upstream error"

    if isinstance(body, dict):
        error = body.get("error")
        if isinstance(error, dict):
            message = error.get("message") or error.get("detail") or error.get("code")
            if message:
                return str(message)[:400]
        if isinstance(error, str):
            return error[:400]
        for key in ("message", "detail", "msg"):
            if body.get(key):
                return str(body[key])[:400]

    return resp.reason_phrase or "upstream error"


def _raise_for_llm_status(resp: httpx.Response, provider: str) -> None:
    if resp.is_success:
        return
    detail = _response_error_detail(resp)
    logger.warning(
        "%s upstream error status=%s url=%s detail=%s",
        provider,
        resp.status_code,
        resp.request.url,
        detail,
    )
    code = ""
    try:
        error = resp.json().get("error")
        if isinstance(error, dict):
            code = str(error.get("code") or error.get("type") or "")
    except (ValueError, AttributeError):
        pass
    raise ProviderHTTPError(
        f"{provider} upstream error {resp.status_code}: {detail}",
        response=resp,
        code=code,
    )


def _normalize_tool_choice(value: Any) -> str | None:
    normalized = str(value or "").strip().lower()
    if normalized in {"auto", "none", "required"}:
        return normalized
    return None


def _apply_generation_parameters(
    payload: dict[str, Any], request: LLMRequest, *, responses: bool, codex_backend: bool = False
) -> None:
    name = model_id(payload["model"])
    reasoning_model = is_openai_reasoning_model(name)
    thinking = getattr(request, "thinking_enabled", False)
    supports_temperature = not reasoning_model or (
        name in OPENAI_NON_REASONING_BY_DEFAULT and not thinking
    )
    if request.temperature is not None and supports_temperature and not codex_backend:
        payload["temperature"] = request.temperature
    if request.max_tokens:
        if responses:
            payload["max_output_tokens"] = request.max_tokens
        elif reasoning_model:
            payload["max_completion_tokens"] = request.max_tokens
        else:
            payload["max_tokens"] = request.max_tokens

    if not thinking or name.startswith(("gpt-4", "gpt-3.5")):
        return
    effort = getattr(request, "reasoning_effort", None)
    if not effort or effort == DEFAULT_LLM_REASONING_EFFORT:
        # 部分 GPT 型号默认关闭推理，用户开启思考时需显式启用；其余模型使用服务端默认强度。
        effort = ENABLED_REASONING_EFFORT if name in OPENAI_NON_REASONING_BY_DEFAULT else None
    if responses:
        payload["reasoning"] = {"summary": "auto"}
        if effort:
            payload["reasoning"]["effort"] = effort
    elif effort:
        payload["reasoning_effort"] = effort


class BaseHTTPProvider(LLMModel):
    """共享 HTTP 连接池借用与请求头构建的 LLM Provider 基类。"""

    def __init__(
        self,
        api_key: str,
        api_base: str = DEFAULT_LLM_API_BASE,
        model: str = DEFAULT_LLM_MODEL,
        timeout: int = 180,
        extra_headers: dict[str, str] | None = None,
        client_pool: LLMClientPool | None = None,
    ):
        super().__init__(model=model)
        self.api_key = api_key  # API 密钥
        self.api_base = api_base.rstrip("/")  # API 基础地址
        self.timeout = timeout  # 请求超时（秒）
        self.extra_headers = extra_headers or {}
        self._client_pool = client_pool if client_pool is not None else default_llm_client_pool
        self.client = self._client_pool.get(self.api_base, timeout)
        self._pooled_client = self.client

    def _borrow_client(self):
        # 测试/外部调用方替换 client 时只借用，不接管其生命周期。
        if self.client is not self._pooled_client:
            return nullcontext(self.client)
        return self._client_pool.lease(self.api_base, self.timeout)

    def _headers(self) -> dict[str, str]:
        """构建 API 请求头"""
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.api_key}",
        }
        headers.update(self.extra_headers)
        return headers


class OpenAICompatibleProvider(BaseHTTPProvider):
    """OpenAI 兼容 LLM 提供商

    通过 OpenAI Chat Completions API 与大语言模型交互，
    支持流式输出和 function calling。
    """

    def __init__(
        self,
        api_key: str,
        api_base: str = DEFAULT_LLM_API_BASE,
        model: str = DEFAULT_LLM_MODEL,
        timeout: int = 180,
        client_pool: LLMClientPool | None = None,
    ):
        super().__init__(
            api_key=api_key,
            api_base=api_base,
            model=model,
            timeout=timeout,
            client_pool=client_pool,
        )

    def call(self, request: LLMRequest) -> dict:
        """同步调用 LLM，返回完整响应"""
        payload = self._build_payload(request, stream=False)
        headers = self._headers()
        url = f"{self.api_base}/chat/completions"
        while True:
            with self._borrow_client() as client:
                resp = client.post(url, json=payload, headers=headers)
            try:
                _raise_for_llm_status(resp, "Chat Completions")
            except ProviderHTTPError as error:
                payload = self._recover_content_payload(payload, error)
            else:
                return resp.json()

    def call_stream(self, request: LLMRequest) -> Generator[dict, None, None]:
        """流式调用 LLM，逐 chunk 返回 SSE 数据"""
        payload = self._build_payload(request, stream=True)
        headers = self._headers()
        url = f"{self.api_base}/chat/completions"

        while True:
            output_started = False
            try:
                with (
                    self._borrow_client() as client,
                    client.stream("POST", url, json=payload, headers=headers) as resp,
                ):
                    _raise_for_llm_status(resp, "Chat Completions")
                    for chunk in iter_sse_objects(resp.iter_lines(), require_complete=True):
                        output_started = True
                        yield chunk
                return
            except ProviderHTTPError as error:
                if output_started:
                    raise
                # 退出失败响应的 context 后再重发，避免重试期间占用旧连接。
                payload = self._recover_content_payload(payload, error)

    @staticmethod
    def _recover_content_payload(payload: dict, error: ProviderHTTPError) -> dict:
        recovered = (
            text_only_chat_payload(payload)
            if error.kind == ProviderErrorKind.UNSUPPORTED_CONTENT
            else None
        )
        if recovered is None:
            raise error
        # 新副本已没有图片，因此相同错误最多恢复一次；不修改原请求或 Agent 历史。
        logger.warning("Chat Completions rejected image input; retrying once with a text notice")
        return recovered

    def _build_payload(self, request: LLMRequest, stream: bool = False) -> dict:
        """构建 API 请求体

        将 LLMRequest 转换为 OpenAI Chat Completions API 格式：
        - system 提示词作为第一条 system 消息
        - tools 转换为 function calling 格式
        - 消息从 Claude 内容块格式转换为 OpenAI 格式
        """
        messages = []
        if request.system:
            messages.append({"role": "system", "content": request.system})
        messages.extend(self._convert_messages_to_openai(request.messages))

        payload: dict[str, Any] = {
            "model": request.model or self.model,
            "messages": messages,
            "stream": stream,
        }
        _apply_generation_parameters(payload, request, responses=False)
        if request.tools:
            payload["tools"] = [{"type": "function", "function": t} for t in request.tools]
            tool_choice = _normalize_tool_choice(getattr(request, "tool_choice", None))
            if tool_choice:
                payload["tool_choice"] = tool_choice
        return payload

    def _convert_messages_to_openai(self, messages: list[dict]) -> list[dict]:
        """将 Claude 风格的消息转换为 OpenAI 格式

        转换规则：
        - content 为字符串：直接使用
        - content 为列表：
          - text 块 -> 提取文本
          - thinking 块 -> 丢弃（OpenAI 不支持）
          - tool_use 块 -> 转为 assistant.tool_calls
          - tool_result 块 -> 转为 role:"tool" 消息
        """
        openai_messages = []

        for msg in messages:
            role = msg.get("role")
            content = msg.get("content")

            if isinstance(content, str):
                plain_msg: dict[str, Any] = {"role": role, "content": content}
                if role == "assistant":
                    msg_extra = msg.get("extra_content")
                    if isinstance(msg_extra, dict) and msg_extra:
                        plain_msg["extra_content"] = copy.deepcopy(msg_extra)
                openai_messages.append(plain_msg)
                continue

            if not isinstance(content, list):
                openai_messages.append({"role": role, "content": content})
                continue

            text_parts, tool_uses, tool_results = split_message_blocks(content)

            if role == "assistant":
                assistant_msg: dict[str, Any] = {
                    "role": "assistant",
                    "content": "\n".join(text_parts) if text_parts else None,
                }
                if tool_uses:
                    tool_calls_payload = []
                    for tu in tool_uses:
                        tool_call_item: dict[str, Any] = {
                            "id": tu.get("id", ""),
                            "type": "function",
                            "function": {
                                "name": tu.get("name", ""),
                                "arguments": json.dumps(tu.get("input", {}), ensure_ascii=False),
                            },
                        }
                        # 透传 Gemini 等思考模型的 thought_signature，避免多轮工具调用触发 400。
                        tu_extra = tu.get("extra_content")
                        if isinstance(tu_extra, dict) and tu_extra:
                            tool_call_item["extra_content"] = copy.deepcopy(tu_extra)
                        tool_calls_payload.append(tool_call_item)
                    assistant_msg["tool_calls"] = tool_calls_payload
                msg_extra = msg.get("extra_content")
                if isinstance(msg_extra, dict) and msg_extra:
                    assistant_msg["extra_content"] = copy.deepcopy(msg_extra)
                openai_messages.append(assistant_msg)

            elif role == "user":
                if tool_results:
                    for tr in tool_results:
                        openai_messages.append(
                            {
                                "role": "tool",
                                "tool_call_id": tr.get("tool_use_id", ""),
                                "content": tr.get("content", ""),
                            }
                        )
                image_urls = image_data_urls(content)
                if image_urls:
                    # 工具输出保持文本协议；图片作为紧随其后的用户视觉输入传递。
                    openai_messages.append(
                        {
                            "role": "user",
                            "content": [
                                *({"type": "text", "text": text} for text in text_parts),
                                *(
                                    {
                                        "type": "image_url",
                                        "image_url": {"url": url, "detail": "high"},
                                    }
                                    for url in image_urls
                                ),
                            ],
                        }
                    )
                elif text_parts:
                    openai_messages.append(
                        {
                            "role": "user",
                            "content": "\n".join(text_parts),
                        }
                    )
            else:
                text = "\n".join(text_parts) if text_parts else ""
                openai_messages.append({"role": role, "content": text})

        return openai_messages


class OpenAIResponsesProvider(BaseHTTPProvider):
    """OpenAI Responses API provider for Codex and reasoning models.

    The rest of the agent stack consumes Chat Completions style deltas. This
    provider converts local Claude-style message blocks to Responses input items,
    then converts Responses output/function-call events back to that internal
    shape.
    """

    def __init__(
        self,
        api_key: str,
        api_base: str = DEFAULT_LLM_API_BASE,
        model: str = CODEX_DEFAULT_MODEL,
        timeout: int = 180,
        extra_headers: dict[str, str] | None = None,
        store_response: bool | None = None,
        client_pool: LLMClientPool | None = None,
    ):
        super().__init__(
            api_key=api_key,
            api_base=api_base,
            model=model,
            timeout=timeout,
            extra_headers=extra_headers,
            client_pool=client_pool,
        )
        self.store_response = store_response

    def call(self, request: LLMRequest) -> dict:
        """Call the Responses API and return a Chat Completions shaped response."""
        if self.api_base == CODEX_OAUTH_API_BASE:
            # Codex 登录端点使用 SSE；连接测试和历史摘要也从完成事件读取同一份响应。
            with closing(self._stream_events(request)) as events:
                for event in events:
                    if event.get("type") == "response.completed" and isinstance(
                        event.get("response"), dict
                    ):
                        return self._adapt_response_to_chat(event["response"])
                    if event.get("type") in {"response.failed", "response.incomplete", "error"}:
                        error = self._stream_event_to_chat_chunks(event, {})[0]
                        raise error_from_chunk(error)
            raise httpx.RemoteProtocolError("Codex stream ended without a completed response")
        payload = self._build_payload(request, stream=False)
        headers = self._headers()
        url = f"{self.api_base}/responses"
        with self._borrow_client() as client:
            resp = client.post(url, json=payload, headers=headers)
        _raise_for_llm_status(resp, "Responses")
        return self._adapt_response_to_chat(resp.json())

    def call_stream(self, request: LLMRequest) -> Generator[dict, None, None]:
        """Stream Responses API events as Chat Completions shaped chunks."""
        state: dict[str, Any] = {"saw_function_call": False, "argument_buffers": {}}
        with closing(self._stream_events(request)) as events:
            for event in events:
                yield from self._stream_event_to_chat_chunks(event, state)

    def _stream_events(self, request: LLMRequest) -> Generator[dict, None, None]:
        payload = self._build_payload(request, stream=True)
        headers = self._headers()
        url = f"{self.api_base}/responses"

        with (
            self._borrow_client() as client,
            client.stream("POST", url, json=payload, headers=headers) as resp,
        ):
            _raise_for_llm_status(resp, "Responses")
            yield from iter_sse_objects(resp.iter_lines(), require_complete=True)

    def _build_payload(self, request: LLMRequest, stream: bool = False) -> dict:
        payload: dict[str, Any] = {
            "model": request.model or self.model,
            "input": self._convert_messages_to_responses(request.messages),
        }
        if self.store_response is not None:
            payload["store"] = self.store_response
        if request.system:
            payload["instructions"] = request.system
        if stream:
            payload["stream"] = True
        _apply_generation_parameters(
            payload, request, responses=True, codex_backend=self.api_base == CODEX_OAUTH_API_BASE
        )
        if request.tools:
            payload["tools"] = [
                {
                    "type": "function",
                    "name": t.get("name", ""),
                    "description": t.get("description", ""),
                    "parameters": t.get("parameters", {}),
                }
                for t in request.tools
            ]
            payload["parallel_tool_calls"] = True
            tool_choice = _normalize_tool_choice(getattr(request, "tool_choice", None))
            if tool_choice:
                payload["tool_choice"] = tool_choice
        return payload

    def _convert_messages_to_responses(self, messages: list[dict]) -> list[dict]:
        """Convert local message blocks to Responses API input items."""
        response_items: list[dict] = []

        for msg in messages:
            role = msg.get("role") or "user"
            content = msg.get("content")

            if isinstance(content, str):
                if content:
                    response_items.append(self._message_item(role, content))
                continue

            if not isinstance(content, list):
                if content:
                    response_items.append(self._message_item(role, str(content)))
                continue

            text_parts, tool_uses, tool_results = split_message_blocks(content)

            text = "\n".join(part for part in text_parts if part)
            if text:
                response_items.append(self._message_item(role, text))

            if role == "assistant":
                for tool_use in tool_uses:
                    call_id = tool_use.get("id") or tool_use.get("call_id") or ""
                    response_items.append(
                        {
                            "type": "function_call",
                            "call_id": call_id,
                            "name": tool_use.get("name", ""),
                            "arguments": json.dumps(tool_use.get("input", {}), ensure_ascii=False),
                            "status": "completed",
                        }
                    )

            if role == "user":
                for tool_result in tool_results:
                    response_items.append(
                        {
                            "type": "function_call_output",
                            "call_id": tool_result.get("tool_use_id", ""),
                            "output": tool_result.get("content", ""),
                        }
                    )
                image_urls = image_data_urls(content)
                if image_urls:
                    response_items.append(
                        {
                            "type": "message",
                            "role": "user",
                            "content": [
                                {"type": "input_image", "image_url": url, "detail": "high"}
                                for url in image_urls
                            ],
                        }
                    )

        return response_items

    def _message_item(self, role: str, text: str) -> dict:
        normalized_role = role if role in {"user", "assistant", "system", "developer"} else "user"
        content_type = "output_text" if normalized_role == "assistant" else "input_text"
        if normalized_role == "system":
            normalized_role = "developer"
        return {
            "type": "message",
            "role": normalized_role,
            "content": [{"type": content_type, "text": text}],
        }

    def _adapt_response_to_chat(self, response: dict) -> dict:
        text = self._extract_response_text(response)
        tool_calls = self._extract_response_tool_calls(response)
        message: dict[str, Any] = {
            "role": "assistant",
            "content": text or None,
        }
        if tool_calls:
            message["tool_calls"] = tool_calls
        return {
            "id": response.get("id"),
            "object": "chat.completion",
            "model": response.get("model", self.model),
            "choices": [
                {
                    "index": 0,
                    "message": message,
                    "finish_reason": "tool_calls" if tool_calls else "stop",
                }
            ],
            "_raw_response": response,
        }

    def _extract_response_text(self, response: dict) -> str:
        output_text = response.get("output_text")
        if isinstance(output_text, str) and output_text:
            return output_text

        parts: list[str] = []
        for item in response.get("output") or []:
            if not isinstance(item, dict):
                continue
            if item.get("type") == "message":
                content = item.get("content") or []
                for block in content:
                    if not isinstance(block, dict):
                        continue
                    if block.get("type") in {"output_text", "text"}:
                        text = block.get("text")
                        if text:
                            parts.append(str(text))
            elif item.get("type") in {"output_text", "text"} and item.get("text"):
                parts.append(str(item.get("text")))
        return "\n".join(parts)

    def _extract_response_tool_calls(self, response: dict) -> list[dict]:
        tool_calls = []
        for item in response.get("output") or []:
            if not isinstance(item, dict) or item.get("type") != "function_call":
                continue
            call_id = item.get("call_id") or item.get("id") or ""
            tool_calls.append(
                {
                    "id": call_id,
                    "type": "function",
                    "function": {
                        "name": item.get("name", ""),
                        "arguments": item.get("arguments", "") or "{}",
                    },
                }
            )
        return tool_calls

    def _stream_event_to_chat_chunks(self, event: dict, state: dict[str, Any]) -> list[dict]:
        event_type = event.get("type")
        chunks: list[dict] = []

        if event_type == "response.output_text.delta":
            delta = event.get("delta") or ""
            if delta:
                chunks.append({"choices": [{"delta": {"content": delta}}]})
            return chunks

        if event_type in {"response.reasoning_text.delta", "response.reasoning_summary_text.delta"}:
            delta = event.get("delta") or ""
            if delta:
                chunks.append({"choices": [{"delta": {"reasoning_content": delta}}]})
            return chunks

        if event_type == "response.output_item.added":
            item = event.get("item") or {}
            if item.get("type") == "function_call":
                index = int(event.get("output_index") or 0)
                call_id = item.get("call_id") or item.get("id") or ""
                arguments = item.get("arguments") or ""
                state["saw_function_call"] = True
                state["argument_buffers"][index] = arguments
                chunks.append(
                    self._tool_call_chunk(index, call_id, item.get("name", ""), arguments)
                )
            return chunks

        if event_type == "response.function_call_arguments.delta":
            index = int(event.get("output_index") or 0)
            delta = event.get("delta") or ""
            state["saw_function_call"] = True
            state["argument_buffers"][index] = state["argument_buffers"].get(index, "") + delta
            if delta:
                chunks.append(self._tool_call_chunk(index, "", "", delta))
            return chunks

        if event_type == "response.function_call_arguments.done":
            index = int(event.get("output_index") or 0)
            item = event.get("item") or {}
            arguments = event.get("arguments") or item.get("arguments") or ""
            if arguments and not state["argument_buffers"].get(index):
                state["argument_buffers"][index] = arguments
                chunks.append(
                    self._tool_call_chunk(
                        index,
                        item.get("call_id") or item.get("id") or "",
                        item.get("name", ""),
                        arguments,
                    )
                )
            state["saw_function_call"] = True
            return chunks

        if event_type == "response.completed":
            finish_reason = "tool_calls" if state.get("saw_function_call") else "stop"
            chunks.append({"choices": [{"delta": {}, "finish_reason": finish_reason}]})
            return chunks

        if event_type == "response.incomplete":
            reason = (event.get("response", {}).get("incomplete_details") or {}).get("reason")
            chunks.append(
                {"error": {"message": f"Responses API response incomplete: {reason or 'unknown'}"}}
            )
            return chunks

        if event_type in {"response.failed", "error"}:
            error = event.get("error") or event.get("response", {}).get("error") or {}
            message = error.get("message") if isinstance(error, dict) else str(error)
            detail = {"message": message or "Responses API call failed"}
            if isinstance(error, dict) and error.get("code"):
                detail["code"] = error["code"]
            chunks.append({"error": detail})

        return chunks

    def _tool_call_chunk(self, index: int, call_id: str, name: str, arguments: str) -> dict:
        function: dict[str, str] = {}
        if name:
            function["name"] = name
        if arguments:
            function["arguments"] = arguments
        tool_call: dict[str, Any] = {
            "index": index,
            "type": "function",
            "function": function,
        }
        if call_id:
            tool_call["id"] = call_id
        return {"choices": [{"delta": {"tool_calls": [tool_call]}}]}
