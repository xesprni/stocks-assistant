import { useErrorToast } from "@/components/common/Toast";
import { InlineState } from "@/components/dashboard/shared";
import { InsightDisclosure, InsightRecords } from "@/components/dashboard/InsightRecords";
import { dateInsightText, firstInsightText, isRecord, publicHttpUrl, sectionHasInsightContent } from "@/components/dashboard/insight-values";
import { getMessages, type AppLanguage } from "@/i18n";
import type {
  DashboardSymbolInsightSection,
  DashboardSymbolInsightsResponse
} from "@/types/app";
import {
  Building2,
  CalendarDays,
  ExternalLink,
  FileText,
  Landmark,
  Loader2,
  Users
} from "lucide-react";
import { useId, type ReactNode } from "react";

export function InsightField({ href, label, value }: { href?: string; label: string; value: string }) {
  if (!value) return null;
  const content = href ? (
    <a className="inline-flex min-w-0 items-start gap-1 break-all text-primary hover:underline" href={href} rel="noopener noreferrer" target="_blank">
      {value}<ExternalLink aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
    </a>
  ) : (
    <span className="break-words">{value}</span>
  );
  return (
    <div className="min-w-0 rounded-md bg-muted/20 px-3 py-2">
      <p className="truncate text-[11px] text-muted-foreground">{label}</p>
      <p className="mt-1 flex min-w-0 text-sm font-semibold">{content}</p>
    </div>
  );
}

export function InsightBlock({
  children,
  icon,
  section,
  title,
}: {
  children?: ReactNode;
  icon: ReactNode;
  section?: DashboardSymbolInsightSection;
  title: string;
}) {
  const headingId = useId();
  const hasContent = sectionHasInsightContent(section);
  if (!hasContent && !section?.error) return null;
  return (
    <section aria-labelledby={headingId} className="border-t border-border/55 pt-4 first:border-t-0 first:pt-0">
      <h3 className="mb-2 flex min-w-0 items-center gap-2 text-sm font-semibold" id={headingId}>
        <span aria-hidden="true" className="shrink-0 text-muted-foreground [&_svg]:size-4">{icon}</span>
        <span className="truncate">{title}</span>
      </h3>
      {section?.error && !hasContent ? <InlineState>{section.error}</InlineState> : children}
    </section>
  );
}

export function CompanyInsightSection({ language, section }: { language: AppLanguage; section: DashboardSymbolInsightSection }) {
  const labels = getMessages(language).dashboard.company;
  const data = section.data;
  const profile = firstInsightText(data, ["profile"], language);
  const website = firstInsightText(data, ["website"], language);
  const fields = [
    { label: labels.fullName, value: firstInsightText(data, ["company_name", "name"], language) },
    { label: labels.market, value: [firstInsightText(data, ["market"], language), firstInsightText(data, ["region"], language)].filter(Boolean).join(" · ") },
    { label: labels.category, value: firstInsightText(data, ["category"], language) },
    { label: labels.founded, value: dateInsightText(data.founded, language) },
    { label: labels.listing, value: dateInsightText(data.listing_date, language) },
    { label: labels.fiscalYear, value: firstInsightText(data, ["year_end"], language) },
    { label: labels.employees, value: firstInsightText(data, ["employees"], language) },
    { label: labels.manager, value: firstInsightText(data, ["manager", "legal_repr"], language) },
    { label: labels.chairman, value: firstInsightText(data, ["chairman"], language) },
    { label: labels.website, value: website, href: publicHttpUrl(/^www\./i.test(website) ? `https://${website}` : website) },
    { label: labels.office, value: firstInsightText(data, ["office_address", "address"], language) },
  ].filter((field) => field.value);

  return (
    <InsightBlock icon={<Building2 />} section={section} title={labels.title}>
      <div className="space-y-3">
        {profile ? <p className="text-sm leading-6 text-muted-foreground">{profile}</p> : null}
        {fields.length > 0 ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {fields.map((field) => (
              <InsightField href={field.href} key={field.label} label={field.label} value={field.value} />
            ))}
          </div>
        ) : null}
      </div>
    </InsightBlock>
  );
}

