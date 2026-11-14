import { useRef } from "react";

/**
 * One-time reveal for content that replaces a loading state.
 *
 * Returns "motion-fade-in" for exactly the content that first appears after this component has seen `loading === true`;
 * apply it (with a `key` that changes when `loading` flips if the container would otherwise persist) to the LOADED
 * container only, never to individual rows. It returns "" on first render when nothing was loading (route entry is handled by
 * the route fade), and again as soon as another load starts, so filters, sorts, pagination and refetches never replay it.
 * The class stays on the element while it is mounted, so re-renders cannot restart or cancel the animation.
 */
export function useLoadReveal(loading: boolean): string {
  const phase = useRef<"waiting" | "loading" | "revealing" | "done">("waiting");
  if (loading) {
    phase.current = phase.current === "revealing" || phase.current === "done" ? "done" : "loading";
  } else if (phase.current === "loading") {
    phase.current = "revealing";
  }
  return phase.current === "revealing" ? "motion-fade-in" : "";
}
