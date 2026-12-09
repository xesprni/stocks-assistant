import { PageFallback } from "@/components/shell/PageFallback";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { useFluidSheet } from "@/hooks/useFluidSheet";
import type { AppLanguage } from "@/i18n";
import { getMessages } from "@/i18n";
import { observeVisualViewport } from "@/lib/shell-layout";
import { cn } from "@/lib/utils";
import { Button } from "glisse";
import {
  MessageSquareText,
  Search
} from "lucide-react";
import type { ReactNode } from "react";
import { Suspense, useLayoutEffect, useRef } from "react";

export function DashboardMobileChatDock({
  chatPanel,
  fullscreen,
  isOpen,
  language,
  refractWorkspace,
  onOpenChange,
  onFullscreenChange,
}: {
  chatPanel: (onClose: () => void) => ReactNode;
  fullscreen: boolean;
  isOpen: boolean;
  language: AppLanguage;
  refractWorkspace: boolean;
  onOpenChange: (open: boolean) => void;
  onFullscreenChange: (fullscreen: boolean) => void;
}) {
  const mobileChatLabel = getMessages(language).shell.mobileChatLabel;
  const launcherRef = useRef<HTMLButtonElement>(null);
  const restoreLauncher = useRef(false);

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
    if (!drawerPresent && restoreLauncher.current) {
      launcherRef.current?.focus({ preventScroll: true });
      restoreLauncher.current = false;
    }
  }, [drawerPresent]);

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

  return (
    <>
      {!drawerPresent ? (
        <div className="dashboard-chat-searchbar fixed inset-x-0 bottom-0 z-50 px-3 pb-[calc(0.85rem+env(safe-area-inset-bottom))] pt-3 xl:hidden">
          <Button
            aria-label={mobileChatLabel}
            className="dashboard-chat-launcher"
            data-glisse-refraction={refractWorkspace ? undefined : "off"}
            icon={<Search />}
            ref={launcherRef}
            onClick={() => {
              restoreLauncher.current = true;
              onOpenChange(true);
            }}
            title={mobileChatLabel}
            type="button"
          >
            <span className="min-w-0 flex-1 truncate">{mobileChatLabel}</span>
            <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
              <MessageSquareText className="size-4" />
            </span>
          </Button>
        </div>
      ) : null}
      {drawerPresent ? (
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
                : "h-[min(86%,46rem)] rounded-t-[1.5rem]",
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
      ) : null}
    </>
  );
}
