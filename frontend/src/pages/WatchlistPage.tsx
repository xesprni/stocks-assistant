import { closestCenter, DndContext, DragOverlay, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent, type DragStartEvent, type UniqueIdentifier } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Bell, FileText, Folder, GripVertical, Loader2, Plus, Search, Star, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";

import { SideDrawer } from "@/components/common/SideDrawer";
import { PriceAlertsDrawer } from "@/components/price-alerts/PriceAlertsDrawer";
import { useToast } from "@/components/common/Toast";
import TechnicalAnalysis from "@/components/TechnicalAnalysis";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { WatchlistGroupsDrawer } from "@/components/WatchlistGroupsDrawer";
import { SessionQuotes } from "@/components/charts/SessionQuotes";
import { useWatchlistController } from "@/hooks/useWatchlistController";
import { useWatchlistGroups } from "@/hooks/useWatchlistGroups";
import type { AppLanguage } from "@/i18n";
import { formatTemplate, getMessages, i18n } from "@/i18n";
import { searchWatchlist } from "@/lib/api";
import { applyEntityOrder } from "@/lib/optimistic-list";
import { usePageViewState } from "@/lib/page-view";
import { cn } from "@/lib/utils";
import { filterWatchlist, quoteNumber, reorderVisibleItems, type WatchlistGroupFilter, type WatchlistSort } from "@/lib/watchlist-view";
import type { WatchlistCategory, WatchlistItem, WatchlistMarket, WatchlistSearchResult } from "@/types/app";

type NameParts = Pick<WatchlistItem, "name" | "name_cn" | "name_hk" | "name_en">;

const WATCHLIST_CATEGORY_STORAGE_KEY = "stocks-assistant-watchlist-category";
const DEFAULT_WATCHLIST_REFRESH_SECONDS = 5;
const WATCHLIST_REFRESH_STORAGE_KEY = "stocks-assistant.intraday-refresh-seconds";

type DragPreviewSize = {
  width: number;
  height: number;
};

function readStoredValue<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const value = window.localStorage.getItem(key) as T | null;
    return value && allowed.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function writeStoredValue(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 本地存储不可用时退回当前页面状态。
  }
}

function loadStoredWatchlistRefreshSeconds() {
  try {
    const stored = window.localStorage.getItem(WATCHLIST_REFRESH_STORAGE_KEY);
    const parsed = stored == null ? DEFAULT_WATCHLIST_REFRESH_SECONDS : Number(stored);
    if (!Number.isFinite(parsed)) return DEFAULT_WATCHLIST_REFRESH_SECONDS;
    return Math.min(10, Math.max(1, Math.round(parsed)));
  } catch {
    return DEFAULT_WATCHLIST_REFRESH_SECONDS;
  }
}

