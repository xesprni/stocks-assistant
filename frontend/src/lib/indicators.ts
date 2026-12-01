/** Technical indicator calculations — all operate on plain number arrays. */

export interface MACDPoint {
  macd: number;
  signal: number;
  histogram: number;
}

export interface KDJPoint {
  k: number;
  d: number;
  j: number;
}

export interface BollingerPoint {
  upper: number;
  middle: number;
  lower: number;
}

export interface BBIBOLLPoint {
  upper: number | null;
  middle: number;
  lower: number | null;
}

export interface DMIPoint {
  pdi: number;
  mdi: number;
  adx: number | null;
  adxr: number | null;
}

export interface OSCPoint {
  osc: number;
  maosc: number | null;
  histogram: number | null;
}

// ── Moving Averages ───────────────────────────────────────────────────────────

export function calcMA(values: number[], period: number): (number | null)[] {
  const result: (number | null)[] = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    let sum = 0;
    for (let j = 0; j < period; j++) sum += values[i - j];
    result[i] = sum / period;
  }
  return result;
}

function calcEMA(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const result: number[] = new Array(values.length);
  // 以第一个值作为 EMA 种子，从首根 K 线即开始输出，
  // 前若干根精度略低但能快速收敛，避免分时图 MACD 前段出现大段空白。
  result[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    result[i] = values[i] * k + result[i - 1] * (1 - k);
  }
  return result;
}

// ── MACD (12, 26, 9) ─────────────────────────────────────────────────────────

