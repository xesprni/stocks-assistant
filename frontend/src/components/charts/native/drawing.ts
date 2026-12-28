import { TIME_AXIS_HEIGHT } from "@/components/charts/native/constants";
import { formatIntradayPrice, formatNumber, formatTimeLabel, intradayPercentLabel, isIntradayScale } from "@/components/charts/native/format";
import {
  buildPaneLayouts,
  clamp,
  createXMapper,
  normalizeViewport,
  paddedBounds,
  valueToY,
  viewportCount,
  visiblePaneRange,
} from "@/components/charts/native/geometry";
import {
  type CachedSeries,
  type NativeChartPane,
  type NativeChartTheme,
  type NativeChartViewport,
  type NativeCrosshairState,
  type NativeCrosshairValueState,
  type NativeSessionAxis,
  type PaneLayout,
} from "@/components/charts/native/types";

// 保持约一个 CSS 像素的粗细，并将两条边落在完整的设备像素上。
function alignedStroke(position: number, scale: number, width: number) {
  return Math.round((position - width / 2) * scale) / scale + width / 2;
}

// 横轴按样本等距绘制。转折点的切线取水平，同向时取较小斜率，避免曲线越过真实高低点。
function monotoneSlope(incoming: number, outgoing: number) {
  const sign = Math.sign(incoming);
  return sign === Math.sign(outgoing) ? sign * Math.min(Math.abs(incoming), Math.abs(outgoing)) : 0;
}

export function drawLinePath(
  ctx: CanvasRenderingContext2D,
  layout: PaneLayout,
  range: { min: number; max: number },
  xForIndex: (index: number) => number,
  series: Extract<CachedSeries, { type: "line" }>,
  from: number,
  to: number,
  shade = false,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(layout.x, layout.y + layout.legendHeight, layout.width, layout.height - layout.legendHeight);
  ctx.clip();
  ctx.strokeStyle = series.color ?? "#2962ff";
  ctx.lineWidth = layout.reserveLegendSpace ? Math.max(1.8, series.lineWidth ?? 0) : series.lineWidth ?? 1.4;
  if (layout.reserveLegendSpace) ctx.lineJoin = "round";
  if (series.smooth) ctx.lineCap = "round";
  ctx.setLineDash(series.dashed ? [5, 4] : []);
  ctx.beginPath();
  const yForValue = (value: number) => valueToY(value, range, layout);
  const bottom = layout.y + layout.height;
  if (shade) {
    const fill = ctx.createLinearGradient(0, layout.y, 0, bottom);
    fill.addColorStop(0, ctx.strokeStyle);
    fill.addColorStop(1, "transparent");
    ctx.fillStyle = fill;
  }
  let segmentStartX = 0;
  for (let index = from; index <= to; index++) {
    const point = series.points[index];
    if (!point) continue;
    const previous = index > from ? series.points[index - 1] : null;
    const x = xForIndex(index);
    const y = yForValue(point.value);
    if (!previous) {
      ctx.moveTo(x, y);
      segmentStartX = x;
      // 刚开盘或缺口间只有一个样本时，用圆形线帽标出该点。
      if (series.smooth && !series.points[index + 1]) ctx.lineTo(x, y);
    } else if (series.smooth) {
      const delta = point.value - previous.value;
      const before = series.points[index - 2];
      const after = series.points[index + 1];
      const startSlope = monotoneSlope(before ? previous.value - before.value : delta, delta);
      const endSlope = monotoneSlope(delta, after ? after.value - point.value : delta);
      const startX = xForIndex(index - 1);
      const thirdWidth = (x - startX) / 3;
      ctx.bezierCurveTo(
        startX + thirdWidth, yForValue(previous.value + startSlope / 3),
        x - thirdWidth, yForValue(point.value - endSlope / 3),
        x, y,
      );
    } else {
      ctx.lineTo(x, y);
    }
    if (shade && (index === to || !series.points[index + 1])) {
      // 每段单独闭合，缺失和未来的分钟保持空白。
      ctx.stroke();
      ctx.lineTo(x, bottom);
      ctx.lineTo(segmentStartX, bottom);
      ctx.closePath();
      ctx.save();
      ctx.globalAlpha = 0.18;
      ctx.fill();
      ctx.restore();
      ctx.beginPath();
    }
  }
  if (!shade) ctx.stroke();
  ctx.restore();
}