function SortableWatchlistItem({
  item,
  language,
  editing,
  busy,
  sortingEnabled,
  activeSymbol,
  onDelete,
  onOpenFinancials,
  onSelect,
  copy,
}: {
  item: WatchlistItem;
  language: AppLanguage;
  editing: boolean;
  busy: boolean;
  sortingEnabled: boolean;
  activeSymbol: string;
  onDelete: (item: WatchlistItem) => void;
  onOpenFinancials: (symbol: string) => void;
  onSelect: (item: WatchlistItem) => void;
  copy: typeof i18n.zh.watchlist;
}) {
  const { active, attributes, listeners, over, setNodeRef, transform, transition, isDragging, isSorting } = useSortable({
    id: item.id, disabled: !sortingEnabled,
  });
  const isDropTarget = over?.id === item.id && active?.id !== item.id;
  const pressStartedAtRef = useRef(0);
  const suppressNextClickRef = useRef(false);
  const style: CSSProperties = {
    transform: isDragging ? undefined : CSS.Transform.toString(transform),
    transition: [
      transition,
      "background-color 180ms ease",
      "border-color 180ms ease",
      "box-shadow 180ms ease",
      "opacity 140ms ease",
    ].filter(Boolean).join(", "),
    opacity: isDragging ? 0.34 : 1,
    zIndex: isDragging ? 10 : undefined,
  };
  const isSelected = activeSymbol === item.symbol;
  const lastDone = quoteNumber(item.last_done);
  const changeRate = quoteNumber(item.change_rate);
  const rateTone = changeRate == null || changeRate === 0 ? "flat" : changeRate > 0 ? "up" : "down";

  return (
    <div
      className={cn(
        "watchlist-sortable-row group/row select-none outline-none",
        editing && "watchlist-sortable-row-editing",
        isDragging && "watchlist-sortable-row-dragging",
        isDropTarget && "watchlist-sortable-row-over",
        isSorting && !isDragging && "watchlist-sortable-row-sorting",
      )}
      data-dragging={isDragging ? "true" : undefined}
      data-drop-target={isDropTarget ? "true" : undefined}
      data-selected={isSelected ? "true" : undefined}
      onClick={(event) => {
        if (suppressNextClickRef.current) {
          event.preventDefault();
          suppressNextClickRef.current = false;
          return;
        }
        onSelect(item);
      }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onSelect(item);
        }
      }}
      onPointerCancel={() => {
        pressStartedAtRef.current = 0;
        suppressNextClickRef.current = false;
      }}
      onPointerDown={(event) => {
        pressStartedAtRef.current = event.timeStamp;
        suppressNextClickRef.current = false;
      }}
      onPointerUp={(event) => {
        if (event.pointerType !== "mouse" && event.timeStamp - pressStartedAtRef.current > 420) {
          suppressNextClickRef.current = true;
        }
      }}
      role="button"
      ref={setNodeRef}
      style={style}
      tabIndex={0}
    >
      <div className="flex items-center gap-2.5 sm:gap-3">
        {editing && <button
          {...attributes}
          {...listeners}
          aria-label={copy.dragSort}
          title={sortingEnabled ? copy.dragSort : copy.sortPreviewHint}
          disabled={!sortingEnabled}
          className={cn(
            "watchlist-drag-handle grid size-7 shrink-0 disabled:cursor-default disabled:opacity-20 cursor-grab touch-none select-none place-items-center text-muted-foreground/60 hover:text-foreground active:cursor-grabbing",
            (isDragging || isDropTarget) && "text-primary",
          )}
          onClick={(event) => event.stopPropagation()}
          type="button"
        >
          <GripVertical className="size-3.5" />
        </button>}
        <div className="min-w-0 flex-1 pr-1">
          <p className="truncate text-[13.5px] font-semibold leading-5 tracking-[-0.01em] text-foreground" title={stockName(item)}>{stockName(item)}</p>
          <p className="mt-0.5 truncate font-mono text-[11px] font-medium leading-4 tracking-tight text-muted-foreground/80">{item.symbol}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end font-mono tabular-nums">
          <p className="text-[13.5px] font-semibold leading-5 tracking-tight text-foreground" title={item.currency}>
            {lastDone?.toLocaleString(undefined, { maximumFractionDigits: 3 }) ?? "—"}
          </p>
          <span
            className={cn(
              "watchlist-change-pill mt-1 inline-flex min-w-[4.25rem] items-center justify-center rounded-md px-1.5 py-0.5 text-[11px] font-semibold leading-none",
              rateTone === "up" && "watchlist-change-pill-up",
              rateTone === "down" && "watchlist-change-pill-down",
              rateTone === "flat" && "watchlist-change-pill-flat",
            )}
          >
            {changeRate == null ? "—" : `${changeRate > 0 ? "+" : ""}${changeRate.toFixed(2)}%`}
          </span>
          <SessionQuotes quote={item} language={language} />
        </div>
        <RowActions
          copy={copy}
          disabled={busy}
          editing={editing}
          onDelete={() => onDelete(item)}
          onOpenFinancials={() => onOpenFinancials(item.symbol)}
          showDelete
        />
      </div>
    </div>
  );
}

