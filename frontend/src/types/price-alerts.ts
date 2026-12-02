export type PriceAlert = {
  id: number;
  symbol: string;
  kind: "target" | "stop_loss";
  price: string;
  armed_at: number;
  quote_at: number | null;
  triggered_price: string | null;
  quote_error: boolean;
  push_state: "pending" | "sent" | "failed" | null;
};

export type PriceAlerts = {
  rules: PriceAlert[];
  device_count: number;
  device_fingerprint: string | null;
  public_key: string;
  poll_seconds: number;
};

export type PriceAlertWrite = {
  symbol: string;
  target_price: string | null;
  stop_loss_price: string | null;
};
