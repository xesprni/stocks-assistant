import type { CSSProperties, KeyboardEvent, ReactNode } from "react";

import { cn } from "@/lib/utils";

type SegmentedControlProps<T extends string> = {
  label?: string;
  options: readonly { value: T; label: string; icon?: ReactNode; ariaLabel?: string }[];
  value: T;
  onValueChange: (value: T) => void;
  className?: string;
};

export function SegmentedControl<T extends string>({
  label, options, value, onValueChange, className,
}: SegmentedControlProps<T>) {
  if (!options.length) return null;
  const selected = options.findIndex((option) => option.value === value);

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    let next: number;
    switch (event.key) {
      case "Home": next = 0; break;
      case "End": next = options.length - 1; break;
      case "ArrowLeft":
      case "ArrowRight": {
        const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
        const step = (event.key === "ArrowRight") !== rtl ? 1 : -1;
        next = (index + step + options.length) % options.length;
        break;
      }
      default: return;
    }
    event.preventDefault();
    event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
    if (options[next].value !== value) onValueChange(options[next].value);
  }

  return (
    <div
      aria-label={label}
      className={cn("segmented-control", className)}
      role={label ? "group" : undefined}
      style={{ "--segment-count": options.length, "--segment-offset": `${selected * 100}%` } as CSSProperties}
    >
      {selected >= 0 && <span aria-hidden="true" className="segment-indicator" />}
      {options.map((option, index) => (
        <button
          aria-label={option.ariaLabel}
          aria-pressed={index === selected}
          key={option.value}
          onClick={() => { if (option.value !== value) onValueChange(option.value); }}
          onKeyDown={(event) => move(event, index)}
          tabIndex={index === Math.max(0, selected) ? 0 : -1}
          title={option.ariaLabel ?? option.label}
          type="button"
        >
          {option.icon}
          <span className="truncate">{option.label}</span>
        </button>
      ))}
    </div>
  );
}
