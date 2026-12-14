import { formatChartNumber, formatCompactVolume, formatSignedPercent } from "@/components/charts/technical-format";
import { rateTone, type Tone } from "@/components/dashboard/model";
import { getMessages, localeFor, type AppLanguage } from "@/i18n";
import { quoteNumber } from "@/lib/watchlist-view";
import type { StockMetricsQuote, StockMetricsResponse } from "@/types/app";

type Value = string | null | undefined;
type Format = "ratio" | "price" | "compact" | "percent" | "return" | "flow" | "shares" | "change";
export type StockMetric = { label: string; value: string; raw?: string; tone?: Tone };

export function stockMetric(label: string, raw: Value, format: Format, language: AppLanguage): StockMetric {
  const n = quoteNumber(raw);
  if (n === null) return { label, value: "—" };
  const metric: StockMetric = { label, raw: raw ?? undefined, value: "" };
  switch (format) {
    case "return":
      metric.value = formatSignedPercent(n, language);
      metric.tone = rateTone(raw);
      break;
    case "percent":
      // 长桥的换手率、振幅、股息率等已按百分数返回。
      metric.value = `${formatChartNumber(n, language)}%`;
      break;
    case "compact":
    case "flow":
      metric.value = formatCompactVolume(n, language);
      if (format === "flow") metric.tone = rateTone(raw);
      break;
    case "shares":
      metric.value = n.toLocaleString(localeFor(language));
      break;
    case "change":
    case "price":
      metric.value = formatChartNumber(n, language, {
        signDisplay: format === "change" ? "exceptZero" : "auto",
        maximumFractionDigits: Math.abs(n) < 1 ? 5 : 3,
      });
      if (format === "change") metric.tone = rateTone(raw);
      break;
    case "ratio":
      metric.value = formatChartNumber(n, language);
  }
  return metric;
}

export function stockMetricGroups(
  language: AppLanguage, data?: StockMetricsResponse, fallback?: Partial<StockMetricsQuote> & { pe_ttm_ratio?: Value },
  hidePrices = false,
) {
  const { quote: labels, metrics: m } = getMessages(language).dashboard;
  const indicators = data?.indicators;
  const info = data?.static_info;
  const quote = data?.quote ?? fallback;
  const field = (label: string, raw: Value, format: Format) => stockMetric(label, raw, format, language);
  // 持仓页隐藏敏感数据时，价格和涨跌额的悬浮提示也不能留下原值。
  const price = (label: string, raw: Value, format: "price" | "change" = "price"): StockMetric =>
    hidePrices ? { label, value: "***" } : field(label, raw, format);
  const pe = field(m.pe, indicators?.pe_ttm_ratio ?? fallback?.pe_ttm_ratio, "ratio");
  const rate = field(m.turnoverRate, indicators?.turnover_rate, "percent");
  const marketCap = field(m.marketCap, indicators?.total_market_value, "compact");
  const turnover = field(labels.turnover, quote?.turnover, "compact");
  const volume = field(labels.volume, quote?.volume, "compact");
  const volumeRatio = field(m.volumeRatio, indicators?.volume_ratio, "ratio");
  const amplitude = field(m.amplitude, indicators?.amplitude, "percent");
  const pb = field(m.pb, indicators?.pb_ratio, "ratio");
  const high = price(labels.high, quote?.high);
  const low = price(labels.low, quote?.low);
  const open = price(labels.open, quote?.open);
  const previousClose = price(labels.previousClose, quote?.prev_close);
  return {
    featured: [{ ...pe, label: m.peShort }, rate, marketCap, turnover],
    activity: [pb, volumeRatio, amplitude, volume],
    prices: [open, previousClose, high, low],
    trading: [
      price(labels.price, quote?.last_done), price(labels.change, quote?.change_value, "change"),
      field(labels.rate, quote?.change_rate, "return"), open, previousClose, amplitude,
      volume, turnover, rate, volumeRatio, field(m.capitalFlow, indicators?.capital_flow, "flow"),
      field(m.lotSize, info?.lot_size, "shares"),
    ],
    valuation: [
      pe, pb, marketCap, field(m.floatValue, data?.estimated_float_value, "compact"),
      field(m.shares, info?.total_shares, "compact"), field(m.circulating, info?.circulating_shares, "compact"),
      field(m.epsTtm, info?.eps_ttm, "price"), field(m.eps, info?.eps, "price"),
      field(m.bps, info?.bps, "price"), field(m.dividend, info?.dividend_per_share, "price"),
      field(m.dividendYield, indicators?.dividend_ratio_ttm, "percent"),
    ],
    returns: [
      field(m.fiveMinutes, indicators?.five_minutes_change_rate, "return"),
      field(m.fiveDays, indicators?.five_day_change_rate, "return"),
      field(m.tenDays, indicators?.ten_day_change_rate, "return"),
      field(m.halfYear, indicators?.half_year_change_rate, "return"),
      field(m.ytd, indicators?.ytd_change_rate, "return"),
    ],
  };
}
