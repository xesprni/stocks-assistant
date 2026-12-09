import { X } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { i18n, type AppLanguage } from "@/i18n";
import { cn } from "@/lib/utils";

export function ImagePreviewButton({ src, alt, language, className, children }: {
  src: string;
  alt?: string;
  language: AppLanguage;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const copy = i18n[language];
  const close = () => setOpen(false);
  useDialogFocus(open, panelRef, close);

  return (
    <>
      <button
        aria-haspopup="dialog"
        className={cn("max-w-full cursor-zoom-in rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setOpen(true);
        }}
        title={copy.chat.imagePreview}
        type="button"
      >{children}</button>
      {open && createPortal(
        <div className="apple-dialog-layer fixed inset-0 z-[1100] flex items-center justify-center p-3 sm:p-5" data-state="open">
          <div aria-hidden="true" className="apple-dialog-backdrop absolute inset-0" onClick={close} />
          <div
            aria-labelledby={titleId}
            aria-modal="true"
            className="apple-dialog-surface relative flex max-h-full min-w-[min(16rem,100%)] max-w-full flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-2xl"
            ref={panelRef}
            role="dialog"
            tabIndex={-1}
          >
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border py-1 pe-1 ps-3">
              <h2 className="truncate text-sm font-semibold" id={titleId}>{alt || copy.chat.imagePreview}</h2>
              <Button aria-label={copy.common.close} className="size-11 shrink-0" onClick={close} size="icon" type="button" variant="ghost">
                <X aria-hidden="true" />
              </Button>
            </header>
            <div className="min-h-0 overflow-auto overscroll-contain" tabIndex={0}>
              <img alt={alt ?? ""} className="mx-auto block h-auto max-w-full" referrerPolicy="no-referrer" src={src} />
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
