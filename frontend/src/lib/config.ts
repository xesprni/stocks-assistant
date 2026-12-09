import type { AppConfig, ConfigDraft } from "@/types/app";
import { normalizeThemeColor } from "@/lib/theme-color";
import { DEFAULT_GLASS_INTENSITY } from "@/lib/glass-appearance";

export const DEFAULT_LLM_MODEL = "gpt-5.4-mini";
export const CODEX_DEFAULT_MODEL = "gpt-6.2-sol";

export function toDraft(config: AppConfig): ConfigDraft {
  return {
    ...config,
    app_theme_color: normalizeThemeColor(config.app_theme_color),
    app_glass_intensity: config.app_glass_intensity ?? DEFAULT_GLASS_INTENSITY,
    llm_provider: config.llm_provider ?? "openai_compatible",
    llm_auth_mode: config.llm_auth_mode ?? "api_key",
    llm_codex_auth_file: config.llm_codex_auth_file ?? "",
    llm_codex_api_base: config.llm_codex_api_base ?? "https://chatgpt.com/backend-api/codex",
    llm_codex_model: config.llm_codex_model ?? CODEX_DEFAULT_MODEL,
    llm_temperature: config.llm_temperature ?? null,
    llm_max_output_tokens: config.llm_max_output_tokens ?? 0,
    llm_reasoning_effort: config.llm_reasoning_effort ?? "auto",
    llm_tool_choice: config.llm_tool_choice ?? "auto",
    embedding_auth_mode: config.embedding_auth_mode ?? "api_key",
    embedding_codex_auth_file: config.embedding_codex_auth_file ?? "",
    embedding_codex_api_base: config.embedding_codex_api_base ?? "https://chatgpt.com/backend-api/codex",
    embedding_codex_model: config.embedding_codex_model ?? "text-embedding-3-small",
    llm_api_key: "",
    embedding_api_key: "",
    image_generation_model: config.image_generation_model ?? "",
    image_generation_api_base: config.image_generation_api_base ?? "",
    image_generation_api_key: "",
    ocr_model: config.ocr_model ?? "",
    ocr_api_base: config.ocr_api_base ?? "",
    ocr_api_key: "",
    telegram_bot_token: "",
    telegram_chat_id: config.telegram_chat_id ?? "",
    telegram_api_base: config.telegram_api_base ?? "https://api.telegram.org",
    telegram_parse_mode: config.telegram_parse_mode ?? "",
    longbridge_app_key: "",
    longbridge_auth_mode: config.longbridge_auth_mode ?? "apikey",
    longbridge_app_secret: "",
    longbridge_access_token: "",
    longbridge_http_url: config.longbridge_http_url ?? "",
    longbridge_quote_ws_url: config.longbridge_quote_ws_url ?? "",
    search_api_url: config.search_api_url ?? "https://api.bocha.cn/v1/web-search",
    search_api_key: "",
    agent_tool_allowlist: config.agent_tool_allowlist ?? [],
    agent_allow_all_mcp_tools: config.agent_allow_all_mcp_tools ?? true,
    multi_agent_max_tasks_per_batch: config.multi_agent_max_tasks_per_batch ?? 12,
    multi_agent_task_timeout_seconds: config.multi_agent_task_timeout_seconds ?? 180,
    mcp_servers_text: JSON.stringify(config.mcp_servers ?? {}, null, 2),
    mcp_tool_timeout_seconds: config.mcp_tool_timeout_seconds ?? 60,
  };
}
