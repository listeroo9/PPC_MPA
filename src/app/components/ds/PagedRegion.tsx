import { useRef, type ReactNode } from "react";

import { cn } from "../ui/utils";
import { useStageTransition } from "./useStageTransition";

export type PagedDirection = "next" | "previous" | "none";

/**
 * The data region of a paginated list: when `pageKey` changes the current page slides out and the next slides in, like turning a sheet of paper.
 * Only this region moves; the title, filters, table frame and pagination controls around it do not.
 *
 *   <PagedRegion pageKey={dataPage} direction={direction}>{rows}</PagedRegion>
 *
 *  - `next`: the current page leaves to the LEFT, the next page arrives from the RIGHT; `previous` is the exact mirror. Opacity + horizontal
 *    travel only (no scale). `none` swaps without motion (first load, filter changes).
 *  - Change `pageKey` when the NEW page's data is ready (usePagedList keeps the old rows until then), so the slide never starts on an empty list.
 *  - the outgoing page is a frozen copy (inert, aria-hidden) that exists only while it leaves; there is never a second interactive copy,
 *    and focus cannot be left on a leaving row;
 *  - the end of each phase is the animation's own `animationend`; reduced motion swaps immediately;
 *  - the region keeps its height during the change and clips only sideways, locally (`overflow-x: clip`), so no document scrollbar appears and
 *    focus rings/shadows are not cut vertically; nothing here scrolls the page.
 */
export function PagedRegion({
  pageKey,
  direction = "none",
  children,
  className,
  onPageShown,
}: {
  pageKey: string | number;
  direction?: PagedDirection;
  children: ReactNode;
  className?: string;
  /** The next page is in the DOM (first frame of its entrance), e.g. to reset the scroll position of the region that holds it. */
  onPageShown?: (pageKey: string | number, element: HTMLElement | null) => void;
}) {
  const snapshot = useRef<ReactNode>(children);
  const { shown, phase, direction: current, stageRef, wrapperRef, onAnimationEnd } = useStageTransition<string | number, PagedDirection>({
    target: pageKey,
    direction,
    holdHeight: true,
    onShown: onPageShown,
  });
  // the page that is shown now is the live content; a leaving page is the last content rendered for it
  if (Object.is(shown, pageKey)) snapshot.current = children;
  const content = Object.is(shown, pageKey) ? children : snapshot.current;
  return (
    <div ref={wrapperRef} data-paged-region="" className={cn("overflow-x-clip", className)}>
      <div
        ref={stageRef}
        key={String(shown)}
        data-page-key={String(shown)}
        data-stage-phase={phase}
        data-paged-direction={current === "none" ? undefined : current}
        aria-hidden={phase === "exiting" ? true : undefined}
        className={cn(phase === "exiting" && "motion-stage-exit", phase === "entering" && "motion-stage-enter")}
        onAnimationEnd={onAnimationEnd}
      >
        {content}
      </div>
    </div>
  );
}
