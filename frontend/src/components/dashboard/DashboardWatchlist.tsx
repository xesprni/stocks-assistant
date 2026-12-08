import { categoryLabel, WATCHLIST_FILTERS } from "@/components/dashboard/model";
import { FinanceSection, InlineState, QuoteRow } from "@/components/dashboard/shared";
import { Button } from "@/components/ui/button";
import { formatTemplate, getMessages, i18n, type AppLanguage } from "@/i18n";
import { usePageViewState } from "@/lib/page-view";
import { cn } from "@/lib/utils";
import type { DashboardWatchlistModule, WatchlistCategory } from "@/types/app";
import { ArrowRight, Loader2, Star } from "lucide-react";

export function DashboardWatchlist({
  language,
  loading,
  module,
  onOpenChart,
  onOpenWatchlist,
  onSelectSymbol,
  selectedSymbol,
  statusLabel,
}: {
  language: AppLanguage;
  loading: boolean;
  module: DashboardWatchlistModule | null | undefined;
  onOpenChart?: (symbol: string) => void;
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
  );
}
