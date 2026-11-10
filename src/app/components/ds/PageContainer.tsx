import type { ReactNode } from "react";

import { cn } from "../ui/utils";

/**
 * Page gutters (16 / 24 / 32px) and width: fluid up to 1440px, centred only beyond that. `fullBleed` keeps the
 * gutters but lifts the cap for map screens that size themselves. The bottom padding clears a home indicator.
 */
export function PageContainer({ fullBleed = false, className, children }: { fullBleed?: boolean; className?: string; children: ReactNode }) {
  return (
    <div className={cn("w-full px-4 pb-[calc(1rem+var(--safe-bottom))] pt-4 md:px-6 md:pb-[calc(1.5rem+var(--safe-bottom))] md:pt-6 lg:px-8 lg:pb-[calc(2rem+var(--safe-bottom))] lg:pt-8", !fullBleed && "mx-auto max-w-[1440px]", className)}>
      {children}
    </div>
  );
}
