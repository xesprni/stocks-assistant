import catalog from "../../../app/constants/chart_indicators.json" with { type: "json" };
import type { NativeChartTheme } from "@/components/charts/native/types";
import type { ChartIndicatorKey, ChartIndicatorPreferences } from "@/types/market";

interface LineDefinition {
  label: string;
  period?: string;
  color: string;
  visible?: boolean;
}
interface IndicatorDefinition {
  params: Record<string, number>;
  lines: Record<string, LineDefinition>;
}

export const INDICATOR_DEFINITIONS: Record<ChartIndicatorKey, IndicatorDefinition> = catalog.indicators;
export const MAX_INDICATOR_PERIOD = catalog.maxPeriod;
export const MAX_BAND_MULTIPLIER = catalog.maxMultiplier;
export const EMPTY_CHART_PREFERENCES: ChartIndicatorPreferences = {};

export interface ResolvedChartLine {
  title: string;
  visible: boolean;
  color: string;
  negativeColor?: string;
}

export function resolveIndicator(
  key: ChartIndicatorKey,
  preferences: ChartIndicatorPreferences,
  theme: NativeChartTheme,
  legacyMA?: ReadonlySet<number>,
) {
  const spec = INDICATOR_DEFINITIONS[key];
  const preference = preferences[key];
  const params = { ...spec.params, ...preference?.params };
  const lines: Record<string, ResolvedChartLine> = {};
  for (const [id, line] of Object.entries(spec.lines)) {
    const style = preference?.lines?.[id];
    const signed = line.color === "signed";
    const themeColor = signed ? theme.up : theme[line.color as keyof NativeChartTheme] ?? line.color;
    // 旧版均线开关按原始周期标识槽位。调整周期后仍能找到同一条线的颜色和开关。
    const visible = key === "MA" && legacyMA && line.period
      ? legacyMA.has(spec.params[line.period]) : line.visible ?? true;
    lines[id] = {
      title: line.label + (line.period ? params[line.period] : "") + (key === "ROC" ? " %" : ""),
      visible: style?.visible ?? visible,
      color: style?.color ?? themeColor,
      negativeColor: signed ? style?.negative_color ?? theme.down : undefined,
    };
  }
  return { params, lines };
}
