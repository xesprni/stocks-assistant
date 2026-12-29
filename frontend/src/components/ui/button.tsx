import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "apple-button apple-pressable relative inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-[0.8125rem] font-medium transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "border border-primary/80 bg-primary text-primary-foreground shadow-[0_1px_2px_hsl(var(--primary)_/_0.2),inset_0_1px_0_hsl(0_0%_100%_/_0.14)] hover:bg-primary/90",
        destructive: "border border-destructive/80 bg-destructive text-destructive-foreground shadow-sm hover:bg-destructive/90",
        outline: "border border-border/90 bg-[var(--control-bg)] text-foreground shadow-[var(--control-shadow)] hover:border-primary/45 hover:bg-[var(--control-hover-bg)]",
        secondary: "border border-primary/25 bg-primary/10 text-primary hover:bg-primary/15",
        ghost: "border border-transparent hover:bg-muted/75 hover:text-foreground",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-3.5",
        sm: "h-8 px-2.5 text-xs [&_svg]:size-3.5",
        xs: "h-7 gap-1 px-2 text-xs [&_svg]:size-3.5",
        lg: "h-10 px-4 text-sm",
        icon: "size-8 [&_svg]:size-4",
        "icon-sm": "size-7 rounded-md [&_svg]:size-3.5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />;
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
