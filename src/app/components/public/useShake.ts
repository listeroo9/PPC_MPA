import { useCallback, useRef } from "react";

import { prefersReducedMotion } from "../../lib/pageTransition";

/** Horizontal travel in px, like a phone rejecting a passcode: left, right, a smaller left, a smaller right, back to rest. */
const SHAKE_OFFSETS = [0, -5, 5, -3, 3, 0] as const;
const FALLBACK_MS = 300;

/**
 * A short horizontal shake of one element (the auth card) as supplementary feedback for a REJECTED sign-in attempt. The error text stays the
 * primary explanation.
 *
 *  - transform only (translateX): no layout reflow and nothing else moves; the element returns exactly to rest because the animation has no
 *    fill (it is simply removed);
 *  - every call starts a fresh Web Animation (after cancelling one that is still running), so a second rejection in a row replays reliably;
 *    there is no CSS class to add and remove and no key to remount;
 *  - the duration comes from `--motion-shake` (theme.css), so it is tuned in one place;
 *  - reduced motion: no shake at all.
 *
 *   const { ref, shake } = useShake();   <div ref={ref}>…</div>   …   shake();
 */
export function useShake<T extends HTMLElement = HTMLDivElement>() {
  const ref = useRef<T | null>(null);
  const running = useRef<Animation | null>(null);
  const shake = useCallback(() => {
    const element = ref.current;
    if (!element || prefersReducedMotion() || typeof element.animate !== "function") return;
    running.current?.cancel();
    const token = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--motion-shake"));
    running.current = element.animate(
      SHAKE_OFFSETS.map((offset) => ({ transform: `translateX(${offset}px)` })),
      { duration: Number.isFinite(token) && token > 0 ? token : FALLBACK_MS, easing: "ease-in-out" },
    );
  }, []);
  return { ref, shake };
}
