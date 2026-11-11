import { useCallback, useLayoutEffect, useState, type RefObject } from "react";

/**
 * Height for a workspace that should fill the rest of the scrolling `<main>` viewport.
 *
 * It measures where the element starts and subtracts the container's own bottom padding, so it never depends on a
 * hard-coded header height. Below `min` the page scrolls instead of squeezing the map. It re-measures after every
 * render (alerts above the workspace change where it starts) and on viewport changes.
 */
export function useFillViewport(ref: RefObject<HTMLElement | null>, min = 420): number | undefined {
  const [height, setHeight] = useState<number | undefined>(undefined);
  const measure = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    const top = element.getBoundingClientRect().top;
    // The page container (an ancestor) reserves the bottom gutter and safe area; leave that space free.
    let bottomPadding = 0;
    for (let node = element.parentElement; node && node.tagName !== "MAIN" && bottomPadding === 0; node = node.parentElement) {
      bottomPadding = Number.parseFloat(getComputedStyle(node).paddingBottom) || 0;
    }
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
    // The element's own height does not move `top`, so this is stable; setState bails out on equal values.
    setHeight(Math.max(min, Math.round(viewportHeight - Math.max(top, 0) - bottomPadding)));
  }, [ref, min]);

  useLayoutEffect(() => {
    measure();
  });

  useLayoutEffect(() => {
    window.addEventListener("resize", measure);
    window.addEventListener("orientationchange", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("orientationchange", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [measure]);
  return height;
}
