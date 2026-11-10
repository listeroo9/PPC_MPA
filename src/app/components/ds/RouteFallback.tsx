import { Loader2 } from "lucide-react";

/** Shown while a lazily loaded page chunk downloads. Polite status, no layout jump. */
export function RouteFallback() {
  return (
    <div role="status" className="flex min-h-40 items-center justify-center gap-2 text-sm text-fg-secondary">
      <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
      Loading page…
    </div>
  );
}
