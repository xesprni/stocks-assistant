"""通过真实工具协议、用户配置和委派路径验证图像模型；仅替换外部模型传输。"""

import base64
import io
import json
import re
import threading
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from app import config, deps
from app.api import agent as agent_api
from app.api import config as config_api
from app.api import scheduler as scheduler_api
from app.api import tools as tools_api
from app.config import Settings
from app.core import app_store
from app.core.agent.factory import create_agent, create_agent_tools
from app.core.agent.run_service import ChatRunManager
from app.core.image_models import service
from app.core.security import CurrentUser, get_current_user
from app.core.session import ChatSessionStore
from app.core.tools.call_context import AgentCancelledError, ToolCallContext
from app.core.tools.image_models import GenerateImageTool, OCRImageTool


def image_bytes(fmt="PNG"):
    buffer = io.BytesIO()
    Image.new("RGB", (16, 8), "white").save(buffer, format=fmt)
    return buffer.getvalue()


@pytest.fixture
def settings(tmp_path):
    return Settings(
        workspace_dir=str(tmp_path),
        memory_enabled=False,
        agent_tool_allowlist=["generate_image", "ocr_image", "delegate_agent"],
        llm_api_base="https://chat.test/v1",
        llm_api_key="chat-secret",
        llm_model="chat-only",
        image_generation_model="cover",
        image_generation_api_base="https://images.test/v1/",
        image_generation_api_key="cover-secret",
        ocr_model="reader",
        ocr_api_base="https://vision.test/v1/",
        ocr_api_key="reader-secret",
    )


@pytest.fixture
def serve(monkeypatch):
    clients = []

    def install(handler):
        client = httpx.Client(transport=httpx.MockTransport(handler))
        clients.append(client)
        monkeypatch.setattr(service.httpx, "stream", client.stream)
        return client

    yield install
    for client in clients:
        client.close()


@pytest.mark.usefixtures("authorized_test_users")
def test_tools_use_separate_models_and_only_publish_workspace_references(settings, serve):
    png = image_bytes()
    encoded = base64.b64encode(png).decode()

    def respond(request):
        body = json.loads(request.content)
        if request.url.host == "images.test":
            assert request.url.path == "/v1/images/generations"
            assert request.headers["Authorization"] == "Bearer cover-secret"
            assert body == {"model": "cover", "prompt": "a cover", "size": "1536x1024"}
            return httpx.Response(200, json={"data": [{"b64_json": encoded}]})
        assert str(request.url) == "https://vision.test/v1/chat/completions"
        assert request.headers["Authorization"] == "Bearer reader-secret"
        assert body["model"] == "reader"
        assert (
            body["messages"][0]["content"][1]["image_url"]["url"]
            == f"data:image/png;base64,{encoded}"
        )
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": [
                                {"type": "text", "text": "营收（万元）"},
                                {"type": "text", "text": "135.20"},
                            ]
                        }
                    }
                ]
            },
        )

    serve(respond)
    tools = {tool.name: tool for tool in create_agent_tools(settings, "alice")}
    result = tools["generate_image"].execute_tool({"prompt": "a cover", "size": "1536x1024"})
    assert result.status == "success", result.result
    path = result.result["image_path"]
    assert (Path(settings.workspace_dir) / "users/alice" / path).read_bytes() == png
    assert result.result["files"] == {"image": path}
    assert (result.result["width"], result.result["height"]) == (16, 8)
    assert result.ext_data["rendered_images"][0]["artifact_id"] == result.result["artifact_id"]
    ocr = tools["ocr_image"].execute({"path": path})
    assert ocr.result == {"path": path, "model": "reader", "text": "营收（万元）\n135.20"}
    assert ocr.ext_data["sources"][0]["title"] == path
    assert encoded not in json.dumps([result.result, result.ext_data, ocr.result, ocr.ext_data])
    assert not create_agent_tools(settings.model_copy(update={"agent_tool_allowlist": []}), "alice")
    unconfigured = settings.model_copy(update={"ocr_model": "", "image_generation_model": ""})
    assert [tool.name for tool in create_agent_tools(unconfigured, "alice")] == ["delegate_agent"]