export function calcMACD(
  closes: number[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9,
): (MACDPoint | null)[] {
  if (closes.length === 0) return [];
  const fast = calcEMA(closes, fastPeriod);
  const slow = calcEMA(closes, slowPeriod);
  const macdLine = closes.map((_, i) => fast[i] - slow[i]);
  // calcEMA 从首根 K 线开始输出，信号线也可直接对完整 macdLine 求EMA，
  // 这样 MACD/Signal/Histogram 从第一根就有值，消除分时图前段空白。
  const signalLine = calcEMA(macdLine, signalPeriod);
  const result: (MACDPoint | null)[] = closes.map((_, i) => {
    const macd = macdLine[i];
    const signal = signalLine[i];
    return { macd, signal, histogram: macd - signal };
  });
  return result;
}

// ── KDJ (9, 3, 3) ────────────────────────────────────────────────────────────

export function calcKDJ(
  highs: number[],
  lows: number[],
  closes: number[],
  period = 9,
  smoothK = 3,
  smoothD = 3,
): (KDJPoint | null)[] {
  const n = closes.length;
  if (n < period) return closes.map(() => null);
  const result: (KDJPoint | null)[] = closes.map(() => null);
  let k = 50;
  let d = 50;
  for (let i = period - 1; i < n; i++) {
    const rangeHigh = Math.max(...highs.slice(i - period + 1, i + 1));
    const rangeLow = Math.min(...lows.slice(i - period + 1, i + 1));
    const rsv = rangeHigh === rangeLow ? 50 : ((closes[i] - rangeLow) / (rangeHigh - rangeLow)) * 100;
    k += (rsv - k) / smoothK;
    d += (k - d) / smoothD;
    const j = 3 * k - 2 * d;
    result[i] = { k, d, j };
  }
  return result;
}

// ── RSI (14) ─────────────────────────────────────────────────────────────────

export function calcRSI(closes: number[], period = 14): (number | null)[] {
  const n = closes.length;
  if (n < period + 1) return closes.map(() => null);
  const result: (number | null)[] = closes.map(() => null);
  let avgGain = 0;
  let avgLoss = 0;
  // first average
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff;
    else avgLoss += Math.abs(diff);
  }
  avgGain /= period;
  avgLoss /= period;
  result[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    result[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return result;
}

// ── Bollinger Bands (20, 2) ───────────────────────────────────────────────────

export function calcBollinger(
  closes: number[],
  period = 20,
  multiplier = 2,
): (BollingerPoint | null)[] {
  const n = closes.length;
  const result: (BollingerPoint | null)[] = closes.map(() => null);
  for (let i = period - 1; i < n; i++) {
    const slice = closes.slice(i - period + 1, i + 1);
    const mean = slice.reduce((a, b) => a + b, 0) / period;
    const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period;
    const std = Math.sqrt(variance);
    result[i] = {
      upper: mean + multiplier * std,
      middle: mean,
      lower: mean - multiplier * std,
    };
  }
  return result;
}

// ── CCI (Commodity Channel Index, 20) ────────────────────────────────────────

export function calcCCI(
  highs: number[],
  lows: number[],
  closes: number[],
  period = 20,
): (number | null)[] {
  const n = closes.length;
  const result: (number | null)[] = closes.map(() => null);
  for (let i = period - 1; i < n; i++) {
    const typical: number[] = [];
    for (let j = i - period + 1; j <= i; j++) {
      typical.push((closes[j] + highs[j] + lows[j]) / 3);
    }
    const mean = typical.reduce((a, b) => a + b, 0) / period;
    const md = typical.reduce((a, b) => a + Math.abs(b - mean), 0) / period;
    result[i] = md === 0 ? 0 : (typical[period - 1] - mean) / (0.015 * md);
  }
  return result;
}

// ── Williams %R (14) ─────────────────────────────────────────────────────────

export function calcWR(
  highs: number[],
  lows: number[],
  closes: number[],
  period = 14,
): (number | null)[] {
  const n = closes.length;
  const result: (number | null)[] = closes.map(() => null);
  for (let i = period - 1; i < n; i++) {
    const hh = Math.max(...highs.slice(i - period + 1, i + 1));
    const ll = Math.min(...lows.slice(i - period + 1, i + 1));
    result[i] = hh === ll ? -50 : ((hh - closes[i]) / (hh - ll)) * -100;
  }
  return result;
}

// ── EMA overlay (exponential moving average, reusable) ─────────────────────────

export function calcEMAValues(values: number[], period: number): (number | null)[] {
  if (values.length < period) return values.map(() => null);
  const result: (number | null)[] = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  result[period - 1] = sum / period;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    result[i] = values[i] * k + result[i - 1]! * (1 - k);
  }
  return result;
}

// ── BBIBOLL (BBI Bollinger Bands, 3/6/12/24 BBI + 3.0 multiplier) ──────────────

export function calcBBI(closes: number[], periods = [3, 6, 12, 24]): (number | null)[] {
  const averages = periods.map(period => calcMA(closes, period));
  const warmup = Math.max(...periods) - 1;
  return closes.map((_, i) => i < warmup ? null
    : averages.reduce((sum, average) => sum + average[i]!, 0) / periods.length);
}

export function calcBBIBOLL(
  closes: number[],
  periods = [3, 6, 12, 24],
  multiplier = 3,
  deviationPeriod = 11,
): (BBIBOLLPoint | null)[] {
  // 中轨独立预热，上下轨还需要完整的收盘价标准差窗口。
  return calcBBI(closes, periods).map((middle, i) => {
    if (middle == null) return null;
    if (i + 1 < deviationPeriod) return { middle, upper: null, lower: null };
    const window = closes.slice(i + 1 - deviationPeriod, i + 1);
    const mean = window.reduce((sum, close) => sum + close, 0) / deviationPeriod;
    const width = multiplier * Math.sqrt(window.reduce((sum, close) => sum + (close - mean) ** 2, 0) / deviationPeriod);
    return { middle, upper: middle + width, lower: middle - width };
  });
}

// ── DMI (Wilder smoothing) ────────────────────────────────────────────────────

export function calcDMI(
  highs: number[],
  lows: number[],
  closes: number[],
  period = 14,
  adxPeriod = period,
  adxrLag = period,
): (DMIPoint | null)[] {
  const result: (DMIPoint | null)[] = new Array(closes.length).fill(null);
  let tr = 0, plusDM = 0, minusDM = 0, dxSum = 0;
  let adx: number | null = null;
  const firstADX = period + adxPeriod - 1;
  for (let i = 1; i < closes.length; i++) {
    const up = highs[i] - highs[i - 1];
    const down = lows[i - 1] - lows[i];
    if (i > period) {
      tr -= tr / period;
      plusDM -= plusDM / period;
      minusDM -= minusDM / period;
    }
    tr += Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1]));
    plusDM += up > down && up > 0 ? up : 0;
    minusDM += down > up && down > 0 ? down : 0;
    if (i < period) continue;
    const pdi = tr === 0 ? 0 : plusDM / tr * 100;
    const mdi = tr === 0 ? 0 : minusDM / tr * 100;
    const dx = pdi + mdi === 0 ? 0 : Math.abs(pdi - mdi) / (pdi + mdi) * 100;
    // ADX 以完整 DX 窗口为种子，ADXR 等待指定滞后期的真实 ADX。
    if (adx != null) adx += (dx - adx) / adxPeriod;
    else {
      dxSum += dx;
      if (i === firstADX) adx = dxSum / adxPeriod;
    }
    const previousADX = result[i - adxrLag]?.adx;
    result[i] = { pdi, mdi, adx, adxr: adx != null && previousADX != null ? (adx + previousADX) / 2 : null };
  }
  return result;
}

