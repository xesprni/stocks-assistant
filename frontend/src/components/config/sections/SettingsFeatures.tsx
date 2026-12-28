import { ToggleRow } from "@/components/common/ToggleRow";
import { ColorSchemeRow } from "@/components/config/ColorSchemeRow";
import { ConfigField as Field } from "@/components/config/ConfigForm";
import { ConfigSection } from "@/components/config/ConfigSection";
import { GlassIntensityControl } from "@/components/config/GlassIntensityControl";
import { ThemeColorPicker } from "@/components/config/ThemeColorPicker";
import type { ConfigPageState } from "@/components/config/useSettings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TabsContent } from "@/components/ui/tabs";
import { getMessages, supportedLanguages } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  BrainCircuit,
  Cpu,
  Database,
  Droplets,
  LineChart,
  RefreshCw,
  ServerCog,
  ShieldAlert,
  SlidersHorizontal,
  TerminalSquare,
  TrendingUp,
  WandSparkles,
} from "lucide-react";
import { useEffect, useState } from "react";

type Props = Pick<ConfigPageState, "canManageSystem" | "copy" | "patchDraft" | "language"> & {
  draft: NonNullable<ConfigPageState["draft"]>;
};

function parseSymbolList(raw: string): string[] {
  return raw
    .split(/[\s,，]+/)
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
}

