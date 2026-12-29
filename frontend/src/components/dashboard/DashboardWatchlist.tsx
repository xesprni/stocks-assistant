import { categoryLabel, WATCHLIST_FILTERS } from "@/components/dashboard/model";
import { FinanceSection, InlineState, QuoteRow } from "@/components/dashboard/shared";
import { Button } from "@/components/ui/button";
import { formatTemplate, getMessages, i18n, type AppLanguage } from "@/i18n";
import { usePageViewState } from "@/lib/page-view";
import { cn } from "@/lib/utils";
import type { DashboardWatchlistModule, WatchlistCategory } from "@/types/app";
import { ArrowRight, ChevronRight, Loader2, Star } from "lucide-react";

export const MOBILE_DASHBOARD_WATCHLIST_LIMIT = 5;

export function DashboardWatchlist({
  language,
  loading,
  maxItems,
  module,
  onOpenChart,
  onOpenFullList,
  onOpenWatchlist,
  onSelectSymbol,
  selectedSymbol,
  statusLabel,
}: {
  language: AppLanguage;
  loading: boolean;
  maxItems?: number;
  module: DashboardWatchlistModule | null | undefined;
  onOpenChart?: (symbol: string) => void;
  onOpenFullList?: (filter: WatchlistCategory | null) => void;
  onOpenWatchlist: () => void;
  onSelectSymbol: (symbol: string, trigger: HTMLButtonElement) => void;
  selectedSymbol: string;
  statusLabel: string;
}) {
  const copy = i18n[language].overview;
  const dashboardCopy = getMessages(language).dashboard;
  const [filter, setFilter] = usePageViewState<WatchlistCategory | null>("moversMarket", null);
  const items = module?.items ?? [];
  const rows = filter === null ? items : items.filter((row) => row.category === filter);
  const total = items.length;
  const isTruncated = maxItems != null && rows.length > maxItems;
  const visibleRows = isTruncated ? rows.slice(0, maxItems) : rows;
  // 移动端竖向首页在自选总数超过上限时始终保留完整清单入口，便于随时切换完整列表。
  const showFullListButton = Boolean(onOpenFullList && maxItems != null && total > maxItems);

  return (
    <FinanceSection
      action={<Button size="sm" variant="ghost" onClick={onOpenWatchlist}>{copy.viewWatchlist}<ArrowRight /></Button>}
      className="dashboard-watchlist-section"
      icon={<Star />}
      subtitle={[copy.watchlistOrder, statusLabel].filter(Boolean).join(" · ")}
      title={copy.watchlistQuotes}
      titleMeta={total > 0 ? formatTemplate(dashboardCopy.tracked, { count: total }) : undefined}
    >
      {loading && total === 0 ? (
        <InlineState icon={<Loader2 className="size-4 animate-spin" />}>{copy.loadingMarket}</InlineState>
      ) : total === 0 ? (
        <InlineState>{copy.emptyWatchlist}</InlineState>
      ) : (
        <div className="space-y-2.5">
          <div className="flex flex-wrap gap-1">
            {WATCHLIST_FILTERS.map((item) => (
              <button
                aria-pressed={filter === item}
                className={cn(
                  "shrink-0 rounded-full border px-2 py-1 text-xs font-semibold transition-colors",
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
          {rows.length === 0 ? (
            <InlineState>{copy.emptyWatchlist}</InlineState>
          ) : (
            <div className="divide-y divide-border/45">
              {visibleRows.map((row) => (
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
          {showFullListButton && onOpenFullList ? (
            <div className="pt-1">
              <Button
                className="dashboard-full-watchlist-trigger w-full justify-between rounded-lg border-border/80 bg-muted/25 px-3 font-medium text-foreground hover:bg-muted/50"
                onClick={() => onOpenFullList(isTruncated ? filter : null)}
                size="default"
                type="button"
                variant="outline"
              >
                <span>{dashboardCopy.viewFullWatchlist}</span>
                <span className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                  {isTruncated
                    ? formatTemplate(dashboardCopy.showingTopWatchlist, { shown: visibleRows.length, total: rows.length })
                    : formatTemplate(dashboardCopy.fullWatchlistCount, { count: total })}
                  <ChevronRight className="size-3.5" />
                </span>
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </FinanceSection>
  );
}