// ── OSC (Oscillator: Close - SMA(N), with MAOSC signal line) ──────────────────

export function calcOSC(
  closes: number[],
  period = 20,
  signalPeriod = 6,
): (OSCPoint | null)[] {
  const average = calcMA(closes, period);
  const oscillator = closes.slice(period - 1).map((close, i) => close - average[i + period - 1]!);
  const signal = calcMA(oscillator, signalPeriod);
  // OSC 可先出值；较长的信号窗口只影响 MAOSC 和柱状图。
  return closes.map((_, index) => {
    const i = index - period + 1;
    if (i < 0) return null;
    const osc = oscillator[i];
    const maosc = signal[i];
    return { osc, maosc, histogram: maosc == null ? null : osc - maosc };
  });
}

// ── Support & Resistance ───────────────────────────────────────────────────────

export interface SupportResistanceLevel {
  price: number;
  type: "support" | "resistance";
  strength: number; // 1-5, how many touches/confluences
  label: string;
}

/**
 * Calculate support and resistance levels using a combined approach:
 *
 * 1. Pivot Points (classic S1/S2/R1/R2) from the most recent bar
 * 2. Historical local extrema clustering — find swing highs/lows,
 *    cluster nearby price levels, and score by number of touches
 *
 * This is the most robust approach because:
 * - Pivot points give clean mathematical levels from the latest price action
 * - Historical clustering captures real market structure (where price reversed before)
 * - Strength scoring prioritizes levels with multiple touches (market memory)
 */
