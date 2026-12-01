import { RotateCcw, SlidersHorizontal } from "lucide-react";
import { useContext, useId, useMemo, useState, type FormEvent } from "react";
import { SideDrawer } from "@/components/common/SideDrawer";
import { indicatorDraft, draftError, draftPreference, type IndicatorDraft } from "./indicator-draft";
import { OVERLAY_INDICATORS, readMAPeriods, SUB_INDICATORS, type IndicatorKey } from "./technical-settings";
import { useIsDark, useNativeChartTheme } from "./useNativeChartTheme";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { formatTemplate } from "@/i18n";
import { useI18n } from "@/i18n/react";
import { ChartIndicatorContext } from "@/lib/chart-indicator-context";
import { MAX_BAND_MULTIPLIER, MAX_INDICATOR_PERIOD, resolveIndicator } from "@/lib/chart-indicator-settings";
import { useChartColors } from "@/lib/color-scheme";
import type { ChartIndicatorKey, ChartLineStyle } from "@/types/market";

function ColorPicker({ title, label, color, onChange }: {
  title: string; label: string; color: string; onChange: (color: string) => void;
}) {
  const value = useMemo(() => {
    if (color.startsWith("#")) return color;
    // 原生取色器接受十六进制，主题则使用 HSL。仅在展示色块时转换。
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return "#000000";
    ctx.fillStyle = color;
    return ctx.fillStyle;
  }, [color]);
  return <input type="color" value={value} onChange={event => onChange(event.currentTarget.value)}
    aria-label={title + " " + label} title={label}
    className="h-8 w-10 shrink-0 cursor-pointer rounded-md border border-input bg-background p-1 focus-visible:outline-ring [&::-webkit-color-swatch]:rounded-sm [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0" />;
}

