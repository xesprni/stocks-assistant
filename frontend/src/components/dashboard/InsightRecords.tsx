import { ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import { Fragment, useId, type ReactNode } from "react";

import { dateInsightText, firstInsightText, isRecord, publicHttpUrl, sectionRecords } from "@/components/dashboard/insight-values";
import { formatTemplate, getMessages, type AppLanguage } from "@/i18n";
import { usePageViewState } from "@/lib/page-view";
import { cn } from "@/lib/utils";
import type { DashboardSymbolInsightSection } from "@/types/app";

const PREVIEW_COUNT = 4;
type RecordKind = "dividend" | "action" | "filing";

function attachmentFileName(href: string): string {
  const name = new URL(href).pathname.split("/").pop() ?? "";
  if (!name.includes(".")) return "";
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

export function InsightDisclosure({ historyKey, summary, children }: { historyKey: string; summary: ReactNode; children: ReactNode }) {
  const [open, setOpen] = usePageViewState<boolean>(historyKey, false);
  return (
    <details className="group/disclosure" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between gap-3 rounded py-1 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">{summary}</span>
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground group-open/disclosure:rotate-90" />
      </summary>
      <div className="mb-2 mt-1 space-y-2 border-l-2 border-border/70 pl-3 text-sm">{children}</div>
    </details>
  );
}

function recordContent(record: Record<string, unknown>, kind: RecordKind, language: AppLanguage) {
  const labels = getMessages(language).dashboard;
  const fields: [string, string][] = [];
  const links: string[] = [];
  const meta: string[] = [];
  let title: string;
  let description = "";
  if (kind === "filing") {
    // 港交所公告的 title 常是发行人列表，file_name 才是公告的正式题名。
    const fileName = firstInsightText(record, ["file_name"], language);
    const headline = firstInsightText(record, ["title", "name", "filing_title"], language);
    title = fileName && !/\.(pdf|html?|xml|docx?|xlsx?)$/i.test(fileName) ? fileName : headline || fileName;
    title ||= firstInsightText(record, ["desc", "description", "type"], language) || labels.records.filing;
    description = firstInsightText(record, ["description", "desc"], language);
    const urls = Array.isArray(record.file_urls) ? record.file_urls : [];
    for (const value of [...urls, record.file_url, record.url]) {
      const url = publicHttpUrl(value);
      if (url && !links.includes(url)) links.push(url);
    }
    meta.push(dateInsightText(record.published_at || record.publish_at || record.date || record.publish_time || record.released_at || record.time, language));
    meta.push(firstInsightText(record, ["type", "source"], language));
    if (links.length > 1) meta.push(formatTemplate(labels.records.attachments, { count: links.length }));
  } else if (kind === "dividend") {
    title = firstInsightText(record, ["desc", "title", "name"], language) || labels.insights.dividends;
    const ex = dateInsightText(record.ex_date, language);
    const pay = dateInsightText(record.payment_date, language);
    if (ex) meta.push(`${labels.ex} ${ex}`);
    else if (pay) meta.push(`${labels.pay} ${pay}`);
    fields.push([labels.records.recordDate, dateInsightText(record.record_date, language)]);
    if (ex) fields.push([labels.records.payDate, pay]);
  } else {
    title = firstInsightText(record, ["act_desc", "title", "act_type", "action"], language) || labels.insights.actions;
    const date = dateInsightText(record.date || record.date_str, language);
    const category = firstInsightText(record, ["act_type"], language);
    meta.push(date, category !== title ? category : "");
    fields.push([labels.records.dateType, firstInsightText(record, ["date_type"], language)]);
    fields.push([labels.records.timezone, firstInsightText(record, ["date_zone"], language)]);
    fields.push([labels.records.delay, firstInsightText(record, ["delay_content"], language) || (record.is_delay === true ? labels.yes : "")]);
    if (isRecord(record.live)) {
      fields.push([labels.records.event, firstInsightText(record.live, ["name"], language)]);
      fields.push([labels.records.start, dateInsightText(record.live.started_at, language)]);
    }
  }
  return { title, meta: meta.filter(Boolean).join(" · "), description: description === title ? "" : description, fields: fields.filter(([, value]) => value), links };
}

function InsightRecord({ record, kind, language, historyKey, relatedLink }: { record: Record<string, unknown>; kind: RecordKind; language: AppLanguage; historyKey: string; relatedLink?: ReactNode }) {
  const { title, meta, description, fields, links } = recordContent(record, kind, language);
  const labels = getMessages(language).dashboard.records;
  const headline = (
    <>
      <span className="block break-words text-sm font-semibold">{title}</span>
      {meta && <span className="mt-0.5 block text-xs font-normal leading-5 text-muted-foreground">{meta}</span>}
    </>
  );
  const summaryText = <p className="whitespace-pre-line break-words leading-6 text-muted-foreground">{description}</p>;
  if (links.length === 1) {
    return <>
      <a className="flex min-h-9 items-center justify-between gap-3 rounded py-1 hover:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring" href={links[0]} target="_blank" rel="noopener noreferrer">
        <span className="min-w-0">{headline}</span>
        <ExternalLink aria-hidden="true" className="size-4 shrink-0 text-primary" />
      </a>
      {description && <InsightDisclosure historyKey={historyKey} summary={<span className="text-xs font-medium">{labels.synopsis}</span>}>{summaryText}</InsightDisclosure>}
    </>;
  }
  if (!description && !fields.length && !links.length && !relatedLink) return <div className="py-1">{headline}</div>;
  return (
    <InsightDisclosure historyKey={historyKey} summary={headline}>
      {description && summaryText}
      {fields.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs leading-5">
          {fields.map(([label, value]) => <Fragment key={label}>
            <dt className="text-muted-foreground">{label}</dt><dd className="whitespace-pre-line break-words">{value}</dd>
          </Fragment>)}
        </dl>
      )}
      {links.map((href, index) => {
        const label = formatTemplate(labels.attachment, { number: index + 1 });
        const fileName = attachmentFileName(href);
        return (
          <a
            aria-label={[title, label, fileName].filter(Boolean).join(" · ")}
            className="flex min-h-8 w-fit max-w-full items-center gap-2 rounded text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            href={href} key={href} rel="noopener noreferrer" target="_blank"
          >
            <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="shrink-0">{label}</span>
            {fileName && <span className="truncate text-xs text-muted-foreground">{fileName}</span>}
          </a>
        );
      })}
      {relatedLink}
    </InsightDisclosure>
  );
}

export function InsightRecords({ financialsLink, kind, language, section, symbol }: {
  financialsLink?: (key: string) => ReactNode;
  kind: RecordKind;
  language: AppLanguage;
  section: DashboardSymbolInsightSection;
  symbol: string;
}) {
  const listKey = `${symbol}:${kind}`;
  const [expanded, setExpanded] = usePageViewState<boolean>(`expanded:${listKey}`, false);
  const id = useId();
  const records = sectionRecords(section);
  if (!records.length) return null;
  const labels = getMessages(language).dashboard.records;
  const hiddenCount = records.length - PREVIEW_COUNT;
  return (
    <>
      <ul className="divide-y divide-border/55" id={id}>
        {(expanded ? records : records.slice(0, PREVIEW_COUNT)).map((record, index) => {
          const key = `${listKey}:${record.id ?? index}`;
          return (
            <li className="py-1" key={key}>
              <InsightRecord historyKey={key} record={record} kind={kind} language={language}
                relatedLink={record.action === "FinancialReport" ? financialsLink?.(key) : undefined} />
            </li>
          );
        })}
      </ul>
      {hiddenCount > 0 && (
        <button aria-controls={id} aria-expanded={expanded} className="flex min-h-9 items-center gap-1 rounded text-xs font-semibold text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setExpanded(!expanded)} type="button">
          {expanded ? labels.collapse : formatTemplate(labels.showMore, { count: hiddenCount })}
          <ChevronDown aria-hidden="true" className={cn("size-3.5", expanded && "rotate-180")} />
        </button>
      )}
    </>
  );
}
