import { Activity, AlertTriangle, BarChart3, CircleCheck, History, LineChart, Loader2, RefreshCw, ShieldCheck, TrendingUp, Wifi, WifiOff } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusTile } from "@/components/common/StatusTile";
import { useErrorToast } from "@/components/common/Toast";
import type { AppLanguage } from "@/i18n";
import { catalogsFor } from "@/i18n";
import { getQuantMetrics, getQuantOverview, getQuantSignal, getQuantStatus, listQuantTrades, runQuantBacktest, type QuantBacktest, type QuantMetrics, type QuantSignal, type QuantStatus, type QuantTradeRecord } from "@/lib/api";
import { cn } from "@/lib/utils";

const quantPageCopy = catalogsFor("quant");

function formatPercent(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "-" : `${value.toFixed(2)}%`;
}

function formatNumber(value: number | string | null | undefined) {
  if (value == null || value === "") return "-";
  const numberValue = typeof value === "number" ? value : Number(value);
  return Number.isFinite(numberValue) ? numberValue.toLocaleString(undefined, { maximumFractionDigits: 2 }) : String(value);
}

function signalTone(action: QuantSignal["action"] | string | undefined) {
  if (action === "buy") return "text-[var(--color-up)]";
  if (action === "sell") return "text-[var(--color-down)]";
  return "text-muted-foreground";
}

function tradeStatusLabel(status: string, copy: typeof quantPageCopy.zh) {
  const normalized = status.trim().toLowerCase();
  if (normalized === "submitted" || normalized === "accepted") return copy.submitted;
  if (normalized === "filled" || normalized === "success") return copy.filled;
  if (normalized === "failed" || normalized === "rejected" || normalized === "cancelled") return copy.failed;
  return status;
}

function MetricTile({ label, value, icon }: { label: string; value: string; icon: ReactNode }) {
  return <StatusTile icon={icon} label={label} value={value} />;
}