function WatchlistDragPreview({
  copy,
  item,
  size,
}: {
  copy: typeof i18n.zh.watchlist;
  item: WatchlistItem;
  size: DragPreviewSize | null;
}) {
  const style: CSSProperties | undefined = size
    ? { maxWidth: "calc(100vw - 2rem)", minHeight: size.height, width: size.width }
    : undefined;

  return (
    <div className={cn("watchlist-drag-overlay rounded-md px-3 py-2.5", !size && "min-w-[min(22rem,calc(100vw-2rem))]")} style={style}>
      <div className="flex items-center gap-3">
        <span className="grid size-7 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
          <GripVertical className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{item.symbol}</p>
          <p className="truncate text-xs text-muted-foreground">{stockName(item)}</p>
        </div>
        <Badge className="h-5 px-1.5 text-[10px]" variant="outline">{item.category}</Badge>
        <span className="sr-only">{copy.dragSort}</span>
      </div>
    </div>
  );
}

function RowActions({
  copy,
  disabled = false,
  editing = false,
  onDelete,
  onOpenFinancials,
  showDelete = false,
}: {
  copy: typeof i18n.zh.watchlist;
  disabled?: boolean;
  editing?: boolean;
  onDelete?: () => void;
  onOpenFinancials: () => void;
  showDelete?: boolean;
}) {
  return (
    <div className="watchlist-row-actions flex shrink-0 items-center justify-end gap-0.5 pl-0.5">
      <Button
        aria-label={copy.financials}
        className="size-7 rounded-lg text-muted-foreground/65 transition-colors hover:bg-primary/10 hover:text-primary group-hover/row:text-muted-foreground group-data-[selected=true]/row:text-muted-foreground [&_svg]:size-3.5"
        onClick={(event) => { event.stopPropagation(); onOpenFinancials(); }}
        size="icon"
        title={copy.financials}
        variant="ghost"
      >
        <FileText />
      </Button>
      {showDelete ? (
        <Button
          aria-label={copy.deleteItem}
          disabled={disabled}
          className={cn(
            "size-7 rounded-lg transition-colors hover:bg-destructive/10 hover:text-destructive [&_svg]:size-3.5",
            editing
              ? "text-muted-foreground"
              : "text-muted-foreground/55 group-hover/row:text-muted-foreground group-data-[selected=true]/row:text-muted-foreground",
          )}
          onClick={(event) => { event.stopPropagation(); onDelete?.(); }}
          size="icon"
          title={copy.deleteItem}
          variant="ghost"
        >
          <Trash2 />
        </Button>
      ) : null}
    </div>
  );
}

