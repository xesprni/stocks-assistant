import { SegmentedControl } from "@/components/ui/segmented-control";
import type { AppLanguage } from "@/i18n";
import { i18n } from "@/i18n";
import { useColorScheme } from "@/lib/color-scheme";
import { TrendingUp } from "lucide-react";

// ── Color Scheme Toggle ─────────────────────────────────────────────────────────

export function ColorSchemeRow({ language }: { language: AppLanguage }) {
  const { scheme, setScheme } = useColorScheme();
  const copy = i18n[language].config;
  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border/65 bg-muted/[0.22] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="grid size-8 shrink-0 place-items-center rounded-lg border border-border/50 bg-background/80">
          <TrendingUp className="size-4 text-secondary" />
        </div>
        <div className="min-w-0">
          <span className="truncate text-sm font-medium">{copy.colorScheme}</span>
          <p className="text-[11px] text-muted-foreground">
            {scheme === "cn" ? copy.colorSchemeCn : copy.colorSchemeIntl}
          </p>
        </div>
      </div>
      <SegmentedControl
        className="w-full sm:w-auto"
        label={copy.colorScheme}
        onValueChange={setScheme}
        options={[
          { value: "intl", label: copy.colorSchemeIntl },
          { value: "cn", label: copy.colorSchemeCn },
        ]}
        size="sm"
        value={scheme}
      />
    </div>
  );
}
