import { EDGE_LOAD_THRESHOLD, TOUCH_CROSSHAIR_HAPTIC_MIN_INTERVAL_MS, TOUCH_CROSSHAIR_HAPTIC_MS, TOUCH_LONG_PRESS_MS, TOUCH_PAN_THRESHOLD_PX } from "@/components/charts/native/constants";
import { drawChart } from "@/components/charts/native/drawing";
import { cacheSeries, clamp, createXMapper, midpoint, normalizeViewport, paddedBounds, pointDistance, viewportCount, visiblePaneRange, zoomViewport } from "@/components/charts/native/geometry";
import { type ChartPoint, type NativeChartTooltipState, type NativeChartViewport, type NativeCrosshairState, type NativeStockChartProps, type PaneLayout, type PinchState } from "@/components/charts/native/types";
import type { CSSProperties, PointerEvent } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

type ChartPointer = ChartPoint & { pointerType: string };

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
  const dragRef = useRef<(ChartPointer & { panning: boolean }) | null>(null);
  const activePointersRef = useRef(new Map<number, ChartPointer>());
  const pinchRef = useRef<PinchState | null>(null);
  const inspectPointerIdRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const layoutsRef = useRef<PaneLayout[]>([]);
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

  function clearLongPressTimer() {
    if (longPressTimerRef.current == null) return;
    window.clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = null;
  }

  function startTouchInspectTimer(pointerId: number, point: ChartPoint) {
    clearLongPressTimer();
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      if (!activePointersRef.current.has(pointerId) || activePointersRef.current.size !== 1) return;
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const prev = lastDataRef.current;
    const first = times[0];
    const last = times[times.length - 1];
    const fitChanged = prev.fitKey !== fitKey;
    if (fitChanged) {
      crosshairRef.current = null;
      setTooltipState(null);
    }
    if (times.length === 0) {
      viewportRef.current = { from: 0, to: 0 };
      crosshairRef.current = null;
      setTooltipState(null);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [times, fitKey, cachedSeries]);

  useEffect(() => {
    scheduleDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
    const pane = layoutsRef.current.find((item) => item.id === candles?.paneId);
    if (!candles || !pane || x < pane.x || x >= pane.axisX ||
        y < pane.y + pane.legendHeight || y >= pane.y + pane.height) return null;
    const mapper = createXMapper(pane, normalizeViewport(viewportRef.current, current.times.length));
    return candles.points[Math.round(mapper.xToIndex(x))]?.time ?? null;
  };

  const paneValueForY = (paneId: string | null, y: number) => {
    const current = dataRef.current;
    if (!paneId || current.times.length === 0) return null;
    const layout = layoutsRef.current.find((pane) => pane.id === paneId);
    if (!layout) return null;
    const viewport = normalizeViewport(viewportRef.current, current.times.length);
    const from = clamp(Math.floor(viewport.from), 0, current.times.length - 1);
    const to = clamp(Math.ceil(viewport.to), 0, current.times.length - 1);
    const pane = current.panes.find((candidate) => candidate.id === paneId) ?? layout;
    const range = visiblePaneRange(current.series, pane, from, to);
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

  const updateCrosshair = (x: number, y: number, options?: { haptic?: boolean }) => {
    const current = dataRef.current;
    if (current.times.length === 0 || layoutsRef.current.length === 0) {
      setTooltipState(null);
      return;
    }
    const mapper = createXMapper(layoutsRef.current[0], normalizeViewport(viewportRef.current, current.times.length));
    const index = clamp(Math.round(mapper.xToIndex(x)), 0, current.times.length - 1);
    if (current.sessionAxis) {
      const intraday = current.panes.find((pane) => pane.intraday)?.intraday;
      const ids = intraday?.priceSeriesIds ?? (intraday ? [intraday.priceSeriesId] : []);
      if (ids.length && !current.series.some((item) => ids.includes(item.id) && item.points[index])) {
        crosshairRef.current = null;
        setTooltipState(null);
        return;
      }
    }
    const paneId = paneForY(y);
    const next = { index, time: current.times[index], paneId, paneValue: paneValueForY(paneId, y), x, y };
    crosshairRef.current = { index: next.index, time: next.time, paneId: next.paneId, y };
    setTooltipState(next);
    if (options?.haptic) maybeVibrateTouchCrosshair(index);
  };

  const startPinch = () => {
    const [[firstId, a], [secondId, b]] = activePointersRef.current;
    const center = midpoint(a, b);
    pinchRef.current = {
      pointerIds: [firstId, secondId],
      center,
      distance: Math.max(1, pointDistance(a, b)),
    };
    dragRef.current = null;
    updateCrosshair(center.x, center.y);
  };

  const applyPinch = () => {
    const pinch = pinchRef.current;
    const layout = layoutsRef.current[0];
    if (!pinch || !layout) return;
    const a = activePointersRef.current.get(pinch.pointerIds[0]);
    const b = activePointersRef.current.get(pinch.pointerIds[1]);
    if (!a || !b) return;
    const center = midpoint(a, b);
    const distance = Math.max(1, pointDistance(a, b));
    if (distance === pinch.distance && center.x === pinch.center.x && center.y === pinch.center.y) return;
    const viewport = zoomViewport(layout, viewportRef.current, dataRef.current.times.length, {
      startX: pinch.center.x, endX: center.x, scale: distance / pinch.distance, input: "pinch",
    });
    pinch.center = center;
    pinch.distance = distance;
    setViewport(viewport);
    updateCrosshair(center.x, center.y);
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
    if (!stacked || !canvas) return;
    // 单指纵向滑动交给原生滚动，双指缩放和长按读数仍由图表处理。
    const preventChartGestureDefault = (event: TouchEvent) => {
      if (event.cancelable && (event.targetTouches.length > 1 || inspectPointerIdRef.current != null || dragRef.current?.panning)) {
        event.preventDefault();
      }
    };
    canvas.addEventListener("touchstart", preventChartGestureDefault, { passive: false });
    canvas.addEventListener("touchmove", preventChartGestureDefault, { passive: false });
    return () => {
      canvas.removeEventListener("touchstart", preventChartGestureDefault);
      canvas.removeEventListener("touchmove", preventChartGestureDefault);
    };
  }, [stacked]);

  const finishPointer = (event: PointerEvent<HTMLCanvasElement>) => {
    const pointers = activePointersRef.current;
    // pointerup 后浏览器还会发送 lostpointercapture，只交接一次。
    if (!pointers.has(event.pointerId)) return;
    const endedPinch = pinchRef.current?.pointerIds.includes(event.pointerId);
    if (endedPinch) {
      if (event.type === "pointerup") {
        pointers.set(event.pointerId, { ...pointFromEvent(event), pointerType: event.pointerType });
      }
      applyPinch();
    }
    pointers.delete(event.pointerId);
    clearLongPressTimer();
    if (inspectPointerIdRef.current === event.pointerId) inspectPointerIdRef.current = null;
    lastHapticCrosshairIndexRef.current = null;
    if (endedPinch) {
      pinchRef.current = null;
      if (pointers.size >= 2) startPinch();
      else {
        const remaining = pointers.values().next().value;
        dragRef.current = remaining ? { ...remaining, panning: true } : null;
      }
    } else if (!pointers.size) {
      dragRef.current = null;
    }
    scheduleDraw();
  };

  const tooltipContent = tooltipState && renderTooltip ? renderTooltip(tooltipState) : null;
  let tooltipStyle: CSSProperties | undefined;
  if (tooltipState && tooltipContent) {
    const { width, height } = sizeRef.current;
    const { x, y } = tooltipState;
    let above = y;
    let below = height - y;
    const container = containerRef.current;
    if (stacked && container?.parentElement) {
      const top = container.getBoundingClientRect().top;
      const frame = container.parentElement.getBoundingClientRect();
      above = y + top - Math.max(0, frame.top, top);
      below = Math.min(window.innerHeight, frame.bottom, top + height) - (top + y);
    }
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
        flex: stacked ? "none" : undefined, touchAction: stacked ? "pan-y" : undefined,
      }}>
      <canvas
        ref={canvasRef}
        title={interactionHint}
        aria-label={interactionHint}
        tabIndex={onCandleDoubleClick ? -1 : undefined}
        className="native-stock-chart-canvas absolute inset-0 block h-full w-full"
        style={{ cursor: dragRef.current ? "grabbing" : "crosshair" }}
        onContextMenu={(event) => event.preventDefault()}
        onDoubleClick={(event) => {
          if (!onCandleDoubleClick || event.button !== 0) return;
          const time = candleAt(pointFromEvent(event));
          if (time != null) {
            event.currentTarget.focus({ preventScroll: true });
            onCandleDoubleClick(time);
          }
        }}
        onPointerDown={(event) => {
          if (!stacked || event.pointerType !== "touch") event.preventDefault();
          if (dataRef.current.times.length === 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const point = { ...pointFromEvent(event), pointerType: event.pointerType };
          activePointersRef.current.set(event.pointerId, point);
          if (pinchRef.current) return;
          if (activePointersRef.current.size >= 2) {
            clearLongPressTimer();
            inspectPointerIdRef.current = null;
            lastHapticCrosshairIndexRef.current = null;
            startPinch();
            scheduleDraw();
            return;
          }
          dragRef.current = { ...point, panning: false };
          if (event.pointerType === "touch") {
            startTouchInspectTimer(event.pointerId, point);
          } else {
            updateCrosshair(point.x, point.y);
          }
          scheduleDraw();
        }}
        onPointerMove={(event) => {
          if (!stacked || event.pointerType !== "touch") event.preventDefault();
          const pointers = activePointersRef.current;
          const active = pointers.has(event.pointerId);
          if (!active && (pointers.size || event.pointerType === "touch")) return;
          const point = { ...pointFromEvent(event), pointerType: event.pointerType };
          if (active) pointers.set(event.pointerId, point);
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
          if (stacked && event.pointerType === "touch" && !drag) return;
          if (drag?.pointerType === "touch" && !drag.panning) {
            const dx = point.x - drag.x;
            const dy = point.y - drag.y;
            if (Math.hypot(dx, dy) <= TOUCH_PAN_THRESHOLD_PX) return;
            clearLongPressTimer();
            if (stacked && Math.abs(dy) > Math.abs(dx)) {
              dragRef.current = null;
              crosshairRef.current = null;
              setTooltipState(null);
              scheduleDraw();
              return;
            }
          }
          const layout = layoutsRef.current[0];
          if (drag && layout && dataRef.current.times.length) {
            const viewport = viewportRef.current;
            const deltaBars = (drag.x - point.x) / createXMapper(layout, viewport).spacing;
            dragRef.current = { ...point, panning: true };
            setViewport({ from: viewport.from + deltaBars, to: viewport.to + deltaBars });
          }
          updateCrosshair(point.x, point.y);
          scheduleDraw();
        }}
        onPointerUp={finishPointer}
        onPointerCancel={(event) => {
          finishPointer(event);
          if (stacked) {
            crosshairRef.current = null;
            setTooltipState(null);
          }
        }}
        onLostPointerCapture={finishPointer}
        onPointerLeave={() => {
          if (!dragRef.current && activePointersRef.current.size === 0) {
            crosshairRef.current = null;
            setTooltipState(null);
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
