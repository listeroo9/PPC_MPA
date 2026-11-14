import * as React from "react";
import { XIcon } from "lucide-react";

import { cn } from "./utils";

/**
 * The one close (X) control for Dialog, Sheet and every dismissible surface. Neutral (never red): a quiet muted icon that gets a fill and full
 * contrast on hover, a 2px focus ring, and a restrained press. The visible box is 32px (a 16px icon); on coarse pointers the whole control is 44px
 * (icon 20px). Position is the caller's: pass `absolute top-3 right-3` etc. Colours and radius are tokens (theme.css), so a Light theme only
 * redefines them. The accessible name is "Close".
 */
const CloseButton = React.forwardRef<HTMLButtonElement, React.ComponentProps<"button">>(({ className, children, ...props }, ref) => (
  <button
    ref={ref}
    type="button"
    data-slot="close-button"
    aria-label="Close"
    className={cn(
      "inline-flex size-8 shrink-0 items-center justify-center rounded-[var(--button-radius)] text-fg-muted transition-press [&:not(:disabled)]:active:scale-[0.96] hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 pointer-coarse:size-11 pointer-coarse:[&_svg]:size-5",
      className,
    )}
    {...props}
  >
    {children ?? (
      <>
        <XIcon aria-hidden="true" />
        <span className="sr-only">Close</span>
      </>
    )}
  </button>
));
CloseButton.displayName = "CloseButton";

export { CloseButton };
