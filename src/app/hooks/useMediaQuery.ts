import { useSyncExternalStore } from "react";

/**
 * Whether a CSS media query currently matches. It reads `matchMedia` synchronously on the first render (no flash of the wrong layout)
 * and follows changes, so a presentation can switch with the viewport without a reload. Layout decisions use capabilities (width, height,
 * pointer), never the user agent. Without `matchMedia` (tests without a DOM) it reports `false`.
 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia?.(query);
      list?.addEventListener("change", notify);
      return () => list?.removeEventListener("change", notify);
    },
    () => window.matchMedia?.(query).matches ?? false,
    () => false,
  );
}

/**
 * The phone presentation of the public map: a phone held upright (narrower than 640px), or a phone held sideways (a touch screen
 * that is short). A desktop window, however narrow or short, has a fine pointer and keeps the desktop layout; tablets (wide and tall)
 * keep the existing layout too.
 */
export const PHONE_MAP_QUERY = "(max-width: 639px), (pointer: coarse) and (max-height: 500px)";
