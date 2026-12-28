import { CONFIG_PAYLOAD_KEYS_BY_DRAFT_KEY, PERSONAL_CONFIG_PAYLOAD_KEYS } from "@/lib/config-fields";
import { parseJsonObject } from "@/lib/json";
import type { ConfigDraft } from "@/types/app";

function finiteNumber(value: unknown, fallback?: number): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

/**
 * 将前端配置草稿按变更字段与权限边界整理为后端 PATCH /api/v1/config 请求体。
 */
export function buildConfigPayload(
  source: ConfigDraft,
  changedKeys: Array<keyof ConfigDraft> | undefined,
  isSystemManager: boolean,
): Record<string, unknown> {
  let allowedPayloadKeys: Set<string> | null = null;
  if (changedKeys?.length) {
    allowedPayloadKeys = new Set<string>();
    for (const key of changedKeys) {
      for (const payloadKey of CONFIG_PAYLOAD_KEYS_BY_DRAFT_KEY[key] ?? []) {
        allowedPayloadKeys.add(payloadKey);
      }
    }
  } else if (!isSystemManager) {
    return {};
  }

  if (!isSystemManager && allowedPayloadKeys) {
    allowedPayloadKeys = new Set([...allowedPayloadKeys].filter((key) => PERSONAL_CONFIG_PAYLOAD_KEYS.has(key)));
    if (allowedPayloadKeys.size === 0) {
      return {};
    }
  }

  const shouldInclude = (key: string) => !allowedPayloadKeys || allowedPayloadKeys.has(key);
  const mcpServers = shouldInclude("mcp_servers")
    ? parseJsonObject(source.mcp_servers_text || "{}", "MCP Servers JSON") as Record<string, Record<string, unknown>>
    : {};
  const isCodexOAuth = source.llm_provider === "openai_responses" && source.llm_auth_mode === "codex";

  const payload: Record<string, unknown> = {
    llm_provider: isCodexOAuth ? "openai_responses" : "openai_compatible",
    llm_auth_mode: isCodexOAuth ? "codex" : "api_key",
    llm_api_base: source.llm_api_base,
    llm_model: source.llm_model,
    llm_codex_auth_file: source.llm_codex_auth_file ?? "",
    llm_codex_api_base: source.llm_codex_api_base ?? "https://chatgpt.com/backend-api/codex",
    llm_codex_model: source.llm_codex_model,
    llm_temperature: source.llm_temperature == null ? null : finiteNumber(source.llm_temperature),
    llm_max_output_tokens: Math.max(0, Math.floor(finiteNumber(source.llm_max_output_tokens, 0) ?? 0)),
    llm_reasoning_effort: source.llm_reasoning_effort,
    llm_tool_choice: source.llm_tool_choice || "auto",
    image_generation_model: source.image_generation_model,
    image_generation_api_base: source.image_generation_api_base,
    ocr_model: source.ocr_model,
    ocr_api_base: source.ocr_api_base,
    embedding_auth_mode: source.embedding_auth_mode ?? "api_key",
    embedding_api_base: source.embedding_api_base,
    embedding_model: source.embedding_model,
    embedding_provider: source.embedding_provider,
    embedding_codex_auth_file: source.embedding_codex_auth_file ?? "",
    embedding_codex_api_base: source.embedding_codex_api_base ?? "https://chatgpt.com/backend-api/codex",
    embedding_codex_model: source.embedding_codex_model ?? "text-embedding-3-small",
    workspace_dir: source.workspace_dir,
    app_language: source.app_language,
    app_theme_color: source.app_theme_color,
    app_glass_intensity: finiteNumber(source.app_glass_intensity),
    auth_max_devices_per_user: finiteNumber(source.auth_max_devices_per_user, 5),
    agent_max_steps: finiteNumber(source.agent_max_steps),
    agent_max_context_tokens: finiteNumber(source.agent_max_context_tokens),
    agent_max_context_turns: finiteNumber(source.agent_max_context_turns),
    agent_tool_allowlist: source.agent_tool_allowlist,
    agent_allow_all_mcp_tools: source.agent_allow_all_mcp_tools,
    multi_agent_enabled: source.multi_agent_enabled,
    multi_agent_max_parallel_agents: finiteNumber(source.multi_agent_max_parallel_agents),
    multi_agent_max_tasks_per_batch: finiteNumber(source.multi_agent_max_tasks_per_batch, 12),
    multi_agent_task_timeout_seconds: finiteNumber(source.multi_agent_task_timeout_seconds, 180),
    multi_agent_default_max_steps: finiteNumber(source.multi_agent_default_max_steps),
    multi_agent_max_depth: finiteNumber(source.multi_agent_max_depth),
    multi_agent_dangerous_tools: source.multi_agent_dangerous_tools,
    multi_agent_roles: source.multi_agent_roles,
    knowledge_enabled: source.knowledge_enabled,
    memory_enabled: source.memory_enabled,
    memory_auto_curate_enabled: source.memory_auto_curate_enabled,
    memory_curator_min_importance: finiteNumber(source.memory_curator_min_importance),
    memory_curator_min_confidence: finiteNumber(source.memory_curator_min_confidence),
    scheduler_enabled: source.scheduler_enabled,
    tracing_enabled: source.tracing_enabled,
    product_analytics_enabled: source.product_analytics_enabled,
    quant_enabled: source.quant_enabled,
    quant_auto_trading_enabled: source.quant_auto_trading_enabled,
    quant_initial_capital: finiteNumber(source.quant_initial_capital),
    quant_max_position_pct: finiteNumber(source.quant_max_position_pct),
    quant_max_daily_loss_pct: finiteNumber(source.quant_max_daily_loss_pct),
    quant_auto_symbols: source.quant_auto_symbols ?? [],
    quant_auto_interval_seconds: finiteNumber(source.quant_auto_interval_seconds, 900),
    quant_auto_min_confidence: finiteNumber(source.quant_auto_min_confidence, 0.6),
    quant_auto_order_quantity: finiteNumber(source.quant_auto_order_quantity, 1),
    quant_auto_cooldown_seconds: finiteNumber(source.quant_auto_cooldown_seconds, 3600),
    ibkr_enabled: source.ibkr_enabled,
    ibkr_host: source.ibkr_host,
    ibkr_port: finiteNumber(source.ibkr_port),
    ibkr_client_id: finiteNumber(source.ibkr_client_id),
    ibkr_paper_trading: source.ibkr_paper_trading,
    telegram_enabled: source.telegram_enabled,
    telegram_chat_id: source.telegram_chat_id ?? "",
    telegram_api_base: source.telegram_api_base ?? "https://api.telegram.org",
    telegram_parse_mode: source.telegram_parse_mode ?? "",
    debug: source.debug,
    system_prompt: source.system_prompt,
    mcp_servers: mcpServers,
    mcp_tool_timeout_seconds: finiteNumber(source.mcp_tool_timeout_seconds, 60),
    longbridge_http_url: source.longbridge_http_url ?? "",
    longbridge_auth_mode: source.longbridge_auth_mode ?? "apikey",
    longbridge_quote_ws_url: source.longbridge_quote_ws_url ?? "",
    search_api_url: source.search_api_url ?? "https://api.bocha.cn/v1/web-search",
  };

  if (source.llm_api_key.trim()) {
    payload.llm_api_key = source.llm_api_key.trim();
  }
  if (source.embedding_api_key.trim()) {
    payload.embedding_api_key = source.embedding_api_key.trim();
  }
  if (source.image_generation_api_key.trim()) {
    payload.image_generation_api_key = source.image_generation_api_key.trim();
  }
  if (source.ocr_api_key.trim()) {
    payload.ocr_api_key = source.ocr_api_key.trim();
  }
  if (source.telegram_bot_token.trim()) {
    payload.telegram_bot_token = source.telegram_bot_token.trim();
  }
  if (source.longbridge_app_key.trim()) {
    payload.longbridge_app_key = source.longbridge_app_key.trim();
  }
  if (source.longbridge_app_secret.trim()) {
    payload.longbridge_app_secret = source.longbridge_app_secret.trim();
  }
  if (source.longbridge_access_token.trim()) {
    payload.longbridge_access_token = source.longbridge_access_token.trim();
  }
  if (source.search_api_key.trim()) {
    payload.search_api_key = source.search_api_key.trim();
  }
  // 账户编号与其他凭据一样，空输入表示保留已保存的掩码值。
  if (source.ibkr_account?.trim()) {
    payload.ibkr_account = source.ibkr_account.trim();
  }

  return Object.fromEntries(
    Object.entries(payload).filter(([key, value]) => shouldInclude(key) && value !== undefined),
  );
}