@pytest.mark.usefixtures("authorized_test_users")
@pytest.mark.parametrize("delegation_enabled", [True, False])
@pytest.mark.parametrize(
    "tool_name,arguments,model_url,model_name",
    [
        ("ocr_image", {"path": "input.png"}, "https://vision.test/v1/chat/completions", "reader"),
        (
            "generate_image",
            {"prompt": "cover"},
            "https://images.test/v1/images/generations",
            "cover",
        ),
    ],
)
def test_chat_routes_single_image_operation_to_configured_model(
    settings, serve, monkeypatch, delegation_enabled, tool_name, arguments, model_url, model_name
):
    settings = settings.model_copy(update={"multi_agent_enabled": delegation_enabled})
    png = image_bytes()
    encoded = base64.b64encode(png).decode()
    chat_url = "https://chat.test/v1/chat/completions"
    calls = []

    def respond(request):
        body = json.loads(request.content)
        url = str(request.url)
        calls.append((url, body["model"]))
        if url == model_url:
            if tool_name == "ocr_image":
                return httpx.Response(200, json={"choices": [{"message": {"content": "135.20"}}]})
            return httpx.Response(200, json={"data": [{"b64_json": encoded}]})
        assert url == chat_url and request.headers["Authorization"] == "Bearer chat-secret"
        assert encoded not in request.content.decode()
        assert f"call {tool_name} directly" in body["messages"][0]["content"]
        if body["messages"][-1]["role"] == "tool":
            result = json.loads(body["messages"][-1]["content"])["data"]
            assert result["model"] == model_name
            delta, finish = {"content": "done"}, "stop"
        else:
            call = {"name": tool_name, "arguments": json.dumps(arguments)}
            delta = {"tool_calls": [{"index": 0, "id": "image-call", "function": call}]}
            finish = "tool_calls"
        chunk = {"choices": [{"delta": delta, "finish_reason": finish}]}
        return httpx.Response(200, text=f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n")

    # 保留真实 Provider 和工具执行循环，仅在 HTTP 边界记录对话与图像请求的目的地。
    monkeypatch.setattr(deps.create_llm_provider(settings), "client", serve(respond))
    agent = create_agent("alice", settings)
    assert agent.workspace_dir is not None
    (Path(agent.workspace_dir) / "input.png").write_bytes(png)
    message = "Transcribe input.png" if tool_name == "ocr_image" else "Create a cover"
    assert agent.run_stream(message) == "done"
    assert calls == [(chat_url, "chat-only"), (model_url, model_name), (chat_url, "chat-only")]


@pytest.mark.parametrize(
    "failure", ["http", "malformed", "url", "base64", "jpeg", "oversize", "cancel"]
)
def test_invalid_or_cancelled_generation_never_publishes(
    settings, tmp_path, serve, monkeypatch, failure
):
    stop = threading.Event()

    def respond(request):
        if failure == "http":
            return httpx.Response(401, text="PRIVATE echoed body")
        if failure == "malformed":
            return httpx.Response(200, content=b"PRIVATE malformed")
        if failure == "url":
            return httpx.Response(200, json={"data": [{"url": "https://untrusted.test/private"}]})
        if failure == "cancel":
            stop.set()
        data = image_bytes("JPEG" if failure == "jpeg" else "PNG")
        encoded = "!!PRIVATE!!" if failure == "base64" else base64.b64encode(data).decode()
        return httpx.Response(200, json={"data": [{"b64_json": encoded}]})

    if failure == "oversize":
        monkeypatch.setattr(service, "MAX_IMAGE_BYTES", 8)
    serve(respond)
    tool = GenerateImageTool(service.ImageModelService(str(tmp_path), settings))
    if failure == "cancel":
        with pytest.raises(AgentCancelledError):
            tool.execute_tool({"prompt": "cover"}, ToolCallContext(cancel_event=stop))
    else:
        result = tool.execute({"prompt": "cover"})
        assert result.status == "error"
        assert (
            "PRIVATE" not in result.result
            and settings.image_generation_api_key not in result.result
        )
    assert list((tmp_path / "artifacts/renderings").iterdir()) == []


def test_ocr_checks_workspace_image_before_transmission(settings, tmp_path, serve):
    workspace = tmp_path / "alice"
    workspace.mkdir()
    outside = tmp_path / "other.png"
    outside.write_bytes(image_bytes())
    (workspace / "link.png").symlink_to(outside)
    (workspace / "fake.png").write_text("confidential text")
    serve(lambda request: pytest.fail("Invalid input reached model provider"))
    tool = OCRImageTool(service.ImageModelService(str(workspace), settings))
    for path in ("../other.png", str(outside), "link.png", "fake.png", "missing.png", " "):
        assert tool.execute({"path": path}).status == "error"
    (workspace / "artifacts").symlink_to(tmp_path)
    generator = GenerateImageTool(service.ImageModelService(str(workspace), settings))
    assert generator.execute({"prompt": "cover"}).status == "error"


@pytest.mark.parametrize(
    "message,reason", [("", "stop"), ("partial", "length"), (None, "content_filter")]
)
def test_incomplete_ocr_is_an_error(settings, tmp_path, serve, message, reason):
    (tmp_path / "input.jpg").write_bytes(image_bytes("JPEG"))
    serve(
        lambda request: httpx.Response(
            200, json={"choices": [{"message": {"content": message}, "finish_reason": reason}]}
        )
    )
    tool = OCRImageTool(service.ImageModelService(str(tmp_path), settings))
    result = tool.execute({"path": "input.jpg"})
    assert result.status == "error" and result.ext_data is None


@pytest.fixture
def model_api(tmp_path, monkeypatch):
    store = app_store.AppStore(tmp_path / "app.db")
    monkeypatch.setattr(app_store, "_app_store", store)
    monkeypatch.setattr(config, "_config_instance", None)
    config.clear_effective_settings_cache()
    store.set_config_values({"workspace_dir": str(tmp_path / "workspace"), "memory_enabled": False})
    users = [
        CurrentUser(user["id"], name, name, (), frozenset(perms), True)
        for name, perms in (
            ("admin", ["*"]),
            ("reader", ["config:read", "chat:read", "chat:write"]),
        )
        for user in [store.create_user(name, "test-password-hash")]
    ]
    current = [users[0]]
    sessions = ChatSessionStore(str(tmp_path / "workspace"))
    manager = ChatRunManager()
    monkeypatch.setattr(agent_api, "get_session_store", lambda: sessions)
    monkeypatch.setattr(agent_api, "chat_runs", manager)
    app = FastAPI()
    for name, router in (
        ("agent", agent_api.router),
        ("config", config_api.router),
        ("tools", tools_api.router),
        ("scheduler", scheduler_api.router),
    ):
        app.include_router(router, prefix=f"/{name}")
    app.dependency_overrides[get_current_user] = lambda: current[0]
    with TestClient(app) as client:
        yield client, store, current, users
    manager.close()
    config.reset_settings_cache()


def test_config_masks_personal_credentials_and_protects_inherited_keys(model_api, settings):
    client, store, current, users = model_api
    invalid = client.patch("/config", json={"ocr_api_base": "https://user:secret@vision.test/v1"})
    assert invalid.status_code == 422 and "user:secret" not in invalid.text
    patch = {
        k: v
        for k, v in settings.model_dump().items()
        if k.startswith(("ocr_", "image_generation_"))
    }
    response = client.patch("/config", json=patch)
    assert response.is_success
    for prefix, key in (
        ("ocr", settings.ocr_api_key),
        ("image_generation", settings.image_generation_api_key),
    ):
        assert key not in response.text
        assert response.json()[f"has_{prefix}_api_key"] is True
        with store.connect() as db:
            raw = db.execute(
                "SELECT value_json FROM app_config WHERE key = ?", (f"{prefix}_api_key",)
            ).fetchone()[0]
        assert key not in raw
    current[0] = users[1]
    inherited = client.get("/config").json()
    assert not inherited["has_ocr_api_key"] and inherited["ocr_api_base"] == ""
    assert client.patch("/config", json={"ocr_api_base": "https://personal.test/v1"}).is_success
    assert config.get_effective_settings(users[1].id).ocr_api_key == ""
    assert client.patch(
        "/config", json={"ocr_api_key": "personal-secret", "ocr_model": "personal"}
    ).is_success
    assert config.get_effective_settings(users[1].id).ocr_model == "personal"
    assert config.get_effective_settings(users[0].id).ocr_api_key == settings.ocr_api_key


def test_direct_image_tools_require_their_own_models(model_api, settings, serve, monkeypatch):
    client, _, _, _ = model_api
    response = client.patch(
        "/config",
        json={
            "llm_model": settings.llm_model,
            "llm_api_base": settings.llm_api_base,
            "llm_api_key": settings.llm_api_key,
        },
    )
    assert response.is_success
    serve(lambda request: pytest.fail("Missing image model must fail before sending a request"))
    monkeypatch.setattr(deps, "create_llm_provider", lambda _: pytest.fail("Unexpected chat model"))
    for name, arguments, message in (
        ("ocr_image", {"path": "input.png"}, "Configure the OCR model"),
        ("generate_image", {"prompt": "cover"}, "Configure the image generation model"),
    ):
        response = client.post(f"/tools/{name}/execute", json={"arguments": arguments})
        assert response.is_success
        result = response.json()
        assert result["status"] == "error" and message in result["result"]


class DelegatingModel:
    def call(self, request):
        raise AssertionError("Unexpected non-streaming call")

    def call_stream(self, request):
        tools = {tool["name"] for tool in request.tools}
        content = json.dumps(request.messages, ensure_ascii=False)
        assert "data:image/" not in content and '"type": "image"' not in content
        if any(block.get("type") == "tool_result" for block in request.messages[-1]["content"]):
            if "delegate_agent" in tools:
                assert "135.20" in content and "artifacts/renderings/" in content
            reply = "ocr: 135.20" if tools == {"ocr_image"} else "done"
            yield {"choices": [{"delta": {"content": reply}, "finish_reason": "stop"}]}
            return
        if "delegate_agent" in tools:
            assert "image_specialist" in request.system
            name, args = (
                "delegate_agent",
                {
                    "tasks": [
                        {
                            "id": "cover",
                            "role": "image_specialist",
                            "tools": ["generate_image"],
                            "task": "Generate cover",
                        },
                        {
                            "id": "read",
                            "role": "image_specialist",
                            "tools": ["ocr_image"],
                            "task": "Read cover",
                            "depends_on": ["cover"],
                        },
                    ]
                },
            )
        elif tools == {"generate_image"}:
            name, args = "generate_image", {"prompt": "cover"}
        else:
            assert tools == {"ocr_image"}
            path = re.search(r"artifacts/renderings/[0-9a-f]{32}/image\.png", content)
            assert path is not None
            name, args = "ocr_image", {"path": path.group()}
        yield {
            "choices": [
                {
                    "delta": {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": name,
                                "function": {"name": name, "arguments": json.dumps(args)},
                            }
                        ]
                    },
                    "finish_reason": "tool_calls",
                }
            ]
        }