export function calcSupportResistance(
  bars: { high: number; low: number; close: number }[],
  maxLevels = 8,
): SupportResistanceLevel[] {
  if (bars.length < 5) return [];

  const lastBar = bars[bars.length - 1];
  const levels: SupportResistanceLevel[] = [];

  // ── 1. Classic Pivot Points ──
  const pivot = (lastBar.high + lastBar.low + lastBar.close) / 3;
  const r1 = 2 * pivot - lastBar.low;
  const s1 = 2 * pivot - lastBar.high;
  const r2 = pivot + (lastBar.high - lastBar.low);
  const s2 = pivot - (lastBar.high - lastBar.low);

  const currentPrice = lastBar.close;
  const atr = calcATR(bars.map((b) => b.high), bars.map((b) => b.low), bars.map((b) => b.close), 14);
  const avgATR = atr.filter((v) => v != null).pop() ?? (lastBar.high - lastBar.low);
  const tolerance = avgATR * 0.15; // cluster tolerance = 15% of ATR

  // ── 2. Find local extrema ──
  const swingHighs: number[] = [];
  const swingLows: number[] = [];
  const lookback = 5;

  for (let i = lookback; i < bars.length - lookback; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = 1; j <= lookback; j++) {
      if (bars[i].high <= bars[i - j].high || bars[i].high <= bars[i + j].high) isHigh = false;
      if (bars[i].low >= bars[i - j].low || bars[i].low >= bars[i + j].low) isLow = false;
    }
    if (isHigh) swingHighs.push(bars[i].high);
    if (isLow) swingLows.push(bars[i].low);
  }

  // ── 3. Cluster nearby levels ──
  function clusterPrices(prices: number[], tol: number): { price: number; count: number }[] {
    if (prices.length === 0) return [];
    const sorted = [...prices].sort((a, b) => a - b);
    const clusters: { sum: number; count: number }[] = [{ sum: sorted[0], count: 1 }];

    for (let i = 1; i < sorted.length; i++) {
      const avg = clusters[clusters.length - 1].sum / clusters[clusters.length - 1].count;
      if (Math.abs(sorted[i] - avg) <= tol) {
        clusters[clusters.length - 1].sum += sorted[i];
        clusters[clusters.length - 1].count++;
      } else {
        clusters.push({ sum: sorted[i], count: 1 });
      }
    }
    return clusters.map((c) => ({ price: c.sum / c.count, count: c.count }));
  }

  const resistClusters = clusterPrices(swingHighs, tolerance)
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);
  const supportClusters = clusterPrices(swingLows, tolerance)
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);

  // ── 4. Build levels with confluence scoring ──
  // Collect all candidate prices and score them
  const candidateMap = new Map<number, { type: "support" | "resistance"; score: number; sources: string[] }>();

  function addCandidate(price: number, type: "support" | "resistance", source: string, baseScore: number) {
    // Check if this price is close to an existing candidate
    for (const [key, val] of candidateMap) {
      if (Math.abs(key - price) <= tolerance) {
        // Merge — upgrade type if confluent
        const mergedType = val.type === type ? type : (price < currentPrice ? "support" : "resistance");
        val.type = mergedType;
        val.score += baseScore;
        if (!val.sources.includes(source)) val.sources.push(source);
        return;
      }
    }
    candidateMap.set(price, { type, score: baseScore, sources: [source] });
  }

  // Pivot point levels
  addCandidate(s1, s1 < currentPrice ? "support" : "resistance", "Pivot S1", 2);
  addCandidate(s2, s2 < currentPrice ? "support" : "resistance", "Pivot S2", 1);
  addCandidate(r1, r1 < currentPrice ? "support" : "resistance", "Pivot R1", 2);
  addCandidate(r2, r2 < currentPrice ? "support" : "resistance", "Pivot R2", 1);

  // Historical clusters
  for (const c of resistClusters) {
    addCandidate(c.price, "resistance", `Swing High ×${c.count}`, Math.min(c.count, 5));
  }
  for (const c of supportClusters) {
    addCandidate(c.price, "support", `Swing Low ×${c.count}`, Math.min(c.count, 5));
  }

  // Sort by score descending, take top levels
  const sorted = [...candidateMap.entries()]
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, maxLevels);

  // Final classification based on current price
  for (const [price, info] of sorted) {
    const type = price < currentPrice ? "support" : "resistance";
    levels.push({
      price,
      type,
      strength: Math.min(info.score, 5),
      label: info.sources.join(" + "),
    });
  }

  // Sort by price for display
  return levels.sort((a, b) => a.price - b.price);
}

// ── ATR (Average True Range, 14) ──────────────────────────────────────────────

export function calcATR(
  highs: number[],
  lows: number[],
  closes: number[],
  period = 14,
): (number | null)[] {
  const n = closes.length;
  const result: (number | null)[] = new Array(n).fill(null);
  if (!Number.isInteger(period) || period < 1 || n < period + 1) return result;

  const tr: number[] = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    tr[i] = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1]),
    );
  }

  let sum = 0;
  for (let i = 1; i <= period; i++) sum += tr[i];
  result[period] = sum / period;

  for (let i = period + 1; i < n; i++) {
    result[i] = (result[i - 1]! * (period - 1) + tr[i]) / period;
  }
  return result;
}

// OBV 以首根 K 线为零基点；平盘不计入成交量。
// Formula: https://www.fidelity.com/learning-center/trading-investing/technical-analysis/technical-indicator-guide/OBV
export function calcOBV(closes: number[], volumes: number[]): (number | null)[] {
  let total = 0;
  return closes.map((close, index) => {
    if (!Number.isFinite(close) || !Number.isFinite(volumes[index]) || volumes[index] < 0) return null;
    if (index > 0) {
      if (!Number.isFinite(closes[index - 1])) return null;
      total += Math.sign(close - closes[index - 1]) * volumes[index];
    }
    return total;
  });
}

// ROC 返回百分数；不足周期或基期为零时不绘制，避免伪造零值。
export function calcROC(closes: number[], period = 12): (number | null)[] {
  return closes.map((close, index) => {
    if (!Number.isInteger(period) || period < 1 || index < period) return null;
    const base = closes[index - period];
    return Number.isFinite(close) && Number.isFinite(base) && base !== 0 ? (close - base) / base * 100 : null;
  });
}