export function RatingInsightSection({ language, section, symbol }: { language: AppLanguage; section: DashboardSymbolInsightSection; symbol: string }) {
  const labels = getMessages(language).dashboard.rating;
  const summary = isRecord(section.data.summary) ? section.data.summary : {};
  const latest = isRecord(section.data.latest) ? section.data.latest : {};
  const distribution = isRecord(latest.evaluate) ? latest.evaluate : {};
  const consensus = isRecord(summary.evaluate) ? summary.evaluate : {};
  const target = isRecord(latest.target) ? latest.target : {};
  const ccy = firstInsightText(summary, ["ccy_symbol"], language);
  const price = (value: string) => value ? `${ccy}${value}` : "";
  const hasBreakdown = ["buy", "over", "hold", "under", "sell", "total"].some((key) => distribution[key] != null);
  const counts = hasBreakdown ? distribution : consensus;
  const recommendation = firstInsightText(summary, ["recommend"], language);
  const ratingNames = new Map([
    ["StrongBuy", labels.strongBuy], ["Buy", labels.buy], ["Hold", labels.hold], ["Sell", labels.sell],
    ["StrongSell", labels.strongSell], ["Underperform", labels.under], ["NoOpinion", labels.noOpinion], ["Unknown", labels.unknown],
  ]);
  const fields = [
    { label: labels.recommend, value: ratingNames.get(recommendation.replace(/^InstitutionRecommend\./, "")) ?? recommendation },
    { label: labels.target, value: price(firstInsightText(summary, ["target"], language)) },
    { label: labels.change, value: firstInsightText(summary, ["change"], language) },
    { label: labels.updated, value: dateInsightText(summary.updated_at, language) },
  ].filter((field) => field.value);
  const detailFields = [
    { label: labels.lowTarget, value: price(firstInsightText(target, ["lowest_price"], language)) },
    { label: labels.highTarget, value: price(firstInsightText(target, ["highest_price"], language)) },
    { label: labels.analysts, value: firstInsightText(distribution, ["total"], language) },
    { label: labels.industry, value: firstInsightText(latest, ["industry_name"], language) },
    { label: hasBreakdown ? labels.over : labels.strongBuy, value: firstInsightText(counts, [hasBreakdown ? "over" : "strong_buy"], language) },
    { label: labels.buy, value: firstInsightText(counts, ["buy"], language) },
    { label: labels.hold, value: firstInsightText(counts, ["hold"], language) },
    { label: labels.under, value: firstInsightText(counts, ["under"], language) },
    { label: labels.sell, value: firstInsightText(counts, ["sell"], language) },
    { label: labels.noOpinion, value: firstInsightText(distribution, ["no_opinion"], language) },
  ].filter((field) => field.value);

  return (
    <InsightBlock icon={<Users />} section={section} title={labels.title}>
      {fields.length > 0 ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {fields.map((field) => (
            <InsightField key={field.label} label={field.label} value={field.value} />
          ))}
        </div>
      ) : null}
      {detailFields.length > 0 && (
        <InsightDisclosure historyKey={`${symbol}:rating`} summary={<span className="text-sm font-medium">{labels.details}</span>}>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
            {detailFields.map(({ label, value }) => (
              <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="font-medium tabular-nums">{value}</dd></div>
            ))}
          </dl>
        </InsightDisclosure>
      )}
    </InsightBlock>
  );
}

export function SymbolInsightsPanel({
  canFundamentals,
  error,
  financialsLink,
  insights,
  language,
  loading,
}: {
  canFundamentals: boolean;
  error: string;
  financialsLink?: (key: string) => ReactNode;
  insights: DashboardSymbolInsightsResponse | null;
  language: AppLanguage;
  loading: boolean;
}) {
  const labels = getMessages(language).dashboard.insights;
  const hasAnyContent = Boolean(insights && [
    insights.company,
    insights.institution_rating,
    insights.dividends,
    insights.corporate_actions,
    insights.filings,
  ].some((section) => sectionHasInsightContent(section) || section.error));
  useErrorToast(error, labels.title);

  return (
    <div className="border-t border-border/55 pt-4">
      <div className="mb-3 flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{labels.title}</p>
          <p className="truncate text-xs text-muted-foreground">{labels.subtitle}</p>
        </div>
        {loading && insights ? (
          <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
            <Loader2 className="size-3 animate-spin" />
            {labels.refreshing}
          </span>
        ) : null}
      </div>

      {!canFundamentals ? (
        <InlineState>{labels.hidden}</InlineState>
      ) : loading && !insights ? (
        <InlineState icon={<Loader2 className="size-4 animate-spin" />}>{labels.loading}</InlineState>
      ) : !insights || !hasAnyContent ? (
        <InlineState>{labels.empty}</InlineState>
      ) : (
        <div className="space-y-4">
          <CompanyInsightSection language={language} section={insights.company} />
          <RatingInsightSection language={language} section={insights.institution_rating} symbol={insights.symbol} />
          <InsightBlock icon={<CalendarDays />} section={insights.dividends} title={labels.dividends}>
            <InsightRecords kind="dividend" language={language} section={insights.dividends} symbol={insights.symbol} />
          </InsightBlock>
          <InsightBlock icon={<Landmark />} section={insights.corporate_actions} title={labels.actions}>
            <InsightRecords financialsLink={financialsLink} kind="action" language={language} section={insights.corporate_actions} symbol={insights.symbol} />
          </InsightBlock>
          <InsightBlock icon={<FileText />} section={insights.filings} title={labels.filings}>
            <InsightRecords kind="filing" language={language} section={insights.filings} symbol={insights.symbol} />
          </InsightBlock>
        </div>
      )}
    </div>
  );
}
