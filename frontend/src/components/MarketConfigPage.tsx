import { IndicatorSettings } from "@/components/charts/IndicatorSettings";
import { ConfigField as Field } from "@/components/config/ConfigForm";
import { ConfigSection } from "@/components/config/ConfigSection";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownPanel } from "@/components/ui/dropdown-panel";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { catalogsFor, formatTemplate, type AppLanguage } from "@/i18n";
import { MARKET_REFRESH_MAX, MARKET_REFRESH_MIN, type MarketConfigEditor } from "@/lib/market-config-controller";
import type { IndexConfig, MarketDashboardConfig } from "@/types/app";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ListOrdered,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Search,
  Settings2,
  Trash2,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";

const marketConfigCopy = catalogsFor("marketConfig");

const DEFAULT_INDEX_SYMBOLS = [
  "HSI.HK",
  "HSCEI.HK",
  ".SPX.US",
  ".NDX.US",
  ".DJI.US",
  "000001.SH",
  "000300.SH",
] as const;

interface IndexCatalogEntry {
  symbol: string;
  aliases: string[];
  market: "HK" | "US" | "CN";
}

const INDEX_CATALOG: IndexCatalogEntry[] = [
  // ── HK ──
  { symbol: "HSI.HK", aliases: ["HSI", "hang seng", "恒生"], market: "HK" },
  { symbol: "HSCEI.HK", aliases: ["HSCEI", "国企", "H股", "china enterprises"], market: "HK" },
  { symbol: "HSTECH.HK", aliases: ["HSTECH", "科技", "hang seng tech"], market: "HK" },
  { symbol: "HSCFI.HK", aliases: ["HSCFI", "红筹", "red chip"], market: "HK" },
  { symbol: "HSHCI.HK", aliases: ["HSHCI", "生物科技", "biotech"], market: "HK" },
  // ── US ──
  { symbol: ".SPX.US", aliases: ["SPX", "标普", "标普500", "s&p"], market: "US" },
  { symbol: ".NDX.US", aliases: ["NDX", "纳斯达克", "纳指", "nasdaq"], market: "US" },
  { symbol: ".DJI.US", aliases: ["DJI", "道琼斯", "道指", "dow"], market: "US" },
  { symbol: ".VIX.US", aliases: ["VIX", "恐慌", "波动率", "volatility"], market: "US" },
  { symbol: ".IXIC.US", aliases: ["IXIC", "纳指综合", "nasdaq composite"], market: "US" },
  { symbol: ".RUT.US", aliases: ["RUT", "罗素", "小盘", "russell"], market: "US" },
  // ── CN ──
  { symbol: "000001.SH", aliases: ["上证", "综指", "sse", "shanghai"], market: "CN" },
  { symbol: "000300.SH", aliases: ["沪深300", "HS300", "csi 300"], market: "CN" },
  { symbol: "000016.SH", aliases: ["上证50", "sse 50"], market: "CN" },
  { symbol: "000905.SH", aliases: ["中证500", "ZZ500", "csi 500"], market: "CN" },
  { symbol: "000852.SH", aliases: ["中证1000", "csi 1000"], market: "CN" },
  { symbol: "399001.SZ", aliases: ["深证", "成指", "shenzhen", "szse"], market: "CN" },
  { symbol: "399006.SZ", aliases: ["创业板", "CYB", "chinext"], market: "CN" },
  { symbol: "399673.SZ", aliases: ["创业板50", "CYB50", "chinext 50"], market: "CN" },
  { symbol: "399005.SZ", aliases: ["中小板", "sme"], market: "CN" },
  { symbol: "399303.SZ", aliases: ["国证2000", "cni 2000"], market: "CN" },
];

interface Props extends MarketConfigEditor {
  embedded?: boolean;
  language: AppLanguage;
  onBack?: () => void;
  readOnly?: boolean;
}

