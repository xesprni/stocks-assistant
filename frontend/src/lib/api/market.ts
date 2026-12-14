import { request } from "@/lib/api/transport";
import type {
  CandlesticksResponse,
  CapitalFlowResponse,
  DashboardMarketModule,
  DashboardPortfolioModule,
  DashboardResponse,
  DashboardSymbolInsightsResponse,
  DashboardWatchlistModule,
  IntradayResponse,
  MarketDashboardConfig,
  MarketQuotesResponse,
  MarketTemperature,
  MarketTurnoverResponse,
  MarketVolumeResponse,
  StockMetricsResponse,
  VolumeMarket,
} from "@/types/app";

// ── Market dashboard ────────────────────────────────────────────────────────

export function getMarketConfig() {
  return request<MarketDashboardConfig>("/api/v1/market/config");
}

export function saveMarketConfig(config: MarketDashboardConfig) {
  return request<MarketDashboardConfig>("/api/v1/market/config", {
    method: "PUT",
    body: JSON.stringify(config),
  });
}

export function getIndexQuotes() {
  return request<MarketQuotesResponse>("/api/v1/market/index-quotes");
}

export function getStockQuotes(category?: string) {
  const params = category ? `?category=${category}` : "";
  return request<MarketQuotesResponse>(`/api/v1/market/stock-quotes${params}`);
}

export function getDashboard(mode: "bootstrap" | "full" = "full", init?: RequestInit) {
  const params = mode === "full" ? "" : "?mode=bootstrap";
  return request<DashboardResponse>(`/api/v1/dashboard${params}`, init);
}

export function getDashboardMarket(init?: RequestInit) {
  return request<DashboardMarketModule>("/api/v1/dashboard/market", init);
}

export function getDashboardWatchlist(init?: RequestInit) {
  return request<DashboardWatchlistModule>("/api/v1/dashboard/watchlist", init);
}

export function getDashboardPortfolio(init?: RequestInit) {
  return request<DashboardPortfolioModule>("/api/v1/dashboard/portfolio", init);
}

export function getDashboardSymbolInsights(symbol: string, init?: RequestInit) {
  const params = new URLSearchParams({ symbol });
  return request<DashboardSymbolInsightsResponse>(`/api/v1/dashboard/symbol-insights?${params.toString()}`, init);
}

export function getStockMetrics(symbol: string, init?: RequestInit) {
  const params = new URLSearchParams({ symbol });
  return request<StockMetricsResponse>(`/api/v1/dashboard/symbol-metrics?${params}`, init);
}

export function getCandlesticks(symbol: string, period: "1D" | "1W" | "1M", count = 200, init?: RequestInit) {
  const params = new URLSearchParams({ symbol, period, count: String(count) });
  return request<CandlesticksResponse>(`/api/v1/market/candlesticks?${params.toString()}`, init);
}

export function getHistoricalIntraday(symbol: string, tradingDate: string, init?: RequestInit) {
  const params = new URLSearchParams({ symbol, trading_date: tradingDate });
  return request<IntradayResponse>(`/api/v1/market/intraday/history?${params.toString()}`, init);
}

export function getIntraday(symbol: string, since?: number | null, sessions: "intraday" | "all" = "intraday", window: "trading_day" | "regular_open" = "trading_day") {
  const params = new URLSearchParams({ symbol });
  if (sessions === "all") params.set("trade_sessions", sessions);
  if (window === "regular_open") params.set("window", window);
  if (since != null) params.set("since", String(since));
  return request<IntradayResponse>(`/api/v1/market/intraday?${params.toString()}`);
}

export function getCapitalFlow(symbol: string, init?: RequestInit) {
  const params = new URLSearchParams({ symbol });
  return request<CapitalFlowResponse>(`/api/v1/market/capital-flow?${params.toString()}`, init);
}

export function getMarketTemperature(market = "US", init?: RequestInit) {
  return request<MarketTemperature>(`/api/v1/market/temperature?${new URLSearchParams({ market })}`, init);
}

type MarketHistoryOptions = RequestInit & { limit?: number };

function getMarketHistory<T>(metric: "volume" | "turnover", market: VolumeMarket, { limit, ...init }: MarketHistoryOptions = {}) {
  const params = new URLSearchParams({ market });
  if (limit !== undefined) params.set("limit", String(limit));
  return request<T>(`/api/v1/market/${metric}?${params}`, init);
}

export function getMarketVolume(market: VolumeMarket, options?: MarketHistoryOptions) {
  return getMarketHistory<MarketVolumeResponse>("volume", market, options);
}

export function getMarketTurnover(market: VolumeMarket, options?: MarketHistoryOptions) {
  return getMarketHistory<MarketTurnoverResponse>("turnover", market, options);
}
