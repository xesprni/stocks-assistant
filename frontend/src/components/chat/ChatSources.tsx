import type { AppLanguage } from "@/i18n";
import { getMessages } from "@/i18n";
import { publicHttpUrl } from "@/lib/url";
import type { ChatMessage } from "@/types/app";
import {
  ExternalLink,
  Link2
} from "lucide-react";

export function ChatSources({ message, language }: { message: ChatMessage; language: AppLanguage }) {
  if (!message.sources?.length) return null;
  return (
    <div className="not-prose mt-3.5 border-t border-border/50 pt-2.5">
      <p className="mb-2 flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-muted-foreground">
        <Link2 aria-hidden="true" className="size-3 text-primary/80" />
        <span>{getMessages(language).chat.sources}</span>
        <span className="rounded-full bg-muted/70 px-1.5 py-0 text-[10px] tabular-nums">{message.sources.length}</span>
      </p>
      <div className="flex flex-wrap gap-1.5">
        {message.sources.map((source) => {
          const safeUrl = publicHttpUrl(source.url);
          const content = (
            <>
              <span className="max-w-[240px] truncate">{source.title}</span>
              {source.locator ? <span className="text-muted-foreground/80">· {source.locator}</span> : null}
              {source.stale ? <span className="rounded bg-amber-500/15 px-1 text-[10px] font-medium text-amber-600 dark:text-amber-300">STALE</span> : null}
              {safeUrl ? <ExternalLink className="size-3 shrink-0 opacity-65" /> : null}
            </>
          );
          const className = "inline-flex min-h-7 items-center gap-1.5 rounded-full border border-border/65 bg-background/75 px-2.5 py-1 text-[11px] text-foreground/90 transition-all hover:border-primary/45 hover:bg-primary/10 hover:text-foreground";
          return (
            <span className="inline-flex items-center" key={source.id}>
              {safeUrl ? (
                <a className={className} href={safeUrl} rel="noopener noreferrer" target="_blank" title={`${source.provider} · ${source.as_of || source.fetched_at}`}>{content}</a>
              ) : (
                <span className={className} title={`${source.provider} · ${source.as_of || source.fetched_at}`}>{content}</span>
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
}
