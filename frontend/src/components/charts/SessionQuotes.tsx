import { formatNumeric, parseNumber, rateTone, toneClass } from "@/components/dashboard/model";
import { formatSignedPercent } from "@/components/charts/technical-format";
import { getMessages, localeFor, type AppLanguage } from "@/i18n";
import type { ExtendedQuotes } from "@/types/market";
import { useEffect, useReducer } from "react";

export const sessionQuoteField = {
  pre: "pre_market_quote",
  post: "post_market_quote",
  overnight: "overnight_quote",
} as const;

export function SessionQuotes({ quote, language }: { quote: ExtendedQuotes; language: AppLanguage }) {
  const period = quote.active_session;
  const endsAt = period?.closes_at;
  const [, onSessionEnd] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!endsAt) return;
    const remaining = endsAt * 1000 - Date.now();
    if (remaining <= 0) return;
    const timer = window.setTimeout(onSessionEnd, remaining);
    return () => window.clearTimeout(timer);
  }, [endsAt]);
  const session = period?.trade_session;
  if (!period || !session || session === "intraday") return null;
  const now = Date.now() / 1000;
  const item = quote[sessionQuoteField[session]];
  const price = parseNumber(item?.last_done);
  if (!item?.timestamp || price == null || price <= 0 || now < period.opens_at || now >= period.closes_at ||
      item.timestamp < period.opens_at || item.timestamp >= period.closes_at) return null;
  return (
    <dl className="mt-1 text-[11px] leading-4 tabular-nums">
      <div className="inline-flex items-baseline gap-1.5 whitespace-nowrap"
        title={new Date(item.timestamp * 1000).toLocaleString(localeFor(language), { timeZone: "America/New_York", timeZoneName: "short" })}>
        <dt className="text-muted-foreground">{getMessages(language).technicalAnalysis.sessions[session]}</dt>
        <dd className="inline-flex gap-1.5">
          <span>{formatNumeric(item.last_done, language, price < 1 ? 5 : 3)}</span>
          <span className={toneClass(rateTone(item.change_rate))}>{formatSignedPercent(parseNumber(item.change_rate), language)}</span>
        </dd>
      </div>
    </dl>
  );
}
