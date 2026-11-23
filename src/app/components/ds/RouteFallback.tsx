import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

/** A chunk that arrives within this time never shows a loading state at all (no flash of "Loading page…" on a fast connection). */
const SHOW_AFTER_MS = 300;

/** Shown while a lazily loaded page chunk downloads. Quiet for the first moment, then a polite status; the reserved space avoids a layout jump. */
export function RouteFallback() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), SHOW_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-fg-secondary" aria-hidden={visible ? undefined : true}>
      {visible && (
        <div role="status" className="flex items-center gap-2">
          <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          Loading page…
        </div>
      )}
    </div>
  );
}
