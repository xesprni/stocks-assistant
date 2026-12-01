import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent } from "react";

function focusEntry(panel: HTMLElement | null) {
  const entry = panel?.querySelector<HTMLElement>('[aria-current="page"]')
    ?? panel?.querySelector<HTMLElement>("a[href], button:not(:disabled)");
  entry?.focus();
}

export function useHeaderPopover<T extends HTMLElement>() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<T>(null);
  const panelId = useId();
  const focusOnOpen = useRef(false);

  useLayoutEffect(() => {
    if (open && focusOnOpen.current) focusEntry(panelRef.current);
    focusOnOpen.current = false;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function dismissOutside(event: Event) {
      if (rootRef.current && !event.composedPath().includes(rootRef.current)) setOpen(false);
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      triggerRef.current?.focus({ preventScroll: true });
      setOpen(false);
    }
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [open]);

  function close(restoreFocus = false) {
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
    setOpen(false);
  }

  return {
    open, rootRef, close,
    triggerProps: {
      ref: triggerRef,
      "aria-controls": panelId,
      "aria-expanded": open,
      onClick(event: MouseEvent<HTMLButtonElement>) {
        focusOnOpen.current = event.detail === 0;
        setOpen((current) => !current);
      },
      onKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
        if (event.key !== "ArrowDown" || event.altKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        if (open) focusEntry(panelRef.current);
        else {
          focusOnOpen.current = true;
          setOpen(true);
        }
      },
    },
    panelProps: {
      id: panelId,
      ref: panelRef,
      inert: !open,
      "data-state": open ? "open" : "closed",
    },
  };
}
