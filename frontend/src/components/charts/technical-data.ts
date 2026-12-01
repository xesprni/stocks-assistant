import type { CandlestickItem, IntradayItem } from "@/types/app";
import type { QuoteSession } from "@/types/market";

// ── Data helpers ───────────────────────────────────────────────────────────────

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

export const DEFAULT_INTRADAY_REFRESH_SECONDS = 5;

export const INTRADAY_REFRESH_STORAGE_KEY = "stocks-assistant.intraday-refresh-seconds";

export const TECHNICAL_WATCHLIST_TAB_STORAGE_KEY = "stocks-assistant.technical.watchlist-tab";

export const TECHNICAL_ACTIVE_TAB_STORAGE_KEY = "stocks-assistant.technical.active-tab";

export const TECHNICAL_KLINE_PERIOD_STORAGE_KEY = "stocks-assistant.technical.kline-period";

export function clampIntradayRefreshSeconds(value: number) {
  if (!Number.isFinite(value)) return DEFAULT_INTRADAY_REFRESH_SECONDS;
  return Math.min(10, Math.max(1, Math.round(value)));
}

export function loadStoredIntradayRefreshSeconds() {
  try {
    const stored = localStorage.getItem(INTRADAY_REFRESH_STORAGE_KEY);
    return stored == null ? DEFAULT_INTRADAY_REFRESH_SECONDS : clampIntradayRefreshSeconds(Number(stored));
  } catch {
    return DEFAULT_INTRADAY_REFRESH_SECONDS;
  }
}

export function sameLocalDate(a: number, b: number, timeZone?: string) {
  if (timeZone) {
    const calendar = new Intl.DateTimeFormat("en-CA", { timeZone });
    return calendar.format(a * 1000) === calendar.format(b * 1000);
  }
  return new Date(a * 1000).toDateString() === new Date(b * 1000).toDateString();
}

export function sameIntradayBar(a: ParsedIntradayBar, b: ParsedIntradayBar) {
  return (
    Number(a.time) === Number(b.time) &&
    a.price === b.price &&
    a.volume === b.volume &&
    a.avg_price === b.avg_price && a.session === b.session
  );
}

export function mergeIntradayBars(current: ParsedIntradayBar[], incoming: ParsedIntradayBar[], timeZone?: string, sameTradingDate = false) {
  if (current.length === 0) {
    return { bars: incoming, changedStart: 0, replace: true };
  }
  if (incoming.length === 0) {
    return { bars: current, changedStart: current.length, replace: false };
  }

  const firstIncomingTime = Number(incoming[0].time);
  const currentFirstTime = Number(current[0].time);
  const currentLastTime = Number(current[current.length - 1].time);

  if (firstIncomingTime < currentFirstTime || (!sameTradingDate && !sameLocalDate(firstIncomingTime, currentLastTime, timeZone))) {
    return { bars: incoming, changedStart: 0, replace: true };
  }

  let start = current.findIndex((bar) => Number(bar.time) >= firstIncomingTime);
  if (start === -1) start = current.length;

  const next = [...current];
  let changedStart = current.length;
  let cursor = start;

  for (const bar of incoming) {
    const barTime = Number(bar.time);
    while (cursor < next.length && Number(next[cursor].time) < barTime) {
      cursor++;
    }

    if (cursor < next.length && Number(next[cursor].time) === barTime) {
      if (!sameIntradayBar(next[cursor], bar)) {
        next[cursor] = bar;
        changedStart = Math.min(changedStart, cursor);
      }
      cursor++;
      continue;
    }

    next.splice(cursor, 0, bar);
    changedStart = Math.min(changedStart, cursor);
    cursor++;
  }

  const canTailUpdate = changedStart >= current.length - 1;
  return {
    bars: next,
    changedStart,
    replace: !canTailUpdate,
  };
}
