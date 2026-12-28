/**
 * URL、数据 URI 与颜色安全校验辅助函数。
 */

const LOCAL_OAUTH_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function publicHttpUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim())) return undefined;
  try {
    const url = new URL(value.trim());
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) {
      return url.href;
    }
  } catch {
    // 忽略非法 URL 字符串。
  }
  return undefined;
}

/**
 * 校验 OAuth 弹窗跳转 URL，拦截 javascript:/data: 等协议注入以及凭据嵌入。
 */
export function validateOAuthUrl(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Invalid OAuth authorization URL");
  }
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error("Invalid OAuth authorization URL");
  }
  if (parsed.username || parsed.password) {
    throw new Error("OAuth authorization URL must not contain embedded credentials");
  }
  if (parsed.protocol === "https:") {
    return parsed.href;
  }
  if (parsed.protocol === "http:" && LOCAL_OAUTH_HOSTS.has(parsed.hostname.toLowerCase())) {
    return parsed.href;
  }
  throw new Error("OAuth authorization URL must use https");
}

export function safeImageDataUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return SAFE_IMAGE_DATA_URL.test(trimmed) ? trimmed : undefined;
}

export function safeHexColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return SAFE_HEX_COLOR.test(trimmed) ? trimmed : undefined;
}
