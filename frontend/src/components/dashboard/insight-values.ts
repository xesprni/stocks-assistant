import { getMessages, localeFor, type AppLanguage } from "@/i18n";
import type { DashboardSymbolInsightSection } from "@/types/app";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasInsightValue(value: unknown): boolean {
  if (value == null || value === "") return false;
  if (Array.isArray(value)) return value.some(hasInsightValue);
  if (isRecord(value)) return Object.values(value).some(hasInsightValue);
  return true;
}

export function displayInsightValue(value: unknown, language: AppLanguage): string {
  if (value == null || value === "") return "";
  if (typeof value === "boolean") return value ? (getMessages(language).dashboard.yes) : (getMessages(language).dashboard.no);
  if (typeof value === "number") return value.toLocaleString(localeFor(language), { maximumFractionDigits: 4 });
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((item) => displayInsightValue(item, language)).filter(Boolean).join(" · ");
  if (isRecord(value)) {
    const direct = firstInsightText(value, ["desc", "name", "title", "value", "target", "recommend", "date_str", "date"], language);
    if (direct) return direct;
    return Object.entries(value)
      .filter(([, entryValue]) => hasInsightValue(entryValue))
      .slice(0, 3)
      .map(([key, entryValue]) => `${key}: ${displayInsightValue(entryValue, language)}`)
      .join(" · ");
  }
  return String(value);
}

export function firstInsightText(record: Record<string, unknown>, keys: string[], language: AppLanguage): string {
  for (const key of keys) {
    const text = displayInsightValue(record[key], language);
    if (text) return text;
  }
  return "";
}

export function dateInsightText(value: unknown, language: AppLanguage): string {
  const text = typeof value === "number" ? String(value) : displayInsightValue(value, language);
  if (/^\d{8}$/.test(text)) return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6)}`;
  const epoch = /^(?:\d{10}|\d{13})$/.test(text);
  if (epoch || /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const date = epoch ? new Date(Number(text) * (text.length === 10 ? 1000 : 1)) : new Date(text);
    if (Number.isFinite(date.getTime())) {
      return date.toLocaleString(localeFor(language), {
        year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short",
      });
    }
  }
  return text.replace(/^(\d{4}-\d{2}-\d{2})T(?=\d{2}:\d{2})/, "$1 ");
}

export function publicHttpUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim())) return undefined;
  try {
    const url = new URL(value.trim());
    if (!url.username && !url.password) return url.href;
  } catch {
    // 部分历史公告只带文件名，没有可以打开的原文地址。
  }
  return undefined;
}

export function sectionHasInsightContent(section: DashboardSymbolInsightSection | undefined): boolean {
  if (!section) return false;
  return section.items.length > 0 || hasInsightValue(section.data);
}

export function sectionRecords(section: DashboardSymbolInsightSection | undefined): Array<Record<string, unknown>> {
  return section?.items.filter(isRecord) ?? [];
}
