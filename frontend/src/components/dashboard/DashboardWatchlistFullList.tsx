import { categoryLabel, WATCHLIST_FILTERS } from "@/components/dashboard/model";
import { FinanceSection, InlineState, QuoteRow } from "@/components/dashboard/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatTemplate, getMessages, i18n, type AppLanguage } from "@/i18n";
import { usePageViewState } from "@/lib/page-view";
import { cn } from "@/lib/utils";
import type { DashboardWatchlistModule, WatchlistCategory } from "@/types/app";
import { ArrowLeft, ArrowRight, Loader2, Search, Star, X } from "lucide-react";
import { useMemo } from "react";

/**
 * 移动端自选行情完整清单二级页面：展示全部自选行情，支持市场筛选与代码/名称搜索，
 * 点击行查看个股详情，点击图表按钮直接进入与公司页一致的技术图表页。
 */
export function DashboardWatchlistFullList({
  language,
  loading,
  module,
  onBack,
  onOpenChart,
  onOpenWatchlist,
  onSelectSymbol,
  selectedSymbol,
  statusLabel,
}: {
  language: AppLanguage;
  loading: boolean;
  module: DashboardWatchlistModule | null | undefined;
  onBack: () => void;
  onOpenChart?: (symbol: string) => void;
  onOpenWatchlist: () => void;
  onSelectSymbol: (symbol: string, trigger: HTMLButtonElement) => void;
  selectedSymbol: string;
  statusLabel: string;
}) {
  const copy = i18n[language].overview;
  const common = i18n[language].common;
  const dashboardCopy = getMessages(language).dashboard;
  const [filter, setFilter] = usePageViewState<WatchlistCategory | null>("moversMarket", null);
  const [query, setQuery] = usePageViewState<string>("moversQuery", "");
  const items = module?.items ?? [];
  const total = items.length;

  const rows = useMemo(() => {
    const marketRows = filter === null ? items : items.filter((row) => row.category === filter);
    const needle = query.trim().toLowerCase();
    if (!needle) return marketRows;
    return marketRows.filter(
      (row) => row.symbol.toLowerCase().includes(needle) || (row.name || "").toLowerCase().includes(needle),
    );
  }, [filter, items, query]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2">
        <Button onClick={onBack} size="sm" type="button" variant="ghost">
          <ArrowLeft />
          {dashboardCopy.backToToday}
        </Button>
        <Button onClick={onOpenWatchlist} size="sm" type="button" variant="ghost">
          {dashboardCopy.manageWatchlist}
          <ArrowRight />
        </Button>
      </div>

      <FinanceSection
        className="dashboard-watchlist-section"
        icon={<Star />}
        subtitle={[dashboardCopy.fullWatchlistSubtitle, statusLabel].filter(Boolean).join(" · ")}
        title={dashboardCopy.fullWatchlistTitle}
        titleMeta={total > 0 ? formatTemplate(dashboardCopy.tracked, { count: total }) : undefined}
      >
        {loading && total === 0 ? (
          <InlineState icon={<Loader2 className="size-4 animate-spin" />}>{copy.loadingMarket}</InlineState>
        ) : total === 0 ? (
          <InlineState>{copy.emptyWatchlist}</InlineState>
        ) : (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {WATCHLIST_FILTERS.map((item) => (
                <button
                  aria-pressed={filter === item}
                  className={cn(
                    "shrink-0 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors",
                    filter === item
                      ? "border-primary/40 bg-primary/10 text-primary"
                      : "border-border/70 text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                  )}
                  key={item ?? "all"}
                  onClick={() => setFilter(filter === item ? null : item)}
                  type="button"
                >
                  {item === null ? dashboardCopy.allMarketsShort : categoryLabel(item, language)}
                  <span className="ml-1 text-muted-foreground">
                    {item === null ? total : module?.counts_by_category?.[item] ?? 0}
                  </span>
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/75" />
              <Input
                aria-label={dashboardCopy.filterWatchlistPlaceholder}
                className="h-9 rounded-lg pl-8 pr-9 text-xs"
                onChange={(event) => setQuery(event.target.value)}
                placeholder={dashboardCopy.filterWatchlistPlaceholder}
                value={query}
              />
              {query ? (
                <button
                  aria-label={common.clear}
                  className="absolute right-0 top-0 grid size-9 place-items-center text-muted-foreground hover:text-foreground"
                  onClick={() => setQuery("")}
                  type="button"
                >
                  <X className="size-3.5" />
                </button>
              ) : null}
            </div>

            {rows.length === 0 ? (
              <div className="py-6 text-center text-sm text-muted-foreground">
                <p>{query.trim() || filter !== null ? dashboardCopy.noWatchlistMatch : copy.emptyWatchlist}</p>
                {(query.trim() || filter !== null) ? (
                  <Button
                    className="mt-2"
                    onClick={() => { setFilter(null); setQuery(""); }}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {dashboardCopy.resetWatchlistFilter}
                  </Button>
                ) : null}
              </div>
            ) : (
              <div className="divide-y divide-border/45">
                {rows.map((row) => (
                  <QuoteRow
                    key={`${row.category}-${row.symbol}`}
                    language={language}
                    onOpenChart={onOpenChart}
                    onSelect={onSelectSymbol}
                    row={row}
                    selected={row.symbol === selectedSymbol}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </FinanceSection>
    </div>
  );
}
