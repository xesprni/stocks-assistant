import { PageFallback } from "@/components/shell/PageFallback";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { useFluidSheet } from "@/hooks/useFluidSheet";
import type { AppLanguage } from "@/i18n";
import { getMessages } from "@/i18n";
import { observeVisualViewport } from "@/lib/shell-layout";
import { cn } from "@/lib/utils";
import type { ReactNode, RefObject } from "react";
import { Suspense, useLayoutEffect, useRef } from "react";

/**
 * 紧凑视口下的 AI 对话抽屉：由底部导航栏（或 1120-1279px 顶栏）触发，可在任意页面打开并保留当前页面上下文。
 */
export function DashboardMobileChatDock({
  chatPanel,
  fullscreen,
  isOpen,
  language,
  onOpenChange,
  onFullscreenChange,
  returnFocusRef,
}: {
  chatPanel: (onClose: () => void) => ReactNode;
  fullscreen: boolean;
  isOpen: boolean;
  language: AppLanguage;
  onOpenChange: (open: boolean) => void;
  onFullscreenChange: (fullscreen: boolean) => void;
  returnFocusRef?: RefObject<HTMLButtonElement | null>;
}) {
  const mobileChatLabel = getMessages(language).shell.mobileChatButton;
  const wasOpenRef = useRef(false);

  function finishClose() {
    onFullscreenChange(false);
    onOpenChange(false);
  }
  const { dragHandleProps, layerRef, panelRef, present: drawerPresent, requestClose } = useFluidSheet<HTMLElement>({
    axis: "y",
    onDismiss: finishClose,
    open: isOpen,
  });
  useDialogFocus(isOpen, panelRef, requestClose);

  useLayoutEffect(() => {
    if (isOpen) {
      wasOpenRef.current = true;
    } else if (!drawerPresent && wasOpenRef.current) {
      wasOpenRef.current = false;
      returnFocusRef?.current?.focus({ preventScroll: true });
    }
  }, [drawerPresent, isOpen, returnFocusRef]);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!drawerPresent || !layer) return;
    return observeVisualViewport((height, top) => {
      layer.style.top = `${top}px`;
      layer.style.height = `${height}px`;
      layer.style.setProperty("--chat-viewport-height", `${height}px`);
      layer.dataset.compact = String(height <= 560);
    });
  }, [drawerPresent, layerRef]);

  if (!drawerPresent) return null;

  return (
    <div
      className={cn("dashboard-chat-drawer-layer fluid-sheet-layer fixed inset-0 xl:hidden", fullscreen ? "z-[980]" : "z-[950]")}
      ref={layerRef}
    >
      <div
        aria-hidden="true"
        className="fluid-sheet-backdrop absolute inset-0"
        onClick={requestClose}
      />
      <aside
        aria-label={mobileChatLabel}
        aria-modal="true"
        className={cn(
          "dashboard-chat-drawer fluid-sheet-panel apple-material-thick absolute inset-x-0 bottom-0 flex flex-col overflow-hidden border border-border/60 shadow-2xl",
          fullscreen
            ? "h-full rounded-none border-x-0 border-b-0 pt-[env(safe-area-inset-top)]"
            : "h-[min(86%,46rem)] rounded-t-2xl",
        )}
        ref={panelRef}
        role="dialog"
        tabIndex={-1}
      >
        <div
          aria-hidden="true"
          className="dashboard-chat-grabber sheet-drag-handle flex h-4 shrink-0 touch-none items-center justify-center"
          {...dragHandleProps}
        >
          <span className="h-1 w-10 rounded-full bg-muted-foreground/35" />
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          <Suspense fallback={<PageFallback />}>{chatPanel(requestClose)}</Suspense>
        </div>
      </aside>
    </div>
  );
}
