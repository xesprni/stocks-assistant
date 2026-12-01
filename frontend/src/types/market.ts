import type catalog from "../../../app/constants/chart_indicators.json";

export type ChartIndicatorKey = keyof typeof catalog.indicators;

export interface ChartLineStyle {
  visible?: boolean | null;
  color?: string | null;
  negative_color?: string | null;
}

export interface ChartIndicatorPreference {
  params?: Record<string, number>;
  lines?: Record<string, ChartLineStyle>;
}

export type ChartIndicatorPreferences = Partial<Record<ChartIndicatorKey, ChartIndicatorPreference>>;

// ── Market dashboard ────────────────────────────────────────────────────────

export interface IndexConfig {
  symbol: string;
  name: string;
  enabled: boolean;
}

export interface MarketDashboardConfig {
  indices: IndexConfig[];
  refresh_interval: number;
}

export type QuoteSession = "intraday" | "pre" | "post" | "overnight";
export type ChartSession = QuoteSession | "all";

export interface SessionQuote {
  timestamp?: number | null;
  last_done: string | null;
  prev_close: string | null;
  change_rate: string | null;
}

export interface ExtendedQuotes {
  pre_market_quote?: SessionQuote | null;
  post_market_quote?: SessionQuote | null;
  overnight_quote?: SessionQuote | null;
  active_session?: IntradayPeriod | null;
}

export interface QuoteItem extends ExtendedQuotes {
  timestamp?: number | null;
  symbol: string;
  name: string;
  category: string;
  last_done: string | null;
  prev_close: string | null;
  open: string | null;
  high: string | null;
  low: string | null;
  volume: string | null;
  turnover: string | null;
  change_value: string | null;
  change_rate: string | null;
}

export interface MarketQuotesResponse {
  quotes: QuoteItem[];
  total: number;
}

export type VolumeMarket = "US" | "HK" | "CN";

export interface MarketVolumePoint {
  trade_date: string;
  volume: `${number}`;
}

export interface MarketVolumeResponse {
  market: VolumeMarket;
  source: string;
  source_url: string;
  unit: "shares";
  points: MarketVolumePoint[];
  stale: boolean;
}

export type MarketCurrency = "USD" | "HKD" | "CNY";

export interface MarketTurnoverResponse {
  market: VolumeMarket;
  source: string;
  source_url: string;
  currency: MarketCurrency;
  points: { trade_date: string; turnover: `${number}` }[];
  preliminary_as_of?: string | null;
  stale: boolean;
}

// ── Technical analysis ───────────────────────────────────────────────────────

export interface CandlestickItem {
  timestamp: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  turnover: string;
}

export interface CandlesticksResponse {
  symbol: string;
  period: string;
  time_zone?: string | null;
  bars: CandlestickItem[];
}

export interface IntradayItem {
  timestamp: number;
  price: string;
  volume: string;
  turnover: string;
  avg_price: string;
  trade_session?: QuoteSession | null;
}

export interface IntradayPeriod {
  opens_at: number;
  closes_at: number;
  trade_session?: QuoteSession;
}

export interface IntradaySession {
  time_zone: string;
  periods: IntradayPeriod[];
}

export interface IntradayResponse {
  symbol: string;
  prev_close?: string | null;
  quote?: QuoteItem | null;
  trading_date?: string | null;
  session?: IntradaySession | null;
  bars: IntradayItem[];
}

export interface CapitalFlowItem {
  timestamp: number;
  inflow: string;
}

export interface CapitalFlowResponse {
  source: string;
  symbol: string;
  lines: CapitalFlowItem[];
  total: number;
}

export interface MarketTemperature {
  market: string;
  source?: "longbridge" | "index_estimate";
  temperature: number | null;
  description: string;
  valuation: number | null;
  sentiment: number | null;
  updated_at: number | null;
}
