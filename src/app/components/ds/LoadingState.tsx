import { Loader2 } from "lucide-react";

import { Skeleton } from "../ui/skeleton";
import { cn } from "../ui/utils";

/**
 * Visible, polite "this is loading" message with optional skeleton rows that hold the space the content will take, so the
 * page does not jump when data arrives. Use where a one-line "Loading…" paragraph would otherwise be hand-rolled.
 * The spinner stops under reduced motion; the text stays.
 */
export function LoadingState({ label, rows = 0, rowClassName, className }: {
  label: string;
  /** Number of skeleton rows rendered under the label. */
  rows?: number;
  rowClassName?: string;
  className?: string;
}) {
  return (
    <div role="status" aria-live="polite" className={cn("space-y-3", className)}>
      <p className="flex items-center gap-2 text-sm text-fg-secondary">
        <Loader2 className="size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {label}
      </p>
      {rows > 0 && (
        <div className="space-y-2" aria-hidden="true">
          {Array.from({ length: rows }, (_, index) => <Skeleton key={index} className={cn("h-12 w-full", rowClassName)} />)}
        </div>
      )}
    </div>
  );
}
