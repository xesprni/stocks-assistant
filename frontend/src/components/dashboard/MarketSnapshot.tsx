import { ChevronLeft, ChevronRight, Loader2, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { formatNumeric, formatPercent, indexBreadth, intradayRangePosition, parseNumber, rateTone, signedChange } from "@/components/dashboard/model";
import { getMessages, i18n, type AppLanguage } from "@/i18n";
import { SessionQuotes } from "@/components/charts/SessionQuotes";
import type { QuoteItem } from "@/types/app";

function IndexQuote({ language, quote }: { language: AppLanguage; quote: QuoteItem }) {
  const range = intradayRangePosition(quote);
  const rate = parseNumber(quote.change_rate);
  const tone = rateTone(rate === null ? quote.change_value : quote.change_rate);
  const labels = getMessages(language).dashboard;
  const percent = formatPercent(quote.change_rate, language);
  return (
    <li className="finance-index-item" data-tone={tone}>
      <h2 title={quote.name || quote.symbol}>{quote.name || quote.symbol}</h2>
      {quote.name && <span className="index-symbol">{quote.symbol}</span>}
      <p className="index-price">{formatNumeric(quote.last_done, language, 3)}</p>
      <p className="index-change">
        <span>{rate !== null && rate > 0 && !percent.startsWith("+") ? "+" : ""}{percent}</span>
        {quote.change_value != null && <span>{signedChange(quote.change_value, rateTone(quote.change_value), language)}</span>}
      </p>
      <SessionQuotes quote={quote} language={language} />
      {range !== null && (
        <div className="index-range" title={labels.intradayRange}>
          <span>{labels.quote.low} {formatNumeric(quote.low, language)}</span>
          <span aria-hidden="true" className="index-range-track"><i style={{ left: `${range}%` }} /></span>
          <span>{labels.quote.high} {formatNumeric(quote.high, language)}</span>
        </div>
      )}
    </li>
  );
}

export function MarketSnapshot({ indices, language, loading, onOpenMarketConfig, subtitle }: {
  indices: QuoteItem[];
  language: AppLanguage;
  loading: boolean;
  onOpenMarketConfig?: () => void;
  subtitle: string;
}) {
  const copy = i18n[language].overview;
  const labels = getMessages(language).dashboard;
  const breadth = indexBreadth(indices);
  const track = useRef<HTMLUListElement>(null);
  const [edges, setEdges] = useState({ previous: false, next: false });
  useEffect(() => {
    const node = track.current;
    if (!node) return;
    function measure() {
      if (!node) return;
      const offset = Math.abs(node.scrollLeft);
      const previous = offset > 1;
      const next = offset + node.clientWidth < node.scrollWidth - 1;
      setEdges((edges) => edges.previous === previous && edges.next === next ? edges : { previous, next });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    node.addEventListener("scroll", measure, { passive: true });
    return () => { observer.disconnect(); node.removeEventListener("scroll", measure); };
  }, [indices.length, language]);

  function scrollQuotes(direction: number) {
    const node = track.current;
    if (!node) return;
    const itemWidth = node.firstElementChild?.getBoundingClientRect().width || node.clientWidth;
    const pageWidth = itemWidth * Math.max(1, Math.floor(node.clientWidth / itemWidth));
    node.scrollBy({ left: direction * pageWidth * (getComputedStyle(node).direction === "rtl" ? -1 : 1) });
  }

  return (
    <section aria-labelledby="market-board-title" className="market-board">
      <header className="market-board-header">
        <div className="market-board-heading">
          <h1 id="market-board-title">{copy.marketSnapshot}</h1>
          <p>{subtitle}</p>
        </div>
        {breadth.up + breadth.flat + breadth.down > 0 && (
          <div className="index-breadth" role="group" aria-label={labels.breadth.title}>
            <div className="breadth-labels">
              {(["up", "flat", "down"] as const).map((tone) => (
                <span data-tone={tone} key={tone}>{labels.breadth[tone]} <b>{breadth[tone]}</b></span>
              ))}
            </div>
            <div aria-hidden="true" className="breadth-scale">
              {(["up", "flat", "down"] as const).map((tone) => (
                breadth[tone] > 0 && <i data-tone={tone} key={tone} style={{ flexGrow: breadth[tone] }} />
              ))}
            </div>
          </div>
        )}
        <div className="market-board-actions">
          {indices.length > 0 && (edges.previous || edges.next) && (
            <div className="quote-paging">
              <button aria-label={labels.previousIndices} disabled={!edges.previous} onClick={() => scrollQuotes(-1)} type="button"><ChevronLeft /></button>
              <button aria-label={labels.nextIndices} disabled={!edges.next} onClick={() => scrollQuotes(1)} type="button"><ChevronRight /></button>
            </div>
          )}
          {onOpenMarketConfig && (
            <button aria-label={copy.config} className="market-config-link" onClick={onOpenMarketConfig} title={copy.config} type="button">
              <SlidersHorizontal /><span>{copy.config}</span>
            </button>
          )}
        </div>
      </header>
      {indices.length ? (
        <ul aria-label={copy.marketSnapshot} className="finance-index-strip" data-history-scroll="indices" ref={track}>
          {indices.map((quote) => <IndexQuote key={quote.symbol} language={language} quote={quote} />)}
        </ul>
      ) : (
        <p className="market-board-state" role="status">
          {loading && <Loader2 className="size-4 animate-spin" />}{loading ? copy.loadingMarket : copy.emptyMarket}
        </p>
      )}
    </section>
  );
}
