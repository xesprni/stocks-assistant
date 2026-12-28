import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG_PAYLOAD_KEYS_BY_DRAFT_KEY, PERSONAL_CONFIG_PAYLOAD_KEYS } from "../src/lib/config-fields.ts";
import { buildConfigPayload } from "../src/lib/config-payload.ts";
import type { ConfigDraft } from "../src/types/app.ts";

function makeBaseDraft(): ConfigDraft {
  return {
    llm_provider: "openai_compatible",
    llm_auth_mode: "api_key",
    llm_api_base: "https://api.openai.com/v1",
    llm_model: "gpt-5.4-mini",
    llm_codex_auth_file: "~/.codex/auth.json",
    llm_codex_api_base: "https://chatgpt.com/backend-api/codex",
    llm_codex_model: "gpt-6.2-sol",
    llm_temperature: 0.3,
    llm_max_output_tokens: 4096,
    llm_reasoning_effort: "medium",
    llm_tool_choice: "auto",
    has_codex_oauth: false,
    codex_oauth_account_id_masked: "",
    codex_oauth_error: "",
    llm_api_key_masked: "sk-****",
    has_llm_api_key: true,
    llm_api_key: "",
    embedding_auth_mode: "api_key",
    embedding_api_base: "https://api.openai.com/v1",
    embedding_model: "text-embedding-3-small",
    embedding_provider: "openai",
    embedding_codex_auth_file: "",
    embedding_codex_api_base: "https://chatgpt.com/backend-api/codex",
    embedding_codex_model: "text-embedding-3-small",
    has_embedding_codex_oauth: false,
    embedding_codex_oauth_account_id_masked: "",
    embedding_codex_oauth_error: "",
    embedding_api_key_masked: "",
    has_embedding_api_key: false,
    embedding_api_key: "",
    image_generation_model: "gpt-image-1",
    image_generation_api_base: "https://api.openai.com/v1",
    image_generation_api_key_masked: "",
    has_image_generation_api_key: false,
    image_generation_api_key: "",
    ocr_model: "gpt-4.1-mini",
    ocr_api_base: "https://api.openai.com/v1",
    ocr_api_key_masked: "",
    has_ocr_api_key: false,
    ocr_api_key: "",
    workspace_dir: "~/stocks-assistant",
    app_language: "zh",
    app_theme_color: "blue",
    app_glass_intensity: 55,
    chart_indicators: {},
    auth_max_devices_per_user: 5,
    agent_max_steps: 32,
    agent_max_context_tokens: 0,
    agent_max_context_turns: 40,
    agent_tool_allowlist: ["read_file"],
    agent_allow_all_mcp_tools: true,
    multi_agent_enabled: true,
    multi_agent_max_parallel_agents: 3,
    multi_agent_max_tasks_per_batch: 12,
    multi_agent_task_timeout_seconds: 180,
    multi_agent_default_max_steps: 8,
    multi_agent_max_depth: 1,
    multi_agent_dangerous_tools: ["bash"],
    multi_agent_roles: {},
    knowledge_enabled: true,
    memory_enabled: true,
    memory_auto_curate_enabled: true,
    memory_curator_min_importance: 0.7,
    memory_curator_min_confidence: 0.7,
    scheduler_enabled: true,
    tracing_enabled: true,
    product_analytics_enabled: true,
    quant_enabled: true,
    quant_auto_trading_enabled: true,
    quant_initial_capital: 100000,
    quant_max_position_pct: 0.2,
    quant_max_daily_loss_pct: 0.02,
    quant_auto_symbols: ["AAPL.US", "MSFT.US"],
    quant_auto_interval_seconds: 900,
    quant_auto_min_confidence: 0.65,
    quant_auto_order_quantity: 5,
    quant_auto_cooldown_seconds: 3600,
    ibkr_enabled: true,
    ibkr_host: "127.0.0.1",
    ibkr_port: 7497,
    ibkr_client_id: 1001,
    ibkr_account_masked: "DU****12",
    has_ibkr_account: true,
    ibkr_account: "",
    ibkr_paper_trading: true,
    debug: false,
    telegram_enabled: false,
    telegram_bot_token: "",
    telegram_chat_id: "@alerts",
    telegram_api_base: "https://api.telegram.org",
    telegram_parse_mode: "",
    system_prompt: "You are an assistant.",
    mcp_servers: {},
    mcp_servers_text: "{}",
    mcp_tool_timeout_seconds: 60,
    longbridge_auth_mode: "apikey",
    longbridge_app_key: "",
    longbridge_app_secret: "",
    longbridge_access_token: "",
    longbridge_http_url: "https://openapi.longportapp.com",
    longbridge_quote_ws_url: "wss://openapi-quote.longportapp.com",
    search_api_url: "https://api.bocha.cn/v1/web-search",
    search_api_key: "",
  };
}