def test_chat_and_scheduled_delegation_return_downloadable_images(
    model_api, settings, serve, monkeypatch
):
    client, _, current, users = model_api
    store = app_store.get_app_store()
    store.set_user_config_values(
        users[0].id,
        {
            "image_generation_model": "cover",
            "image_generation_api_base": settings.image_generation_api_base,
            "ocr_model": "reader",
            "ocr_api_base": settings.ocr_api_base,
        },
    )
    config.reset_settings_cache(users[0].id)
    calls = []
    png = image_bytes()

    def respond(request):
        calls.append((str(request.url), json.loads(request.content)["model"]))
        if request.url.host == "images.test":
            return httpx.Response(
                200, json={"data": [{"b64_json": base64.b64encode(png).decode()}]}
            )
        return httpx.Response(200, json={"choices": [{"message": {"content": "135.20"}}]})

    serve(respond)
    monkeypatch.setattr(deps, "create_llm_provider", lambda settings: DelegatingModel())
    monkeypatch.setattr(deps, "get_skill_manager", lambda: None)
    response = client.post("/agent/chat", json={"message": "Delegate the image work"})
    assert response.is_success, response.text
    chat = response.json()
    assert chat["response"] == "done" and chat["sources"][0]["source_type"] == "ocr"
    history = client.get(f"/agent/sessions/{chat['session_id']}").json()["messages"][-1]
    assert history["metadata"]["rendered_images"] == chat["rendered_images"]
    stream = client.post("/agent/stream", json={"message": "Delegate the image work"})
    events = [
        json.loads(line[6:]) for line in stream.text.splitlines() if line.startswith("data: ")
    ]
    streamed_images = events[-1]["data"]["rendered_images"]
    assert events[-1]["type"] == "agent_end" and len(streamed_images) == 1
    assert any(
        event["type"] == "subagent_end" and event["data"]["rendered_images"] == streamed_images
        for event in events
    )
    create = client.post(
        "/scheduler/tasks",
        json={"name": "daily", "prompt": "Delegate the image work", "schedule": "every 1 hour"},
    )
    assert create.is_success, create.text
    task = create.json()["id"]
    run = client.post(f"/scheduler/tasks/{task}/run")
    assert run.is_success and run.json()["status"] == "success", run.text
    saved = client.get(f"/scheduler/tasks/{task}/runs").json()["runs"][0]
    assert saved["rendered_images"] == run.json()["rendered_images"]
    assert saved["output_preview"] == "done"
    paths = [
        f"/tools/render-image/{image['artifact_id']}/image.png"
        for image in (chat["rendered_images"][0], streamed_images[0], saved["rendered_images"][0])
    ]
    assert len(set(paths)) == 3
    assert all(client.get(path).content == png for path in paths)
    current[0] = users[1]
    assert all(client.get(path).status_code == 404 for path in paths)
    expected_calls = [
        ("https://images.test/v1/images/generations", "cover"),
        ("https://vision.test/v1/chat/completions", "reader"),
    ]
    assert calls == expected_calls * 3
