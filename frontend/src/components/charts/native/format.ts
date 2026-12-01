export function formatNumber(value: number) {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
  if (abs >= 100) return value.toFixed(2);
  if (abs >= 1) return value.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  return value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

export function formatIntradayPrice(value: number, step = Math.abs(value) / 1000) {
  const decimals = step > 0 ? Math.ceil(-Math.log10(step)) : 3;
  return value.toFixed(Math.min(8, Math.max(3, decimals)));
}

export function intradayPercentLabel(value: number, previousClose: number | null) {
  if (previousClose == null) return null;
  const rate = Number((((value - previousClose) / previousClose) * 100).toFixed(2));
  return `${rate > 0 ? "+" : ""}${rate.toFixed(2)}%`;
}

export function formatUtcDateLabel(time: number) {
  const date = new Date(time * 1000);
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${month}-${day}`;
}

export function isIntradayScale(times: number[]) {
  for (let index = 1; index < times.length; index++) {
    const diff = Math.abs(times[index] - times[index - 1]);
    if (diff > 0 && diff < 12 * 60 * 60) return true;
  }
  return false;
}

const marketClocks = new Map<string, Intl.DateTimeFormat>();

export function formatTimeLabel(time: number, intraday: boolean, timeZone?: string) {
  if (!intraday) return formatUtcDateLabel(time);
  const date = new Date(time * 1000);
  if (timeZone) {
    let clock = marketClocks.get(timeZone);
    if (!clock) {
      clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
      marketClocks.set(timeZone, clock);
    }
    return clock.format(date);
  }
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
