import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";

import { cn } from "./utils";

/**
 * The shared button. Colours, radius and depth come from the `--button-*` tokens (theme.css); nothing here is a hard-coded colour.
 *
 *  - Variants: `default` (= primary), `secondary` (a raised surface with a visible border; `outline` is kept as an alias of it), `ghost`, `destructive`,
 *    `link`. There is no glass variant: glass is a surface (glass.css) and a button placed on it is just a `secondary`.
 *  - Sizes: `sm` 32px (dense rows, 6px radius), `default` 36px, `lg` 44px, `icon` 36px square. On coarse pointers they grow to 40-44px; `sm` reaches
 *    44px through an invisible hit-area (buttons.css) so dense tables do not get taller.
 *  - Icons: 16px, 8px gap (6px at sm), icon BEFORE the label for actions, an arrow AFTER it only for going forward. While `loading`, the spinner takes
 *    the place of the leading icon (the icon is hidden), so the button never changes width.
 *  - Press: scale .98 while enabled; focus: a 2px `--focus-ring` outline (visible on glass, maps and dark surfaces).
 */
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[var(--button-radius)] text-sm font-medium transition-press [&:not(:disabled)]:active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 [&[aria-busy=true]>svg]:hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        default: "bg-button-primary text-button-primary-fg shadow-[inset_0_1px_0_var(--button-highlight),var(--button-shadow)] [&:not(:disabled)]:hover:bg-button-primary-hover disabled:pointer-events-auto disabled:cursor-not-allowed disabled:bg-surface-raised disabled:text-fg-muted disabled:opacity-100 disabled:shadow-none",
        destructive:
          "bg-button-danger text-danger-solid-fg shadow-[var(--button-shadow)] [&:not(:disabled)]:hover:bg-button-danger-hover focus-visible:outline-[var(--danger)] disabled:pointer-events-auto disabled:cursor-not-allowed disabled:bg-surface-raised disabled:text-fg-muted disabled:opacity-100 disabled:shadow-none",
        secondary:
          "border border-button-border bg-button-secondary text-fg shadow-[var(--button-shadow)] [&:not(:disabled)]:hover:border-button-border-hover [&:not(:disabled)]:hover:bg-button-secondary-hover",
        outline:
          "border border-button-border bg-button-secondary text-fg shadow-[var(--button-shadow)] [&:not(:disabled)]:hover:border-button-border-hover [&:not(:disabled)]:hover:bg-button-secondary-hover",
        ghost:
          "hover:bg-hover hover:text-fg",
        link: "text-primary underline-offset-4 hover:underline [&:not(:disabled)]:active:scale-100",
      },
      size: {
        default: "h-9 px-4 py-2 has-[>svg]:px-3 pointer-coarse:h-11 pointer-coarse:min-w-11",
        sm: "h-8 rounded-[var(--button-radius-sm)] gap-1.5 px-3 has-[>svg]:px-2.5 pointer-coarse:h-10 pointer-coarse:min-w-11",
        lg: "h-11 px-6 has-[>svg]:px-4",
        icon: "size-9 pointer-coarse:size-11",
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
        data-size={size ?? "default"}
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
      data-size={size ?? "default"}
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
