import assert from "node:assert/strict";
import test from "node:test";

import { stockMetric, stockMetricGroups } from "../src/components/dashboard/stock-metrics";
import { quoteDay, StockMetricsController, yearRange } from "../src/lib/stock-metrics-controller";
import type { CandlesticksResponse, StockMetricsResponse } from "../src/types/app";

function snapshot(symbol: string, timestamp = 1796068800): StockMetricsResponse {
  return {
    symbol, source: "longbridge", fetched_at: new Date(timestamp * 1000).toISOString(),
    time_zone: "Asia/Hong_Kong", partial: true, estimated_float_value: null,
    indicators: null, static_info: null,
    quote: {
      last_done: "100", high: "101", low: "99", open: null, prev_close: null,
      turnover: "3226000000.00", volume: "0", change_value: null, change_rate: null, timestamp,
    },
  };
}

test("formats the SDK percentage scale, large amounts, losses and missing fields", () => {
  assert.equal(stockMetric("", "0.12", "percent", "zh").value, "0.12%");
  assert.equal(stockMetric("", "0", "percent", "en").value, "0.00%");
  assert.equal(stockMetric("", "1.31%", "return", "zh").value, "+1.31%");
  assert.equal(stockMetric("", "-1.23", "return", "en").tone, "down");
  assert.equal(stockMetric("", "1851750000000.00", "compact", "zh").value, "1.85万亿");
  assert.equal(stockMetric("", "1851750000000.00", "compact", "en").value, "1.85T");
  assert.equal(stockMetric("", "-12.50", "ratio", "zh").value, "-12.50");
  for (const raw of [null, undefined, "", " ", "NaN", "N/A"]) {
    assert.equal(stockMetric("", raw, "compact", "en").value, "—");
  }
  const groups = stockMetricGroups("zh", snapshot("700.HK"), { pe_ttm_ratio: "12" });
  assert.deepEqual(groups.featured.map(m => m.value), ["12.00", "—", "—", "32.26亿"]);
  assert.equal(groups.activity.find(m => m.label === "成交量")?.value, "0");
});

test("holding privacy mode masks quote prices including their tooltips", () => {
  const masked = stockMetricGroups("en", snapshot("AAPL.US"), { pe_ttm_ratio: "31.26" }, true);
  for (const metric of [...masked.prices, ...masked.trading.slice(0, 2)]) {
    assert.equal(metric.value, "***");
    assert.equal(metric.raw, undefined);
  }
  assert.equal(masked.featured[0].value, "31.26");
});

test("the 52-week range uses local trading days and valid daily prices", () => {
  const asOf = Date.parse("2026-11-30T16:15:00Z") / 1000;
  const day = quoteDay(snapshot("700.HK", asOf));
  assert.equal(day, Date.parse("2026-12-01T00:00:00Z") / 1000);
  const history = {
    symbol: "700.HK", period: "1D",
    bars: [[-364, 1, 200], [-363, 35, 55], [-1, 0, 500], [0, 40, 100], [1, 1, 300]].map(([offset, low, high]) => ({
      timestamp: asOf + offset * 86400, open: "45", close: "50", high: String(high), low: String(low), volume: "1", turnover: "50",
    })),
  };
  assert.deepEqual(yearRange(history, day, "Asia/Hong_Kong"), { high: 100, low: 35 });
  assert.equal(yearRange({ ...history, bars: [] }, day, "Asia/Hong_Kong"), null);
});

test("changing symbol cancels reads, and a refresh failure keeps only the selected quote", async () => {
  const pending: Array<(data: StockMetricsResponse) => void> = [];
  const signals: AbortSignal[] = [];
  let failed = false;
  const controller = new StockMetricsController((_symbol, init) => {
    signals.push(init.signal!);
    if (failed) return Promise.reject(new Error("unavailable"));
    return new Promise(resolve => pending.push(resolve));
  }, async () => { throw new Error("no history"); });
  controller.activate("700.HK");
  const first = controller.refresh();
  await controller.refresh();
  assert.equal(signals.length, 1);
  controller.activate("AAPL.US");
  const second = controller.refresh();
  assert.ok(signals[0].aborted);
  pending[1](snapshot("AAPL.US"));
  await second;
  pending[0](snapshot("700.HK"));
  await first;
  failed = true;
  await controller.refresh();
  assert.equal(controller.snapshot().failed, true);
  assert.equal(controller.snapshot().data?.symbol, "AAPL.US");
  controller.activate("MSFT.US");
  assert.equal(controller.snapshot().data, undefined);
  controller.dispose();
});

test("daily bars load on expansion, survive intraday updates, and expire on the next trading day", async () => {
  let calls = 0;
  let timestamp = 1796068800;
  const controller = new StockMetricsController(async symbol => snapshot(symbol, timestamp),
    async (symbol, period, count): Promise<CandlesticksResponse> => {
      calls++;
      assert.equal(count, 364);
      return { symbol, period, bars: [{ timestamp, open: "80", close: "90", high: "91", low: "75", volume: "1", turnover: "80" }] };
    });
  controller.activate("700.HK");
  await controller.refresh();
  assert.equal(calls, 0);
  await controller.loadRange();
  timestamp += 60;
  await controller.refresh();
  await controller.loadRange();
  assert.equal(calls, 1);
  assert.deepEqual(controller.snapshot().range, { high: 91, low: 75 });
  timestamp += 86400;
  await controller.refresh();
  assert.equal(controller.snapshot().range, undefined);
  await controller.loadRange();
  assert.equal(calls, 2);
  controller.dispose();
});
