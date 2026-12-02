import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { TIME_AXIS_HEIGHT } from "@/components/charts/native/constants";
import type { NativeChartPane } from "@/components/charts/native/types";

const COMPACT_VIEWPORT = "(max-width: 1023px), (pointer: coarse)";
const SHORT_LANDSCAPE = "(orientation: landscape) and (max-height: 560px)";
const PRICE_HEIGHT = 340;
const LANDSCAPE_PRICE_HEIGHT = 200;
const MIN_PRICE_HEIGHT = 144;
const VOLUME_HEIGHT = 112;
const MIN_VOLUME_HEIGHT = 64;
const INDICATOR_HEIGHT = 152;

function subscribeViewport(notify: () => void) {
  const queries = [COMPACT_VIEWPORT, SHORT_LANDSCAPE].map(query => window.matchMedia(query));
  queries.forEach(query => query.addEventListener("change", notify));
  return () => queries.forEach(query => query.removeEventListener("change", notify));
}

function mobilePriceHeight() {
  if (!window.matchMedia(COMPACT_VIEWPORT).matches) return 0;
  return window.matchMedia(SHORT_LANDSCAPE).matches ? LANDSCAPE_PRICE_HEIGHT : PRICE_HEIGHT;
}

export function useMobileKLineLayout(panes: NativeChartPane[]) {
  const priceHeight = useSyncExternalStore(subscribeViewport, mobilePriceHeight);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewportHeight, setViewportHeight] = useState(0);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!priceHeight || !viewport) return;
    // 横屏自选股和大屏触控布局有独立滚动区，竖屏则让整页自然增长。
    const measure = () => setViewportHeight(getComputedStyle(viewport).overflowY === "auto" ? viewport.clientHeight : 0);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [priceHeight]);

  const layout = useMemo(() => {
    if (!priceHeight) return { panes, height: undefined };
    const available = viewportHeight - TIME_AXIS_HEIGHT;
    const volume = viewportHeight
      ? Math.min(VOLUME_HEIGHT, Math.max(MIN_VOLUME_HEIGHT, Math.round(available * 0.25)))
      : VOLUME_HEIGHT;
    const hasVolume = panes.some(pane => pane.id === "volume");
    const price = viewportHeight ? Math.max(MIN_PRICE_HEIGHT, available - (hasVolume ? volume : 0)) : priceHeight;
    // 画布总高与权重使用同一组像素值，增删副图只改变总高。
    const stacked = panes.map(pane => ({
      ...pane,
      heightWeight: pane.id === "price" ? price : pane.id === "volume" ? volume : INDICATOR_HEIGHT,
      reserveLegendSpace: pane.id !== "price",
    }));
    const height = stacked.reduce((sum, pane) => sum + pane.heightWeight, TIME_AXIS_HEIGHT);
    return { panes: stacked, height };
  }, [panes, priceHeight, viewportHeight]);
  return { ...layout, viewportRef };
}
