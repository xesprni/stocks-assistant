import * as React from "react";

import { cn } from "@/lib/utils";

const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          "apple-control flex min-h-9 w-full rounded-lg border border-border/90 bg-[var(--control-bg)] px-3 py-1.5 text-sm leading-5 text-foreground shadow-[var(--control-shadow)] transition-[background-color,border-color,box-shadow] duration-150 file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:border-primary/60 focus-visible:bg-[var(--control-selected-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/18 disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
        ref={ref}
        {...props}
      />
    );
  },
);
Input.displayName = "Input";

export { Input };
