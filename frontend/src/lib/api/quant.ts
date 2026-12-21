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
