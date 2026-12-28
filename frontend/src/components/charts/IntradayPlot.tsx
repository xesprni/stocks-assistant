import { useCallback, useContext, useMemo } from "react";
import { IntradayTooltip } from "@/components/charts/IntradayReadout";
import { buildIntradayChartModel, buildIntradayTimeline } from "@/components/charts/intraday-model";
import { NativeStockChart, type NativeChartTheme, type NativeChartTooltipState } from "@/components/charts/NativeStockChart";
import type { ParsedIntradayBar } from "@/components/charts/technical-data";
import { ChartIndicatorContext } from "@/lib/chart-indicator-context";
import { getMessages, type AppLanguage } from "@/i18n";
import type { ChartSession, IntradaySession } from "@/types/market";

export function IntradayPlot({ bars, prevClose, session, selection, theme, language, fitKey, className, showMacd = true }: {
  bars: ParsedIntradayBar[];
  prevClose: number | null;
  session?: IntradaySession | null;
  selection: ChartSession;
  theme: NativeChartTheme;
  language: AppLanguage;
  fitKey: string;
  className: string;
  showMacd?: boolean;
}) {
  const { preferences } = useContext(ChartIndicatorContext);
  const copy = getMessages(language).technicalAnalysis;
  const model = useMemo(() => buildIntradayChartModel(bars, theme, prevClose, {
    price: copy.price, average: copy.averagePrice, volume: copy.volume, sessions: copy.sessions, showMacd, preferences,
  }), [bars, theme, prevClose, copy, showMacd, preferences]);
  const { times, sessionAxis } = useMemo(() => buildIntradayTimeline(bars, session, selection), [bars, session, selection]);
  const barByTime = useMemo(() => new Map(bars.map((bar) => [bar.time, bar])), [bars]);
  const renderTooltip = useCallback((state: NativeChartTooltipState) => (
    <IntradayTooltip bar={barByTime.get(state.time)} state={state} close={prevClose}
      timeZone={session?.time_zone} language={language} />
  ), [barByTime, prevClose, session, language]);

  return <NativeStockChart times={times} sessionAxis={sessionAxis} panes={model.panes} series={model.series}
    theme={theme} fitKey={fitKey} renderTooltip={renderTooltip} className={className} />;
}
