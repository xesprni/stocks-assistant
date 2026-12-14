export function stockMetricsFixture(symbol) {
  const hk = symbol.endsWith(".HK"), us = symbol.endsWith(".US");
  return {
    symbol, source: "longbridge", fetched_at: "2026-11-30T20:59:59Z", partial: false,
    time_zone: hk ? "Asia/Hong_Kong" : us ? "America/New_York" : "Asia/Shanghai",
    quote: hk ? {
      last_done: "600", prev_close: "591.13", open: "593.50", high: "606.00", low: "591.00",
      volume: "26314000", turnover: "15788400000.00", timestamp: Date.parse("2026-11-30T16:00:00+08:00") / 1000,
      change_rate: "1.50%", change_value: "8.87",
    } : {
      last_done: "123.45", prev_close: "120.00", open: "121.15", high: "125.70", low: "119.80",
      volume: "26314000", turnover: "3226000000.00", timestamp: 1796068800,
      change_rate: "2.88%", change_value: "3.45",
    },
    indicators: {
      pe_ttm_ratio: hk ? "17.80" : "31.26", pb_ratio: "4.73", dividend_ratio_ttm: "1.23",
      turnover_rate: "0.42", total_market_value: hk ? "9000000000000.00" : "1851750000000.00", capital_flow: "-133000000",
      volume_ratio: "1.15", amplitude: hk ? "2.54" : "4.92", five_minutes_change_rate: "0", five_day_change_rate: "2.34",
      ten_day_change_rate: "-2.40", half_year_change_rate: "12.35", ytd_change_rate: "-6.78",
    },
    estimated_float_value: hk ? "7200000000000.00" : "1481400000000.00",
    static_info: {
      symbol, name: hk ? "腾讯控股" : us ? "苹果" : "浦发银行", currency: hk ? "HKD" : us ? "USD" : "CNY",
      lot_size: us ? "1" : "100", total_shares: "15000000000", circulating_shares: "12000000000",
      eps: "3.87", eps_ttm: "3.949", bps: "26.10", dividend_per_share: "1.52",
    },
  };
}
