import { catalogsFor, type AppLanguage } from "@/i18n";
import type { NativeChartTheme } from "./native/types";
import { INDICATOR_DEFINITIONS, resolveIndicator } from "@/lib/chart-indicator-settings";
import type { ChartIndicatorPreferences } from "@/types/market";
import { readStoredText } from "@/lib/local-storage";

// ── Types ─────────────────────────────────────────────────────────────────────

export type Period = "1D" | "1W" | "1M";

export const MA_PERIODS = [5, 10, 20, 60, 120, 250] as const;

export type MAPeriod = (typeof MA_PERIODS)[number];

export const DEFAULT_MA_PERIODS: readonly MAPeriod[] = [5, 10, 20];

export const MA_SELECTION_STORAGE_KEY = "stocks-assistant.chart-ma-periods";

export function readMAPeriods(): Set<MAPeriod> {
  try {
    const stored: unknown = JSON.parse(readStoredText(MA_SELECTION_STORAGE_KEY, "null"));
    if (Array.isArray(stored)) return new Set(MA_PERIODS.filter(period => stored.includes(period)));
  } catch { /* 旧版均线开关损坏时回退到原来的三条均线。 */ }
  return new Set(DEFAULT_MA_PERIODS);
}

export function maDefinitions(theme: NativeChartTheme, preferences: ChartIndicatorPreferences, legacy: ReadonlySet<MAPeriod>) {
  const { params, lines } = resolveIndicator("MA", preferences, theme, legacy);
  return MA_PERIODS.map(slot => {
    const id = "ma" + slot;
    return { slot, period: params[INDICATOR_DEFINITIONS.MA.lines[id].period!], ...lines[id] };
  });
}

export type SubIndicatorKey = "MACD" | "KDJ" | "RSI" | "CCI" | "WR" | "DMI" | "OSC" | "ATR" | "OBV" | "ROC";

export type OverlayIndicatorKey = "BBI" | "BOLL" | "BBIBOLL" | "EMA" | "MA" | "VOLMA";

export type IndicatorKey = SubIndicatorKey | OverlayIndicatorKey;

export interface Props {
  language: AppLanguage;
  symbol: string;
  onSymbolChange: (s: string) => void;
  onBack?: () => void;
  backLabel?: string;
  backAriaLabel?: string;
  embedded?: boolean;
  showSessionPicker?: boolean;
  metricsRefreshMs?: number;
}

export const technicalCopy = catalogsFor("technicalAnalysis");

export type TechnicalCopy = (typeof technicalCopy)[AppLanguage];

// ── Indicator selector + display ──────────────────────────────────────────────

export const SUB_INDICATORS: { key: SubIndicatorKey; label: string; color: string }[] = [
  { key: "ATR", label: "ATR", color: "#d97706" },
  { key: "OBV", label: "OBV", color: "#2563eb" },
  { key: "ROC", label: "ROC", color: "#7c3aed" },
  { key: "MACD", label: "MACD", color: "#2563eb" },
  { key: "KDJ", label: "KDJ", color: "#d97706" },
  { key: "RSI", label: "RSI", color: "#7c3aed" },
  { key: "CCI", label: "CCI", color: "#0f766e" },
  { key: "WR", label: "WR", color: "#be123c" },
  { key: "DMI", label: "DMI", color: "#0284c7" },
  { key: "OSC", label: "OSC", color: "#ea580c" },
];

export const OVERLAY_INDICATORS: { key: OverlayIndicatorKey; label: string; color: string }[] = [
  { key: "MA", label: "MA", color: "#d97706" },
  { key: "VOLMA", label: "VOL MA", color: "#0284c7" },
  { key: "BOLL", label: "BOLL", color: "#ca8a04" },
  { key: "BBI", label: "BBI", color: "#2563eb" },
  { key: "BBIBOLL", label: "BBIBOLL", color: "#ea580c" },
  { key: "EMA", label: "EMA", color: "#7c3aed" },
];