export function drawHistogram(
  ctx: CanvasRenderingContext2D,
  layout: PaneLayout,
  range: { min: number; max: number },
  xForIndex: (index: number) => number,
  spacing: number,
  series: Extract<CachedSeries, { type: "histogram" }>,
  from: number,
  to: number,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(layout.x, layout.y + layout.legendHeight, layout.width, layout.height - layout.legendHeight);
  ctx.clip();
  const barWidth = Math.max(1, Math.min(spacing * 0.72, 10));
  const baselineY = valueToY(series.baseline, range, layout);
  for (let index = from; index <= to; index++) {
    const point = series.points[index];
    if (!point) continue;
    const x = xForIndex(index) - barWidth / 2;
    const y = valueToY(point.value, range, layout);
    ctx.fillStyle = point.color ?? series.color ?? "#2962ff";
    ctx.fillRect(x, Math.min(y, baselineY), barWidth, Math.max(1, Math.abs(baselineY - y)));
  }
  ctx.restore();
}

export function drawCandles(
  ctx: CanvasRenderingContext2D,
  layout: PaneLayout,
  range: { min: number; max: number },
  xForIndex: (index: number) => number,
  spacing: number,
  series: Extract<CachedSeries, { type: "candlestick" }>,
  theme: NativeChartTheme,
  from: number,
  to: number,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(layout.x, layout.y, layout.width, layout.height);
  ctx.clip();
  const bodyWidth = Math.max(1, Math.min(spacing * 0.62, 14));
  const scaleX = ctx.getTransform().a;
  ctx.lineWidth = Math.max(1, Math.round(scaleX)) / scaleX;
  for (let index = from; index <= to; index++) {
    const point = series.points[index];
    if (!point) continue;
    const x = alignedStroke(xForIndex(index), scaleX, ctx.lineWidth);
    const openY = valueToY(point.open, range, layout);
    const closeY = valueToY(point.close, range, layout);
    const highY = valueToY(point.high, range, layout);
    const lowY = valueToY(point.low, range, layout);
    const color = point.close >= point.open ? theme.up : theme.down;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, highY);
    ctx.lineTo(x, lowY);
    ctx.stroke();
    const bodyY = Math.min(openY, closeY);
    const bodyH = Math.max(1, Math.abs(closeY - openY));
    if (spacing < 3) {
      ctx.fillRect(x - 0.5, bodyY, 1, bodyH);
    } else {
      ctx.fillRect(x - bodyWidth / 2, bodyY, bodyWidth, bodyH);
    }
  }
  ctx.restore();
}

export function drawTextPill(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  theme: NativeChartTheme,
  align: CanvasTextAlign = "left",
  boundsWidth?: number,
) {
  ctx.save();
  ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
  const paddingX = 4;
  const width = ctx.measureText(text).width + paddingX * 2;
  const requestedX = align === "right" ? x - width : x;
  const pillX = boundsWidth == null ? requestedX : clamp(requestedX, 0, Math.max(0, boundsWidth - width));
  ctx.fillStyle = theme.axisBackground;
  ctx.fillRect(pillX, y - 8, width, 16);
  ctx.fillStyle = theme.text;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, pillX + paddingX, y);
  ctx.restore();
}

export function legendColorForSeries(series: CachedSeries, index: number | null, theme: NativeChartTheme) {
  if (series.type === "candlestick" && index != null) {
    const point = series.points[index];
    if (point) return point.close >= point.open ? theme.up : theme.down;
  }
  if (series.type === "histogram" && index != null) {
    const point = series.points[index];
    if (point?.color) return point.color;
  }
  return series.color ?? theme.mutedText;
}

