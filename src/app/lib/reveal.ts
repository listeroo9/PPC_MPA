/**
 * One-time scroll reveal, framework-free. `components/ds/Reveal` is the React face of this.
 *
 * Contract:
 *  - FAIL-SAFE: content is visible by default. Nothing is hidden until `observeReveal` has decided it is safe: an IntersectionObserver exists,
 *    reduced motion is off, and the element genuinely starts BELOW the fold. Anything else (no observer, reduced motion, already on screen,
 *    already scrolled past, the target of the URL hash) is left alone, visible, and never touched again.
 *  - ONE-TIME per page visit: the state lives only on the element (`data-reveal`), so it is gone when the page unmounts or reloads and nothing
 *    is stored anywhere. States: (absent) visible by default | `pending` hidden, waiting | `done` revealed with the transition | `shown` visible
 *    at once (focus, an in-page anchor, reduced motion turned on, `revealNow`).
 *  - ONE observer per scroll root (and option set) is shared by every revealable element; there are no scroll listeners and no polling.
 *  - The scroll root is the nearest `[data-scroll-root]` ancestor (the authenticated app's `main#app-main`), otherwise the viewport.
 *  - Keyboard focus can never land inside hidden content: `focusin` on a pending element shows it instantly. So does hash navigation.
 *  - Transform + opacity only (see motion.css): reveal never changes layout.
 *
 * Motion ownership (see lib/motionOwnership.ts): route motion owns a page's entrance and what is on screen at first render; this owns sections
 * that start BELOW the fold; load-reveal owns loading -> content; pagination owns list pages; dialogs own overlays; StageSwitch/PagedRegion own
 * stage changes. A component must not trigger two of them for one change.
 */

const ATTR = "data-reveal";
const DEFAULT_ROOT_MARGIN = "0px 0px -10% 0px";
const DEFAULT_THRESHOLD = 0.05;
/** An element whose top edge is already inside the viewport (minus this fraction of its height) starts visible: the page entry owns it. */
const ABOVE_FOLD_FRACTION = 0.1;

export interface RevealOptions {
  /** IntersectionObserver rootMargin. The default starts the reveal shortly BEFORE a section reaches the middle of the screen. */
  rootMargin?: string;
  threshold?: number;
}

type Edge = { top: number; bottom: number };

/** True when the element starts on screen (or above it): it is NOT a reveal candidate. Pure, so it is unit-tested. */
export function isAboveTheFold(rect: Edge, bounds: Edge, fraction = ABOVE_FOLD_FRACTION): boolean {
  const height = Math.max(0, bounds.bottom - bounds.top);
  return rect.top < bounds.bottom - height * fraction;
}

interface Registry {
  observer: IntersectionObserver;
  targets: Set<HTMLElement>;
}

/** root element (null = viewport) -> option key -> shared observer. */
const registries = new Map<Element | null, Map<string, Registry>>();
const focusHandlers = new WeakMap<HTMLElement, () => void>();
/** The scroll root an element was registered under (the element may already be detached when its cleanup runs). */
const rootOfTarget = new WeakMap<HTMLElement, HTMLElement | null>();
let globalListenersInstalled = false;

const noop = () => undefined;

function reducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function canReveal(): boolean {
  return typeof IntersectionObserver !== "undefined" && !reducedMotion();
}

/** The element that scrolls this one: the nearest `[data-scroll-root]` (the authenticated app), or `null` for the viewport (public pages). */
export function scrollRootOf(element: Element): HTMLElement | null {
  return element.closest<HTMLElement>("[data-scroll-root]");
}

