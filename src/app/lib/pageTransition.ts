import { useSyncExternalStore } from "react";
import { matchRoutes } from "react-router";

import { resolvePageDirection, type PageDirection } from "./pageDirection.ts";

/**
 * Page transition lifecycle ("close the current page, open the next one"), now direction-aware.
 *
 * The router itself is untouched. `installPageTransition` wraps `router.navigate` so that a user-initiated push navigation to a
 * different page first plays a short closing animation on the mounted page surface and only then performs the real navigation. That keeps
 * every routing guarantee in React Router:
 *  - browser back/forward (POP) never go through `router.navigate`; `installPopHandling` (below) gives them the same close -> open transition,
 *    with the direction taken from the same resolver (history delta is only its fallback);
 *  - `replace` navigations (redirects, login/logout) are immediate;
 *  - a navigation that arrives while a page is closing replaces the pending target (last one wins) and never starts a second exit;
 *  - clicking the page that is already visible while another navigation is waiting cancels the pending navigation;
 *  - if the user goes back/forward while the page is closing, the pending navigation is dropped;
 *  - if the navigation is cancelled or lands on the same page, the closing page is restored;
 *  - the closing page is `inert`, so it cannot keep usable focus or be read while it leaves;
 *  - reduced motion skips the exit completely.
 * Nothing is announced or focused until the destination really exists, because the focus/scroll logic runs on the real location change.
 *
 * Direction is decided once, here, by `resolvePageDirection` (pure, tested). It is published for the destination surface (which sets
 * `data-route-direction`) and applied to the closing page (`data-exit-direction`). Only semantic names travel; pixels live in motion.css.
 */

export type PageMotion = "enter" | "fade";

interface Surface {
  element: () => HTMLElement | null;
  key: () => string;
  motion: () => PageMotion;
}

interface NavigateTarget { to: unknown; options: Record<string, unknown> | undefined }

interface PendingNavigation {
  target: NavigateTarget;
  targetKey: string;
  kind: PageDirection;
  cancelled: boolean;
  promise: Promise<void>;
  cancel: () => void;
}

/** How long the closing phase may take before navigation proceeds anyway (animation 180ms + slack). Navigation is never blocked longer. */
const EXIT_FALLBACK_MS = 300;

let surface: Surface | null = null;
let pending: PendingNavigation | null = null;
let skipNext = false;
let skipTimer: number | undefined;
let navSource: "sidebar" | undefined;
let sourceTimer: number | undefined;
let published: { toKey: string; kind: PageDirection } | null = null;
/** A browser Back/Forward whose delivery to the router is held while the current page closes. */
let popHold: { targetKey: string; kind: PageDirection; cancelled: boolean; restore: () => void } | null = null;
let replayingPop = false;

