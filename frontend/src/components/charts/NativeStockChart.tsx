import {
  EDGE_LOAD_THRESHOLD, TOUCH_CLICK_GUARD_MS, TOUCH_CROSSHAIR_HAPTIC_MIN_INTERVAL_MS, TOUCH_CROSSHAIR_HAPTIC_MS,
  TOUCH_DOUBLE_TAP_MS, TOUCH_DOUBLE_TAP_RADIUS_PX, TOUCH_LONG_PRESS_MS, TOUCH_LONG_PRESS_SLOP_PX,
  TOUCH_PAN_THRESHOLD_PX,
} from "@/components/charts/native/constants";
import { drawChart } from "@/components/charts/native/drawing";
import { buildPaneLayouts, cacheSeries, clamp, createXMapper, midpoint, normalizeViewport, paddedBounds, pointDistance, viewportCount, visiblePaneRange, zoomViewport } from "@/components/charts/native/geometry";
import { type ChartPoint, type NativeChartTooltipState, type NativeChartViewport, type NativeCrosshairState, type NativeStockChartProps, type PaneLayout, type PinchState } from "@/components/charts/native/types";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

type ChartPointer = ChartPoint & { pointerType: string; pointerId: number };

export function NativeStockChart({
  times,
  sessionAxis,
  panes,
  series,
  theme,
  fitKey,
  primaryRangeSeriesId,
  onVisibleRangeChange,
  onNearStart,
  onNearEnd,
  onCandleDoubleClick,
  interactionHint,
  formatCrosshairValueLabel,
  renderTooltip,
  enableTouchCrosshairHaptics = false,
  stackedHeight,
  className,
}: NativeStockChartProps) {
  const stacked = stackedHeight != null;
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sizeRef = useRef({ width: 0, height: 0 });
  const viewportRef = useRef<NativeChartViewport>({ from: 0, to: 0 });
  const crosshairRef = useRef<(NativeCrosshairState & { y: number }) | null>(null);
  const dragRef = useRef<(ChartPointer & { panning: boolean; tapStartedAt: number | null }) | null>(null);
  const lastTapRef = useRef<{ point: ChartPoint; clientPoint: ChartPoint; at: number; candleTime: number | null } | null>(null);
  const suppressTouchClickRef = useRef(false);
  const lastTouchDoubleTapAtRef = useRef(0);
  const clickGuardRef = useRef<{ x: number; y: number; until: number } | null>(null);
  const activePointersRef = useRef(new Map<number, ChartPointer>());
  const pinchRef = useRef<PinchState | null>(null);
  const inspectPointerIdRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const layoutsRef = useRef<PaneLayout[]>([]);
  const paneRangesRef = useRef<Map<string, { min: number; max: number }>>(new Map());
  const pendingHoverRef = useRef<{ x: number; y: number } | null>(null);
  const stackedMarginsRef = useRef<{ above: number; below: number } | null>(null);
  const [isDraggingCursor, setIsDraggingCursor] = useState(false);
  const lastDataRef = useRef<{ fitKey?: string | number; length: number; first?: number; last?: number }>({ length: 0 });
  const lastVisibleSignatureRef = useRef("");
  const nearStartLengthRef = useRef<number | null>(null);
  const nearEndLengthRef = useRef<number | null>(null);
  const lastHapticCrosshairIndexRef = useRef<number | null>(null);
  const lastHapticAtRef = useRef(0);
  const edgeLoadingEnabledRef = useRef(false);
  const callbacksRef = useRef({ onVisibleRangeChange, onNearStart, onNearEnd });
  const wheelHandlerRef = useRef<(event: WheelEvent) => void>(() => { });
  const [tooltipState, setTooltipState] = useState<NativeChartTooltipState | null>(null);

  const cachedSeries = useMemo(() => cacheSeries(times, series), [times, series]);
  const dataRef = useRef({ times, sessionAxis, panes, series: cachedSeries, theme, primaryRangeSeriesId, formatCrosshairValueLabel });

  function clearCrosshair() {
    crosshairRef.current = null;
    setTooltipState(null);
  }

  function dismissTap() {
    if (!lastTapRef.current) return;
    lastTapRef.current = null;
    clearCrosshair();
  }

  function clearLongPressTimer() {
    if (longPressTimerRef.current == null) return;
    window.clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = null;
  }

  function startTouchInspectTimer(pointerId: number) {
    clearLongPressTimer();
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      const point = activePointersRef.current.get(pointerId);
      if (!point || activePointersRef.current.size !== 1) return;
      lastTapRef.current = null;
      inspectPointerIdRef.current = pointerId;
      dragRef.current = null;
      lastHapticCrosshairIndexRef.current = null;
      updateCrosshair(point.x, point.y, { haptic: true });
      scheduleDraw();
    }, TOUCH_LONG_PRESS_MS);
  }

  useEffect(() => {
    return () => clearLongPressTimer();
  }, []);

  useEffect(() => {
    // Safari 会在 pointerup/touchend 后按旧坐标补发 click。双击打开历史弹窗时，
    // 该 click 可能落到新弹窗的返回按钮上，因此只拦截双击位置附近的短暂 click。
    const clearGuardOnRealPointer = () => {
      // 合成 click 没有前置 pointerdown，真实的下一次触摸/鼠标操作则应解除护栏。
      clickGuardRef.current = null;
    };
    const preventClickThrough = (event: MouseEvent) => {
      const guard = clickGuardRef.current;
      if (!guard) return;
      const now = window.performance.now();
      if (now > guard.until) {
        clickGuardRef.current = null;
        return;
      }
      if (Math.hypot(event.clientX - guard.x, event.clientY - guard.y) > TOUCH_DOUBLE_TAP_RADIUS_PX * 2) return;
      event.preventDefault();
      event.stopPropagation();
      clickGuardRef.current = null;
    };
    document.addEventListener("pointerdown", clearGuardOnRealPointer, true);
    document.addEventListener("click", preventClickThrough, true);
    return () => {
      document.removeEventListener("pointerdown", clearGuardOnRealPointer, true);
      document.removeEventListener("click", preventClickThrough, true);
    };
  }, []);

  useLayoutEffect(() => {
    dataRef.current = { times, sessionAxis, panes, series: cachedSeries, theme, primaryRangeSeriesId, formatCrosshairValueLabel };
  }, [cachedSeries, panes, primaryRangeSeriesId, theme, times, sessionAxis, formatCrosshairValueLabel]);

  useEffect(() => {
    callbacksRef.current = { onVisibleRangeChange, onNearStart, onNearEnd };
  }, [onNearEnd, onNearStart, onVisibleRangeChange]);

  const scheduleDraw = () => {
    if (rafRef.current != null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      // 浏览器逐指发送 pointermove，等两根手指的位置都到齐后再更新同一帧。
      applyPinch();
      rafRef.current = null;
      // 将高频桌面鼠标移动合批到每帧一次，避免每像素同步 setTooltipState 造成抖动。
      const pendingHover = pendingHoverRef.current;
      if (pendingHover) {
        pendingHoverRef.current = null;
        updateCrosshair(pendingHover.x, pendingHover.y);
      }
      const canvas = canvasRef.current;
      if (!canvas) return;
      const { width, height } = sizeRef.current;
      if (!width || !height) return;
      const dpr = window.devicePixelRatio || 1;
      const pixelWidth = Math.max(1, Math.round(width * dpr));
      const pixelHeight = Math.max(1, Math.round(height * dpr));
      // 设置尺寸会清空画布，在同一帧完成调整和重绘，避免 WebKit 在两者之间显示空白。
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
      const current = dataRef.current;
      layoutsRef.current = drawChart(
        ctx,
        width,
        height,
        current.times,
        current.panes,
        current.series,
        current.theme,
        viewportRef.current,
        crosshairRef.current,
        current.formatCrosshairValueLabel,
        current.sessionAxis,
        paneRangesRef.current,
      );
    });
  };

  const emitVisibleRange = () => {
    const callback = callbacksRef.current.onVisibleRangeChange;
    const current = dataRef.current;
    if (!callback || current.times.length === 0) {
      callback?.(null);
      return;
    }
    const viewport = normalizeViewport(viewportRef.current, current.times.length);
    viewportRef.current = viewport;
    const from = clamp(Math.floor(viewport.from), 0, current.times.length - 1);
    const to = clamp(Math.ceil(viewport.to), 0, current.times.length - 1);
    const primary = current.series.find((item) => item.id === current.primaryRangeSeriesId);
    const primaryPane = primary
      ? current.panes.find((pane) => pane.id === primary.paneId) ?? { id: primary.paneId, heightWeight: 1 }
      : null;
    const price = primaryPane ? visiblePaneRange(current.series, primaryPane, from, to) : null;
    const signature = `${from}:${to}:${price?.min.toFixed(6) ?? "na"}:${price?.max.toFixed(6) ?? "na"}`;
    if (signature !== lastVisibleSignatureRef.current) {
      lastVisibleSignatureRef.current = signature;
      callback({
        logical: viewport,
        time: { from: current.times[from], to: current.times[to] },
        price,
      });
    }
    if (!edgeLoadingEnabledRef.current) return;

    if (viewport.from <= EDGE_LOAD_THRESHOLD && nearStartLengthRef.current !== current.times.length) {
      nearStartLengthRef.current = current.times.length;
      callbacksRef.current.onNearStart?.();
    } else if (viewport.from > EDGE_LOAD_THRESHOLD * 2) {
      nearStartLengthRef.current = null;
    }

    if (current.times.length - 1 - viewport.to <= EDGE_LOAD_THRESHOLD && nearEndLengthRef.current !== current.times.length) {
      nearEndLengthRef.current = current.times.length;
      callbacksRef.current.onNearEnd?.();
    } else if (current.times.length - 1 - viewport.to > EDGE_LOAD_THRESHOLD * 2) {
      nearEndLengthRef.current = null;
    }
  };

  const setViewport = (viewport: NativeChartViewport) => {
    dismissTap();
    edgeLoadingEnabledRef.current = true;
    viewportRef.current = normalizeViewport(viewport, dataRef.current.times.length);
    emitVisibleRange();
    scheduleDraw();
  };

  useLayoutEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    // 跨屏或页面缩放可能只改变像素密度，不触发 ResizeObserver。
    let density = window.devicePixelRatio;
    let resolution = window.matchMedia(`(resolution: ${density}dppx)`);
    const onDensityChange = () => {
      if (density === window.devicePixelRatio) return;
      resolution.removeEventListener("change", onDensityChange);
      density = window.devicePixelRatio;
      resolution = window.matchMedia(`(resolution: ${density}dppx)`);
      resolution.addEventListener("change", onDensityChange);
      scheduleDraw();
    };
    resolution.addEventListener("change", onDensityChange);
    window.addEventListener("resize", onDensityChange);
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width !== sizeRef.current.width || height !== sizeRef.current.height) dismissTap();
      sizeRef.current = { width, height };
      scheduleDraw();
      emitVisibleRange();
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
      resolution.removeEventListener("change", onDensityChange);
      window.removeEventListener("resize", onDensityChange);
      if (rafRef.current != null) window.cancelAnimationFrame(rafRef.current);
      // StrictMode 会重新建立布局 effect；取消后必须释放标记，允许下一次绘制。
      rafRef.current = null;
      canvas.width = 0;
      canvas.height = 0;
    };
  }, []);

  useEffect(() => {
    const prev = lastDataRef.current;
    const first = times[0];
    const last = times[times.length - 1];
    const fitChanged = prev.fitKey !== fitKey;
    if (fitChanged || !times.length) {
      clearLongPressTimer();
      activePointersRef.current.clear();
      dragRef.current = null;
      pinchRef.current = null;
      inspectPointerIdRef.current = null;
      lastTapRef.current = null;
      clearCrosshair();
    } else if (prev.first !== first || prev.length !== times.length) {
      dismissTap();
    }
    if (times.length === 0) {
      viewportRef.current = { from: 0, to: 0 };
      lastDataRef.current = { fitKey, length: 0 };
      lastVisibleSignatureRef.current = "";
      callbacksRef.current.onVisibleRangeChange?.(null);
      scheduleDraw();
      return;
    }

    if (fitChanged || prev.length === 0) {
      edgeLoadingEnabledRef.current = false;
      viewportRef.current = { from: 0, to: times.length - 1 };
    } else if (times.length !== prev.length) {
      const current = viewportRef.current;
      const visible = viewportCount(current);
      const prepended = prev.last === last && times.length > prev.length;
      const appended = prev.first === first && times.length > prev.length && prev.last !== last;
      if (dataRef.current.panes[0]?.intraday && current.from === 0 && current.to === prev.length - 1) {
        viewportRef.current = { from: 0, to: times.length - 1 };
      } else if (prepended) {
        const added = times.length - prev.length;
        viewportRef.current = { from: current.from + added, to: current.to + added };
      } else if (appended && prev.length - 1 - current.to <= 2) {
        viewportRef.current = { from: Math.max(0, times.length - visible), to: times.length - 1 };
      } else {
        viewportRef.current = current;
      }
      viewportRef.current = normalizeViewport(viewportRef.current, times.length);
    } else {
      viewportRef.current = normalizeViewport(viewportRef.current, times.length);
    }

    lastDataRef.current = { fitKey, length: times.length, first, last };
    emitVisibleRange();
    // 实时报价可能改变可见价格范围。鼠标停在原处时也要同步浮层里的横线读数。
    if (crosshairRef.current && tooltipState && panes.some((pane) => pane.intraday)) {
      updateCrosshair(tooltipState.x, tooltipState.y);
    }
    scheduleDraw();
  }, [times, fitKey, cachedSeries]);

  useEffect(() => {
    scheduleDraw();
  }, [panes, cachedSeries, theme, sessionAxis]);

  const pointFromEvent = (event: Pick<MouseEvent, "clientX" | "clientY">) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return { x: 0, y: 0 };
    const { width, height } = sizeRef.current;
    return { x: (event.clientX - rect.left) * width / rect.width, y: (event.clientY - rect.top) * height / rect.height };
  };

  const paneForY = (y: number) => {
    const layout = layoutsRef.current.find((pane) => y >= pane.y && y <= pane.y + pane.height);
    return layout?.id ?? null;
  };

  const candleAt = ({ x, y }: ChartPoint) => {
    const current = dataRef.current;
    const candles = current.series.find((item) => item.type === "candlestick");
    if (!candles || current.times.length === 0) return null;
    const layouts = layoutsRef.current.length > 0
      ? layoutsRef.current
      : buildPaneLayouts(sizeRef.current.width, sizeRef.current.height, current.panes);
    const pane = layouts.find((item) => item.id === candles?.paneId);
    if (!pane || x < pane.x || x >= pane.axisX ||
        y < pane.y + pane.legendHeight || y >= pane.y + pane.height) return null;
    const mapper = createXMapper(pane, normalizeViewport(viewportRef.current, current.times.length));
    return candles.points[Math.round(mapper.xToIndex(x))]?.time ?? null;
  };

  const paneValueForY = (paneId: string | null, y: number) => {
    const current = dataRef.current;
    if (!paneId || current.times.length === 0) return null;
    const layout = layoutsRef.current.find((pane) => pane.id === paneId);
    if (!layout) return null;
    let range = paneRangesRef.current.get(paneId);
    if (!range) {
      const viewport = normalizeViewport(viewportRef.current, current.times.length);
      const from = clamp(Math.floor(viewport.from), 0, current.times.length - 1);
      const to = clamp(Math.ceil(viewport.to), 0, current.times.length - 1);
      const pane = current.panes.find((candidate) => candidate.id === paneId) ?? layout;
      range = visiblePaneRange(current.series, pane, from, to);
    }
    const bounds = paddedBounds(layout);
    const clampedY = clamp(y, bounds.top, bounds.bottom);
    const ratio = 1 - (clampedY - bounds.top) / bounds.height;
    return range.min + ratio * (range.max - range.min);
  };

  const maybeVibrateTouchCrosshair = (index: number) => {
    if (!enableTouchCrosshairHaptics || typeof navigator.vibrate !== "function") return;
    if (typeof window.matchMedia !== "function") return;
    if (!window.matchMedia("(orientation: landscape)").matches) return;
    if (lastHapticCrosshairIndexRef.current === index) return;
    if (lastHapticCrosshairIndexRef.current == null) {
      lastHapticCrosshairIndexRef.current = index;
      return;
    }
    lastHapticCrosshairIndexRef.current = index;
    const now = window.performance.now();
    if (now - lastHapticAtRef.current < TOUCH_CROSSHAIR_HAPTIC_MIN_INTERVAL_MS) return;
    lastHapticAtRef.current = now;
    navigator.vibrate(TOUCH_CROSSHAIR_HAPTIC_MS);
  };

  const updateCrosshair = (x: number, y: number, options?: { haptic?: boolean; showTooltip?: boolean }) => {
    const current = dataRef.current;
    if (current.times.length === 0 || layoutsRef.current.length === 0) {
      clearCrosshair();
      return;
    }
    const mapper = createXMapper(layoutsRef.current[0], normalizeViewport(viewportRef.current, current.times.length));
    const index = clamp(Math.round(mapper.xToIndex(x)), 0, current.times.length - 1);
    if (current.sessionAxis) {
      const intraday = current.panes.find((pane) => pane.intraday)?.intraday;
      const ids = intraday?.priceSeriesIds ?? (intraday ? [intraday.priceSeriesId] : []);
      if (ids.length && !current.series.some((item) => ids.includes(item.id) && item.points[index])) {
        clearCrosshair();
        return;
      }
    }
    const paneId = paneForY(y);
    // 在事件/动画帧内预先测量堆叠容器上下余量，避免 render 期间调用 getBoundingClientRect 触发强制回流。
    const container = containerRef.current;
    if (stacked && container?.parentElement) {
      const { height } = sizeRef.current;
      const top = container.getBoundingClientRect().top;
      const frame = container.parentElement.getBoundingClientRect();
      stackedMarginsRef.current = {
        above: y + top - Math.max(0, frame.top, top),
        below: Math.min(window.innerHeight, frame.bottom, top + height) - (top + y),
      };
    } else {
      stackedMarginsRef.current = null;
    }
    const next = { index, time: current.times[index], paneId, paneValue: paneValueForY(paneId, y), x, y };
    crosshairRef.current = {
      index: next.index,
      time: next.time,
      paneId: next.paneId,
      y,
      showReadout: options?.showTooltip !== false,
    };
    if (options?.showTooltip === false) setTooltipState(null);
    else setTooltipState(next);
    if (options?.haptic) maybeVibrateTouchCrosshair(index);
  };

  const startPinch = () => {
    lastTapRef.current = null;
    const [[firstId, a], [secondId, b]] = activePointersRef.current;
    const center = midpoint(a, b);
    pinchRef.current = {
      pointerIds: [firstId, secondId],
      center,
      distance: Math.max(1, pointDistance(a, b)),
    };
    dragRef.current = null;
    clearCrosshair();
  };

  const discardStalePrimaryTouch = () => {
    // pointerdown 先于 touchstart 到达。若新的主指针到来时仍有旧指针，说明上一轮
    // 手势漏掉了结束事件，必须先丢弃残留状态，否则两根 map 记录会被误判为捏合。
    clearLongPressTimer();
    activePointersRef.current.clear();
    pinchRef.current = null;
    dragRef.current = null;
    inspectPointerIdRef.current = null;
    lastHapticCrosshairIndexRef.current = null;
    lastTapRef.current = null;
    suppressTouchClickRef.current = false;
    clearCrosshair();
  };

  const abandonPinch = () => {
    if (!pinchRef.current) return;
    pinchRef.current = null;
    clearCrosshair();
    if (activePointersRef.current.size >= 2) {
      // 旧捏合失效但仍有两根有效手指时，从当前指针重新建立捏合中心。
      startPinch();
      return;
    }
    const remaining = activePointersRef.current.size === 1
      ? activePointersRef.current.values().next().value
      : null;
    // 捏合结束后剩余的单指继续沿用图表平移手势，不应重新进入轻点/长按判定。
    dragRef.current = remaining ? { ...remaining, panning: true, tapStartedAt: null } : null;
  };

  const applyPinch = () => {
    const pinch = pinchRef.current;
    const layout = layoutsRef.current[0];
    if (!pinch || !layout) return;
    const a = activePointersRef.current.get(pinch.pointerIds[0]);
    const b = activePointersRef.current.get(pinch.pointerIds[1]);
    if (!a || !b) {
      // 某些 WebKit 取消指针时不会同时补发 pointerup。失效的捏合状态必须交还给剩余的单指，不能继续把移动当作缩放。
      abandonPinch();
      return;
    }
    const center = midpoint(a, b);
    const distance = Math.max(1, pointDistance(a, b));
    if (distance === pinch.distance && center.x === pinch.center.x && center.y === pinch.center.y) return;
    const viewport = zoomViewport(layout, viewportRef.current, dataRef.current.times.length, {
      startX: pinch.center.x, endX: center.x, scale: distance / pinch.distance, input: "pinch",
    });
    pinch.center = center;
    pinch.distance = distance;
    setViewport(viewport);
  };

  const handleWheel = (event: WheelEvent) => {
    const current = dataRef.current;
    if (current.times.length === 0 || layoutsRef.current.length === 0) return;
    if (stacked && !event.ctrlKey && Math.abs(event.deltaY) >= Math.abs(event.deltaX)) return;
    event.preventDefault();
    event.stopPropagation();
    const point = pointFromEvent(event);
    const viewport = normalizeViewport(viewportRef.current, current.times.length);
    const layout = layoutsRef.current[0];
    const deltaUnit = event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? Math.max(1, sizeRef.current.height)
        : 1;
    const deltaX = event.deltaX * deltaUnit;
    const deltaY = event.deltaY * deltaUnit;
    if (Math.abs(deltaX) > Math.abs(deltaY) && !event.ctrlKey) {
      const horizontalBars = deltaX / createXMapper(layout, viewport).spacing;
      setViewport({ from: viewport.from + horizontalBars, to: viewport.to + horizontalBars });
      updateCrosshair(point.x, point.y);
      return;
    }
    const scale = Math.exp(-clamp(deltaY, -180, 180) * 0.0022);
    setViewport(zoomViewport(layout, viewport, current.times.length, { startX: point.x, scale, input: "wheel" }));
    updateCrosshair(point.x, point.y);
  };
  wheelHandlerRef.current = handleWheel;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const listener = (event: WheelEvent) => wheelHandlerRef.current(event);
    canvas.addEventListener("wheel", listener, { passive: false });
    return () => canvas.removeEventListener("wheel", listener);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // 单指纵向滑动交给原生滚动，双指缩放和读数查看由图表处理。
    const resetOrphanedGesture = () => {
      clearLongPressTimer();
      activePointersRef.current.clear();
      pinchRef.current = null;
      dragRef.current = null;
      inspectPointerIdRef.current = null;
      lastHapticCrosshairIndexRef.current = null;
      clearCrosshair();
      scheduleDraw();
    };
    const reconcileTouchState = (event: TouchEvent) => {
      const activeCount = activePointersRef.current.size;
      const hasOrphanedPinch = pinchRef.current != null || activeCount > 1;
      if (event.type === "touchstart" && event.touches.length === 1 && activeCount > 0 &&
          (hasOrphanedPinch || !dragRef.current)) {
        // 上一轮手势漏掉 pointerup/cancel 时，新的一指不能继承残留的捏合状态。
        resetOrphanedGesture();
      } else if ((event.type === "touchend" || event.type === "touchcancel") && event.touches.length === 0 && activeCount > 0) {
        // 某些 WebKit 路径只发 touchend，补一次清理，避免下一次单指继承残留指针。
        window.setTimeout(() => {
          if (activePointersRef.current.size > 0) resetOrphanedGesture();
        }, 0);
      }
    };
    const preventChartGestureDefault = (event: TouchEvent) => {
      reconcileTouchState(event);
      if (!event.cancelable) return;
      if (event.targetTouches.length > 1 || inspectPointerIdRef.current != null || dragRef.current?.panning) {
        event.preventDefault();
        return;
      }
      // touchmove 先于 React 的 pointermove 到达。明确识别横向单指拖动后，
      // 立即交给图表，避免浏览器把斜向起手判成纵向滚动并取消指针。
      const drag = dragRef.current;
      const touch = event.targetTouches[0];
      if (!drag || drag.pointerType !== "touch" || drag.panning || !touch) return;
      const point = pointFromEvent(touch);
      const dx = point.x - drag.x;
      const dy = point.y - drag.y;
      if (Math.hypot(dx, dy) <= TOUCH_PAN_THRESHOLD_PX || Math.abs(dy) > Math.abs(dx)) return;
      clearLongPressTimer();
      lastTapRef.current = null;
      clearCrosshair();
      dragRef.current = { ...drag, panning: true, tapStartedAt: null };
      event.preventDefault();
      scheduleDraw();
    };
    const finishTouch = (event: TouchEvent) => {
      reconcileTouchState(event);
      if (!suppressTouchClickRef.current) return;
      suppressTouchClickRef.current = false;
      // 取消 touchend 的默认行为，避免 WebKit 生成落到新弹窗上的合成 click。
      if (event.cancelable) event.preventDefault();
    };
    canvas.addEventListener("touchstart", preventChartGestureDefault, { passive: false });
    canvas.addEventListener("touchmove", preventChartGestureDefault, { passive: false });
    canvas.addEventListener("touchend", finishTouch, { passive: false });
    canvas.addEventListener("touchcancel", preventChartGestureDefault, { passive: false });
    return () => {
      canvas.removeEventListener("touchstart", preventChartGestureDefault);
      canvas.removeEventListener("touchmove", preventChartGestureDefault);
      canvas.removeEventListener("touchend", finishTouch);
      canvas.removeEventListener("touchcancel", preventChartGestureDefault);
    };
  }, []);

  const hasReadout = tooltipState !== null;
  useEffect(() => {
    if (!hasReadout) return;
    const dismissOutside = (event: Event) => {
      if (!lastTapRef.current || event.target === canvasRef.current) return;
      dismissTap();
      scheduleDraw();
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    return () => document.removeEventListener("pointerdown", dismissOutside, true);
  }, [hasReadout]);

  const handleTouchTap = (point: ChartPoint, at: number, clientPoint: ChartPoint) => {
    const previous = lastTapRef.current;
    const candleTime = onCandleDoubleClick ? candleAt(point) : null;
    // 手机的两次轻点可能只产生两个 click。手指在密集的日 K 上略有偏移时，打开第一次选中的日期。
    if (onCandleDoubleClick && candleTime != null && previous?.candleTime != null &&
        at - previous.at <= TOUCH_DOUBLE_TAP_MS && pointDistance(clientPoint, previous.clientPoint) <= TOUCH_DOUBLE_TAP_RADIUS_PX) {
      dismissTap();
      suppressTouchClickRef.current = true;
      clickGuardRef.current = { x: clientPoint.x, y: clientPoint.y, until: window.performance.now() + TOUCH_CLICK_GUARD_MS };
      lastTouchDoubleTapAtRef.current = window.performance.now();
      canvasRef.current?.focus({ preventScroll: true });
      onCandleDoubleClick(previous.candleTime);
      return;
    }
    updateCrosshair(point.x, point.y);
    lastTapRef.current = crosshairRef.current ? { point, clientPoint, at, candleTime } : null;
  };

  const finishPointer = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const pointers = activePointersRef.current;
    // pointerup 后浏览器还会发送 lostpointercapture，只交接一次。
    const pointer = pointers.get(event.pointerId);
    if (!pointer) {
      if (pinchRef.current?.pointerIds.some((pointerId) => !pointers.has(pointerId))) {
        abandonPinch();
        scheduleDraw();
      }
      return;
    }
    const endedPinch = pinchRef.current?.pointerIds.includes(event.pointerId);
    if (endedPinch) {
      if (event.type === "pointerup") {
        pointers.set(event.pointerId, { ...pointFromEvent(event), pointerType: event.pointerType, pointerId: event.pointerId });
      }
      applyPinch();
    }
    pointers.delete(event.pointerId);
    clearLongPressTimer();
    if (inspectPointerIdRef.current === event.pointerId) inspectPointerIdRef.current = null;
    if (pointer.pointerType === "touch") {
      const drag = dragRef.current;
      const point = pointFromEvent(event);
      const clientPoint = { x: event.clientX, y: event.clientY };
      const now = window.performance.now();
      const doubleTapCandidate = lastTapRef.current?.candleTime != null &&
        now - lastTapRef.current.at <= TOUCH_DOUBLE_TAP_MS &&
        pointDistance(clientPoint, lastTapRef.current.clientPoint) <= TOUCH_DOUBLE_TAP_RADIUS_PX;
      if (event.type === "pointerup" && drag?.tapStartedAt != null && !pointers.size &&
          now - drag.tapStartedAt < TOUCH_LONG_PRESS_MS &&
          (pointDistance(point, drag) <= TOUCH_PAN_THRESHOLD_PX || doubleTapCandidate)) {
        handleTouchTap(point, now, clientPoint);
        if (suppressTouchClickRef.current) event.preventDefault();
      } else {
        suppressTouchClickRef.current = false;
        lastTapRef.current = null;
        clearCrosshair();
      }
    } else if (event.type === "pointercancel") clearCrosshair();
    lastHapticCrosshairIndexRef.current = null;
    if (endedPinch) {
      pinchRef.current = null;
      if (pointers.size >= 2) startPinch();
      else {
        const remaining = pointers.values().next().value;
        // 捏合结束后剩余的单指继续沿用图表平移手势。
        dragRef.current = remaining ? { ...remaining, panning: true, tapStartedAt: null } : null;
      }
    } else if (!pointers.size) {
      dragRef.current = null;
      setIsDraggingCursor(false);
    }
    scheduleDraw();
  };

  const finishLostPointerCapture = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType !== "touch") {
      finishPointer(event);
      return;
    }
    // 正常情况下 pointerup/pointercancel 会先清理。只在下一轮仍残留时回收漏掉的触摸指针。
    window.setTimeout(() => {
      if (!activePointersRef.current.has(event.pointerId)) return;
      activePointersRef.current.delete(event.pointerId);
      clearLongPressTimer();
      if (inspectPointerIdRef.current === event.pointerId) inspectPointerIdRef.current = null;
      if (pinchRef.current?.pointerIds.some((pointerId) => !activePointersRef.current.has(pointerId))) {
        abandonPinch();
      } else if (activePointersRef.current.size === 0) {
        dragRef.current = null;
        setIsDraggingCursor(false);
        lastTapRef.current = null;
        clearCrosshair();
      }
      scheduleDraw();
    }, 0);
  };

  const tooltipContent = tooltipState && renderTooltip ? renderTooltip(tooltipState) : null;
  let tooltipStyle: CSSProperties | undefined;
  if (tooltipState && tooltipContent) {
    const { width, height } = sizeRef.current;
    const { x, y } = tooltipState;
    const above = stackedMarginsRef.current?.above ?? y;
    const below = stackedMarginsRef.current?.below ?? height - y;
    const flipX = x > width - 220 && x > width / 2;
    const flipY = below < 150 && above > below;
    tooltipStyle = {
      left: flipX ? x - 12 : x + 12,
      maxWidth: "min(14rem, calc(100% - 1rem))",
      top: flipY ? y - 12 : y + 12,
      transform: `translate(${flipX ? "-100%" : "0"}, ${flipY ? "-100%" : "0"})`,
    };
  }

  return (
    <div ref={containerRef} className={["native-stock-chart", className].filter(Boolean).join(" ")}
      style={{
        minWidth: 0, position: "relative", height: stackedHeight,
        flex: stacked ? "none" : undefined,
      }}>
      <canvas
        ref={canvasRef}
        title={interactionHint}
        aria-label={interactionHint}
        tabIndex={onCandleDoubleClick ? -1 : undefined}
        className="native-stock-chart-canvas absolute inset-0 block h-full w-full"
        style={{ cursor: isDraggingCursor ? "grabbing" : "crosshair", touchAction: "pan-y" }}
        onContextMenu={(event) => event.preventDefault()}
        onDoubleClick={(event) => {
          if (!onCandleDoubleClick || event.button !== 0) return;
          // 触摸双击已经由 pointerup 打开弹窗，部分浏览器随后还会补发 dblclick。
          // 只抑制这一小段时间内的重复事件，避免误伤触控设备上的桌面鼠标双击。
          if (lastTouchDoubleTapAtRef.current > 0 &&
              window.performance.now() - lastTouchDoubleTapAtRef.current <= TOUCH_CLICK_GUARD_MS) return;
          const time = candleAt(pointFromEvent(event));
          if (time != null) {
            event.currentTarget.focus({ preventScroll: true });
            onCandleDoubleClick(time);
          }
        }}
        onPointerDown={(event) => {
          if (event.pointerType === "touch" && event.isPrimary && activePointersRef.current.size > 0) {
            discardStalePrimaryTouch();
          }
          suppressTouchClickRef.current = false;
          if (event.pointerType !== "touch") lastTapRef.current = null;
          if (dataRef.current.times.length === 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const point = { ...pointFromEvent(event), pointerType: event.pointerType, pointerId: event.pointerId };
          const previousTap = lastTapRef.current;
          const now = window.performance.now();
          const clientPoint = { x: event.clientX, y: event.clientY };
          if (event.pointerType === "touch" && onCandleDoubleClick && previousTap?.candleTime != null &&
              now - previousTap.at <= TOUCH_DOUBLE_TAP_MS && pointDistance(clientPoint, previousTap.clientPoint) <= TOUCH_DOUBLE_TAP_RADIUS_PX) {
            // 在第二次触摸按下时先拦截 touchend，避免浏览器在弹窗打开后补发兼容 click。
            suppressTouchClickRef.current = true;
          }
          activePointersRef.current.set(event.pointerId, point);
          if (pinchRef.current && pinchRef.current.pointerIds.some(id => !activePointersRef.current.has(id))) {
            abandonPinch();
          }
          if (pinchRef.current) return;
          if (activePointersRef.current.size >= 2) {
            clearLongPressTimer();
            inspectPointerIdRef.current = null;
            lastHapticCrosshairIndexRef.current = null;
            startPinch();
            scheduleDraw();
            return;
          }
          dragRef.current = { ...point, panning: false, tapStartedAt: event.pointerType === "touch" ? now : null };
          if (event.pointerType === "touch") {
            // 轻点时立即显示指示线，长按仍会切换到可跟手查看模式。
            updateCrosshair(point.x, point.y, { showTooltip: false });
            startTouchInspectTimer(event.pointerId);
          } else {
            updateCrosshair(point.x, point.y);
          }
          scheduleDraw();
        }}
        onPointerMove={(event) => {
          if (event.pointerType !== "touch") event.preventDefault();
          const pointers = activePointersRef.current;
          const active = pointers.has(event.pointerId);
          if (!active && (pointers.size || event.pointerType === "touch")) return;
          const point = { ...pointFromEvent(event), pointerType: event.pointerType, pointerId: event.pointerId };
          if (active) pointers.set(event.pointerId, point);
          if (pinchRef.current && pinchRef.current.pointerIds.some(id => !pointers.has(id))) {
            abandonPinch();
          }
          if (pinchRef.current) {
            scheduleDraw();
            return;
          }
          if (inspectPointerIdRef.current === event.pointerId) {
            updateCrosshair(point.x, point.y, { haptic: true });
            scheduleDraw();
            return;
          }
          const drag = dragRef.current;
          if (event.pointerType === "touch" && !drag) return;
          // 触摸指针可能在系统接管滚动时先收到 pointercancel，再收到另一根手指的事件。
          // 防止沿用已取消手指的起点，把后续单指移动误判成缩放或拖动。
          if (event.pointerType === "touch" && drag && drag.pointerId !== event.pointerId) {
            if (pointers.size === 1) {
              clearCrosshair();
              dragRef.current = { ...point, panning: true, tapStartedAt: null };
              scheduleDraw();
            }
            return;
          }
          if (drag?.pointerType === "touch" && !drag.panning) {
            const dx = point.x - drag.x;
            const dy = point.y - drag.y;
            const distance = Math.hypot(dx, dy);
            // 慢慢起拖也要尽早取消长按，平移和原生滚动仍等方向明确后开始。
            if (distance >= TOUCH_LONG_PRESS_SLOP_PX) clearLongPressTimer();
            if (distance <= TOUCH_PAN_THRESHOLD_PX) {
              // 轻点期间也让指示线跟随少量位移，避免必须长按才能看到读数。
              updateCrosshair(point.x, point.y, { showTooltip: false });
              scheduleDraw();
              return;
            }
            if (distance > TOUCH_PAN_THRESHOLD_PX && Math.abs(dy) > Math.abs(dx)) {
              lastTapRef.current = null;
              clearCrosshair();
              // 纵向手势交给页面滚动。若之后转为横向，下面的平移分支仍可接管。
              drag.tapStartedAt = null;
              scheduleDraw();
              return;
            }
          }
          const layout = layoutsRef.current[0];
          if (drag && layout && dataRef.current.times.length) {
            const viewport = viewportRef.current;
            const deltaBars = (drag.x - point.x) / createXMapper(layout, viewport).spacing;
            // 平移开始后隐藏按下位置的指示线，避免它看起来像被固定住。
            if (!drag.panning) {
              clearCrosshair();
              setIsDraggingCursor(true);
            }
            dragRef.current = { ...point, panning: true, tapStartedAt: null };
            setViewport({ from: viewport.from + deltaBars, to: viewport.to + deltaBars });
          }
          if (event.pointerType !== "touch") {
            lastTapRef.current = null;
            pendingHoverRef.current = { x: point.x, y: point.y };
          }
          scheduleDraw();
        }}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        onLostPointerCapture={finishLostPointerCapture}
        onPointerLeave={() => {
          pendingHoverRef.current = null;
          if (!lastTapRef.current && !dragRef.current && activePointersRef.current.size === 0) {
            clearCrosshair();
            scheduleDraw();
          }
        }}
      />
      {tooltipContent ? (
        <div className="pointer-events-none absolute z-20 w-max" style={tooltipStyle}>
          {tooltipContent}
        </div>
      ) : null}
    </div>
  );
}
export type { NativeCandlePoint, NativeChartPane, NativeChartSeries, NativeChartTheme, NativeChartTooltipState, NativeChartViewport, NativeCrosshairState, NativeCrosshairValueState, NativeHistogramPoint, NativeLinePoint, NativeVisibleRange } from "@/components/charts/native/types";
