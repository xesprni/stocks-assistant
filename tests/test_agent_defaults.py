import json
from pathlib import Path

import httpx
import pytest

from app import deps
from app.config import Settings
from app.core.agent import factory
from app.core.agent.agent import Agent
from app.core.agent.executor import AgentStreamExecutor
from app.core.agent.models import LLMRequest
from app.core.app_store import AppStore
from app.core.llm.errors import ProviderError
from app.core.llm.model_defaults import input_token_budget, model_context_window
from app.core.llm.provider import OpenAICompatibleProvider, OpenAIResponsesProvider


def test_example_and_legacy_migration_use_consistent_agent_defaults(tmp_path):
    defaults = Settings()
    example = json.loads((Path(__file__).resolve().parents[1] / "config.example.json").read_text())
    for key in (
        "llm_model",
        "llm_codex_model",
        "llm_temperature",
        "llm_max_output_tokens",
        "llm_reasoning_effort",
        "llm_tool_choice",
        "agent_max_steps",
        "agent_max_context_tokens",
        "agent_max_context_turns",
    ):
        assert example[key] == getattr(defaults, key)

    legacy = {
        "llm_provider": "openai_responses",
        "llm_api_base": defaults.llm_codex_api_base,
        "llm_model": "my-deployment",
        "llm_temperature": 0,
        "llm_reasoning_effort": "low",
        "agent_max_steps": 20,
        "agent_max_context_tokens": 50000,
        "agent_max_context_turns": 20,
    }
    config_file = tmp_path / "config.json"
    config_file.write_text(json.dumps(legacy))
    store = AppStore(tmp_path / "app.db")
    assert store.migrate_config_json_once(config_file) == legacy
    config_file.write_text(json.dumps(example))
    assert store.migrate_config_json_once(config_file) == {}
    saved = Settings(**store.get_config())
    assert saved.active_llm_model == "my-deployment"
    assert saved.llm_temperature == 0
    assert saved.llm_reasoning_effort == "low"
    assert (
        saved.agent_max_steps,
        saved.agent_max_context_tokens,
        saved.agent_max_context_turns,
    ) == (20, 50000, 20)


@pytest.mark.parametrize(
    ("model", "input_limit", "output_limit", "expected"),
    [
        ("openai/gpt-4o-2024-08-06", 0, 0, 115_200),
        ("gpt-4", 50_000, 2_000, 6_192),
        ("gpt-5.4-mini", 0, 0, 256_000),
        ("glm-5.1", 0, 40_000, 160_000),
        ("deepseek/deepseek-v4-pro", 0, 0, 256_000),
        ("claude-sonnet-4-5-20250929", 50_000, 0, 50_000),
        ("anthropic/claude-sonnet-4.5", 0, 0, 180_000),
        ("private-model", 0, 0, 28_800),
        ("private-model", 350_000, 0, 350_000),
    ],
)
def test_context_budget_reserves_output_and_supports_private_deployments(
    model, input_limit, output_limit, expected
):
    assert input_token_budget(model_context_window(model), input_limit, output_limit) == expected


@pytest.mark.parametrize("provider_cls", [OpenAICompatibleProvider, OpenAIResponsesProvider])
def test_transport_uses_selected_model_to_encode_sampling_and_output_limits(provider_cls):
    provider = provider_cls("fixture", model="private-model")
    responses = provider_cls is OpenAIResponsesProvider
    # request.model 可覆盖连接模型，网关前缀只用于能力判断。
    model = "openai/gpt-5.4-mini-2026-03-17"
    payload = provider._build_payload(LLMRequest(model=model))
    assert payload["model"] == model
    assert {
        "temperature",
        "reasoning",
        "reasoning_effort",
        "max_output_tokens",
        "max_tokens",
        "max_completion_tokens",
    }.isdisjoint(payload)
    payload = provider._build_payload(
        LLMRequest(
            model=model,
            thinking_enabled=True,
            reasoning_effort="auto",
            temperature=0,
            max_tokens=2048,
        )
    )
    assert "temperature" not in payload
    assert payload["max_output_tokens" if responses else "max_completion_tokens"] == 2048
    assert (
        payload["reasoning"]["effort"] if responses else payload["reasoning_effort"]
    ) == "medium"
    assert "max_tokens" not in payload

    payload = provider._build_payload(
        LLMRequest(temperature=0, max_tokens=512, thinking_enabled=True, reasoning_effort="max")
    )
    assert payload["temperature"] == 0
    assert payload["max_output_tokens" if responses else "max_tokens"] == 512
    assert (payload["reasoning"]["effort"] if responses else payload["reasoning_effort"]) == "max"
    payload = provider._build_payload(
        LLMRequest(model="gpt-4o", thinking_enabled=True, reasoning_effort="high")
    )
    assert {"reasoning", "reasoning_effort"}.isdisjoint(payload)


