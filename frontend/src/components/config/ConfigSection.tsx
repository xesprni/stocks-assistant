import { cn } from "@/lib/utils";
import { type ReactNode } from "react";

export function ConfigSection({
  actions,
  badge,
  children,
  className,
  description,
  icon,
  title,
  "data-autosave-ignore": autosaveIgnore,
}: {
  actions?: ReactNode;
  badge?: ReactNode;
  children: ReactNode;
  className?: string;
  description?: string;
  icon: ReactNode;
  title: string;
  "data-autosave-ignore"?: true;
}) {
  return (
    <section
      className={cn(
        "config-section min-w-0 overflow-hidden rounded-2xl border border-border/65 bg-card/75 shadow-[0_1px_2px_hsl(var(--foreground)/0.03)] transition-colors",
        className,
      )}
      data-autosave-ignore={autosaveIgnore ? "" : undefined}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/50 bg-muted/[0.18] px-4 py-4 sm:px-6">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="config-section-icon grid size-9 shrink-0 place-items-center rounded-xl border border-border/50 bg-background/85">
            {icon}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold leading-6 tracking-[-0.01em] text-foreground">{title}</h3>
              {badge}
            </div>
            {description ? <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{description}</p> : null}
          </div>
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
      <div className="p-4 sm:p-6">{children}</div>
    </section>
  );
}
