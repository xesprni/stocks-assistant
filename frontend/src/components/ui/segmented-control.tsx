import { SegmentedControl as GlisseSegments } from "glisse";
import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";

type SegmentedControlProps<T extends string> = {
  label: string;
  options: readonly { value: T; label: string; icon?: ReactNode; ariaLabel?: string }[];
  value: T;
  onValueChange: (value: T) => void;
  className?: string;
  size?: "sm" | "md";
};

export function SegmentedControl<T extends string>({
  label, options, value, onValueChange, className, size = "md",
}: SegmentedControlProps<T>) {
  if (!options.length) return null;

  return (
    <div className={cn("segmented-control", className)} data-size={size}
      style={{ "--segment-count": options.length } as CSSProperties}>
      {/* 由当前语言的标签决定自然宽度。等宽网格也能在工具栏或窄屏里收缩。 */}
      {options.map((option) => (
        <span key={option.value} aria-hidden="true" className="segment-measure">
          {option.icon && <i />}{option.label}
        </span>
      ))}
      <div className="segment-fit">
        <GlisseSegments
          aria-label={label}
          items={options.map((option) => ({
            value: option.value,
            label: <span className="segment-option" title={option.ariaLabel ?? option.label}>
              {option.icon && <span aria-hidden="true" className="segment-icon">{option.icon}</span>}
              {option.label && <span aria-hidden={option.ariaLabel ? true : undefined} className="truncate">{option.label}</span>}
              {option.ariaLabel && <span className="sr-only">{option.ariaLabel}</span>}
            </span>,
          }))}
          onValueChange={(next) => {
            const option = options.find((item) => item.value === next);
            if (option && option.value !== value) onValueChange(option.value);
          }}
          size={size}
          value={value}
        />
      </div>
    </div>
  );
}
