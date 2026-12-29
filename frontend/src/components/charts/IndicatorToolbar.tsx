import { useContext } from "react";
import { ChartIndicatorContext } from "@/lib/chart-indicator-context";
import { INDICATOR_DEFINITIONS } from "@/lib/chart-indicator-settings";
import { IndicatorSettings } from "@/components/charts/IndicatorSettings";
import { OVERLAY_INDICATORS, SUB_INDICATORS, type IndicatorKey, type TechnicalCopy } from "@/components/charts/technical-settings";
import { cn } from "@/lib/utils";

export function IndicatorToolbar({ active, copy, onToggle }: {
  active: ReadonlySet<IndicatorKey>;
  copy: TechnicalCopy;
  onToggle: (key: IndicatorKey) => void;
}) {
  const { preferences, saving } = useContext(ChartIndicatorContext);
  const groups = [
    { label: copy.subIndicators, indicators: SUB_INDICATORS },
    { label: copy.overlays, indicators: OVERLAY_INDICATORS },
  ];
  return (
    <div className="technical-indicator-toolbar flex shrink-0 items-center gap-2 border-b border-border bg-background px-3 py-1">
      <IndicatorSettings active={active} />
      <div className="technical-indicator-bar scrollbar-none flex min-w-0 flex-1 items-center gap-x-2 gap-y-1 overflow-x-auto sm:flex-wrap">
        {groups.map(({ label, indicators }) => (
          <div role="group" aria-label={label} key={label} className="contents">
            <span className="shrink-0 border-s border-border ps-2 text-[10px] font-medium text-muted-foreground">{label}</span>
            {indicators.map(({ key, label: name, color }) => {
              const period = key === "ATR" || key === "ROC"
                ? preferences[key]?.params?.period ?? INDICATOR_DEFINITIONS[key].params.period : undefined;
              return <button key={key} type="button" aria-pressed={active.has(key)} onClick={() => onToggle(key)}
                disabled={key === "MA" && saving}
                className={cn("inline-flex h-7 shrink-0 items-center gap-1.5 border-b-2 px-1 text-[11px] font-medium transition-colors",
                  active.has(key) ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                <span className="size-1.5 rounded-full" style={{ background: color }} />{period ? name + "(" + period + ")" : name}
              </button>;
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
