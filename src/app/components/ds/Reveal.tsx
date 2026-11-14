import { useLayoutEffect, useRef, type HTMLAttributes, type ReactNode, type RefObject } from "react";

import { observeReveal, type RevealOptions } from "../../lib/reveal";
import { cn } from "../ui/utils";

/**
 * Attach one-time scroll reveal to an element you already render. The element must carry the `motion-reveal` class (the `<Reveal>` wrapper does).
 * It runs in a layout effect so a below-the-fold section is hidden BEFORE its first paint (no flash of visible-then-hidden); everything that
 * cannot be revealed safely simply stays visible. See lib/reveal.ts for the full contract.
 */
export function useRevealOnce(ref: RefObject<HTMLElement | null>, options?: RevealOptions) {
  const { rootMargin, threshold } = options ?? {};
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    return observeReveal(element, { rootMargin, threshold });
  }, [ref, rootMargin, threshold]);
}

type RevealTag = "div" | "section" | "article" | "aside" | "header" | "footer";

/**
 * A section that fades in and rises ~14px ONCE, the first time it scrolls into view during a page visit. Section-level composition: wrap a
 * whole editorial block (heading, text and image together), never a paragraph, row, card in a dense grid, field, alert, map or dialog.
 *
 *   <Reveal as="section" aria-labelledby="datasets" className="space-y-5">…</Reveal>
 *
 * Content that is already on screen when the page renders is NOT revealed (the route/page entry owns it); reduced motion, a missing
 * IntersectionObserver, print, keyboard focus and in-page anchors all leave or make it visible at once.
 */
export function Reveal({ as: Tag = "div", className, children, rootMargin, threshold, ...rest }: Omit<HTMLAttributes<HTMLElement>, "children"> & RevealOptions & { as?: RevealTag; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useRevealOnce(ref, { rootMargin, threshold });
  const Element = Tag as "div";
  return <Element ref={ref as RefObject<HTMLDivElement>} className={cn("motion-reveal", className)} {...rest}>{children}</Element>;
}