export function WatchlistPage({ language, selectedSymbol = "", onSelectedSymbolChange, onOpenFinancials, canViewPriceAlerts = false, canEditPriceAlerts = false, canReadMarket = false }: {
  language: AppLanguage; selectedSymbol?: string; onSelectedSymbolChange?: (symbol: string) => void;
  onOpenFinancials: (symbol: string) => void;
  canViewPriceAlerts?: boolean; canEditPriceAlerts?: boolean;
  canReadMarket?: boolean;
}) {
  const common = i18n[language].common, copy = i18n[language].watchlist;
  const [category, setCategory] = usePageViewState<WatchlistMarket>("watchlistMarket", () =>
    inferCategoryFromSymbol(selectedSymbol) ?? readStoredValue(WATCHLIST_CATEGORY_STORAGE_KEY, ["all", "US", "A", "H"], "all"));
  const [activeSymbol, setActiveSymbol] = usePageViewState<string>("watchlistSymbol", selectedSymbol);
  const [showLandscapeList, setShowLandscapeList] = usePageViewState<boolean>("watchlistLandscapeList", false);
  const previousSymbol = useRef(selectedSymbol);
  const refreshSeconds = loadStoredWatchlistRefreshSeconds();
  const { controller, items, loading: isLoading, refreshing, error, editing, savingOrder, mutating, draftOrder, sort, orderError } = useWatchlistController("all", refreshSeconds);
  const groupState = useWatchlistGroups();
  const [group, setGroup] = usePageViewState<WatchlistGroupFilter>("watchlistGroup", "all");
  const [localQuery, setLocalQuery] = usePageViewState<string>("watchlistQuery", "");
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(() => new URLSearchParams(window.location.search).get("price-alerts") === "1");
  const [addOpen, setAddOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<WatchlistSearchResult[] | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [adding, setAdding] = useState(false);
  const [activeDragId, setActiveDragId] = useState<UniqueIdentifier | null>(null);
  const [activeDragSize, setActiveDragSize] = useState<DragPreviewSize | null>(null);
  const editToggleId = useId();
  const groupsTabListRef = useRef<HTMLDivElement>(null);
  const lastErrorToastRef = useRef({ message: "", time: 0 });
  const { showToast } = useToast();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const markets = i18n[language].markets;
  const categories = [
    { value: "all", label: copy.allMarkets },
    { value: "US", label: markets.us },
    { value: "A", label: markets.a },
    { value: "H", label: markets.h },
  ] as const;
  const orderedItems = useMemo(() => applyEntityOrder(items, draftOrder ?? []), [items, draftOrder]);
  const visibleItems = useMemo(() => filterWatchlist(orderedItems, groupState.groups, { market: category, group, query: localQuery, sort }),
    [orderedItems, groupState.groups, category, group, localQuery, sort]);
  const groupTabs = useMemo(() => [
    { value: "all", label: copy.allGroups, count: items.length },
    { value: "ungrouped", label: copy.ungrouped, count: filterWatchlist(items, groupState.groups, { market: "all", group: "ungrouped", query: "", sort: "manual" }).length },
    ...groupState.groups.map((entry) => ({ value: String(entry.id), label: entry.name, count: entry.item_ids.filter((id) => items.some((item) => item.id === id)).length })),
  ], [items, groupState.groups, copy.allGroups, copy.ungrouped]);
  const symbolSet = useMemo(() => new Set(items.map((item) => item.symbol)), [items]);
  const activeDragItem = items.find((item) => item.id === activeDragId) ?? null;
  const showError = useCallback((message: string) => {
    if (!message.trim()) return;
    const now = Date.now();
    if (lastErrorToastRef.current.message === message && now - lastErrorToastRef.current.time < 15_000) return;
    lastErrorToastRef.current = { message, time: now };
    showToast({ kind: "error", message, title: copy.companies });
  }, [copy.companies, showToast]);
  useEffect(() => { writeStoredValue(WATCHLIST_CATEGORY_STORAGE_KEY, category); }, [category]);
  useEffect(() => { if (error) showError(error); }, [error, showError]);
  useEffect(() => { if (groupState.error) showError(groupState.error); }, [groupState.error, showError]);
  useEffect(() => {
    if (typeof group === "number" && !groupState.loading && !groupState.groups.some((item) => item.id === group)) setGroup("all");
  }, [group, groupState.groups, groupState.loading]);
  useEffect(() => {
    const list = groupsTabListRef.current;
    const selected = list?.querySelector<HTMLElement>('[data-state="active"]');
    if (!list || !selected) return;
    // 仅滚动 Tab 栏，避免切分组时整个页面或 K 线区域跟着跳动。
    const parent = list.getBoundingClientRect(), tab = selected.getBoundingClientRect();
    if (tab.left < parent.left) list.scrollLeft -= parent.left - tab.left;
    else if (tab.right > parent.right) list.scrollLeft += tab.right - parent.right;
  }, [group, groupTabs.length]);
  useEffect(() => {
    if (selectedSymbol && selectedSymbol !== previousSymbol.current) setActiveSymbol(selectedSymbol);
    previousSymbol.current = selectedSymbol;
  }, [selectedSymbol, setActiveSymbol]);
  useEffect(() => {
    if (activeSymbol || !visibleItems.length) return;
    setActiveSymbol(visibleItems[0].symbol);
    onSelectedSymbolChange?.(visibleItems[0].symbol);
  }, [activeSymbol, visibleItems, onSelectedSymbolChange]);
  useEffect(() => {
    const text = query.trim();
    setResults(null);
    setIsSearching(Boolean(addOpen && text));
    if (!addOpen || !text) return;
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      searchWatchlist(text, category, { signal: abort.signal }).then((response) => {
        if (!abort.signal.aborted) setResults(response.results);
      }).catch((caught) => {
        if (!abort.signal.aborted) showError(caught instanceof Error ? caught.message : copy.searchFailed);
      }).finally(() => { if (!abort.signal.aborted) setIsSearching(false); });
    }, 350);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [addOpen, category, query, copy.searchFailed, showError]);
  const handleSelect = useCallback((value: WatchlistItem | string) => {
    const symbol = typeof value === "string" ? value : value.symbol;
    setActiveSymbol(symbol); onSelectedSymbolChange?.(symbol);
    if (!editing) setShowLandscapeList(false);
  }, [editing, onSelectedSymbolChange, setShowLandscapeList]);
  async function handleAdd(result: WatchlistSearchResult) {
    if (adding) return;
    setAdding(true);
    try {
      const item = await controller.add(result);
      if (item) { setGroup("all"); setLocalQuery(""); if (category !== "all") setCategory(item.category); handleSelect(item); }
    } finally { setAdding(false); }
  }
  async function handleDelete(item: WatchlistItem) {
    await controller.remove(item);
    if (!controller.snapshot().items.some((entry) => entry.id === item.id)) {
      if (item.symbol === activeSymbol) { setActiveSymbol(""); onSelectedSymbolChange?.(""); }
      void groupState.controller.load();
    }
  }
  function handleDragStart(event: DragStartEvent) {
    const rect = event.active.rect.current.initial;
    setActiveDragId(event.active.id); setActiveDragSize(rect ? { height: rect.height, width: rect.width } : null);
  }
  function cancelDrag() { setActiveDragId(null); setActiveDragSize(null); }
  function handleDragEnd(event: DragEndEvent) {
    cancelDrag();
    if (!editing || savingOrder || sort !== "manual" || !event.over || event.active.id === event.over.id) return;
    const from = visibleItems.findIndex((item) => item.id === event.active.id);
    const to = visibleItems.findIndex((item) => item.id === event.over?.id);
    if (from < 0 || to < 0) return;
    controller.reorderDraft(reorderVisibleItems(orderedItems, arrayMove(visibleItems, from, to).map((item) => item.id)));
  }
  async function toggleEditing(checked: boolean) {
    if (checked) { controller.beginEdit(); return; }
    if (await controller.finishEdit(visibleItems.map((item) => item.id))) {
      showToast({ kind: "success", title: copy.companies, message: copy.orderSaved });
    }
  }
  const resetFilters = () => { setCategory("all"); setGroup("all"); setLocalQuery(""); };
  return (
    <section className="watchlist-page-shell panel motion-panel page-enter finance-flat-page flex min-h-0 min-w-0 flex-1 flex-col rounded-md lg:h-full"
      data-landscape-view={activeSymbol && !showLandscapeList && !editing ? "chart" : "list"}>
      <div className="page-toolbar watchlist-compact-toolbar flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2"><h2 className="text-sm font-semibold">{copy.companies}</h2>
          <Badge className="gap-1" variant="outline">{refreshing && <Loader2 className="size-3 animate-spin" />}{items.length}</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-h-9 items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-2.5">
            <label htmlFor={editToggleId} className="cursor-pointer text-xs font-medium">{copy.editMode}</label>
            <Switch id={editToggleId} checked={editing} disabled={isLoading || mutating || activeDragId != null} onCheckedChange={(checked) => void toggleEditing(checked)} aria-label={copy.editMode} />
          </div>
          <Button size="sm" variant="ghost" disabled={groupState.loading || savingOrder} onClick={() => setGroupsOpen(true)}><Folder className="size-4" />{copy.manageGroups}</Button>
          {canViewPriceAlerts && <Button size="sm" variant="outline" onClick={() => setAlertsOpen(true)}><Bell className="size-4" />{getMessages(language).priceAlerts.title}</Button>}
          <Button size="sm" disabled={savingOrder} onClick={() => { setQuery(""); setAddOpen(true); }}><Plus className="size-4" />{copy.addCompany}</Button>
        </div>
      </div>
      <div className="watchlist-page-grid grid min-h-0 flex-1 grid-rows-[max-content_max-content] gap-3 pb-3 pt-2 lg:grid-cols-[370px_minmax(0,1fr)] lg:grid-rows-1 lg:gap-3 lg:overflow-hidden lg:pb-4">
        <aside className="watchlist-list-shell finance-module flex min-h-0 min-w-0 flex-col rounded-md border border-border/80 bg-card/45">
          <Tabs value={String(group)} onValueChange={(value) => setGroup(value === "all" || value === "ungrouped" ? value : Number(value))} className="flex min-h-0 flex-1 flex-col">
          <div className="relative z-20 shrink-0 space-y-2.5 border-b border-border/60 px-3 pb-2.5 pt-2.5">
            <TabsList data-history-scroll="groups" ref={groupsTabListRef} aria-label={copy.groups} className="watchlist-group-tabs flex w-full justify-start gap-1 overflow-x-auto rounded-none border-x-0 border-t-0 border-b border-border/60 bg-transparent p-0 shadow-none">
              {groupTabs.map((tab) => <TabsTrigger key={tab.value} value={tab.value} disabled={savingOrder} aria-label={tab.label} title={tab.label}
                className="shrink-0 gap-1.5 rounded-none border-b-2 border-transparent px-2.5 py-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-primary data-[state=active]:shadow-none">
                <span className="max-w-32 truncate">{tab.label}</span>
                <span aria-hidden="true" className="rounded-full bg-muted/70 px-1.5 py-0.5 text-[10px] leading-none tabular-nums text-muted-foreground">{tab.count}</span>
              </TabsTrigger>)}
            </TabsList>
            <SegmentedControl
              className="w-full"
              label={copy.allMarkets}
              onValueChange={setCategory}
              options={categories}
              value={category}
            />
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/75" />
              <Input aria-label={copy.localFilter} className="h-9 rounded-lg pl-8 pr-9 text-xs" placeholder={copy.localFilterPlaceholder} value={localQuery} onChange={(event) => setLocalQuery(event.target.value)} />
              {localQuery && <button className="absolute right-0 top-0 grid size-9 place-items-center text-muted-foreground hover:text-foreground" aria-label={common.clear} onClick={() => setLocalQuery("")}><X className="size-3.5" /></button>}
            </div>
            {editing && <div className="space-y-2 rounded-xl border border-primary/20 bg-primary/[0.04] p-2.5">
            <Select aria-label={copy.sortLabel} value={sort} disabled={savingOrder || activeDragId != null} onValueChange={(value) => controller.setSort(value as WatchlistSort)} options={[
              { value: "manual", label: copy.manualOrder }, { value: "name", label: copy.nameOrder },
              { value: "gainers", label: copy.gainersOrder }, { value: "losers", label: copy.losersOrder },
            ]} />
              <p role="status" className="flex items-start gap-1 text-[11px] leading-5 text-muted-foreground">{savingOrder && <Loader2 className="mt-1 size-3 shrink-0 animate-spin" />}{savingOrder ? copy.savingOrder : sort === "manual" ? copy.editHint : copy.sortPreviewHint}</p>
              {orderError && <p role="alert" className="text-xs leading-5 text-destructive">{copy.reorderFailed}</p>}
            </div>}
            <div className="flex items-center justify-between px-1 pt-0.5 text-[11px] font-medium text-muted-foreground/80">
              <span aria-live="polite">{formatTemplate(copy.visibleCount, { visible: visibleItems.length, total: items.length })}</span>
              <span>{copy.price} / {copy.rate}</span>
            </div>
          </div>
          <TabsContent value={String(group)} data-history-scroll="watchlist" className="mt-0 min-h-0 max-h-[320px] flex-1 overflow-y-auto px-2 py-2 lg:max-h-none">
            {!isLoading && !visibleItems.length && items.length > 0 ? <SoftState icon={<Search className="size-6" />}>
              <span className="block">{copy.localNoMatch}</span><Button variant="ghost" size="sm" className="mt-2" onClick={resetFilters}>{copy.resetFilters}</Button>
            </SoftState> : <ManageList language={language} activeDragItem={activeDragItem} activeDragSize={activeDragSize} activeSymbol={activeSymbol}
              commonLoading={common.loading} copy={copy} isLoading={isLoading} items={visibleItems} editing={editing} busy={mutating} sortingEnabled={editing && !savingOrder && sort === "manual"}
              onDelete={handleDelete} onDragCancel={cancelDrag} onDragEnd={handleDragEnd} onDragStart={handleDragStart}
              onOpenFinancials={onOpenFinancials} onSelect={handleSelect} sensors={sensors} />}
          </TabsContent>
          </Tabs>
        </aside>
        <div className="watchlist-analysis-shell finance-module flex min-h-[560px] min-w-0 flex-col overflow-hidden overscroll-x-contain rounded-md border border-border/80 bg-card/45 sm:min-h-[640px] lg:min-h-0">
          {activeSymbol ? <TechnicalAnalysis embedded showSessionPicker language={language} symbol={activeSymbol}
            metricsRefreshMs={canReadMarket ? refreshSeconds * 1000 : undefined}
            onBack={() => setShowLandscapeList(true)} onSymbolChange={handleSelect} /> :
            <SoftState icon={<Star className="size-8" />}><span className="block font-medium">{copy.emptyTitle}</span><span className="mt-1 block text-xs">{copy.emptyHint}</span></SoftState>}
        </div>
      </div>
      <SideDrawer open={addOpen} onClose={() => setAddOpen(false)} title={copy.addCompany}
        subtitle={formatTemplate(copy.addSearchHint, { market: categories.find((entry) => entry.value === category)?.label ?? copy.allMarkets })} dismissDisabled={adding}>
        <div className="space-y-3 p-4">
          <Input aria-label={copy.localFilterPlaceholder} placeholder={copy.addSearchPlaceholder} value={query} onChange={(event) => setQuery(event.target.value)} />
          {isSearching && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{common.loading}</div>}
          {results?.map((result) => <div className="flex min-h-14 items-center gap-3 rounded-lg border border-border/60 p-3" key={result.symbol}>
            <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{searchResultName(result, query)}</p><p className="font-mono text-xs text-muted-foreground">{result.symbol}</p></div>
            <Button size="sm" variant={symbolSet.has(result.symbol) ? "ghost" : "outline"} disabled={adding || symbolSet.has(result.symbol)} onClick={() => void handleAdd(result)}>
              <Star className="size-4" fill={symbolSet.has(result.symbol) ? "currentColor" : "none"} />{symbolSet.has(result.symbol) ? common.added : common.add}
            </Button>
          </div>)}
          {query.trim() && results?.length === 0 && <p role="status" className="text-sm text-muted-foreground">{copy.noMatch}</p>}
        </div>
      </SideDrawer>
      {groupsOpen && <WatchlistGroupsDrawer open onClose={() => setGroupsOpen(false)} language={language} items={items}
        groups={groupState.groups} controller={groupState.controller} saving={groupState.saving} initialGroup={typeof group === "number" ? group : undefined} />}
      {alertsOpen && canViewPriceAlerts && <PriceAlertsDrawer initialSymbol={activeSymbol} items={items} editable={canEditPriceAlerts}
        language={language} onClose={() => setAlertsOpen(false)} />}
    </section>
  );
}

