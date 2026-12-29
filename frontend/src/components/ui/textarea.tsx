import * as React from "react";

import { cn } from "@/lib/utils";

const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => {
    return (
      <textarea
        className={cn(
          "apple-control flex min-h-[6.5rem] w-full resize-y rounded-lg border border-border/90 bg-[var(--control-bg)] px-3 py-2 text-sm leading-6 text-foreground shadow-[var(--control-shadow)] transition-[background-color,border-color,box-shadow] duration-150 placeholder:text-muted-foreground focus-visible:border-primary/60 focus-visible:bg-[var(--control-selected-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/18 disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
        ref={ref}
        {...props}
      />
    );
  },
);
Textarea.displayName = "Textarea";

export { Textarea };
