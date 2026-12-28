import { formatTemplate, getMessages, normalizeLanguage, type AppLanguage } from "@/i18n";

function resolveJsonCopy(language?: AppLanguage) {
  const lang = language ?? normalizeLanguage(
    typeof document !== "undefined" && document.documentElement.lang
      ? document.documentElement.lang
      : typeof navigator !== "undefined" ? navigator.language : undefined,
  );
  return getMessages(lang).shell.json;
}

export function formatJsonParseError(error: unknown, label = "JSON", language?: AppLanguage) {
  const copy = resolveJsonCopy(language);
  const message = error instanceof Error ? error.message : copy.syntaxError;
  if (/Unexpected non-whitespace character after JSON/i.test(message)) {
    return formatTemplate(copy.trailingContent, { label });
  }
  return formatTemplate(copy.parseError, { label, message });
}

export function parseJsonObject(text: string, label = "JSON", language?: AppLanguage) {
  const copy = resolveJsonCopy(language);
  const trimmed = text.trim();
  if (!trimmed) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    throw new Error(formatJsonParseError(error, label, language));
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(formatTemplate(copy.objectRequired, { label }));
  }
  return parsed as Record<string, unknown>;
}
