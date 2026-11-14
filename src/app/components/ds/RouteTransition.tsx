import { useEffect, useRef, type ReactNode } from "react";
import { useMatches } from "react-router";

import { clearPendingPath, clearPublishedDirection, contentKeyOf, getPublishedDirection, registerSurface, type PageMotion } from "../../lib/pageTransition";
import type { PageDirection } from "../../lib/pageDirection";
import { cn } from "../ui/utils";

/**
 * The stage a routed page transitions inside. A page that slides or scales leaves its layout box, and the part that pokes past the edge of
 * the viewport (or past the bottom of the scroller) becomes scrollable overflow, so a horizontal scrollbar flashes during the slide and a
 * short page grows a vertical one. `overflow: clip` on the stage trims that without creating a scroll container (sticky headers keep
 * working, nothing is locked), and because the stage is exactly as tall as the page it never hides legitimate scrolling. Place it OUTSIDE
 * page gutters (so side padding stays visible for focus rings) and never around the shell.
 */
export function RouteStage({ className, children }: { className?: string; children: ReactNode }) {
  return <div data-route-stage className={cn("route-stage", className)}>{children}</div>;
}

/**
 * The page surface for the close -> open transition. It wraps ONLY the routed page (never the shell, header, sidebar or shell banners).
 *
 *  - It is keyed by the route's page identity, so a new page mounts a new element that plays the opening phase (also on a hard load).
 *    List/detail routes and query changes keep the same key and never re-animate.
 *  - It registers itself so `installPageTransition` can play the closing phase before the router swaps the page.
 *  - `motion="enter"` fades + steps in from the left + settles; `motion="fade"` is opacity-only and is used wherever a Leaflet map lives,
 *    so no transform or scale ever wraps a map.
 */
export function RouteTransition({ motion, className, children }: { motion: PageMotion; className?: string; children: ReactNode }) {
  const matches = useMatches();
  const key = contentKeyOf(matches[matches.length - 1]);
  const element = useRef<HTMLDivElement>(null);
  const latest = useRef({ key, motion });
  latest.current = { key, motion };
  // Freeze the direction for this page's lifetime: a page opens with the direction chosen when it was navigated to (`initial` when nothing
  // was published: hard load, reload, replace, history).
  const direction = useRef<{ key: string; kind: PageDirection } | null>(null);
  if (direction.current?.key !== key) direction.current = { key, kind: getPublishedDirection(key) };

  // The page has opened: the published direction and the pending sidebar target have done their job.
  useEffect(() => { clearPublishedDirection(key); clearPendingPath(); }, [key]);

  useEffect(() => registerSurface({
    element: () => element.current,
    key: () => latest.current.key,
    motion: () => latest.current.motion,
  }), []);

  return (
    <div
      ref={element}
      key={key}
      data-route-content={key}
      data-route-motion={motion}
      data-route-direction={direction.current.kind}
      className={cn(motion === "fade" ? "motion-page-fade" : "motion-page-enter", className)}
    >
      {children}
    </div>
  );
}
