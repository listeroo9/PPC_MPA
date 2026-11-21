import { useEffect, type RefObject } from "react";

/**
 * Focus boundary for the expanded map (Phase 2F-H1). The expanded frame covers the site header only by z-index, so without this a
 * keyboard user could still tab into controls they cannot see. While active, every sibling on the path from the frame up to the
 * document body is made `inert`, except live regions, toasts and portals (so announcements and the details sheet keep working).
 * The frame's own ancestors are never made inert, so the frame itself stays interactive. Everything is restored on deactivate
 * and on unmount, and elements that were already inert are left as they were.
 */
export function useExpandedBoundary(frameRef: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const frame = frameRef.current;
    if (!active || !frame) return;
    const marked: Element[] = [];
    const exempt = (element: Element) =>
      element.matches("script, style, link, template, [aria-live], [role='status'], [role='alert'], [data-radix-portal], [data-sonner-toaster], [data-slot='toaster']");
    for (let node: Element | null = frame; node && node !== document.documentElement; node = node.parentElement) {
      const parent: Element | null = node.parentElement;
      if (!parent) break;
      for (const sibling of Array.from(parent.children)) {
        if (sibling === node || exempt(sibling) || sibling.hasAttribute("inert")) continue;
        sibling.setAttribute("inert", "");
        marked.push(sibling);
      }
    }
    return () => { for (const element of marked) element.removeAttribute("inert"); };
  }, [frameRef, active]);
}