function safeNumber(raw: string, fallback: number): number {
  if (raw.trim() === "") return 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function SettingsFeatures({ canManageSystem, copy, draft, patchDraft, language }: Props) {
  const savedSymbols = draft.quant_auto_symbols ?? [];
  const [quantSymbolsText, setQuantSymbolsText] = useState(() => savedSymbols.join(", "));
  const savedSymbolsKey = savedSymbols.join(",");

  useEffect(() => {
    setQuantSymbolsText((current) => (
      parseSymbolList(current).join(",") === savedSymbolsKey ? current : savedSymbols.join(", ")
    ));
  }, [savedSymbolsKey]);

  return (
    <TabsContent value="features" className="mt-0 space-y-5">
      <ConfigSection
        description={copy.personalPreferencesHint}
        icon={<SlidersHorizontal className="size-4 text-primary" />}
        title={copy.personalPreferences}
      >
        <div className="grid gap-4 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:items-end">
          <Field label={copy.language}>
            <div className="grid gap-2 sm:grid-cols-2">
              {supportedLanguages.map((option) => (
                <Button
                  key={option.id}
                  size="sm"
                  variant={draft.app_language === option.id ? "default" : "outline"}
                  onClick={() => patchDraft({ app_language: option.id })}
                  lang={option.intlLocale}
                >
                  {option.nativeName}
                </Button>
              ))}
            </div>
          </Field>
          <ColorSchemeRow language={language} />
        </div>
        <div className="mt-5 border-t border-border/50 pt-5">
          <ThemeColorPicker
            language={language}
            themeColor={draft.app_theme_color}
            onChange={(color) => patchDraft({ app_theme_color: color })}
          />
        </div>
      </ConfigSection>

      <ConfigSection
        badge={
          !canManageSystem ? (
            <Badge variant="outline" className="rounded-full text-[11px] font-normal">
              {copy.settingsLayout.systemScope}
            </Badge>
          ) : null
        }
        icon={<Droplets className="size-4 text-primary" />}
        title={copy.globalAppearance}
      >
        <GlassIntensityControl
          language={language}
          value={draft.app_glass_intensity}
          disabled={!canManageSystem}
          onChange={(app_glass_intensity) => patchDraft({ app_glass_intensity })}
        />
      </ConfigSection>

      <ConfigSection
        description={copy.featureSectionHint}
        icon={<WandSparkles className="size-4 text-primary" />}
        title={copy.featureSection}
      >
        <div className="grid gap-3 xl:grid-cols-2 [&_label_span.truncate]:whitespace-normal">
          <ToggleRow
            checked={draft.memory_enabled}
            icon={<BrainCircuit className="size-4 text-primary" />}
            label={copy.memory}
            onCheckedChange={(checked) => patchDraft({ memory_enabled: checked })}
          />
          <ToggleRow
            checked={draft.knowledge_enabled}
            icon={<Database className="size-4 text-accent" />}
            label={copy.knowledge}
            onCheckedChange={(checked) => patchDraft({ knowledge_enabled: checked })}
          />
          <ToggleRow
            checked={draft.scheduler_enabled}
            icon={<RefreshCw className="size-4 text-secondary" />}
            label={copy.scheduler}
            onCheckedChange={(checked) => patchDraft({ scheduler_enabled: checked })}
          />
          <ToggleRow
            checked={draft.tracing_enabled}
            icon={<Cpu className="size-4 text-primary" />}
            label={copy.tracing}
            onCheckedChange={(checked) => patchDraft({ tracing_enabled: checked })}
          />
          <ToggleRow
            checked={draft.product_analytics_enabled}
            icon={<TrendingUp className="size-4 text-secondary" />}
            label={getMessages(language).settings.analyticsLabel}
            onCheckedChange={(checked) => patchDraft({ product_analytics_enabled: checked })}
          />
          <ToggleRow
            checked={draft.memory_auto_curate_enabled}
            icon={<WandSparkles className="size-4 text-primary" />}
            label={copy.memoryAutoCurate}
            onCheckedChange={(checked) => patchDraft({ memory_auto_curate_enabled: checked })}
          />
          <ToggleRow
            checked={draft.debug}
            icon={<TerminalSquare className="size-4 text-destructive" />}
            label={copy.debug}
            onCheckedChange={(checked) => patchDraft({ debug: checked })}
          />
        </div>
        <div className={cn("config-subpanel mt-4 transition-opacity", !draft.memory_auto_curate_enabled && "opacity-65")}>
          <p className="mb-3 text-xs font-medium text-muted-foreground">{copy.memorySection}</p>
          <div className="grid gap-4 md:grid-cols-2">
            <Field label={copy.memoryImportanceThreshold}>
              <Input
                max={1}
                min={0}
                step="any"
                type="number"
                value={draft.memory_curator_min_importance}
                onChange={(event) => patchDraft({ memory_curator_min_importance: safeNumber(event.target.value, draft.memory_curator_min_importance) })}
              />
            </Field>
            <Field label={copy.memoryConfidenceThreshold}>
              <Input
                max={1}
                min={0}
                step="any"
                type="number"
                value={draft.memory_curator_min_confidence}
                onChange={(event) => patchDraft({ memory_curator_min_confidence: safeNumber(event.target.value, draft.memory_curator_min_confidence) })}
              />
            </Field>
          </div>
        </div>
      </ConfigSection>

      <ConfigSection
        badge={
          <Badge
            variant="outline"
            className={cn(
              "rounded-full text-[11px] font-medium",
              draft.quant_enabled
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "text-muted-foreground",
            )}
          >
            {draft.quant_enabled ? copy.settingsLayout.configured : copy.settingsLayout.optional}
          </Badge>
        }
        description={copy.quantSectionHint}
        icon={<LineChart className="size-4 text-primary" />}
        title={copy.quantSection}
      >
        <div className="space-y-4">
          <div className="grid gap-3 xl:grid-cols-2 [&_label_span.truncate]:whitespace-normal">
            <ToggleRow
              checked={draft.quant_enabled}
              icon={<LineChart className="size-4 text-primary" />}
              label={copy.quantEnabled}
              onCheckedChange={(checked) => patchDraft({ quant_enabled: checked, ...(checked ? {} : { quant_auto_trading_enabled: false }) })}
            />
            <ToggleRow
              checked={draft.quant_auto_trading_enabled}
              disabled={!draft.quant_enabled}
              icon={<ShieldAlert className="size-4 text-destructive" />}
              label={copy.quantAutoTradingEnabled}
              onCheckedChange={(checked) => patchDraft({ quant_auto_trading_enabled: checked })}
            />
            <ToggleRow
              checked={draft.ibkr_enabled}
              icon={<ServerCog className="size-4 text-secondary" />}
              label={copy.ibkrEnabled}
              onCheckedChange={(checked) => patchDraft({ ibkr_enabled: checked })}
            />
            <ToggleRow
              checked={draft.ibkr_paper_trading}
              icon={<ShieldAlert className="size-4 text-secondary" />}
              label={copy.quantPaperTrading}
              onCheckedChange={(checked) => patchDraft({ ibkr_paper_trading: checked })}
            />
          </div>

          <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3.5 py-2.5 text-xs leading-5 text-muted-foreground">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-500" />
            <span>{copy.quantSafetyHint}</span>
          </div>

          <div className="config-subpanel grid items-start gap-x-5 gap-y-4 md:grid-cols-3">
            <Field label={copy.quantInitialCapital}>
              <Input
                min={0}
                step="any"
                type="number"
                value={draft.quant_initial_capital ?? 100000}
                onChange={(event) => patchDraft({ quant_initial_capital: safeNumber(event.target.value, draft.quant_initial_capital ?? 100000) })}
              />
            </Field>
            <Field label={copy.quantMaxPositionPct} description={copy.quantMaxPositionPctHint}>
              <Input
                max={1}
                min={0.01}
                step="any"
                type="number"
                value={draft.quant_max_position_pct ?? 0.2}
                onChange={(event) => patchDraft({ quant_max_position_pct: safeNumber(event.target.value, draft.quant_max_position_pct ?? 0.2) })}
              />
            </Field>
            <Field label={copy.quantMaxDailyLossPct} description={copy.quantMaxDailyLossPctHint}>
              <Input
                max={1}
                min={0.001}
                step="any"
                type="number"
                value={draft.quant_max_daily_loss_pct ?? 0.02}
                onChange={(event) => patchDraft({ quant_max_daily_loss_pct: safeNumber(event.target.value, draft.quant_max_daily_loss_pct ?? 0.02) })}
              />
            </Field>
          </div>

          <div className={cn("config-subpanel grid items-start gap-x-5 gap-y-4 transition-opacity md:grid-cols-2", !draft.quant_auto_trading_enabled && "opacity-60")}>
            <Field className="md:col-span-2" label={copy.quantAutoSymbols} description={copy.quantAutoSymbolsHint}>
              <Input
                disabled={!draft.quant_auto_trading_enabled}
                value={quantSymbolsText}
                placeholder="AAPL.US, MSFT.US"
                onChange={(event) => {
                  const raw = event.target.value;
                  setQuantSymbolsText(raw);
                  patchDraft({ quant_auto_symbols: parseSymbolList(raw) });
                }}
                onBlur={() => setQuantSymbolsText(parseSymbolList(quantSymbolsText).join(", "))}
              />
            </Field>
            <Field label={copy.quantAutoInterval}>
              <Input
                disabled={!draft.quant_auto_trading_enabled}
                min={60}
                max={86400}
                step={1}
                type="number"
                value={draft.quant_auto_interval_seconds ?? 900}
                onChange={(event) => patchDraft({ quant_auto_interval_seconds: safeNumber(event.target.value, draft.quant_auto_interval_seconds ?? 900) })}
              />
            </Field>
            <Field label={copy.quantAutoMinConfidence}>
              <Input
                disabled={!draft.quant_auto_trading_enabled}
                min={0.5}
                max={1}
                step="any"
                type="number"
                value={draft.quant_auto_min_confidence ?? 0.6}
                onChange={(event) => patchDraft({ quant_auto_min_confidence: safeNumber(event.target.value, draft.quant_auto_min_confidence ?? 0.6) })}
              />
            </Field>
            <Field label={copy.quantAutoOrderQuantity}>
              <Input
                disabled={!draft.quant_auto_trading_enabled}
                min={1}
                step={1}
                type="number"
                value={draft.quant_auto_order_quantity ?? 1}
                onChange={(event) => patchDraft({ quant_auto_order_quantity: safeNumber(event.target.value, draft.quant_auto_order_quantity ?? 1) })}
              />
            </Field>
            <Field label={copy.quantAutoCooldown}>
              <Input
                disabled={!draft.quant_auto_trading_enabled}
                min={300}
                max={86400}
                step={1}
                type="number"
                value={draft.quant_auto_cooldown_seconds ?? 3600}
                onChange={(event) => patchDraft({ quant_auto_cooldown_seconds: safeNumber(event.target.value, draft.quant_auto_cooldown_seconds ?? 3600) })}
              />
            </Field>
          </div>
        </div>
      </ConfigSection>

      <ConfigSection
        badge={
          <Badge
            variant="outline"
            className={cn(
              "rounded-full text-[11px] font-medium",
              draft.ibkr_enabled
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "text-muted-foreground",
            )}
          >
            {draft.ibkr_enabled ? copy.settingsLayout.configured : copy.settingsLayout.optional}
          </Badge>
        }
        description={copy.ibkrSectionHint}
        icon={<ServerCog className="size-4 text-secondary" />}
        title={copy.ibkrSection}
      >
        <div className={cn("grid items-start gap-x-5 gap-y-4 transition-opacity md:grid-cols-2", !draft.ibkr_enabled && "opacity-70")}>
          <Field label={copy.ibkrHost}>
            <Input value={draft.ibkr_host ?? "127.0.0.1"} onChange={(event) => patchDraft({ ibkr_host: event.target.value })} />
          </Field>
          <Field label={copy.ibkrPort}>
            <Input
              min={1}
              max={65535}
              step={1}
              type="number"
              value={draft.ibkr_port ?? 7497}
              onChange={(event) => patchDraft({ ibkr_port: safeNumber(event.target.value, draft.ibkr_port ?? 7497) })}
            />
          </Field>
          <Field label={copy.ibkrClientId}>
            <Input
              min={0}
              step={1}
              type="number"
              value={draft.ibkr_client_id ?? 1001}
              onChange={(event) => patchDraft({ ibkr_client_id: safeNumber(event.target.value, draft.ibkr_client_id ?? 1001) })}
            />
          </Field>
          <Field label={copy.ibkrAccount} description={copy.ibkrAccountHint}>
            <Input
              placeholder={draft.has_ibkr_account ? draft.ibkr_account_masked : copy.ibkrAccountPlaceholder}
              value={draft.ibkr_account}
              onChange={(event) => patchDraft({ ibkr_account: event.target.value })}
            />
          </Field>
        </div>
      </ConfigSection>
    </TabsContent>
  );
}