export function legendTextForSeries(series: CachedSeries, index: number | null, format = formatNumber) {
  const title = series.title ?? series.id;
  if (index == null) return title;
  if (series.type === "candlestick") {
    const point = series.points[index];
    if (!point) return title;
    return `${title} O ${formatNumber(point.open)} H ${formatNumber(point.high)} L ${formatNumber(point.low)} C ${formatNumber(point.close)}`;
  }
  const point = series.points[index];
  if (!point) return title;
  return `${title} ${format(point.value)}`;
}

export function drawPaneLegend(
  ctx: CanvasRenderingContext2D,
  layout: PaneLayout,
  series: CachedSeries[],
  index: number | null,
  theme: NativeChartTheme,
) {
  const paneSeries = series.filter((item) => {
    if (item.paneId !== layout.id || !item.title) return false;
    // 时段图例在图外可换行，画布只显示十字线所在时段的读数。
    return !layout.intraday?.priceSeriesIds?.includes(item.id) ||
      (index == null ? item.id === layout.intraday.priceSeriesId : !!item.points[index]);
  });
  if (!layout.label && paneSeries.length === 0) return 0;

  ctx.save();
  ctx.beginPath();
  ctx.rect(layout.x + 4, layout.y + 4, Math.max(1, layout.width - 8), Math.max(1, layout.height - 8));
  ctx.clip();
  ctx.font = `${layout.reserveLegendSpace ? 12 : 11}px Inter, ui-sans-serif, system-ui, sans-serif`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";

  const startX = layout.x + 8;
  const startY = layout.y + (layout.reserveLegendSpace ? 12 : layout.legendHeight ? 10 : 14);
  const maxX = layout.x + layout.width - 8;
  const maxY = layout.y + (layout.reserveLegendSpace ? layout.height / 2 : layout.legendHeight ? layout.legendHeight - 4 : layout.height - 8);

  function layoutEntries(valueIndex: number | null) {
    let x = startX + (layout.label ? ctx.measureText(layout.label).width + 12 : 0);
    let y = startY;
    const entries: { item: CachedSeries; text: string; x: number; y: number; marker: boolean }[] = [];
    for (const item of paneSeries) {
      const point = valueIndex == null ? null : item.points[valueIndex];
      const text = layout.reserveLegendSpace && item.title === layout.label && point && "value" in point
        ? formatNumber(point.value)
        : legendTextForSeries(item, valueIndex, layout.intraday ? formatIntradayPrice : formatNumber);
      // 窄屏将 OHLC 按完整的字段和值换行，不能把整段文本裁掉或挤掉后面的长周期均线。
      const parts = item.type === "candlestick" && point && "open" in point && ctx.measureText(text).width + 30 > maxX - startX
        ? [item.title ?? item.id, `O ${formatNumber(point.open)}`, `H ${formatNumber(point.high)}`, `L ${formatNumber(point.low)}`, `C ${formatNumber(point.close)}`]
        : [text];
      parts.forEach((part, partIndex) => {
        const marker = partIndex === 0;
        const entryWidth = (marker ? 18 : 0) + ctx.measureText(part).width + 12;
        if (x + entryWidth > maxX && x > startX) {
          x = startX;
          y += layout.reserveLegendSpace ? 17 : 15;
        }
        entries.push({ item, text: part, x, y, marker });
        x += entryWidth;
      });
    }
    return entries;
  }

  let entries = layoutEntries(index);
  // 使用面板实际高度而不是固定三行；极矮副图优先保留全部曲线名称。
  if (entries.some((entry) => entry.y > maxY)) entries = layoutEntries(null);

  if (layout.label) {
    ctx.fillStyle = layout.reserveLegendSpace ? theme.text : theme.mutedText;
    ctx.save();
    if (layout.reserveLegendSpace) ctx.font = "600 12px Inter, ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(layout.label, startX, startY);
    ctx.restore();
  }

  let lastRowY = startY;
  for (const { item, text, x, y, marker } of entries) {
    const color = legendColorForSeries(item, index, theme);
    if (y > maxY) break;
    lastRowY = y;

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(1.5, item.lineWidth ?? 1.5);
    ctx.setLineDash(item.dashed ? [5, 4] : []);
    if (marker && item.type === "histogram") {
      ctx.fillRect(x, y - 4, 12, 8);
    } else if (marker) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 12, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.fillStyle = theme.text;
    ctx.fillText(text, x + (marker ? 16 : 0), y);
  }
  ctx.restore();
  return lastRowY - layout.y + 10;
}

