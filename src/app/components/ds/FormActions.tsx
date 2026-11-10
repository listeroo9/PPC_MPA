import type { ReactNode } from "react";

import { cn } from "../ui/utils";

/**
 * Save / Submit / Cancel row. Primary on the right, secondary on the left of it. `sticky` pins it to the bottom of the
 * scroll container for long forms (it clears the home indicator and leaves room so it never covers a focused field).
 */
export function FormActions({ sticky = false, align = "end", className, children }: {
  sticky?: boolean;
  align?: "end" | "between";
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2 border-t border-line pt-4",
        align === "end" ? "justify-end" : "justify-between",
        sticky && "sticky bottom-0 z-10 -mx-4 bg-surface px-4 pb-[calc(0.75rem+var(--safe-bottom))] pt-3 sm:-mx-5 sm:px-5",
        className,
      )}
    >
      {children}
    </div>
  );
}
