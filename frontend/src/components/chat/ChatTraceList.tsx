import { formatTemplate, i18n, type AppLanguage } from "@/i18n";
import { cn } from "@/lib/utils";
import type { ChatTraceEvent } from "@/types/app";
import {
  AlertCircle,
  Check,
  ChevronRight,
  CircleDot,
  Loader2,
  X
} from "lucide-react";
import { useEffect, useState } from "react";

export function TraceIcon({ status }: { status: ChatTraceEvent["status"] }) {
  if (status === "running") return <Loader2 className="size-3 animate-spin text-primary" />;
  if (status === "done") return <Check className="size-3 text-emerald-500" />;
  if (status === "error") return <X className="size-3 text-destructive" />;
  return <CircleDot className="size-3 text-muted-foreground" />;
}

export function ChatTraceList({
  trace,
  language = "zh",
  pending = false,
}: {
  trace?: ChatTraceEvent[];
  language?: AppLanguage;
  pending?: boolean;
}) {
  const hasRunning = Boolean(trace?.some((item) => item.status === "running"));
  const hasError = Boolean(trace?.some((item) => item.status === "error"));
  const active = pending || hasRunning;
  const [userToggled, setUserToggled] = useState<boolean | null>(null);

  // 执行态变化时，若用户未手动固定展开状态，则执行中展开、完成后自动收敛为单行摘要。
  useEffect(() => {
    setUserToggled(null);
  }, [active]);

  if (!trace?.length) return null;

  const expanded = userToggled ?? active;
  const copy = i18n[language].chat;
  const latestRunning = [...trace].reverse().find((item) => item.status === "running");
  const summaryLabel = active
    ? (latestRunning?.label || formatTemplate(copy.traceStepsRunning, { count: trace.length }))
    : hasError
      ? formatTemplate(copy.traceStepsError, { count: trace.length })
      : formatTemplate(copy.traceStepsDone, { count: trace.length });

  return (
    <div className="mb-2.5 overflow-hidden rounded-xl border border-border/60 bg-muted/25 text-xs text-muted-foreground">
      <button
        aria-expanded={expanded}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-muted/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => setUserToggled(!expanded)}
        type="button"
      >
        <span className="shrink-0">
          {active ? (
            <Loader2 className="size-3.5 animate-spin text-primary" />
          ) : hasError ? (
            <AlertCircle className="size-3.5 text-destructive" />
          ) : (
            <Check className="size-3.5 text-emerald-500" />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium text-foreground/80">
          {summaryLabel}
        </span>
        {active && trace.length > 1 ? (
          <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-primary">
            {trace.length}
          </span>
        ) : null}
        <ChevronRight
          aria-hidden="true"
          className={cn("size-3.5 shrink-0 text-muted-foreground/75 transition-transform duration-150", expanded && "rotate-90")}
        />
      </button>

      {expanded ? (
        <div className="space-y-1.5 border-t border-border/45 px-2.5 py-2">
          {trace.map((item) => (
            <div className="flex min-w-0 items-start gap-2" key={item.id}>
              <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-background/80 ring-1 ring-border/50">
                <TraceIcon status={item.status} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="font-medium text-foreground/85">{item.label}</span>
                  <span className="text-[10px] tabular-nums text-muted-foreground/75">{item.createdAt}</span>
                </div>
                {item.detail ? <p className="mt-0.5 break-words text-[11px] leading-4 text-muted-foreground/85">{item.detail}</p> : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
