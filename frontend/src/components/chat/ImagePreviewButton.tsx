import { X } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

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
        <div className="apple-dialog-layer fixed inset-0 z-[1100] flex items-center justify-center p-3 sm:p-6" data-state="open">
          <div
            aria-hidden="true"
            className="apple-dialog-backdrop absolute inset-0 !bg-black/75 backdrop-blur-md"
            onClick={close}
          />
          <div
            aria-labelledby={titleId}
            aria-modal="true"
            className="apple-dialog-surface relative flex max-h-full min-w-[min(12rem,100%)] max-w-[min(94vw,72rem)] flex-col items-center outline-none"
            ref={panelRef}
            role="dialog"
            tabIndex={-1}
          >
            <h2 className="sr-only" id={titleId}>{alt || copy.chat.imagePreview}</h2>
            <div className="mb-2 flex w-full shrink-0 items-center justify-end gap-2">
              {alt ? (
                <span className="mr-auto max-w-[min(70vw,36rem)] truncate rounded-full border border-white/15 bg-black/50 px-3 py-1 text-xs font-medium text-white/90 backdrop-blur-md">
                  {alt}
                </span>
              ) : null}
              <button
                aria-label={copy.common.close}
                className="grid size-9 shrink-0 place-items-center rounded-full border border-white/15 bg-black/55 text-white shadow-lg backdrop-blur-md transition-colors hover:bg-black/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
                onClick={close}
                title={copy.common.close}
                type="button"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </div>
            <div
              className="min-h-0 max-w-full overflow-x-hidden overflow-y-auto overscroll-contain rounded-xl shadow-2xl"
              tabIndex={0}
            >
              <img
                alt={alt ?? ""}
                className="mx-auto block h-auto max-w-full rounded-xl bg-background/95"
                referrerPolicy="no-referrer"
                src={src}
              />
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
