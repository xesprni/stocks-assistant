import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";

import { useI18n } from "@/i18n/react";
import { getMarketTemperature } from "@/lib/api";
import { usePageViewState } from "@/lib/page-view";
import type { MarketTemperature } from "@/types/app";

const markets = ["US", "HK", "CN"] as const;
type Market = typeof markets[number];
const marketTimeZones: Record<Market, string> = { US: "America/New_York", HK: "Asia/Hong_Kong", CN: "Asia/Shanghai" };

interface MarketReading {
  reading?: MarketTemperature;
  status: "ok" | "empty" | "failed";
}

export function MarketPulse({ refreshMs }: { refreshMs: number }) {
  const { messages, number, date } = useI18n();
  const labels = messages.dashboard;
  const names = { US: labels.us, HK: labels.hk, CN: labels.aShare };
  const [data, setData] = useState<Partial<Record<Market, MarketReading>>>({});
  const [selected, setSelected] = usePageViewState<Market>("temperatureMarket", "US");

  useEffect(() => {
    const controller = new AbortController();
    const pending = new Set<Market>();
    async function load(market: Market) {
      if (pending.has(market)) return;
      pending.add(market);
      let reading: MarketTemperature | undefined;
      let status: MarketReading["status"] = "empty";
      try {
        const result = await getMarketTemperature(market, { signal: controller.signal, cache: "no-store" });
        // 旧服务可能返回按指数涨跌幅换算的分数，不能用它替换该市场的官方读数。
        if (result.market === market && result.source === "longbridge" && result.temperature != null) {
          reading = result;
          status = "ok";
        }
      } catch {
        status = "failed";
      }
      pending.delete(market);
      if (controller.signal.aborted) return;
      setData((previous) => ({
        ...previous, [market]: { reading: reading ?? previous[market]?.reading, status },
      }));
    }
    function refresh() {
      if (!document.hidden) markets.forEach((market) => void load(market));
    }
    refresh();
    const timer = window.setInterval(refresh, refreshMs);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refreshMs]);

  const current = data[selected];
  const reading = current?.reading;
  const temperature = reading?.temperature;
  return (
    <div className="market-pulse">
      <div aria-label={labels.pulse.temperature} className="pulse-markets" role="group">
        {markets.map((key) => {
          const item = data[key];
          return (
            <button aria-pressed={selected === key} key={key} onClick={() => setSelected(key)} type="button">
              <span>{names[key]}{item?.reading && item.status !== "ok" && ` · ${labels.pulse.lastReading}`}</span>
              <strong>{item?.reading?.temperature ?? "—"}</strong>
            </button>
          );
        })}
      </div>
      {!current && <p className="pulse-state" role="status"><Loader2 className="size-4 animate-spin" />{messages.ui.common.loading}</p>}
      {current && temperature == null && <p className="pulse-state">{current.status === "failed" ? labels.pulse.loadFailed : labels.pulse.unavailable}</p>}
      {reading && temperature != null && (
        <div className="pulse-detail">
          <div className="pulse-caption">
            <strong>{labels.pulse.temperature} {number(temperature)}</strong>
            {reading.sentiment != null && <span>{labels.pulse.sentiment} <b>{number(reading.sentiment)}</b></span>}
          </div>
          <div aria-label={`${names[selected]} · ${labels.pulse.temperature}`} aria-valuemin={0} aria-valuemax={100}
            aria-valuenow={temperature} className="pulse-ruler" role="meter">
            <i style={{ left: `${Math.min(100, Math.max(0, temperature))}%` }} />
          </div>
          <div aria-hidden="true" className="pulse-axis"><span>0</span><span>50</span><span>100</span></div>
          {reading.valuation != null && <p className="pulse-description">{labels.pulse.valuation} {number(reading.valuation)}</p>}
          {reading.description && <p className="pulse-description">{reading.description}</p>}
          <p className="pulse-description">
            Longbridge{current.status !== "ok" && ` · ${labels.pulse.lastReading}`}
            {reading.updated_at != null && <> · <time dateTime={new Date(reading.updated_at * 1000).toISOString()}>
              {date(reading.updated_at * 1000, { timeZone: marketTimeZones[selected], month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short" })}
            </time></>}
          </p>
        </div>
      )}
    </div>
  );
}
