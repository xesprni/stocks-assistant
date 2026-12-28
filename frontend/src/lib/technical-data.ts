import type { CandlestickItem, IntradayItem } from "@/types/app";
import type { QuoteSession } from "@/types/market";

export function parseBars(bars: CandlestickItem[], timeZone = "UTC") {
  // 日、周、月 K 以市场交易日作横轴。统一编码为 UTC 零点，保证刻度、浮层与分时请求指向同一天。
  const calendar = new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  });
  return bars.map((b) => ({
    time: Date.parse(calendar.format(b.timestamp * 1000) + "T00:00:00Z") / 1000,
    open: parseFloat(b.open),
    high: parseFloat(b.high),
    low: parseFloat(b.low),
    close: parseFloat(b.close),
    volume: parseFloat(b.volume),
  }));
}

export interface ParsedIntradayBar {
  time: number;
  price: number;
  volume: number;
  avg_price?: number | null;
  session?: QuoteSession | "unknown";
}

export function positivePrice(value: string | number | null | undefined): number | null {
  const price = Number(value);
  return Number.isFinite(price) && price > 0 ? price : null;
}

export function parseIntraday(bars: IntradayItem[]): ParsedIntradayBar[] {
  const parsed = new Map<number, ParsedIntradayBar>();
  for (const bar of bars) {
    const price = positivePrice(bar.price);
    if (price == null || !Number.isFinite(bar.timestamp) || bar.timestamp <= 0) continue;
    const volume = Number(bar.volume);
    parsed.set(bar.timestamp, {
      time: bar.timestamp, price, avg_price: positivePrice(bar.avg_price),
      volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
      session: bar.trade_session === null ? "unknown" : bar.trade_session ?? "intraday",
    });
  }
  return [...parsed.values()].sort((a, b) => a.time - b.time);
}