function TradeTable({ trades, copy }: { trades: QuantTradeRecord[]; copy: typeof quantPageCopy.zh }) {
  if (!trades.length) {
    return <div className="grid min-h-28 place-items-center text-sm text-muted-foreground">{copy.noTrades}</div>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-left text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr className="border-b border-border/60">
            <th className="px-3 py-2 font-medium">{copy.tradeTime}</th>
            <th className="px-3 py-2 font-medium">{copy.tradeSymbol}</th>
            <th className="px-3 py-2 font-medium">{copy.tradeAction}</th>
            <th className="px-3 py-2 font-medium">{copy.tradeQuantity}</th>
            <th className="px-3 py-2 font-medium">{copy.tradePrice}</th>
            <th className="px-3 py-2 font-medium">{copy.tradeStatus}</th>
          </tr>
        </thead>
        <tbody>
          {trades.map((trade) => (
            <tr key={String(trade.id)} className="border-b border-border/40 last:border-0">
              <td className="px-3 py-2 text-xs text-muted-foreground">{trade.submitted_at || trade.created_at || "-"}</td>
              <td className="px-3 py-2 font-medium">{trade.symbol}</td>
              <td className={cn("px-3 py-2 font-semibold", signalTone(trade.action))}>{trade.action === "buy" ? copy.buy : trade.action === "sell" ? copy.sell : trade.action}</td>
              <td className="px-3 py-2">{formatNumber(trade.quantity)}</td>
              <td className="px-3 py-2">{formatNumber(trade.price ?? trade.filled_price ?? trade.requested_price)}</td>
              <td className="px-3 py-2"><Badge variant={trade.status.toLowerCase() === "filled" ? "default" : "outline"}>{tradeStatusLabel(trade.status, copy)}</Badge></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function QuantPage({ language, onOpenConfig }: { language: AppLanguage; onOpenConfig?: () => void }) {
  const copy = quantPageCopy[language];
  const [status, setStatus] = useState<QuantStatus | null>(null);
  const [metrics, setMetrics] = useState<QuantMetrics | null>(null);
  const [trades, setTrades] = useState<QuantTradeRecord[]>([]);
  const [signal, setSignal] = useState<QuantSignal | null>(null);
  const [backtest, setBacktest] = useState<QuantBacktest | null>(null);
  const [symbol, setSymbol] = useState("AAPL.US");
  const [period, setPeriod] = useState<"1D" | "1W" | "1M">("1D");
  const [bars, setBars] = useState(250);
  const [initialCapital, setInitialCapital] = useState(100000);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isRunning, setIsRunning] = useState<"signal" | "backtest" | null>(null);
  const [error, setError] = useState("");
  useErrorToast(error, copy.title);

  async function refresh() {
    setIsRefreshing(true);
    setError("");
    try {
      const overview = await getQuantOverview();
      setStatus(overview.status);
      setMetrics(overview.metrics);
      setTrades(overview.trades);
      setSignal(overview.latest_signal);
      setBacktest(overview.latest_backtest);
    } catch (caught) {
      // 兼容旧后端，详情聚合接口不可用时仍可分别读取状态、指标和交易记录。
      const [statusResult, metricsResult, tradesResult] = await Promise.allSettled([
        getQuantStatus(),
        getQuantMetrics(),
        listQuantTrades(50),
      ]);
      if (statusResult.status === "fulfilled") setStatus(statusResult.value);
      if (metricsResult.status === "fulfilled") setMetrics(metricsResult.value);
      if (tradesResult.status === "fulfilled") setTrades(tradesResult.value.trades);
      const failure = [statusResult, metricsResult, tradesResult].find((result) => result.status === "rejected");
      const reason = failure?.status === "rejected" ? failure.reason : caught;
      setError(reason instanceof Error ? reason.message : copy.loadFailed);
    } finally {
      setIsRefreshing(false);
      setIsLoading(false);
    }
  }

  useEffect(() => { void refresh(); }, []);

  async function handleSignal() {
    if (!symbol.trim() || isRunning) return;
    setIsRunning("signal");
    setError("");
    try {
      setSignal(await getQuantSignal(symbol.trim().toUpperCase(), period, bars));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.runFailed);
    } finally {
      setIsRunning(null);
    }
  }

  async function handleBacktest() {
    if (!symbol.trim() || isRunning) return;
    setIsRunning("backtest");
    setError("");
    try {
      setBacktest(await runQuantBacktest({ symbol: symbol.trim().toUpperCase(), period, count: bars, initial_capital: initialCapital }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : copy.runFailed);
    } finally {
      setIsRunning(null);
    }
  }

  const equityPoints = useMemo(() => backtest?.equity_curve.slice(-24) ?? [], [backtest]);
  const maxEquity = useMemo(
    () => equityPoints.reduce((acc, item) => Math.max(acc, item.equity), 0) || 1,
    [equityPoints],
  );
  // API 状态未确认时保持研究操作禁用，避免在设置开关状态未知时发起计算。
  const isDisabled = !status || !status.enabled;

  return (
    <section className="panel motion-panel page-enter flex min-h-0 min-w-0 flex-1 flex-col rounded-md lg:h-full">
      <div className="page-toolbar flex flex-wrap items-center justify-between gap-2.5">
        <div className="min-w-0">
          <h1 className="text-base font-semibold sm:text-lg">{copy.title}</h1>
          <p className="text-xs text-muted-foreground">{copy.subtitle}</p>
        </div>
        <div className="flex items-center gap-1.5">
          {onOpenConfig ? <Button variant="outline" size="sm" onClick={onOpenConfig}><ShieldCheck />{copy.viewConfig}</Button> : null}
          <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={isRefreshing}><RefreshCw className={cn(isRefreshing && "animate-spin")} />{copy.refresh}</Button>
        </div>
      </div>
      <div className="panel-body min-h-0 flex-1 space-y-4 overflow-y-auto">
        {status && !status.enabled ? <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm text-muted-foreground"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" />{copy.disabledHint}</div> : null}
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <MetricTile label={copy.enabled} value={status?.enabled ? "ON" : "OFF"} icon={status?.enabled ? <CircleCheck className="size-4 text-emerald-500" /> : <AlertTriangle className="size-4 text-amber-500" />} />
          <MetricTile label={copy.autoTrading} value={status?.auto_trading_enabled ? "ON" : "OFF"} icon={<Activity className="size-4 text-primary" />} />
          <MetricTile label={copy.ibkr} value={status?.ibkr_connected ? copy.connected : copy.disconnected} icon={status?.ibkr_connected ? <Wifi className="size-4 text-emerald-500" /> : <WifiOff className="size-4 text-muted-foreground" />} />
          <MetricTile label={copy.model} value={status?.model_version || metrics?.model_version || "-"} icon={<LineChart className="size-4 text-primary" />} />
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <section className="rounded-xl border border-border/70 bg-card/70 p-4">
            <div className="mb-3 flex items-center gap-2"><LineChart className="size-4 text-primary" /><h2 className="font-semibold">{copy.signalTitle}</h2></div>
            <div className="grid gap-3 sm:grid-cols-[1.4fr_0.8fr_0.8fr_auto] sm:items-end">
              <label className="grid gap-1 text-xs text-muted-foreground">{copy.symbol}<Input value={symbol} placeholder={copy.symbolPlaceholder} onChange={(event) => setSymbol(event.target.value)} /></label>
              <label className="grid gap-1 text-xs text-muted-foreground">{copy.period}<select className="h-9 rounded-lg border border-border/90 bg-[var(--control-bg)] px-2.5 text-sm focus-visible:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/18" value={period} onChange={(event) => setPeriod(event.target.value as "1D" | "1W" | "1M")}><option value="1D">1D</option><option value="1W">1W</option><option value="1M">1M</option></select></label>
              <label className="grid gap-1 text-xs text-muted-foreground">{copy.bars}<Input min={30} max={2000} type="number" value={bars} onChange={(event) => setBars(Number(event.target.value))} /></label>
              <Button disabled={isDisabled || isRunning !== null || !symbol.trim()} onClick={() => void handleSignal()}>{isRunning === "signal" ? <Loader2 className="animate-spin" /> : <Activity />}{copy.runSignal}</Button>
            </div>
            {signal ? <div className="mt-4 space-y-3 rounded-lg bg-muted/30 p-3"><div className="flex flex-wrap items-center gap-3"><span className={cn("text-2xl font-bold uppercase", signalTone(signal.action))}>{signal.action === "buy" ? copy.buy : signal.action === "sell" ? copy.sell : copy.hold}</span><Badge variant="outline">{copy.score} {signal.score.toFixed(3)}</Badge><Badge variant="outline">{copy.confidence} {formatPercent(signal.confidence * 100)}</Badge></div><ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">{signal.rationale.map((item) => <li key={item}>{item}</li>)}</ul></div> : null}
          </section>
          <section className="rounded-xl border border-border/70 bg-card/70 p-4">
            <div className="mb-3 flex items-center gap-2"><BarChart3 className="size-4 text-primary" /><h2 className="font-semibold">{copy.backtestTitle}</h2></div>
            <div className="grid gap-3 sm:grid-cols-2"><label className="grid gap-1 text-xs text-muted-foreground">{copy.initialCapital}<Input min={0} step={1000} type="number" value={initialCapital} onChange={(event) => setInitialCapital(Number(event.target.value))} /></label><div className="flex items-end"><Button className="w-full" variant="outline" disabled={isDisabled || isRunning !== null || !symbol.trim()} onClick={() => void handleBacktest()}>{isRunning === "backtest" ? <Loader2 className="animate-spin" /> : <BarChart3 />}{copy.runBacktest}</Button></div></div>
            {backtest ? <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4"><MetricTile label={copy.return} value={formatPercent(backtest.total_return_pct)} icon={<Activity className="size-4 text-primary" />} /><MetricTile label={copy.annualizedReturn} value={formatPercent(backtest.annualized_return_pct)} icon={<TrendingUp className="size-4 text-primary" />} /><MetricTile label={copy.drawdown} value={formatPercent(backtest.max_drawdown_pct)} icon={<AlertTriangle className="size-4 text-amber-500" />} /><MetricTile label={copy.finalEquity} value={formatNumber(backtest.final_equity)} icon={<GaugeIcon />} /></div> : null}
          </section>
        </div>
        <section className="rounded-xl border border-border/70 bg-card/70 p-4"><div className="mb-3 flex items-center gap-2"><Activity className="size-4 text-primary" /><h2 className="font-semibold">{copy.metricsTitle}</h2></div><div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6"><MetricTile label={copy.return} value={formatPercent(metrics?.total_return_pct)} icon={<Activity className="size-4 text-primary" />} /><MetricTile label={copy.drawdown} value={formatPercent(metrics?.max_drawdown_pct)} icon={<AlertTriangle className="size-4 text-amber-500" />} /><MetricTile label={copy.winRate} value={formatPercent(metrics?.win_rate_pct)} icon={<CircleCheck className="size-4 text-emerald-500" />} /><MetricTile label={copy.sharpe} value={formatNumber(metrics?.sharpe_ratio)} icon={<TrendingUp className="size-4 text-primary" />} /><MetricTile label={copy.signalCount} value={formatNumber(metrics?.signal_count)} icon={<LineChart className="size-4 text-primary" />} /><MetricTile label={copy.tradesCount} value={formatNumber(metrics?.trade_count)} icon={<History className="size-4 text-primary" />} /></div>{equityPoints.length ? <div className="mt-4"><p className="mb-2 text-xs text-muted-foreground">{copy.equityCurve}</p><div className="flex h-20 items-end gap-1 rounded-md bg-muted/20 p-2">{equityPoints.map((point) => <div key={point.timestamp} className="min-w-1 flex-1 rounded-t bg-primary/70" style={{ height: `${Math.max(8, (point.equity / maxEquity) * 100)}%` }} />)}</div></div> : null}<p className="mt-3 text-xs text-muted-foreground">{copy.modelBaselineHint}</p></section>
        <section className="rounded-xl border border-border/70 bg-card/70 p-4"><div className="mb-3 flex items-center gap-2"><History className="size-4 text-primary" /><h2 className="font-semibold">{copy.tradesTitle}</h2></div><TradeTable trades={trades} copy={copy} /></section>
        {status ? <div className="rounded-lg border border-border/60 bg-muted/20 p-3 text-xs text-muted-foreground"><div className="flex items-center gap-2 font-medium text-foreground"><ShieldCheck className="size-4 text-primary" />{copy.risk}</div><div className="mt-2 flex flex-wrap gap-x-5 gap-y-1"><span>{copy.maxPosition} {formatPercent(status.max_position_pct * 100)}</span><span>{copy.maxDailyLoss} {formatPercent(status.max_daily_loss_pct * 100)}</span><span>{copy.paperTrading} {status.ibkr_paper_trading ? "ON" : "OFF"}</span></div><p className="mt-2">{copy.autoHint}</p></div> : null}
        {isLoading ? <div className="flex items-center justify-center py-10 text-sm text-muted-foreground"><Loader2 className="mr-2 animate-spin" />{copy.loadFailed}</div> : null}
      </div>
    </section>
  );
}

function GaugeIcon() {
  return <BarChart3 className="size-4 text-primary" />;
}
