import { formatTemplate } from "@/i18n";
import { catalogsFor, type AppLanguage } from "@/i18n";
import {
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  Check,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Search,
  Settings2,
  Trash2,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { IndicatorSettings } from "@/components/charts/IndicatorSettings";
import { Button } from "@/components/ui/button";
import { DropdownPanel } from "@/components/ui/dropdown-panel";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { MARKET_REFRESH_MAX, MARKET_REFRESH_MIN, type MarketConfigEditor } from "@/lib/market-config-controller";
import { cn } from "@/lib/utils";
import type { IndexConfig, MarketDashboardConfig } from "@/types/app";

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

export function MarketConfigPage({ embedded = false, language, onBack, config, saveState, onPatch, onSave, readOnly = false }: Props) {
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

  return (
    <section
      className={cn(
        embedded
          ? "rounded-md border border-border/80 bg-background/50"
          : "panel motion-panel page-enter flex min-h-0 min-w-0 flex-1 flex-col rounded-md lg:h-full",
      )}
    >
      <div
        className={cn(
          "flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between",
          embedded ? "border-b border-border/80 p-4" : "panel-header",
        )}
      >
        <div className="flex items-center gap-3">
          {!embedded && onBack ? (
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
        <div className={cn("min-h-0 flex-1 space-y-6", embedded ? "p-4" : "panel-body lg:overflow-y-auto")}>
          <IndicatorSettings />
          {/* Refresh interval */}
          <div className="space-y-2">
            <Label>{copy.refreshInterval}</Label>
            <div className="flex items-center gap-3">
              <Input
                className="w-32"
                min={MARKET_REFRESH_MIN}
                max={MARKET_REFRESH_MAX}
                required
                aria-label={copy.refreshInterval}
                type="number"
                disabled={readOnly}
                value={config.refresh_interval}
                onChange={(e) => patchConfig({ refresh_interval: Number(e.target.value) })}
              />
              <p className="text-xs text-muted-foreground">{copy.intervalRange}</p>
            </div>
          </div>

          {/* Index list */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <Label>{copy.indexList}</Label>
              <Badge variant="outline">{formatTemplate(copy.enabledCount, { enabled: config.indices.filter((i) => i.enabled).length, total: config.indices.length })}</Badge>
            </div>

            {/* Search */}
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="pl-8"
                placeholder={copy.searchIndex}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <div className="space-y-2">
              {filteredIndices.map((idx, position) => (
                <div
                  key={idx.symbol}
                  className="flex items-center gap-3 rounded-md border border-border/80 bg-background/50 px-3 py-2.5"
                >
                  <Switch
                    checked={idx.enabled}
                    disabled={readOnly}
                    onCheckedChange={(checked) => toggleIndex(idx.symbol, checked)}
                    aria-label={formatTemplate(copy.enabledLabel, { name: idx.name })}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-medium">{idx.name}</p>
                    <p className="break-all text-xs text-muted-foreground font-mono">{idx.symbol}</p>
                  </div>
                  {!readOnly && (
                    <div className="flex shrink-0">
                      <Button
                        aria-label={formatTemplate(copy.moveUp, { symbol: idx.symbol })}
                        title={formatTemplate(copy.moveUp, { symbol: idx.symbol })}
                        size="icon" variant="ghost" className="size-8" type="button"
                        disabled={position === 0}
                        onClick={() => moveIndex(idx, filteredIndices[position - 1])}
                      >
                        <ArrowUp />
                      </Button>
                      <Button
                        aria-label={formatTemplate(copy.moveDown, { symbol: idx.symbol })}
                        title={formatTemplate(copy.moveDown, { symbol: idx.symbol })}
                        size="icon" variant="ghost" className="size-8" type="button"
                        disabled={position === filteredIndices.length - 1}
                        onClick={() => moveIndex(idx, filteredIndices[position + 1])}
                      >
                        <ArrowDown />
                      </Button>
                    </div>
                  )}
                  <Button
                    aria-label={copy.delete}
                    size="icon"
                    variant="ghost"
                    disabled={readOnly}
                    className="h-7 w-7 text-muted-foreground hover:text-destructive"
                    onClick={() => removeIndex(idx.symbol)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              ))}
            </div>

            {/* Add new index — search catalog */}
            {!readOnly ? (
              <div className="rounded-lg border border-dashed border-border/70 bg-muted/10 p-3">
                <p className="mb-2 text-xs font-medium text-muted-foreground">{copy.addIndex}</p>
                <div className="relative">
                  <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    className="pl-8"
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
                  {showAddDropdown && (
                    <DropdownPanel anchorRef={addSearchRef} maxHeight="14rem" onDismiss={() => setShowAddDropdown(false)}
                      className="rounded-md border border-border bg-background p-0 text-foreground shadow-lg">
                      {addSearchResults.length === 0 ? (
                        <div className="px-3 py-2 text-xs text-muted-foreground">
                          {addSearch.trim() ? copy.noMatchedIndex : copy.allKnownAdded}
                        </div>
                      ) : (
                        addSearchResults.map((entry) => (
                          <button
                            key={entry.symbol}
                            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/60 transition-colors"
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
                  )}
                </div>
                {/* Manual fallback */}
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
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
        </div>
      ) : (
        <div className={cn(embedded ? "p-4" : "panel-body")}>
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {copy.loading}
          </div>
        </div>
      )}
    </section>
  );
}
