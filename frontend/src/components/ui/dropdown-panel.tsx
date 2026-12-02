import { autoUpdate, computePosition, flip, hide, offset, shift, size } from "@floating-ui/dom";
import { useEffect, useLayoutEffect, useRef, type ComponentPropsWithoutRef, type RefObject } from "react";

import { cn } from "@/lib/utils";

type DropdownPanelProps = ComponentPropsWithoutRef<"div"> & {
  anchorRef: RefObject<HTMLElement | null>;
  maxHeight?: string;
  onDismiss: () => void;
};

export function DropdownPanel({ anchorRef, maxHeight = "16rem", onDismiss, inert, className, onMouseDown, ...props }: DropdownPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel) return;

    // 顶层绘制可越过滚动容器和抽屉的裁切，DOM 归属仍保留给表单和焦点管理。
    panel.showPopover?.();
    let mounted = true;
    const stop = autoUpdate(anchor, panel, () => {
      const style = getComputedStyle(document.documentElement);
      const inset = (side: string) => 6 + (parseFloat(style.getPropertyValue(`--safe-${side}`)) || 0);
      const padding = { top: inset("top"), right: inset("right"), bottom: inset("bottom"), left: inset("left") };
      void computePosition(anchor, panel, {
        placement: "bottom-start",
        strategy: "fixed",
        middleware: [
          offset(6), flip({ padding, crossAxis: false }), shift({ padding }),
          size({
            padding,
            apply({ availableHeight, availableWidth, rects }) {
              panel.style.width = `${Math.max(0, Math.min(rects.reference.width, availableWidth))}px`;
              panel.style.maxHeight = `min(${maxHeight}, ${Math.max(0, availableHeight)}px)`;
            },
          }),
          hide(),
        ],
      }).then(({ x, y, placement, middlewareData }) => {
        if (!mounted) return;
        Object.assign(panel.style, {
          left: `${x}px`, top: `${y}px`,
          transformOrigin: placement.startsWith("top") ? "bottom left" : "top left",
          visibility: middlewareData.hide?.referenceHidden ? "hidden" : "visible",
        });
      });
    });
    return () => {
      mounted = false;
      stop();
      panel.hidePopover?.();
    };
  }, [anchorRef, maxHeight]);

  useEffect(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel || inert) return;
    const owns = (event: Event) => {
      const path = event.composedPath();
      return path.includes(anchor) || path.includes(panel);
    };
    function dismissOutside(event: Event) {
      if (!owns(event)) onDismiss();
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing || !owns(event)) return;
      event.preventDefault();
      anchor?.focus({ preventScroll: true });
      onDismiss();
    }
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape, true);
    };
  }, [anchorRef, inert, onDismiss]);

  return (
    <div {...props} ref={panelRef} popover="manual" inert={inert}
      className={cn("invisible fixed inset-auto left-0 top-0 z-50 m-0 overflow-y-auto overscroll-contain", className)}
      onMouseDown={event => {
        onMouseDown?.(event);
        // Safari 点按按钮时会先把焦点移到外层 main，保留焦点直到 click 完成选择。
        if (event.button === 0 && event.target instanceof Element && event.target.closest("button")) event.preventDefault();
      }}
    />
  );
}
