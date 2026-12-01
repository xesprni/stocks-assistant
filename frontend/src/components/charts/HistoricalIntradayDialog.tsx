import { ArrowLeft } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IntradayPlot } from "@/components/charts/IntradayPlot";
import type { NativeChartTheme } from "@/components/charts/NativeStockChart";
import { parseIntraday, positivePrice } from "@/components/charts/technical-data";
import { Button } from "@/components/ui/button";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { formatTemplate, getMessages, type AppLanguage } from "@/i18n";
import { getHistoricalIntraday } from "@/lib/api";
import type { IntradayResponse } from "@/types/market";

export function HistoricalIntradayDialog({ symbol, tradingDate, language, theme, onClose }: {
  symbol: string;
  tradingDate: string;
  language: AppLanguage;
  theme: NativeChartTheme;
  onClose: () => void;
}) {
  const copy = getMessages(language).technicalAnalysis;
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [result, setResult] = useState<IntradayResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useDialogFocus(true, panel, onClose);

  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    setError(null);
    getHistoricalIntraday(symbol, tradingDate, { signal: controller.signal }).then((response) => {
      if (!controller.signal.aborted) setResult(response);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => controller.abort();
  }, [symbol, tradingDate, attempt]);

  const bars = useMemo(() => result ? parseIntraday(result.bars) : [], [result]);
  return createPortal(
    <div className="apple-dialog-layer fixed inset-0 z-[1100] flex items-center justify-center p-2 sm:p-4" data-state="open">
      <div aria-hidden="true" className="apple-dialog-backdrop absolute inset-0" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} ref={panel} tabIndex={-1}
        className="apple-dialog-surface relative flex h-[min(38rem,90dvh)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-2xl">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border px-3 py-2">
          <h2 id={titleId} className="text-sm font-semibold tabular-nums">
            {formatTemplate(copy.historicalIntradayTitle, { symbol, date: tradingDate })}
          </h2>
          <Button type="button" size="sm" variant="ghost" onClick={onClose}><ArrowLeft />{copy.backToDaily}</Button>
        </header>
        {error !== null ? (
          <div role="alert" className="m-auto grid justify-items-center gap-3 px-4 text-center text-sm">
            <p>{error || copy.historicalLoadError}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => setAttempt(value => value + 1)}>{copy.retry}</Button>
          </div>
        ) : bars.length ? (
          <IntradayPlot bars={bars} prevClose={positivePrice(result?.prev_close)} session={result?.session}
            selection="intraday" theme={theme} language={language} fitKey={tradingDate} showMacd={false}
            className="min-h-0 w-full flex-1" />
        ) : <p role="status" className="m-auto p-4 text-sm text-muted-foreground">{result ? copy.historicalEmpty : copy.loading}</p>}
      </div>
    </div>, document.body,
  );
}
