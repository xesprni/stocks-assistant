"""Agent 输入预算和请求参数所用的模型能力判断。"""

import re

from app.constants.configuration import DEFAULT_LLM_REASONING_EFFORT, LLM_REASONING_EFFORTS
from app.constants.llm import (
    CONTEXT_OUTPUT_RESERVE_RATIO,
    MAX_AUTO_INPUT_TOKENS,
    MODEL_CONTEXT_WINDOWS,
    UNKNOWN_MODEL_CONTEXT_WINDOW,
)


def model_id(model: str | None) -> str:
    # 兼容 openai/gpt-* 和带发布日期的快照，实际请求仍使用原始部署名。
    name = (model or "").strip().lower().rsplit("/", 1)[-1]
    if name.startswith("claude-"):
        name = name.replace(".", "-")
    return re.sub(r"-(?:\d{4}-\d{2}-\d{2}|\d{8}|latest)$", "", name)


def model_context_window(model: str | None) -> int | None:
    return MODEL_CONTEXT_WINDOWS.get(model_id(model))


def input_token_budget(window: int | None, input_limit: int | None, output_limit: int) -> int:
    if window is None and input_limit:
        # 未知部署的显式输入预算可高于自动回退窗口。
        return input_limit
    window = window or UNKNOWN_MODEL_CONTEXT_WINDOW
    reserve = max(int(window * CONTEXT_OUTPUT_RESERVE_RATIO), output_limit)
    return min(input_limit or MAX_AUTO_INPUT_TOKENS, max(1, window - reserve))


def is_openai_reasoning_model(name: str) -> bool:
    return name.startswith(("gpt-5", "gpt-6", "codex-")) or name.split("-", 1)[0] in {
        "o1",
        "o3",
        "o4",
    }


def normalize_reasoning_effort(value: object) -> str:
    effort = str(value or "").strip().lower()
    return effort if effort in LLM_REASONING_EFFORTS else DEFAULT_LLM_REASONING_EFFORT
