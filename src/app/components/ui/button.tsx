import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";

import { cn } from "./utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-press [&:not(:disabled)]:active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [&:not(:disabled)]:hover:bg-primary/90 disabled:pointer-events-auto disabled:cursor-not-allowed disabled:bg-surface-raised disabled:text-fg-muted disabled:opacity-100",
        destructive:
          "bg-danger-solid text-danger-solid-fg [&:not(:disabled)]:hover:bg-danger-solid/90 focus-visible:ring-danger/30 disabled:pointer-events-auto disabled:cursor-not-allowed disabled:bg-surface-raised disabled:text-fg-muted disabled:opacity-100",
        outline:
          "border border-line-strong bg-background text-foreground hover:bg-accent hover:text-accent-foreground",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost:
          "hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50",
        link: "text-primary underline-offset-4 hover:underline [&:not(:disabled)]:active:scale-100",
      },
      size: {
        default: "h-9 px-4 py-2 has-[>svg]:px-3 pointer-coarse:h-11",
        sm: "h-8 rounded-md gap-1.5 px-3 has-[>svg]:px-2.5 pointer-coarse:h-10",
        lg: "h-10 rounded-md px-6 has-[>svg]:px-4 pointer-coarse:h-11",
        icon: "size-9 rounded-md pointer-coarse:size-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

const Button = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<"button"> &
    VariantProps<typeof buttonVariants> & {
      asChild?: boolean;
      /** Shows a spinner, disables the button and sets aria-busy (prevents duplicate submits). Ignored with asChild. */
      loading?: boolean;
    }
>(({ className, variant, size, asChild = false, loading = false, children, disabled, ...props }, ref) => {
  if (asChild) {
    return (
      <Slot
        ref={ref}
        data-slot="button"
        className={cn(buttonVariants({ variant, size, className }))}
        {...props}
      >
        {children}
      </Slot>
    );
  }

  return (
    <button
      ref={ref}
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading && <span className="motion-pop inline-flex" aria-hidden="true"><Loader2 className="animate-spin motion-reduce:animate-none" /></span>}
      {children}
    </button>
  );
});

Button.displayName = "Button";

export { Button, buttonVariants };
