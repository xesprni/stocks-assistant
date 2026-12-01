import { ChartHoverCard } from "./ChartHoverCard";
import { sessionColor, sessionOrder } from "./intraday-model";
import { formatIntradayPrice } from "./native/format";
import type { NativeChartTheme, NativeChartTooltipState } from "./native/types";
import type { ParsedIntradayBar } from "./technical-data";
import { changeRate, formatHoverTime, formatSignedPercent, toneForRate } from "./technical-format";
import { getMessages, type AppLanguage } from "@/i18n";

export function SessionLegend({ bars, theme, language }: {
  bars: ParsedIntradayBar[]; theme: NativeChartTheme; language: AppLanguage;
}) {
  const present = new Set(bars.map((bar) => bar.session ?? "intraday"));
  if (!present.size || (present.size === 1 && present.has("intraday"))) return null;
  const copy = getMessages(language).technicalAnalysis;
  return (
    <div role="group" aria-label={copy.sessionLabel} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      {sessionOrder.filter((kind) => present.has(kind)).map((kind) => (
        <span className="inline-flex items-center gap-1.5" key={kind}>
          <i aria-hidden="true" className="w-4 border-t-2" style={{
            borderColor: sessionColor(kind, theme), borderStyle: kind === "intraday" ? "solid none none" : "dashed none none",
          }} />{copy.sessions[kind]}
        </span>
      ))}
    </div>
  );
}

export function IntradayTooltip({ bar, state, close, language, timeZone }: {
  bar?: ParsedIntradayBar; state: NativeChartTooltipState; close: number | null;
  language: AppLanguage; timeZone?: string;
}) {
  if (!bar) return null;
  const copy = getMessages(language).technicalAnalysis;
  const rate = changeRate(bar.price, close);
  const lineRate = state.paneId === "price" ? changeRate(state.paneValue, close) : null;
  return <ChartHoverCard
    title={`${copy.sessions[bar.session ?? "intraday"]} · ${formatHoverTime(bar.time, language, true, timeZone)}`}
    metrics={[
      { label: copy.price, value: formatIntradayPrice(bar.price) },
      { label: copy.changeRate, value: formatSignedPercent(rate, language), tone: toneForRate(rate) },
      { label: copy.lineChangeRate, value: formatSignedPercent(lineRate, language), tone: toneForRate(lineRate) },
    ]}
  />;
}
