import { getMessages, i18n, type AppLanguage } from "@/i18n";
import { followInternalLink, pathForPage } from "@/lib/routes";
import type { Page } from "@/types/ui";
import {
  BookOpen,
  BriefcaseBusiness,
  Clock,
  Home,
  LineChart,
  MessageSquareText,
  Radar,
  Star,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";

export const QUICK_NAV_CANDIDATES: readonly Page[] = [
  "overview",
  "watchlist",
  "portfolio",
  "earnings",
  "knowledge",
  "scheduler",
  "quant",
];

export const MAX_QUICK_TABS = 4;

const NAV_INSET = 4;
const DRAG_THRESHOLD_PX = 5;
const RELEASE_VERTICAL_TOLERANCE = 56;

interface QuickNavSpec {
  id: Page;
  href: string;
  label: string;
  icon: ReactNode;
}

interface DragGesture {
  pointerId: number;
  startX: number;
  anchorOffset: number;
  lastOffset: number;
  slotWidth: number;
  maxOffset: number;
  count: number;
  rect: DOMRect;
  rtl: boolean;
  moved: boolean;
  hoveredIndex: number;
  rafId: number;
  pendingOffset: number;
  pendingPointerPct: number;
  detachWindowListeners: () => void;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function rubberband(offset: number, min: number, max: number, limit: number) {
  if (offset < min) {
    const over = min - offset;
    return min - (over * limit * 0.42) / (limit + over * 0.42);
  }
  if (offset > max) {
    const over = offset - max;
    return max + (over * limit * 0.42) / (limit + over * 0.42);
  }
  return offset;
}

function quickNavIcon(id: Page): ReactNode {
  switch (id) {
    case "overview": return <Home strokeWidth={1.85} />;
    case "watchlist": return <Star strokeWidth={1.85} />;
    case "portfolio": return <BriefcaseBusiness strokeWidth={1.85} />;
    case "earnings": return <Radar strokeWidth={1.85} />;
    case "knowledge": return <BookOpen strokeWidth={1.85} />;
    case "scheduler": return <Clock strokeWidth={1.85} />;
    case "quant": return <LineChart strokeWidth={1.85} />;
    default: return <Home strokeWidth={1.85} />;
  }
}

function quickNavLabel(id: Page, language: AppLanguage): string {
  const primary = getMessages(language).shell.primary;
  const nav = i18n[language].nav;
  switch (id) {
    case "overview": return primary.today;
    case "watchlist": return primary.companies;
    case "portfolio": return primary.portfolio;
    case "earnings": return primary.earnings;
    case "knowledge": return primary.knowledge;
    case "scheduler": return primary.alerts;
    case "quant": return nav.quant[0];
    default: return nav[id as keyof typeof nav]?.[0] ?? id;
  }
}

/**
 * 移动端底部液态玻璃导航栏：
 * - 通透 iOS 液态玻璃材质（纯 CSS + GPU 合成，无 Canvas/SVG 离屏滤镜与 drop-shadow）
 * - 支持手指按住左右滑动切换（液态玻璃透镜抬升跟随 + 边缘橡皮筋回弹）及指针 hover 滑动高亮
 * - 拖拽期间临时挂载 window 级指针监听，避免触屏子元素隐式 capture 转移触发 lostpointercapture 中断手势
 */
export const MobileBottomNav = memo(function MobileBottomNav({
  canChat,
  chatOpen,
  chatTriggerRef,
  language,
  onNavigate,
  onOpenChat,
  page,
  refractWorkspace,
  tabSignature,
}: {
  canChat: boolean;
  chatOpen: boolean;
  chatTriggerRef?: RefObject<HTMLButtonElement | null>;
  language: AppLanguage;
  onNavigate: (page: Page) => void;
  onOpenChat: () => void;
  page: Page | null;
  refractWorkspace: boolean;
  tabSignature: string;
}) {
  const shell = getMessages(language).shell;
  const navRef = useRef<HTMLElement | null>(null);
  const indicatorRef = useRef<HTMLSpanElement | null>(null);
  const gestureRef = useRef<DragGesture | null>(null);
  const hoverRectRef = useRef<{ rect: DOMRect; rtl: boolean } | null>(null);
  const suppressNextClickRef = useRef(false);

  const quickTabs = useMemo<QuickNavSpec[]>(() => {
    if (!tabSignature) return [];
    const ids = tabSignature.split(",") as Page[];
    return ids.map((id) => ({
      id,
      href: pathForPage(id),
      label: quickNavLabel(id, language),
      icon: quickNavIcon(id),
    }));
  }, [language, tabSignature]);

  const quickTabsRef = useRef(quickTabs);
  quickTabsRef.current = quickTabs;
  const onNavigateRef = useRef(onNavigate);
  onNavigateRef.current = onNavigate;

  const sectionPage: Page | null = page === "company" ? "watchlist" : page;
  const activeIndex = sectionPage ? quickTabs.findIndex((item) => item.id === sectionPage) : -1;

  const setHoveredTabAttr = useCallback((index: number) => {
    const nav = navRef.current;
    if (!nav) return;
    const links = nav.querySelectorAll<HTMLElement>(".mobile-bottom-nav-tab");
    links.forEach((link, idx) => {
      if (idx === index) link.dataset.dragTarget = "true";
      else delete link.dataset.dragTarget;
    });
  }, []);

  const clearGestureVisuals = useCallback(() => {
    const nav = navRef.current;
    const indicator = indicatorRef.current;
    const gesture = gestureRef.current;
    if (gesture) {
      if (gesture.rafId) cancelAnimationFrame(gesture.rafId);
      gesture.detachWindowListeners();
      gestureRef.current = null;
    }
    if (nav) {
      delete nav.dataset.lifted;
      delete nav.dataset.dragging;
      nav.style.removeProperty("--lifted-index");
    }
    if (indicator) {
      indicator.style.transform = "";
    }
    setHoveredTabAttr(-1);
  }, [setHoveredTabAttr]);

  useEffect(() => clearGestureVisuals, [clearGestureVisuals, tabSignature, chatOpen]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    // iOS Safari 下在滑动期间阻止默认 touchmove，避免触发页面橡皮筋回弹或链接拖出。
    const onTouchMove = (event: TouchEvent) => {
      if (gestureRef.current && event.cancelable) event.preventDefault();
    };
    nav.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => nav.removeEventListener("touchmove", onTouchMove);
  }, [chatOpen, tabSignature]);

  const flushGestureFrame = useCallback(() => {
    const gesture = gestureRef.current;
    const nav = navRef.current;
    const indicator = indicatorRef.current;
    if (!gesture || !nav || !indicator) return;
    gesture.rafId = 0;

    const velocity = gesture.pendingOffset - gesture.lastOffset;
    gesture.lastOffset = gesture.pendingOffset;

    const stretch = clamp(Math.abs(velocity) * 0.0045, 0, 0.08);
    const sx = 1.1 + stretch;
    const sy = 1.18 - stretch * 0.4;
    const signedX = gesture.rtl ? -gesture.pendingOffset : gesture.pendingOffset;
    indicator.style.transform = `translate3d(${signedX.toFixed(2)}px, 0, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
    nav.style.setProperty("--pointer-x", `${gesture.pendingPointerPct.toFixed(1)}%`);

    const nextIndex = clamp(Math.round(gesture.pendingOffset / gesture.slotWidth), 0, gesture.count - 1);
    if (nextIndex !== gesture.hoveredIndex) {
      gesture.hoveredIndex = nextIndex;
      setHoveredTabAttr(nextIndex);
    }
  }, [setHoveredTabAttr]);

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (!event.isPrimary || event.button !== 0 || quickTabsRef.current.length === 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const nav = navRef.current;
    const indicator = indicatorRef.current;
    if (!nav || !indicator) return;
    const tabEl = (event.target as HTMLElement | null)?.closest<HTMLElement>(".mobile-bottom-nav-tab");
    if (!tabEl) return;

    const index = Number(tabEl.dataset.index);
    const count = quickTabsRef.current.length;
    if (!Number.isInteger(index) || index < 0 || index >= count) return;

    clearGestureVisuals();

    const rect = nav.getBoundingClientRect();
    const innerWidth = Math.max(rect.width - NAV_INSET * 2, 1);
    const slotWidth = innerWidth / count;
    const rtl = getComputedStyle(nav).direction === "rtl";
    const anchorOffset = index * slotWidth;
    const pointerPct = clamp(((event.clientX - rect.left) / Math.max(rect.width, 1)) * 100, 0, 100);

    suppressNextClickRef.current = false;

    const onWindowMove = (moveEvent: PointerEvent) => {
      const active = gestureRef.current;
      if (!active || moveEvent.pointerId !== active.pointerId) return;
      const dx = moveEvent.clientX - active.startX;
      if (!active.moved && Math.abs(dx) > DRAG_THRESHOLD_PX) {
        active.moved = true;
        nav.dataset.dragging = "true";
        delete nav.dataset.hovering;
      }
      if (!active.moved) return;

      const directionalDx = active.rtl ? -dx : dx;
      active.pendingOffset = rubberband(active.anchorOffset + directionalDx, 0, active.maxOffset, active.slotWidth * 0.65);
      active.pendingPointerPct = clamp(((moveEvent.clientX - active.rect.left) / Math.max(active.rect.width, 1)) * 100, 0, 100);
      if (!active.rafId) {
        active.rafId = requestAnimationFrame(flushGestureFrame);
      }
    };

    const finishFromWindow = (endEvent: PointerEvent | null, cancelled: boolean) => {
      const active = gestureRef.current;
      if (!active) return;
      if (endEvent && endEvent.pointerId !== active.pointerId) return;

      const { moved, rect: startRect, count: total, slotWidth: slot, anchorOffset: anchor, rtl: isRtl, maxOffset } = active;
      let finalOffset = active.pendingOffset;
      if (moved && endEvent) {
        // 直接按松手瞬间坐标结算，避免快速轻扫在下一帧 rAF 之前松手读到旧偏移。
        const dx = endEvent.clientX - active.startX;
        const directionalDx = isRtl ? -dx : dx;
        finalOffset = clamp(anchor + directionalDx, 0, maxOffset);
      }

      clearGestureVisuals();

      if (!moved) return;
      suppressNextClickRef.current = true;
      window.setTimeout(() => { suppressNextClickRef.current = false; }, 350);

      if (cancelled || !endEvent) return;
      const nearVertically = endEvent.clientY >= startRect.top - RELEASE_VERTICAL_TOLERANCE
        && endEvent.clientY <= startRect.bottom + RELEASE_VERTICAL_TOLERANCE;
      if (!nearVertically) return;

      const targetIndex = clamp(Math.round(finalOffset / slot), 0, total - 1);
      const target = quickTabsRef.current[targetIndex];
      if (target) onNavigateRef.current(target.id);
    };

    const onWindowUp = (upEvent: PointerEvent) => finishFromWindow(upEvent, false);
    const onWindowCancel = (cancelEvent: PointerEvent) => finishFromWindow(cancelEvent, true);
    const onWindowBlur = () => finishFromWindow(null, true);

    window.addEventListener("pointermove", onWindowMove, { passive: true });
    window.addEventListener("pointerup", onWindowUp);
    window.addEventListener("pointercancel", onWindowCancel);
    window.addEventListener("blur", onWindowBlur);

    gestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      anchorOffset,
      lastOffset: anchorOffset,
      slotWidth,
      maxOffset: slotWidth * (count - 1),
      count,
      rect,
      rtl,
      moved: false,
      hoveredIndex: index,
      rafId: 0,
      pendingOffset: anchorOffset,
      pendingPointerPct: pointerPct,
      detachWindowListeners() {
        window.removeEventListener("pointermove", onWindowMove);
        window.removeEventListener("pointerup", onWindowUp);
        window.removeEventListener("pointercancel", onWindowCancel);
        window.removeEventListener("blur", onWindowBlur);
      },
    };

    nav.dataset.lifted = "true";
    nav.style.setProperty("--lifted-index", String(index));
    nav.style.setProperty("--pointer-x", `${pointerPct.toFixed(1)}%`);
    setHoveredTabAttr(index);
  }, [clearGestureVisuals, flushGestureFrame, setHoveredTabAttr]);

  const handleHoverMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (gestureRef.current || (event.pointerType !== "mouse" && event.pointerType !== "pen")) return;
    const nav = navRef.current;
    const count = quickTabsRef.current.length;
    if (!nav || count === 0) return;
    const cached = hoverRectRef.current ?? {
      rect: nav.getBoundingClientRect(),
      rtl: getComputedStyle(nav).direction === "rtl",
    };
    hoverRectRef.current = cached;
    const { rect, rtl } = cached;
    const innerWidth = Math.max(rect.width - NAV_INSET * 2, 1);
    const relX = rtl ? rect.right - NAV_INSET - event.clientX : event.clientX - rect.left - NAV_INSET;
    const slotIndex = clamp(Math.floor((relX / innerWidth) * count), 0, count - 1);
    const pointerPct = clamp(((event.clientX - rect.left) / Math.max(rect.width, 1)) * 100, 0, 100);
    nav.dataset.hovering = "true";
    nav.style.setProperty("--hover-index", String(slotIndex));
    nav.style.setProperty("--pointer-x", `${pointerPct.toFixed(1)}%`);
  }, []);

  const handlePointerEnter = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const nav = navRef.current;
    if (!nav || (event.pointerType !== "mouse" && event.pointerType !== "pen")) return;
    hoverRectRef.current = {
      rect: nav.getBoundingClientRect(),
      rtl: getComputedStyle(nav).direction === "rtl",
    };
  }, []);

  const handlePointerLeave = useCallback(() => {
    hoverRectRef.current = null;
    const nav = navRef.current;
    if (nav) delete nav.dataset.hovering;
  }, []);

  if (chatOpen || (quickTabs.length === 0 && !canChat)) return null;

  const refraction = refractWorkspace ? undefined : "off";
  const chatLabel = shell.mobileChatButton;

  return (
    <div
      className="mobile-bottom-nav-shell"
      data-glisse-refraction={refraction}
    >
      <div className="mobile-bottom-nav-dock">
        {quickTabs.length > 0 ? (
          <nav
            aria-label={shell.bottomNavigation}
            className="mobile-bottom-nav-tabs"
            data-glisse-refraction={refraction}
            data-has-active={activeIndex >= 0 ? "true" : "false"}
            onDragStart={(event) => event.preventDefault()}
            onPointerDown={handlePointerDown}
            onPointerEnter={handlePointerEnter}
            onPointerLeave={handlePointerLeave}
            onPointerMove={handleHoverMove}
            ref={navRef}
            style={{
              "--tab-count": quickTabs.length,
              "--active-index": Math.max(activeIndex, 0),
            } as CSSProperties}
          >
            <span aria-hidden="true" className="mobile-bottom-nav-hover" />
            <span aria-hidden="true" className="mobile-bottom-nav-indicator" ref={indicatorRef} />
            {quickTabs.map((item, index) => {
              const active = item.id === sectionPage;
              return (
                <a
                  aria-current={active ? "page" : undefined}
                  className="mobile-bottom-nav-tab"
                  data-active={active ? "true" : undefined}
                  data-index={index}
                  draggable={false}
                  href={item.href}
                  key={item.id}
                  onClick={(event) => {
                    if (suppressNextClickRef.current) {
                      event.preventDefault();
                      suppressNextClickRef.current = false;
                      return;
                    }
                    followInternalLink(event, () => onNavigate(item.id));
                  }}
                >
                  <span aria-hidden="true" className="mobile-bottom-nav-icon">
                    {item.icon}
                  </span>
                  <span className="mobile-bottom-nav-label">{item.label}</span>
                </a>
              );
            })}
          </nav>
        ) : null}
        {canChat ? (
          <button
            aria-expanded={chatOpen}
            aria-label={chatLabel}
            className="mobile-bottom-nav-chat"
            data-glisse-refraction={refraction}
            onClick={onOpenChat}
            ref={chatTriggerRef}
            title={chatLabel}
            type="button"
          >
            <MessageSquareText aria-hidden="true" strokeWidth={1.9} />
          </button>
        ) : null}
      </div>
    </div>
  );
});
