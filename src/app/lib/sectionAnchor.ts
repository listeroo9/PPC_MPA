import { revealNow } from "./reveal.ts";

/**
 * In-page navigation to a section (the Landing's #about): reveals it first (a scroll-reveal section is never hidden at its own destination),
 * scrolls it to the top of the page (smoothly, unless reduced motion is requested or the page has just been opened on it) and moves keyboard/screen-reader focus to its heading.
 */
export function goToSection(id: string, options: { instant?: boolean } = {}): boolean {
  const target = document.getElementById(id);
  if (!target) return false;
  revealNow(target);
  const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ behavior: reduced || options.instant ? "auto" : "smooth", block: "start" });
  const heading = target.querySelector<HTMLElement>("h2, h1") ?? target;
  if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
  heading.focus({ preventScroll: true });
  return true;
}

/** Click handler for an in-page `<a href="#about">`: same destination, but revealed, smooth (unless reduced motion) and with focus on the heading. */
export function followAboutAnchor(event: { preventDefault: () => void }, onNavigate?: () => void) {
  event.preventDefault();
  onNavigate?.();
  if (window.location.hash !== "#about") window.history.pushState(null, "", `${window.location.pathname}${window.location.search}#about`);
  goToSection("about");
}