test("every draft key declared in CONFIG_PAYLOAD_KEYS_BY_DRAFT_KEY produces its expected payload keys", () => {
  const draft: ConfigDraft = {
    ...makeBaseDraft(),
    llm_api_key: "sk-live",
    embedding_api_key: "sk-emb",
    image_generation_api_key: "sk-img",
    ocr_api_key: "sk-ocr",
    telegram_bot_token: "123:token",
    longbridge_app_key: "lb-key",
    longbridge_app_secret: "lb-secret",
    longbridge_access_token: "lb-token",
    search_api_key: "search-key",
    ibkr_account: "DU999999",
  };

  for (const [draftKey, expectedPayloadKeys] of Object.entries(CONFIG_PAYLOAD_KEYS_BY_DRAFT_KEY)) {
    const payload = buildConfigPayload(draft, [draftKey as keyof ConfigDraft], true);
    for (const payloadKey of expectedPayloadKeys ?? []) {
      assert.ok(
        payloadKey in payload,
        `Draft key "${draftKey}" must emit payload key "${payloadKey}"`,
      );
    }
  }
});

test("quant auto-trading fields serialize accurately for both admin and personal users", () => {
  const draft: ConfigDraft = {
    ...makeBaseDraft(),
    quant_auto_symbols: ["NVDA.US", "TSM.US"],
    quant_auto_interval_seconds: 600,
    quant_auto_min_confidence: 0.72,
    quant_auto_order_quantity: 10,
    quant_auto_cooldown_seconds: 1800,
  };
  const keys: Array<keyof ConfigDraft> = [
    "quant_auto_symbols",
    "quant_auto_interval_seconds",
    "quant_auto_min_confidence",
    "quant_auto_order_quantity",
    "quant_auto_cooldown_seconds",
  ];

  for (const isAdmin of [true, false]) {
    const payload = buildConfigPayload(draft, keys, isAdmin);
    assert.deepEqual(payload, {
      quant_auto_symbols: ["NVDA.US", "TSM.US"],
      quant_auto_interval_seconds: 600,
      quant_auto_min_confidence: 0.72,
      quant_auto_order_quantity: 10,
      quant_auto_cooldown_seconds: 1800,
    });
  }
});

test("non-admin users cannot emit system-only fields while personal fields remain allowed", () => {
  const draft = makeBaseDraft();
  const systemOnlyKeys: Array<keyof ConfigDraft> = [
    "workspace_dir",
    "system_prompt",
    "agent_tool_allowlist",
    "agent_allow_all_mcp_tools",
    "auth_max_devices_per_user",
    "app_glass_intensity",
    "llm_codex_auth_file",
    "llm_codex_api_base",
    "embedding_codex_auth_file",
    "embedding_codex_api_base",
    "longbridge_http_url",
    "longbridge_quote_ws_url",
  ];

  for (const key of systemOnlyKeys) {
    assert.equal(PERSONAL_CONFIG_PAYLOAD_KEYS.has(key), false, `${key} must stay admin-only`);
    assert.deepEqual(buildConfigPayload(draft, [key], false), {});
  }

  assert.deepEqual(buildConfigPayload(draft, ["llm_model", "workspace_dir"], false), {
    llm_model: "gpt-5.4-mini",
  });
});

test("temperature preserves explicit null and zero, and blank secrets omit payload keys", () => {
  const draft = makeBaseDraft();
  assert.deepEqual(buildConfigPayload({ ...draft, llm_temperature: null }, ["llm_temperature"], true), {
    llm_temperature: null,
  });
  assert.deepEqual(buildConfigPayload({ ...draft, llm_temperature: 0 }, ["llm_temperature"], true), {
    llm_temperature: 0,
  });
  assert.deepEqual(buildConfigPayload({ ...draft, llm_api_key: "   " }, ["llm_api_key"], true), {});
  assert.deepEqual(buildConfigPayload({ ...draft, ibkr_account: "  " }, ["ibkr_account"], true), {});
});
