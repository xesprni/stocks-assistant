import { formatNumeric, parseNumber, rateTone, toneClass } from "@/components/dashboard/model";
import { formatSignedPercent } from "@/components/charts/technical-format";
import { getMessages, localeFor, type AppLanguage } from "@/i18n";
import type { ExtendedQuotes } from "@/types/market";

export const sessionQuoteField = {
  pre: "pre_market_quote",
  post: "post_market_quote",
  overnight: "overnight_quote",
} as const;

export function SessionQuotes({ quote, language }: { quote: ExtendedQuotes; language: AppLanguage }) {
  const labels = getMessages(language).technicalAnalysis.sessions;
  const entries = (["pre", "post", "overnight"] as const).flatMap((session) => {
    const item = quote[sessionQuoteField[session]];
    const price = parseNumber(item?.last_done);
    if (!item || price == null || price <= 0) return [];
    return [{ session, item, price }];
  });
  if (!entries.length) return null;
  return (
    <dl className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] leading-4 tabular-nums">
      {entries.map(({ session, item, price }) => (
        <div key={session} className="inline-flex items-baseline gap-1.5 whitespace-nowrap"
          title={item.timestamp ? new Date(item.timestamp * 1000).toLocaleString(localeFor(language), {
            timeZone: "America/New_York", timeZoneName: "short",
          }) : undefined}>
          <dt className="text-muted-foreground">{labels[session]}</dt>
          <dd className="flex items-baseline gap-1.5">
            <span>{formatNumeric(item.last_done, language, price < 1 ? 5 : 3)}</span>
            <span className={toneClass(rateTone(item.change_rate))}>{formatSignedPercent(parseNumber(item.change_rate), language)}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
