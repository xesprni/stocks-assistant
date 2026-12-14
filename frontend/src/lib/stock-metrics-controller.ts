import { parseBars } from "@/components/charts/technical-data";
import { RequestScope } from "@/lib/request-scope";
import type { CandlesticksResponse, StockMetricsResponse } from "@/types/app";

type LoadMetrics = (symbol: string, init: RequestInit) => Promise<StockMetricsResponse>;
type LoadBars = (symbol: string, period: "1D", count: number, init: RequestInit) => Promise<CandlesticksResponse>;
type PriceRange = { high: number; low: number };
type State = { symbol: string; data?: StockMetricsResponse; failed: boolean; range?: PriceRange | null };
const RANGE_DAYS = 52 * 7;

export function quoteDay(data: StockMetricsResponse) {
  const asOf = data.quote.timestamp ? new Date(data.quote.timestamp * 1000) : new Date(data.fetched_at);
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: data.time_zone }).format(asOf);
  return Date.parse(date + "T00:00:00Z") / 1000;
}

export function yearRange(history: CandlesticksResponse, day: number, timeZone: string): PriceRange | null {
  // 与日 K 横轴使用相同的交易所日期，排除 52 周前及当前报价日之后的数据。
  const start = day - RANGE_DAYS * 86_400;
  let high = -Infinity, low = Infinity;
  for (const bar of parseBars(history.bars, timeZone)) {
    if (bar.time <= start || bar.time > day || !(bar.high >= bar.low && bar.low > 0)) continue;
    high = Math.max(high, bar.high);
    low = Math.min(low, bar.low);
  }
  return Number.isFinite(high) && Number.isFinite(low) ? { high, low } : null;
}

export class StockMetricsController {
  private scope = new RequestScope("");
  private pending = false;
  private historyDay?: number;
  private state: State = { symbol: "", failed: false };
  private listeners = new Set<() => void>();

  constructor(private load: LoadMetrics, private loadBars: LoadBars) {}
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(state: State) {
    this.state = state;
    this.listeners.forEach(listener => listener());
  }
  activate(symbol: string) {
    this.scope.reset(symbol);
    this.pending = false;
    this.historyDay = undefined;
    this.publish({ symbol, failed: false });
  }
  dispose() { this.scope.reset(""); }

  async loadRange() {
    const { data } = this.state;
    if (!data || !this.scope.key) return;
    const day = quoteDay(data);
    if (this.historyDay === day) return;
    this.historyDay = day;
    const request = this.scope.begin("history");
    this.publish({ ...this.state, range: undefined });
    try {
      const history = await this.loadBars(request.key, "1D", RANGE_DAYS, { signal: request.signal });
      if (request.isCurrent()) this.publish({ ...this.state, range: yearRange(history, day, data.time_zone) });
    } catch {
      if (!request.isCurrent()) return;
      this.historyDay = undefined;
      this.publish({ ...this.state, range: null });
    }
  }

  refresh = async () => {
    if (this.pending || !this.scope.key) return;
    const request = this.scope.begin();
    this.pending = true;
    try {
      const data = await this.load(request.key, { signal: request.signal });
      if (!request.isCurrent()) return;
      if (this.historyDay != null && this.historyDay !== quoteDay(data)) {
        this.scope.cancel("history");
        this.historyDay = undefined;
      }
      this.publish({ symbol: request.key, data, failed: false, range: this.historyDay == null ? undefined : this.state.range });
    } catch {
      // 仅保留同一标的的上次结果，已取消的请求不得覆盖下一只股票。
      if (request.isCurrent()) this.publish({ ...this.state, failed: true });
    } finally {
      if (request.isCurrent()) this.pending = false;
    }
  };
}