/** Identity of a routed page: the leaf pathname without its route-parameter values (so list/detail routes share one key). */
export function contentKeyOf(leaf: { pathname: string; params: Record<string, string | undefined> } | undefined): string {
  if (!leaf) return "/";
  let path = leaf.pathname;
  for (const value of Object.values(leaf.params)) if (value) path = path.replace(`/${value}`, "");
  return path.replace(/\/+$/, "") || "/";
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** The mounted page surface registers itself so the closing phase knows what to animate. */
export function registerSurface(next: Surface): () => void {
  surface = next;
  return () => { if (surface === next) surface = null; };
}

/** True while a page is closing and a navigation (a click or browser history) is waiting for it. */
export function isClosing(): boolean {
  return pending !== null || popHold !== null;
}

/** The next navigation (and only that one) opens immediately without a closing phase, e.g. the mobile drawer, whose sheet already closes. */
export function skipNextExit(): void {
  skipNext = true;
  window.clearTimeout(skipTimer);
  skipTimer = window.setTimeout(() => { skipNext = false; }, 1000);
}

/** The next navigation came from the sidebar. Only used to tell a sidebar click from an in-page link when both are valid readings. */
export function setNavigationSource(source: "sidebar"): void {
  navSource = source;
  window.clearTimeout(sourceTimer);
  sourceTimer = window.setTimeout(() => { navSource = undefined; }, 1000);
}

/** Direction published for the page that is about to open; `initial` when nothing was published (hard load, reload, replace, history). */
export function getPublishedDirection(key: string): PageDirection {
  return published && published.toKey === key ? published.kind : "initial";
}

export function clearPublishedDirection(key: string): void {
  if (published && published.toKey === key) published = null;
}

function publish(toKey: string, kind: PageDirection): void {
  published = { toKey, kind };
}

// ---- immediate acknowledgement: the navigation target the user just chose, before the page has swapped ---------------------------
let pendingPath: string | null = null;
let pendingPathTimer: number | undefined;
const pendingPathListeners = new Set<() => void>();
const emitPendingPath = () => pendingPathListeners.forEach((listener) => listener());

function setPendingPath(path: string): void {
  pendingPath = path;
  window.clearTimeout(pendingPathTimer);
  pendingPathTimer = window.setTimeout(clearPendingPath, 1500); // safety: never leave a stale target highlighted
  emitPendingPath();
}

export function clearPendingPath(): void {
  window.clearTimeout(pendingPathTimer);
  if (pendingPath !== null) {
    pendingPath = null;
    emitPendingPath();
  }
}

/** The page the user has just chosen (set synchronously on click, cleared when that page has opened or the navigation is cancelled). */
export function usePendingPath(): string | null {
  return useSyncExternalStore(
    (listener) => { pendingPathListeners.add(listener); return () => { pendingPathListeners.delete(listener); }; },
    () => pendingPath,
    () => null,
  );
}

// ---- router wrapping --------------------------------------------------------------------------------------------------------
type NavigableRouter = {
  navigate: (to: any, options?: any) => Promise<void>;
  routes: any[];
  basename?: string;
  state: { location: { key: string; pathname: string } };
};

function targetPathname(to: unknown): string | null {
  if (typeof to === "string") {
    if (!to.startsWith("/")) return null; // relative targets are resolved by the router; leave those untouched
    return to.split(/[?#]/)[0];
  }
  if (to && typeof to === "object" && "pathname" in to && typeof (to as { pathname?: unknown }).pathname === "string") {
    const pathname = (to as { pathname: string }).pathname;
    return pathname.startsWith("/") ? pathname : null;
  }
  return null;
}

function leafFor(router: NavigableRouter, pathname: string) {
  const matches = matchRoutes(router.routes, pathname, router.basename);
  return matches?.[matches.length - 1];
}

function keyForPathname(router: NavigableRouter, pathname: string): string {
  const leaf = leafFor(router, pathname);
  return contentKeyOf(leaf ? { pathname: leaf.pathname, params: leaf.params } : { pathname, params: {} });
}

function handleOf(router: NavigableRouter, pathname: string): { depth?: number; layer?: string } | undefined {
  return leafFor(router, pathname)?.route.handle as { depth?: number; layer?: string } | undefined;
}

function depthOf(router: NavigableRouter, pathname: string): number | undefined {
  const depth = handleOf(router, pathname)?.depth;
  return typeof depth === "number" ? depth : undefined;
}

function layerOf(router: NavigableRouter, pathname: string): string | undefined {
  const layer = handleOf(router, pathname)?.layer;
  return typeof layer === "string" ? layer : undefined;
}

/** Direction from the page that is visible now to the destination. */
function directionFor(router: NavigableRouter, to: string, source: "sidebar" | undefined): PageDirection {
  const from = router.state.location.pathname;
  return resolvePageDirection({ from, to, source, action: "push", fromDepth: depthOf(router, from), toDepth: depthOf(router, to), fromLayerOver: layerOf(router, from), toLayerOver: layerOf(router, to) });
}

const CLOSING_CLASSES = ["motion-page-exit", "motion-page-exit-fade"];

/** Plays the closing animation on the mounted page and resolves when it ends (or after a short safety timeout). */
function closeCurrentPage(kind: PageDirection): { done: Promise<void>; restore: () => void } {
  const element = surface?.element() ?? null;
  if (!element || !surface) return { done: Promise.resolve(), restore: () => undefined };
  // A page that contains a Leaflet map never receives a transform: its exit is opacity-only whatever its category.
  const opacityOnly = surface.motion() === "fade" || element.querySelector(".leaflet-container") !== null;
  const className = opacityOnly ? "motion-page-exit-fade" : "motion-page-exit";
  element.setAttribute("data-exit-direction", kind);
  element.setAttribute("inert", ""); // the old page must not keep usable focus or be read while it leaves
  element.classList.add(className);
  const done = new Promise<void>((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      element.removeEventListener("animationend", onEnd);
      window.clearTimeout(timer);
      resolve();
    };
    const onEnd = (event: AnimationEvent) => { if (event.target === element) finish(); };
    element.addEventListener("animationend", onEnd);
    const timer = window.setTimeout(finish, EXIT_FALLBACK_MS);
  });
  return {
    done,
    restore: () => {
      if (!element.isConnected) return;
      element.classList.remove(...CLOSING_CLASSES);
      element.removeAttribute("inert");
      element.removeAttribute("data-exit-direction");
    },
  };
}


// ---- browser history (Back / Forward) ---------------------------------------------------------------------------------------
/** React Router keeps its position in the native history state (`history.state.idx`); nothing is stored anywhere else. */
function historyIndex(): number | null {
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === "number" ? idx : null;
}

/**
 * Gives browser Back/Forward the same close -> open transition as a click, through the SAME controller and resolver.
 *
 * The browser has already moved by the time `popstate` fires, and React Router would swap the page at once. So a `popstate` listener that is
 * registered before the router's own (see `popHandler`) works out where the history entry is going, then:
 *  - same page surface (hash, query, same route) or reduced motion or no mounted surface: only publishes the direction and lets the router go;
 *  - otherwise holds the event, closes the current page (the same `closeCurrentPage`), and then delivers one `popstate` to the router, so the
 *    new page opens with the published direction. Several history moves while holding collapse into the final entry: only the latest target
 *    is delivered, intermediate pages are never animated or even rendered.
 * A click navigation that is still closing loses to history (it is cancelled and its page restored). A reload or a typed URL never fires
 * `popstate`, so it stays `initial`. `push`/`replace` are untouched.
 */
let popHandler: ((event: PopStateEvent) => void) | null = null;
// Registered when this module loads, i.e. BEFORE `createBrowserRouter` attaches its own `popstate` listener: listeners on the window run in
// registration order, and the router would otherwise swap the page before the current one could close. (Guarded for hot reload.)
if (typeof window !== "undefined" && !(window as unknown as { __pagePopstate?: boolean }).__pagePopstate) {
  (window as unknown as { __pagePopstate?: boolean }).__pagePopstate = true;
  window.addEventListener("popstate", (event) => popHandler?.(event), true);
}

function installPopHandling(router: NavigableRouter & { subscribe: (listener: (state: any) => void) => () => void }): void {
  if (typeof window === "undefined") return;
  let lastIdx = historyIndex();
  // the position the router has actually settled on (never advanced while a pop is held)
  router.subscribe((state) => { if (state.navigation?.state === "idle" && !popHold) lastIdx = historyIndex(); });

  popHandler = (event) => {
    if (replayingPop) return;
    const pathname = window.location.pathname;
    const fromPath = router.state.location.pathname;
    const targetKey = keyForPathname(router, pathname);
    const idx = historyIndex();
    const delta = idx !== null && lastIdx !== null ? idx - lastIdx : null;
    const sameSurface = !surface || targetKey === surface.key();

    // History is authoritative: a click navigation that is waiting for the page to close is dropped, its page restored.
    if (pending) pending.cancel();

    if (sameSurface) {
      // back to the page that is (still) showing: nothing to travel; if a hold was waiting, it is cancelled and the page restored
      if (popHold) { popHold.cancelled = true; popHold.restore(); popHold = null; }
      return;
    }

    const kind = resolvePageDirection({ from: fromPath, to: pathname, action: "pop", delta, fromDepth: depthOf(router, fromPath), toDepth: depthOf(router, pathname), fromLayerOver: layerOf(router, fromPath), toLayerOver: layerOf(router, pathname) });
    const element = surface?.element() ?? null;

    if (prefersReducedMotion() || !element) {
      if (popHold) { popHold.cancelled = true; popHold.restore(); popHold = null; }
      publish(targetKey, kind);
      return;
    }

    event.stopImmediatePropagation(); // the router hears about it after the page has closed
    if (popHold) { popHold.targetKey = targetKey; popHold.kind = kind; return; } // latest entry wins, no second exit

    setPendingPath(pathname);
    const startedAt = router.state.location.key;
    const closing = closeCurrentPage(kind);
    const hold = { targetKey, kind, cancelled: false, restore: () => { closing.restore(); clearPendingPath(); } };
    popHold = hold;
    void closing.done.then(() => {
      if (hold.cancelled || popHold !== hold) return;
      popHold = null;
      publish(hold.targetKey, hold.kind);
      replayingPop = true;
      try { window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state })); } finally { replayingPop = false; }
      // if the router did not move (blocked, or it landed on the same page) bring the closing page back instead of leaving it inert
      window.setTimeout(() => { if (router.state.location.key === startedAt && popHold === null && pending === null) hold.restore(); }, 150);
    });
  };
}