function ManageList({
  language,
  activeDragItem,
  activeDragSize,
  activeSymbol,
  commonLoading,
  copy,
  isLoading,
  items,
  onDelete,
  onDragCancel,
  onDragEnd,
  onDragStart,
  onOpenFinancials,
  onSelect,
  sensors,
  sortingEnabled,
  editing,
  busy,
}: {
  activeDragItem: WatchlistItem | null;
  language: AppLanguage;
  activeDragSize: DragPreviewSize | null;
  activeSymbol: string;
  commonLoading: string;
  copy: typeof i18n.zh.watchlist;
  isLoading: boolean;
  items: WatchlistItem[];
  sortingEnabled: boolean;
  editing: boolean;
  busy: boolean;
  onDelete: (item: WatchlistItem) => void;
  onDragCancel: () => void;
  onDragEnd: (event: DragEndEvent) => void;
  onDragStart: (event: DragStartEvent) => void;
  onOpenFinancials: (symbol: string) => void;
  onSelect: (item: WatchlistItem) => void;
  sensors: ReturnType<typeof useSensors>;
}) {
  if (isLoading && items.length === 0) {
    return <SoftState icon={<Loader2 className="size-5 animate-spin" />}>{commonLoading}</SoftState>;
  }
  if (items.length === 0) {
    return (
      <SoftState icon={<Star className="size-8 text-muted-foreground" />}>
        <span className="block text-sm font-medium">{copy.emptyTitle}</span>
        <span className="mt-1 block text-xs text-muted-foreground">{copy.emptyHint}</span>
      </SoftState>
    );
  }
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragCancel={onDragCancel} onDragEnd={onDragEnd} onDragStart={onDragStart}>
      <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
        <div className="flex flex-col gap-0.5">
          {items.map((item) => (
            <SortableWatchlistItem
              language={language}
              sortingEnabled={sortingEnabled}
              editing={editing}
              busy={busy}
              activeSymbol={activeSymbol}
              copy={copy}
              item={item}
              key={item.id}
              onDelete={onDelete}
              onOpenFinancials={onOpenFinancials}
              onSelect={onSelect}
            />
          ))}
        </div>
      </SortableContext>
      <DragOverlay adjustScale={false} dropAnimation={{ duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }}>
        {activeDragItem ? <WatchlistDragPreview copy={copy} item={activeDragItem} size={activeDragSize} /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function SoftState({ children, icon }: { children: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="finance-soft-state grid h-full min-h-56 place-items-center rounded-md border border-dashed border-border/80 bg-muted/20 px-4 text-center text-sm text-muted-foreground">
      <div>
        {icon ? <div className="mb-3 flex justify-center">{icon}</div> : null}
        {children}
      </div>
    </div>
  );
}

function stockName(item: NameParts) {
  return item.name || item.name_cn || item.name_hk || item.name_en || "-";
}

function searchResultName(item: NameParts & { symbol: string }, query: string) {
  const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase();
  const text = normalize(query);
  const names = [item.name, item.name_cn, item.name_hk, item.name_en];
  return names.find((name) => name && normalize(name).includes(text)) || names.find(Boolean) || item.symbol;
}

function inferCategoryFromSymbol(symbol: string): WatchlistCategory | null {
  const normalized = symbol.trim().toUpperCase();
  if (!normalized) return null;
  if (normalized.endsWith(".US")) return "US";
  if (normalized.endsWith(".HK")) return "H";
  if (normalized.endsWith(".SH") || normalized.endsWith(".SZ") || normalized.endsWith(".CN")) return "A";
  return null;
}