function containsHashTarget(element: HTMLElement): boolean {
  const id = decodeURIComponent(window.location.hash.replace(/^#/, ""));
  if (!id) return false;
  return element.id === id || element.querySelector(`[id="${id.replace(/"/g, '\\"')}"]`) !== null;
}

function unobserve(element: HTMLElement) {
  const root = rootOfTarget.has(element) ? rootOfTarget.get(element) ?? null : scrollRootOf(element);
  const perRoot = registries.get(root);
  if (perRoot) {
    for (const [key, entry] of perRoot) {
      if (!entry.targets.delete(element)) continue;
      entry.observer.unobserve(element);
      if (entry.targets.size === 0) {
        entry.observer.disconnect();
        perRoot.delete(key);
      }
    }
    if (perRoot.size === 0) registries.delete(root);
  }
  const handler = focusHandlers.get(element);
  if (handler) {
    element.removeEventListener("focusin", handler);
    focusHandlers.delete(element);
  }
}

/** Reveal for good. `done` plays the transition; `shown` is instant (focus, anchors, reduced motion). */
function finish(element: HTMLElement, state: "done" | "shown") {
  if (element.getAttribute(ATTR) !== "pending") return;
  unobserve(element);
  element.setAttribute(ATTR, state);
}

/** Make the revealable section that contains `target` visible immediately (hash navigation, `scrollIntoView`, programmatic focus). */
export function revealNow(target: Element | null): void {
  const holder = target?.closest<HTMLElement>(`[${ATTR}="pending"]`);
  if (holder) finish(holder, "shown");
}

function revealForHash() {
  const id = decodeURIComponent(window.location.hash.replace(/^#/, ""));
  if (id) revealNow(document.getElementById(id));
}

function installGlobalListeners() {
  if (globalListenersInstalled || typeof window === "undefined") return;
  globalListenersInstalled = true;
  window.addEventListener("hashchange", revealForHash);
  window.addEventListener("popstate", revealForHash);
  // an in-page link (`<a href="#about">`, also react-router's <Link to="#about">) reveals its destination before it scrolls there
  document.addEventListener("click", (event) => {
    const anchor = (event.target as Element | null)?.closest?.<HTMLAnchorElement>('a[href^="#"]');
    const id = anchor?.getAttribute("href")?.slice(1);
    if (id) revealNow(document.getElementById(decodeURIComponent(id)));
  }, true);
  // reduced motion switched on while the page is open: nothing may stay hidden
  if (typeof window.matchMedia === "function") {
    window.matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", (event) => {
      if (!event.matches) return;
      for (const perRoot of [...registries.values()]) for (const entry of [...perRoot.values()]) for (const element of [...entry.targets]) finish(element, "shown");
    });
  }
}

function registryFor(root: HTMLElement | null, options: RevealOptions): Registry {
  const key = `${options.rootMargin ?? DEFAULT_ROOT_MARGIN}|${options.threshold ?? DEFAULT_THRESHOLD}`;
  let perRoot = registries.get(root);
  if (!perRoot) registries.set(root, (perRoot = new Map()));
  let entry = perRoot.get(key);
  if (!entry) {
    const observer = new IntersectionObserver((entries) => {
      for (const item of entries) if (item.isIntersecting) finish(item.target as HTMLElement, "done");
    }, { root, rootMargin: options.rootMargin ?? DEFAULT_ROOT_MARGIN, threshold: options.threshold ?? DEFAULT_THRESHOLD });
    entry = { observer, targets: new Set() };
    perRoot.set(key, entry);
  }
  return entry;
}

/**
 * Start watching an element. Returns the disposer (React cleanup). Idempotent (React StrictMode runs effects twice): an element that is already
 * revealed stays revealed, one that is already pending is simply observed again.
 */
export function observeReveal(element: HTMLElement, options: RevealOptions = {}): () => void {
  installGlobalListeners();
  const state = element.getAttribute(ATTR);
  if (state === "done" || state === "shown") return noop;

  if (state !== "pending") {
    if (!canReveal()) return noop; // no IntersectionObserver, or reduced motion: stays visible
    if (containsHashTarget(element)) return noop; // the destination of the URL hash is never hidden
    const root = scrollRootOf(element);
    const bounds: Edge = root ? root.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    if (isAboveTheFold(element.getBoundingClientRect(), bounds)) return noop; // on screen at first render: the page entry owns it
    element.setAttribute(ATTR, "pending");
  } else if (reducedMotion()) {
    finish(element, "shown");
    return noop;
  }

  if (!focusHandlers.has(element)) {
    const handler = () => finish(element, "shown"); // keyboard focus never lands in hidden content
    focusHandlers.set(element, handler);
    element.addEventListener("focusin", handler);
  }
  const root = scrollRootOf(element);
  rootOfTarget.set(element, root);
  const entry = registryFor(root, options);
  entry.targets.add(element);
  entry.observer.observe(element);
  return () => unobserve(element);
}

/** Test/diagnostic helper: how many observers are alive (one per scroll root and option set, however many elements). */
export function revealObserverCount(): number {
  let count = 0;
  for (const perRoot of registries.values()) count += perRoot.size;
  return count;
}
