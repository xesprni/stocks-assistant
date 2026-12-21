import { request } from "@/lib/api/transport";

export type QuantSignal = {
  symbol: string;
  action: "buy" | "hold" | "sell";
  score: number;
  confidence: number;
  rationale: string[];
  as_of: number | null;
  model_version: string;
};

export type QuantStatus = {
  enabled: boolean;
  auto_trading_enabled: boolean;
  ibkr_enabled: boolean;
  ibkr_paper_trading: boolean;
  ibkr_connected: boolean;
  ibkr_host: string;
  ibkr_port: number;
  model_version: string;
  max_position_pct: number;
  max_daily_loss_pct: number;
  risk_checks: string[];
};

export type QuantBacktest = {
  symbol: string;
  period: string;
  bars: number;
  initial_capital: number;
  final_equity: number;
  total_return_pct: number;
  annualized_return_pct: number;
  max_drawdown_pct: number;
  win_rate_pct: number;
  trades: number;
  model_version: string;
  equity_curve: Array<{ timestamp: number; equity: number }>;
};

export type QuantOrder = {
  symbol: string;
  action: "buy" | "sell";
  quantity: number;
  limit_price?: number;
  confirm?: boolean;
};

export type QuantOrderResult = QuantOrder & {
  accepted: boolean;
  dry_run: boolean;
  paper_trading: boolean;
  order_id: string;
  status: string;
  detail: string;
};

export type QuantTradeRecord = {
  id: string | number;
  symbol: string;
  action: "buy" | "sell" | string;
  quantity: number;
  price: number | null;
  amount: number | null;
  requested_price?: string | null;
  filled_price?: string | null;
  filled_quantity?: number | null;
  status: string;
  order_id: string;
  broker: string;
  paper_trading: boolean;
  model_version?: string;
  signal_action?: "buy" | "hold" | "sell" | "" | null;
  signal_score?: number | null;
  signal_confidence?: number | null;
  auto_triggered?: boolean;
  created_at?: string;
  submitted_at?: string | null;
  realized_pnl?: number | null;
};

export type QuantMetrics = {
  model_version: string;
  signal_count: number;
  trade_count: number;
  win_rate_pct: number;
  total_return_pct: number;
  max_drawdown_pct: number;
  sharpe_ratio: number | null;
  last_signal_at: string | null;
  updated_at: string;
};

export type QuantOverview = {
  status: QuantStatus;
  metrics: QuantMetrics;
  latest_signal: QuantSignal | null;
  latest_backtest: QuantBacktest | null;
  trades: QuantTradeRecord[];
};

export type QuantAutoRunnerStatus = {
  user_id: string;
  running: boolean;
  interval_seconds: number;
  symbols: string[];
  last_run_at: string | null;
  last_error: string | null;
};

export type QuantAutoRunResult = {
  scanned: number;
  submitted: number;
  skipped: number;
  signals: QuantSignal[];
  trades: QuantTradeRecord[];
  errors: string[];
  ran_at: string;
};

export function getQuantStatus(init?: RequestInit) {
  return request<QuantStatus>("/api/v1/quant/status", init);
}

export function getQuantSignal(symbol: string, period: "1D" | "1W" | "1M" = "1D", count = 250, init?: RequestInit) {
  const params = new URLSearchParams({ symbol, period, count: String(count) });
  return request<QuantSignal>(`/api/v1/quant/signal?${params}`, init);
}

export function runQuantBacktest(payload: { symbol: string; period?: "1D" | "1W" | "1M"; count?: number; initial_capital?: number }, init?: RequestInit) {
  return request<QuantBacktest>("/api/v1/quant/backtest", {
    ...init,
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function submitQuantOrder(payload: QuantOrder, init?: RequestInit) {
  return request<QuantOrderResult>("/api/v1/quant/orders", {
    ...init,
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function getQuantOverview(init?: RequestInit) {
  return request<QuantOverview>("/api/v1/quant/overview", init);
}

export function getQuantMetrics(init?: RequestInit) {
  return request<QuantMetrics>("/api/v1/quant/metrics", init);
}

export function listQuantTrades(limit = 50, init?: RequestInit) {
  const params = new URLSearchParams({ limit: String(limit) });
  return request<{ trades: QuantTradeRecord[]; total: number }>(`/api/v1/quant/trades?${params}`, init);
}

export function getQuantAutoRunnerStatus(init?: RequestInit) {
  return request<QuantAutoRunnerStatus>("/api/v1/quant/auto/status", init);
}

export function startQuantAutoRunner(init?: RequestInit) {
  return request<QuantAutoRunnerStatus>("/api/v1/quant/auto/start", {
    ...init,
    method: "POST",
  });
}

export function stopQuantAutoRunner(init?: RequestInit) {
  return request<QuantAutoRunnerStatus>("/api/v1/quant/auto/stop", {
    ...init,
    method: "POST",
  });
}

export function runQuantAutoOnce(
  payload: { symbols?: string[]; period?: "1D" | "1W" | "1M"; count?: number } = {},
  init?: RequestInit,
) {
  return request<QuantAutoRunResult>("/api/v1/quant/auto-run", {
    ...init,
    method: "POST",
    body: JSON.stringify(payload),
  });
}