def test_codex_agent_trims_for_its_active_model_and_streams_default_parameters(
    monkeypatch, tmp_path
):
    settings = Settings(
        workspace_dir=str(tmp_path), memory_enabled=False, llm_auth_mode="codex", llm_model="gpt-4"
    )
    provider = OpenAIResponsesProvider("fixture", model=settings.active_llm_model)
    monkeypatch.setattr(deps, "create_llm_provider", lambda _: provider)
    monkeypatch.setattr(deps, "get_skill_manager", lambda: None)
    monkeypatch.setattr(factory, "create_agent_tools", lambda *args, **kwargs: [])
    agent = factory.create_agent(settings=settings)
    assert agent.model is not None
    assert agent.model.model == settings.llm_codex_model
    agent.messages = [{"role": "user", "content": str(i) + "x" * 8000} for i in range(6)]
    requests = []

    def reply(request):
        requests.append(json.loads(request.content))
        return httpx.Response(
            200,
            text='data: {"type":"response.output_text.delta","delta":"ok"}\n\ndata: {"type":"response.completed"}\n\n',
        )

    with httpx.Client(transport=httpx.MockTransport(reply)) as client:
        provider.client = client
        assert agent.run_stream("continue", clear_history=False) == "ok"
    assert len(requests) == 1
    assert len(requests[0]["input"]) == 7
    assert {"temperature", "reasoning", "max_output_tokens"}.isdisjoint(requests[0])


def test_tool_schemas_count_toward_budget_and_current_tool_results_survive_trim():
    from app.core.tools.base_tool import BaseTool, ToolResult

    class DummyQuoteTool(BaseTool):
        name = "quote"
        description = "x" * 400
        params = {}

        def execute(self, params):
            return ToolResult.success("ok")

    agent = Agent("system", max_context_tokens=240, enable_skills=False)
    executor = AgentStreamExecutor(agent, None, "system", [DummyQuoteTool()])
    for i in ("old", "active"):
        executor.messages.extend(
            [
                {"role": "user", "content": i},
                {
                    "role": "assistant",
                    "content": [{"type": "tool_use", "id": i, "name": "quote", "input": {}}],
                },
                {
                    "role": "user",
                    "content": [{"type": "tool_result", "tool_use_id": i, "content": i}],
                },
            ]
        )
    executor._trim_messages()
    assert executor.messages[0]["content"] == [{"type": "text", "text": "old"}]
    assert executor.messages[-2]["content"][0]["id"] == "active"
    assert executor.messages[-1]["content"][0]["tool_use_id"] == "active"


@pytest.mark.parametrize("status", ["completed", "failed"])
def test_codex_sync_summary_reads_terminal_stream_event(status):
    settings = Settings(llm_auth_mode="codex")
    provider = OpenAIResponsesProvider(
        "fixture",
        api_base=settings.llm_codex_api_base,
        model=settings.active_llm_model,
        store_response=False,
    )

    def reply(request):
        payload = json.loads(request.content)
        assert payload["stream"] and payload["store"] is False
        assert {"max_output_tokens", "temperature"}.isdisjoint(payload)
        response = (
            {"output_text": "OK"}
            if status == "completed"
            else {"error": {"message": "unavailable"}}
        )
        event = {"type": f"response.{status}", "response": response}
        return httpx.Response(200, text=f"data: {json.dumps(event)}\n\n")

    with httpx.Client(transport=httpx.MockTransport(reply)) as client:
        provider.client = client
        request = LLMRequest(
            model="gpt-5.4",
            temperature=0,
            system="Reply only with OK.",
            messages=[{"role": "user", "content": "check"}],
        )
        if status == "completed":
            assert provider.call(request)["choices"][0]["message"]["content"] == "OK"
        else:
            with pytest.raises(ProviderError, match="unavailable"):
                provider.call(request)