export function MarketConfigPage({
  embedded = false,
  language,
  onBack,
  config,
  saveState,
  onPatch,
  onSave,
  readOnly = false,
}: Props) {
  const copy = marketConfigCopy[language];
  const [newSymbol, setNewSymbol] = useState("");
  const [newName, setNewName] = useState("");
  const [addSearch, setAddSearch] = useState("");
  const [showAddDropdown, setShowAddDropdown] = useState(false);
  const addSearchRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState("");

  const filteredIndices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return config?.indices ?? [];
    return (config?.indices ?? []).filter(
      (idx) => idx.name.toLowerCase().includes(q) || idx.symbol.toLowerCase().includes(q),
    );
  }, [config?.indices, searchQuery]);

  const existingSymbols = useMemo(
    () => new Set((config?.indices ?? []).map((i) => i.symbol.toUpperCase())),
    [config?.indices],
  );

  const catalogEntries = useMemo(
    () => INDEX_CATALOG.map((entry) => ({
      ...entry,
      name: copy.indexNames[entry.symbol as keyof typeof copy.indexNames] ?? entry.symbol,
    })),
    [copy.indexNames],
  );

  const addSearchResults = useMemo(() => {
    const q = addSearch.trim().toLowerCase();
    if (!q) return catalogEntries.filter((e) => !existingSymbols.has(e.symbol.toUpperCase()));
    return catalogEntries.filter((e) => {
      if (existingSymbols.has(e.symbol.toUpperCase())) return false;
      return (
        e.name.toLowerCase().includes(q) ||
        e.symbol.toLowerCase().includes(q) ||
        e.aliases.some((a) => a.toLowerCase().includes(q))
      );
    });
  }, [addSearch, catalogEntries, existingSymbols]);

  function patchConfig(patch: Partial<MarketDashboardConfig>) {
    if (!readOnly) onPatch(patch);
  }

  function toggleIndex(symbol: string, enabled: boolean) {
    if (!config) return;
    patchConfig({ indices: config.indices.map((idx) => idx.symbol === symbol ? { ...idx, enabled } : idx) });
  }

  function removeIndex(symbol: string) {
    if (!config) return;
    patchConfig({ indices: config.indices.filter((idx) => idx.symbol !== symbol) });
  }

  function moveIndex(index: IndexConfig, neighbor: IndexConfig | undefined) {
    if (!config || !neighbor) return;
    // 搜索时只交换相邻两条匹配项，未显示的指数保留原位。
    const indices = config.indices.map((item) =>
      item.symbol === index.symbol ? neighbor : item.symbol === neighbor.symbol ? index : item,
    );
    patchConfig({ indices });
  }

  function addIndex(sym?: string, nm?: string) {
    if (readOnly) return;
    const symbol = (sym ?? newSymbol).trim().toUpperCase();
    const name = (nm ?? newName).trim();
    if (!symbol) return;
    if (!config || config.indices.some((idx) => idx.symbol.toUpperCase() === symbol)) return;
    patchConfig({ indices: [...config.indices, { symbol, name: name || symbol, enabled: true }] });
    setNewSymbol("");
    setNewName("");
    setAddSearch("");
    setShowAddDropdown(false);
  }

  function resetToDefault() {
    patchConfig({
      indices: DEFAULT_INDEX_SYMBOLS.map((symbol) => ({
        symbol,
        name: copy.indexNames[symbol] ?? symbol,
        enabled: true,
      })),
    });
  }

  function handleSave() {
    if (!config || readOnly) return;
    onSave();
  }

  const refreshSection = config ? (
    <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
      <Field label={copy.refreshInterval} description={copy.intervalRange}>
        <Input
          className="max-w-[180px]"
          min={MARKET_REFRESH_MIN}
          max={MARKET_REFRESH_MAX}
          required
          aria-label={copy.refreshInterval}
          type="number"
          disabled={readOnly}
          value={config.refresh_interval}
          onChange={(e) => {
            const parsed = Number(e.target.value);
            if (Number.isFinite(parsed)) patchConfig({ refresh_interval: parsed });
          }}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-2 sm:pb-6" data-autosave-ignore="">
        <IndicatorSettings />
      </div>
    </div>
  ) : null;

  const indexListSection = config ? (
    <div className="space-y-4">
      <div className="relative" data-autosave-ignore="">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          className="pl-9"
          placeholder={copy.searchIndex}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
      </div>

      <div className="space-y-2">
        {filteredIndices.map((idx, position) => (
          <div
            key={idx.symbol}
            className="flex items-center gap-3 rounded-xl border border-border/65 bg-background/55 px-3.5 py-2.5 transition-colors hover:border-border"
          >
            <Switch
              checked={idx.enabled}
              disabled={readOnly}
              onCheckedChange={(checked) => toggleIndex(idx.symbol, checked)}
              aria-label={formatTemplate(copy.enabledLabel, { name: idx.name })}
            />
            <div className="min-w-0 flex-1">
              <p className="break-words text-sm font-medium leading-5">{idx.name}</p>
              <p className="break-all font-mono text-xs text-muted-foreground">{idx.symbol}</p>
            </div>
            {!readOnly ? (
              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  aria-label={formatTemplate(copy.moveUp, { symbol: idx.symbol })}
                  title={formatTemplate(copy.moveUp, { symbol: idx.symbol })}
                  size="icon"
                  variant="ghost"
                  className="size-8 rounded-lg"
                  type="button"
                  disabled={position === 0}
                  onClick={() => moveIndex(idx, filteredIndices[position - 1])}
                >
                  <ArrowUp className="size-3.5" />
                </Button>
                <Button
                  aria-label={formatTemplate(copy.moveDown, { symbol: idx.symbol })}
                  title={formatTemplate(copy.moveDown, { symbol: idx.symbol })}
                  size="icon"
                  variant="ghost"
                  className="size-8 rounded-lg"
                  type="button"
                  disabled={position === filteredIndices.length - 1}
                  onClick={() => moveIndex(idx, filteredIndices[position + 1])}
                >
                  <ArrowDown className="size-3.5" />
                </Button>
                <Button
                  aria-label={copy.delete}
                  size="icon"
                  variant="ghost"
                  disabled={readOnly}
                  className="size-8 rounded-lg text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => removeIndex(idx.symbol)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            ) : null}
          </div>
        ))}
      </div>

      {!readOnly ? (
        <div className="config-subpanel space-y-3" data-autosave-ignore="">
          <p className="text-xs font-medium text-muted-foreground">{copy.addIndex}</p>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-9"
              ref={addSearchRef}
              placeholder={copy.addSearch}
              value={addSearch}
              onChange={(e) => {
                setAddSearch(e.target.value);
                setShowAddDropdown(true);
              }}
              onFocus={() => setShowAddDropdown(true)}
              onClick={() => setShowAddDropdown(true)}
            />
            {showAddDropdown ? (
              <DropdownPanel
                anchorRef={addSearchRef}
                maxHeight="14rem"
                onDismiss={() => setShowAddDropdown(false)}
                className="rounded-xl border border-border bg-background p-1 text-foreground shadow-lg"
              >
                {addSearchResults.length === 0 ? (
                  <div className="px-3 py-2 text-xs text-muted-foreground">
                    {addSearch.trim() ? copy.noMatchedIndex : copy.allKnownAdded}
                  </div>
                ) : (
                  addSearchResults.map((entry) => (
                    <button
                      key={entry.symbol}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-muted/60"
                      type="button"
                      onClick={() => addIndex(entry.symbol, entry.name)}
                    >
                      <Badge variant="outline" className="shrink-0 text-[10px]">
                        {entry.market}
                      </Badge>
                      <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">
                        {entry.symbol}
                      </span>
                    </button>
                  ))
                )}
              </DropdownPanel>
            ) : null}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              className="font-mono"
              placeholder={copy.manualSymbol}
              value={newSymbol}
              onChange={(e) => setNewSymbol(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) addIndex();
              }}
            />
            <Input
              placeholder={copy.displayName}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) addIndex();
              }}
            />
            <Button
              className="shrink-0"
              disabled={!newSymbol.trim()}
              onClick={() => addIndex()}
              type="button"
            >
              <Plus />
              {copy.add}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  ) : null;

  if (embedded) {
    if (!config) {
      return (
        <ConfigSection
          description={readOnly ? copy.readOnlyHint : copy.subtitle}
          icon={<Settings2 className="size-4 text-secondary" />}
          title={copy.title}
        >
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {copy.loading}
          </div>
        </ConfigSection>
      );
    }

    return (
      <>
        <ConfigSection
          actions={
            <Button size="sm" variant="outline" disabled={readOnly} onClick={resetToDefault} type="button">
              <RotateCcw />
              {copy.resetDefault}
            </Button>
          }
          badge={readOnly ? <Badge variant="outline" className="rounded-full text-[11px]">{copy.readOnly}</Badge> : null}
          description={readOnly ? copy.readOnlyHint : copy.subtitle}
          icon={<Settings2 className="size-4 text-secondary" />}
          title={copy.title}
        >
          {refreshSection}
        </ConfigSection>
        <ConfigSection
          badge={
            <Badge variant="outline" className="rounded-full text-[11px] font-normal">
              {formatTemplate(copy.enabledCount, {
                enabled: config.indices.filter((i) => i.enabled).length,
                total: config.indices.length,
              })}
            </Badge>
          }
          icon={<ListOrdered className="size-4 text-primary" />}
          title={copy.indexList}
        >
          {indexListSection}
        </ConfigSection>
      </>
    );
  }

  return (
    <section className="panel motion-panel page-enter flex min-h-0 min-w-0 flex-1 flex-col rounded-xl lg:h-full">
      <div className="panel-header flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          {onBack ? (
            <Button size="icon" variant="ghost" className="h-7 w-7" onClick={onBack} aria-label={copy.back}>
              <ArrowLeft />
            </Button>
          ) : null}
          <div>
            <div className="flex items-center gap-2">
              <Settings2 className="size-5 text-secondary" />
              <p className="font-semibold">{copy.title}</p>
              {readOnly ? <Badge variant="outline">{copy.readOnly}</Badge> : null}
            </div>
            <p className="text-xs text-muted-foreground">{readOnly ? copy.readOnlyHint : copy.subtitle}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={readOnly || !config} onClick={resetToDefault}>
            <RotateCcw />
            {copy.resetDefault}
          </Button>
          <Button size="sm" disabled={readOnly || saveState === "saving" || !config} onClick={handleSave}>
            {saveState === "saving" ? (
              <Loader2 className="animate-spin" />
            ) : saveState === "saved" ? (
              <Check />
            ) : (
              <Save />
            )}
            {saveState === "saving" ? copy.saving : saveState === "saved" ? copy.saved : copy.save}
          </Button>
        </div>
      </div>

      {config ? (
        <div className="panel-body min-h-0 flex-1 space-y-6 lg:overflow-y-auto">
          {refreshSection}
          {indexListSection}
        </div>
      ) : (
        <div className="panel-body">
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {copy.loading}
          </div>
        </div>
      )}
    </section>
  );
}