/** Wraps `router.navigate` once. Returns the same router. */
export function installPageTransition<T extends NavigableRouter>(router: T): T {
  const original = router.navigate.bind(router);
  router.navigate = ((to: unknown, options?: Record<string, unknown>) => {
    const skip = skipNext;
    skipNext = false;
    const source = navSource;
    navSource = undefined;

    const pathname = typeof to === "number" || options?.replace ? null : targetPathname(to);
    const currentKey = surface?.key();
    const targetKey = pathname ? keyForPathname(router, pathname) : null;
    const differs = Boolean(surface && pathname && targetKey !== currentKey);

    // The user changed their mind and chose the page that is already visible: drop the waiting navigation, bring the page back.
    if (pending && surface && pathname && targetKey === currentKey) {
      pending.cancel();
      return Promise.resolve();
    }
    if (!differs || !pathname || !targetKey) return original(to, options);

    setPendingPath(pathname);
    const kind = directionFor(router, pathname, source);

    // No closing phase (mobile drawer, reduced motion): publish the direction and open the destination straight away.
    if (skip || prefersReducedMotion()) {
      publish(targetKey, kind);
      return original(to, options);
    }

    // Browser history is already moving to another page (held while this one closes): history is authoritative, the click is dropped.
    if (popHold) return Promise.resolve();

    // A page is already closing: the latest intent wins, no second exit starts. Direction follows the final target.
    if (pending) {
      pending.target = { to, options };
      pending.targetKey = targetKey;
      pending.kind = kind;
      return pending.promise;
    }

    const startedAt = router.state.location.key;
    const closing = closeCurrentPage(kind);
    const record: PendingNavigation = {
      target: { to, options },
      targetKey,
      kind,
      cancelled: false,
      promise: Promise.resolve(),
      cancel: () => {
        record.cancelled = true;
        if (pending === record) pending = null;
        closing.restore();
        clearPendingPath();
      },
    };
    pending = record;
    record.promise = closing.done.then(async () => {
      if (record.cancelled) return;
      pending = null;
      // The user went back/forward (or something else navigated) while the page was closing: that wins, drop the stale navigation.
      if (router.state.location.key !== startedAt) {
        closing.restore();
        clearPendingPath();
        return;
      }
      publish(record.targetKey, record.kind);
      await original(record.target.to, record.target.options);
      // Only bring the old page back when the navigation did not happen (cancelled/blocked/same page). When the location changed, React is
      // about to swap the surface, and restoring now would flash the old page for a frame.
      if (router.state.location.key === startedAt) { closing.restore(); clearPendingPath(); }
    });
    return record.promise;
  }) as T["navigate"];
  installPopHandling(router as unknown as NavigableRouter & { subscribe: (listener: (state: any) => void) => () => void });
  return router;
}
