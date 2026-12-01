import { INDICATOR_DEFINITIONS, MAX_BAND_MULTIPLIER, MAX_INDICATOR_PERIOD } from "@/lib/chart-indicator-settings";
import type { ChartIndicatorKey, ChartIndicatorPreference, ChartLineStyle } from "@/types/market";

export interface IndicatorDraft {
  params: Record<string, string>;
  lines: Record<string, ChartLineStyle>;
}

export function indicatorDraft(
  key: ChartIndicatorKey, preference?: ChartIndicatorPreference, legacyMA?: ReadonlySet<number>,
): IndicatorDraft {
  const spec = INDICATOR_DEFINITIONS[key];
  const params = Object.fromEntries(Object.entries(spec.params).map(([name, value]) =>
    [name, String(preference?.params?.[name] ?? value)]));
  const lines = { ...preference?.lines };
  if (key === "MA") {
    for (const [id, line] of Object.entries(spec.lines)) {
      const visible = lines[id]?.visible ?? legacyMA?.has(spec.params[line.period!]) ?? line.visible ?? true;
      lines[id] = { ...lines[id], visible };
    }
  }
  return { params, lines };
}

export function draftError(key: ChartIndicatorKey, draft: IndicatorDraft) {
  for (const [name, raw] of Object.entries(draft.params)) {
    const value = Number(raw);
    if (name === "multiplier") {
      if (!Number.isFinite(value) || value <= 0 || value > MAX_BAND_MULTIPLIER) return "multiplierError";
    } else if (!Number.isInteger(value) || value < 1 || value > MAX_INDICATOR_PERIOD) return "periodError";
  }
  if (key === "MACD" && Number(draft.params.fast) >= Number(draft.params.slow)) return "macdOrderError";
  return null;
}

// 只写入偏离默认值的设置，使没有指定颜色的线条继续跟随主题与涨跌配色。
export function draftPreference(key: ChartIndicatorKey, draft: IndicatorDraft): ChartIndicatorPreference {
  const spec = INDICATOR_DEFINITIONS[key];
  const params: Record<string, number> = {};
  const lines: Record<string, ChartLineStyle> = {};
  for (const [name, raw] of Object.entries(draft.params)) {
    const value = Number(raw);
    if (Number.isFinite(value) && raw !== "" && value !== spec.params[name]) params[name] = value;
  }
  for (const [id, style] of Object.entries(draft.lines)) {
    const line: ChartLineStyle = {};
    if (style.color) line.color = style.color;
    if (style.negative_color) line.negative_color = style.negative_color;
    if (style.visible != null && (key === "MA" || style.visible !== (spec.lines[id].visible ?? true))) {
      line.visible = style.visible;
    }
    if (Object.keys(line).length) lines[id] = line;
  }
  return {
    ...(Object.keys(params).length ? { params } : {}),
    ...(Object.keys(lines).length ? { lines } : {}),
  };
}