function drawLastPrice(
  ctx: CanvasRenderingContext2D,
  layout: PaneLayout,
  range: { min: number; max: number },
  line: Extract<CachedSeries, { type: "line" }>,
  viewport: NativeChartViewport,
  xForIndex: (index: number) => number,
  strokeWidth: number,
) {
  let index = line.points.length - 1;
  while (index >= 0 && !line.points[index]) index--;
  const last = line.points[index];
  if (!last || index < viewport.from || index > viewport.to) return null;
  const y = valueToY(last.value, range, layout);
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = line.color ?? "#2962ff";
  ctx.lineWidth = strokeWidth;
  ctx.setLineDash([3, 4]);
  ctx.beginPath();
  ctx.moveTo(layout.x, y);
  ctx.lineTo(layout.axisX, y);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(xForIndex(index), y, 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  return index;
}

export function drawChart(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  times: number[],
  panes: NativeChartPane[],
  series: CachedSeries[],
  theme: NativeChartTheme,
  viewport: NativeChartViewport,
  crosshair: (NativeCrosshairState & { y: number }) | null,
  formatCrosshairValueLabel?: (state: NativeCrosshairValueState) => string | null | undefined,
  sessionAxis?: NativeSessionAxis,
  outPaneRanges?: Map<string, { min: number; max: number }>,
) {
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, width, height);

  const layouts = buildPaneLayouts(width, height, panes);
  if (times.length === 0) return layouts;

  const normalized = normalizeViewport(viewport, times.length);
  const priceLayout = layouts.find((layout) => layout.intraday);
  const priceLine = priceLayout && series.find((item) =>
    item.paneId === priceLayout.id && item.id === priceLayout.intraday?.priceSeriesId);
  const intradayScale = !!priceLayout || isIntradayScale(times);
  const from = Math.max(0, Math.floor(normalized.from) - 2);
  const to = Math.min(times.length - 1, Math.ceil(normalized.to) + 2);
  const baseMapper = createXMapper(layouts[0], normalized);
  const xForIndex = baseMapper.indexToX;
  const { a: scaleX, d: scaleY } = ctx.getTransform();
  const verticalStroke = Math.max(1, Math.round(scaleX)) / scaleX;
  const horizontalStroke = Math.max(1, Math.round(scaleY)) / scaleY;
  const legendIndex = crosshair && crosshair.showReadout !== false && crosshair.index >= 0 && crosshair.index < times.length
    ? crosshair.index
    : null;

  ctx.font = "11px Inter, ui-sans-serif, system-ui, sans-serif";
  ctx.textBaseline = "middle";

  const paneRanges = outPaneRanges ?? new Map<string, { min: number; max: number }>();
  paneRanges.clear();
  for (const layout of layouts) {
    const range = visiblePaneRange(series, layout, Math.max(0, Math.floor(normalized.from)), Math.min(times.length - 1, Math.ceil(normalized.to)));
    paneRanges.set(layout.id, range);

    ctx.fillStyle = theme.background;
    ctx.fillRect(0, layout.y, width, layout.height);
    if (layout.reserveLegendSpace) {
      // 副图先排图例，再按实际行数给曲线和刻度留出独立空间。
      layout.legendHeight = drawPaneLegend(ctx, layout, series, legendIndex ?? Math.floor(normalized.to), theme);
    }
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = horizontalStroke;
    const dividerY = alignedStroke(layout.y + layout.height - horizontalStroke / 2, scaleY, horizontalStroke);
    ctx.beginPath();
    ctx.moveTo(0, dividerY);
    ctx.lineTo(width, dividerY);
    ctx.stroke();

    ctx.strokeStyle = theme.grid;
    const bounds = paddedBounds(layout);
    const tickSpacing = layout.reserveLegendSpace ? 26 : 18;
    const tickCount = layout.intraday ? 2 : layout.legendHeight ? clamp(Math.floor(bounds.height / tickSpacing), 1, 4) : 4;
    const step = (range.max - range.min) / tickCount;
    for (let tick = 0; tick <= tickCount; tick++) {
      const value = range.max - step * tick;
      const y = bounds.top + (bounds.height * tick) / tickCount;
      if (layout.intraday || (tick > 0 && tick < tickCount)) {
        const lineY = alignedStroke(y, scaleY, horizontalStroke);
        ctx.beginPath();
        ctx.moveTo(layout.x, lineY);
        ctx.lineTo(layout.axisX, lineY);
        ctx.stroke();
      }
      ctx.fillStyle = theme.mutedText;
      if (layout.intraday) {
        const close = layout.intraday.previousClose;
        const percent = intradayPercentLabel(value, close);
        if (close != null && percent !== "0.00%") {
          ctx.fillStyle = value > close ? theme.upText ?? theme.up : theme.downText ?? theme.down;
        }
        ctx.textAlign = "right";
        ctx.fillText(formatIntradayPrice(value, step), layout.x - 5, y, layout.x - 8);
        if (percent != null) {
          ctx.textAlign = "left";
          ctx.fillText(percent, layout.axisX + 5, y, layout.axisWidth - 8);
        }
      } else {
        ctx.textAlign = "left";
        ctx.fillText((layout.valueAxis?.format ?? formatNumber)(value), layout.axisX + 7, y);
      }
    }
    const close = layout.intraday?.previousClose;
    if (close != null && close >= range.min && close <= range.max) {
      const y = alignedStroke(valueToY(close, range, layout), scaleY, horizontalStroke);
      ctx.strokeStyle = theme.mutedText;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(layout.x, y);
      ctx.lineTo(layout.axisX, y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  const targetGridPx = clamp(baseMapper.spacing * 6, 54, 120);
  const verticalTicks = clamp(Math.round(layouts[0].width / targetGridPx), 2, 12);
  let lastTimeLabelRight = -Infinity;
  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = verticalStroke;
  const fullSession = sessionAxis?.ticks.length && normalized.from === 0 && normalized.to === times.length - 1;
  let tickIndices: number[];
  if (fullSession) {
    const timeIndexMap = new Map<number, number>();
    for (let i = 0; i < times.length; i += 1) {
      if (!timeIndexMap.has(times[i])) timeIndexMap.set(times[i], i);
    }
    tickIndices = sessionAxis.ticks
      .map((time) => timeIndexMap.get(time) ?? -1)
      .filter((i) => i >= 0);
  } else {
    tickIndices = Array.from({ length: verticalTicks + 1 }, (_, tick) =>
      Math.round(normalized.from + ((viewportCount(normalized) - 1) * tick) / verticalTicks));
  }
  for (const index of new Set(tickIndices)) {
    const x = alignedStroke(xForIndex(index), scaleX, verticalStroke);
    for (const layout of layouts) {
      ctx.beginPath();
      ctx.moveTo(x, layout.y + layout.legendHeight);
      ctx.lineTo(x, layout.y + layout.height);
      ctx.stroke();
    }
    ctx.fillStyle = theme.mutedText;
    ctx.textAlign = "center";
    const label = formatTimeLabel(times[index], intradayScale, sessionAxis?.timeZone);
    const halfLabelWidth = ctx.measureText(label).width / 2;
    const labelX = clamp(x, halfLabelWidth + 4, width - halfLabelWidth - 4);
    // 窄屏首尾刻度保持完整；网格可更密，但时间文字不能互相覆盖。
    if (labelX - halfLabelWidth >= lastTimeLabelRight + 8) {
      ctx.fillText(label, labelX, height - TIME_AXIS_HEIGHT / 2);
      lastTimeLabelRight = labelX + halfLabelWidth;
    }
  }

  for (const item of series) {
    const layout = layouts.find((pane) => pane.id === item.paneId);
    const range = paneRanges.get(item.paneId);
    if (!layout || !range) continue;
    if (item.type === "candlestick") drawCandles(ctx, layout, range, xForIndex, baseMapper.spacing, item, theme, from, to);
    if (item.type === "line") {
      drawLinePath(ctx, layout, range, xForIndex, item, from, to, item === priceLine && !item.dashed);
    }
    if (item.type === "histogram") drawHistogram(ctx, layout, range, xForIndex, baseMapper.spacing, item, from, to);
  }
  const priceRange = priceLayout && paneRanges.get(priceLayout.id);
  const lastPriceIndex = priceLayout && priceRange && priceLine?.type === "line"
    ? drawLastPrice(ctx, priceLayout, priceRange, priceLine, normalized, xForIndex, horizontalStroke)
    : null;

  if (crosshair && crosshair.index >= 0 && crosshair.index < times.length) {
    const x = alignedStroke(xForIndex(crosshair.index), scaleX, verticalStroke);
    ctx.strokeStyle = theme.crosshair;
    ctx.lineWidth = verticalStroke;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    for (const layout of layouts) {
      ctx.moveTo(x, layout.y + layout.legendHeight);
      ctx.lineTo(x, layout.y + layout.height);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    const activeLayout = crosshair.showReadout === false ? null : layouts.find((layout) => layout.id === crosshair.paneId);
    if (activeLayout) {
      const range = paneRanges.get(activeLayout.id);
      if (range) {
        const bounds = paddedBounds(activeLayout);
        const y = clamp(crosshair.y, bounds.top, bounds.bottom);
        const lineY = alignedStroke(y, scaleY, horizontalStroke);
        ctx.strokeStyle = theme.crosshair;
        ctx.lineWidth = horizontalStroke;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(activeLayout.x, lineY);
        ctx.lineTo(activeLayout.x + activeLayout.width, lineY);
        ctx.stroke();
        ctx.setLineDash([]);
        const ratio = 1 - (y - bounds.top) / bounds.height;
        const value = range.min + ratio * (range.max - range.min);
        if (activeLayout.intraday) {
          drawTextPill(ctx, formatIntradayPrice(value, (range.max - range.min) / 2), activeLayout.x - 1, y, theme, "right", width);
          const percent = intradayPercentLabel(value, activeLayout.intraday.previousClose);
          if (percent != null) drawTextPill(ctx, percent, activeLayout.axisX, y, theme, "left", width);
        } else {
          const valueLabel = formatCrosshairValueLabel?.({
            index: crosshair.index,
            time: times[crosshair.index],
            paneId: activeLayout.id,
            value,
          }) || (activeLayout.valueAxis?.format ?? formatNumber)(value);
          drawTextPill(ctx, valueLabel, activeLayout.axisX + activeLayout.axisWidth - 4, y, theme, "right");
        }
      }
    }

    const timeLabel = formatTimeLabel(times[crosshair.index], intradayScale, sessionAxis?.timeZone);
    drawTextPill(ctx, timeLabel, x + 6, height - TIME_AXIS_HEIGHT / 2, theme, "left", width);
  }

  for (const layout of layouts) {
    if (!layout.reserveLegendSpace) {
      drawPaneLegend(ctx, layout, series, legendIndex ?? (layout.legendHeight ? lastPriceIndex : null), theme);
    }
  }

  return layouts;
}