export function IndicatorSettings({ active }: { active?: ReadonlySet<IndicatorKey> }) {
  const { messages } = useI18n();
  const copy = messages.technicalAnalysis.settings;
  const { preferences, save, saving } = useContext(ChartIndicatorContext);
  const { upColor, downColor } = useChartColors();
  const theme = useNativeChartTheme(useIsDark(), upColor, downColor);
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [key, select] = useState<ChartIndicatorKey>("MA");
  const [legacyMA, setLegacyMA] = useState(readMAPeriods);
  const [drafts, setDrafts] = useState<Partial<Record<ChartIndicatorKey, IndicatorDraft>>>({});
  const [error, setError] = useState("");
  const draft = drafts[key] ?? indicatorDraft(key, preferences[key], legacyMA);
  const { lines } = resolveIndicator(key, { [key]: draftPreference(key, draft) }, theme);
  const invalid = draftError(key, draft);

  function update(next: IndicatorDraft) {
    setError("");
    setDrafts(previous => ({ ...previous, [key]: next }));
  }
  function updateLine(id: string, change: ChartLineStyle) {
    update({ ...draft, lines: { ...draft.lines, [id]: { ...draft.lines[id], ...change } } });
  }
  function openEditor() {
    select(active?.size ? Array.from(active)[active.size - 1] : "MA");
    setLegacyMA(readMAPeriods());
    setDrafts({});
    setError("");
    setOpen(true);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (!save || saving) return;
    const next = { ...preferences };
    for (const name of Object.keys(drafts) as ChartIndicatorKey[]) {
      const edited = drafts[name]!;
      if (draftError(name, edited)) {
        select(name);
        return;
      }
      const preference = draftPreference(name, edited);
      if (Object.keys(preference).length) next[name] = preference;
      else delete next[name];
    }
    try {
      setError("");
      await save(next);
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : messages.marketConfig.saveFailed);
    }
  }

  return <>
    <Button type="button" size="sm" variant="outline" aria-haspopup="dialog" aria-expanded={open}
      disabled={!save || saving} onClick={openEditor}>
      <SlidersHorizontal aria-hidden="true" />{copy.title}
    </Button>
    <SideDrawer open={open} onClose={() => setOpen(false)} title={copy.title} subtitle={copy.hint}
      formId={formId} isSaving={saving} dismissDisabled={saving} saveDisabled={!!invalid || !Object.keys(drafts).length}
      cancelText={messages.ui.common.cancel} saveText={messages.ui.common.save}>
      <form id={formId} onSubmit={submit} noValidate>
        <fieldset disabled={saving} className="min-w-0 space-y-5">
          <label className="grid gap-1.5 text-sm font-medium">
            {copy.indicator}
            <select className="h-10 rounded-md border border-input bg-background px-3 text-sm" value={key}
              onChange={event => select(event.currentTarget.value as ChartIndicatorKey)}>
              <optgroup label={messages.technicalAnalysis.overlays}>
                {OVERLAY_INDICATORS.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
              </optgroup>
              <optgroup label={messages.technicalAnalysis.subIndicators}>
                {SUB_INDICATORS.map(item => <option key={item.key} value={item.key}>{item.key}</option>)}
                <option value="VOL">VOL · {messages.technicalAnalysis.volume}</option>
              </optgroup>
            </select>
          </label>
          {Object.keys(draft.params).length ? <fieldset className="grid grid-cols-2 gap-3">
            <legend className="mb-2 text-sm font-semibold">{copy.parameters}</legend>
            {Object.entries(draft.params).map(([name, value]) => {
              const label = /^p\d+$/.test(name) ? formatTemplate(copy.averagePeriod, { number: name.slice(1) })
                : copy.paramNames[name as keyof typeof copy.paramNames];
              const multiplier = name === "multiplier";
              return <label key={name} className="grid min-w-0 content-start gap-1.5 text-xs text-muted-foreground">
                {label}
                <Input type="number" required aria-label={key + " " + label} className="text-foreground tabular-nums"
                  aria-describedby={invalid ? formId + "-error" : undefined} min={multiplier ? 0 : 1}
                  max={multiplier ? MAX_BAND_MULTIPLIER : MAX_INDICATOR_PERIOD} step={multiplier ? "any" : 1}
                  value={value} onChange={event => update({ ...draft, params: { ...draft.params, [name]: event.currentTarget.value } })} />
              </label>;
            })}
            {invalid && <p id={formId + "-error"} role="alert" className="col-span-2 text-xs text-destructive">
              {formatTemplate(copy[invalid], { max: invalid === "multiplierError" ? MAX_BAND_MULTIPLIER : MAX_INDICATOR_PERIOD })}
            </p>}
          </fieldset> : <p className="text-sm text-muted-foreground">{key === "OBV" ? copy.obvHint : copy.volHint}</p>}
          <fieldset>
            <legend className="mb-1 text-sm font-semibold">{copy.lines}</legend>
            <div className="divide-y divide-border">
              {Object.entries(lines).map(([id, line]) => {
                const positive = key === "VOL" ? copy.upColor : copy.positiveColor;
                const negative = key === "VOL" ? copy.downColor : copy.negativeColor;
                return <div key={id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Switch checked={line.visible} aria-label={formatTemplate(copy.visible, { line: line.title })}
                      onCheckedChange={visible => updateLine(id, { visible })} />
                    {line.title}
                  </label>
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      {line.negativeColor ? positive : copy.color}
                      <ColorPicker title={line.title} label={line.negativeColor ? positive : copy.color} color={line.color}
                        onChange={color => updateLine(id, { color })} />
                    </label>
                    {line.negativeColor && <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      {negative}<ColorPicker title={line.title} label={negative} color={line.negativeColor}
                        onChange={color => updateLine(id, { negative_color: color })} />
                    </label>}
                  </div>
                </div>;
              })}
            </div>
          </fieldset>
          <Button type="button" variant="ghost" size="sm" onClick={() => update(indicatorDraft(key))}>
            <RotateCcw aria-hidden="true" />{copy.reset}
          </Button>
        </fieldset>
        {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      </form>
    </SideDrawer>
  </>;
}
