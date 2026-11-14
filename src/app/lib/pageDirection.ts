import { HIERARCHY, navIndex } from "../layouts/navigation.ts";

/**
 * Direction of a page change, as meaning (never pixels). The motion layer translates each kind into CSS.
 *
 *  - `sidebar-down` / `sidebar-up`: the destination sits lower / higher in the sidebar order. Content travels up / down.
 *  - `forward` / `back`: a genuine hierarchy relationship (drill in / return), as a physical book: forward pulls the current page LEFT and
 *    the next page arrives from the RIGHT; back is the exact mirror.
 *  - `layer-down` / `layer-up`: a page that layers over another surface (the Researcher Portal over Landing, declared once in route
 *    metadata): it drops in from above, and lifts away upward to reveal the surface beneath.
 *  - `neutral`: the relationship is unknown. Fade and settle only; a direction is never guessed.
 *  - `initial`: there is no outgoing page (hard load, reload, replace redirect). Calm fade and settle, no travel.
 *  - `none`: the same logical page; no page transition.
 */
export type PageDirection = "none" | "neutral" | "initial" | "sidebar-down" | "sidebar-up" | "forward" | "back" | "layer-down" | "layer-up";

export interface DirectionInput {
  /** Pathname of the page the user is leaving (the page that is visible now). */
  from: string | null;
  /** Pathname of the destination. */
  to: string;
  /** "sidebar" when the user clicked a sidebar item. Needed only where a hierarchy pair is also a sidebar pair. */
  source?: "sidebar";
  /** How the destination is reached. `push` is a user navigation; everything else has no meaningful outgoing page here. */
  action?: "push" | "pop" | "replace" | "initial";
  /** History delta for a POP (negative = back, positive = forward); `null`/undefined when unknown. */
  delta?: number | null;
  /** Hierarchy depth of the pages (route `handle.depth`) for the public surface; undefined = unknown. */
  fromDepth?: number;
  toDepth?: number;
  /** Route metadata `handle.layer`: the path of the surface this page layers over (e.g. the Researcher Portal over Landing). */
  fromLayerOver?: string;
  toLayerOver?: string;
}

const trim = (path: string) => path.replace(/\/+$/, "") || "/";

/** `forward` when `to` is a declared child of `from`, `back` when `to` is the parent of `from`. */
function hierarchyRelation(from: string, to: string): "forward" | "back" | null {
  const a = trim(from);
  const b = trim(to);
  for (const pair of HIERARCHY) {
    if (pair.parent === a && pair.child === b) return "forward";
    if (pair.child === a && pair.parent === b) return "back";
  }
  return null;
}

/**
 * Deterministic priority:
 *  A. same page -> none
 *  A2. layer relationship (declared in route metadata) -> layer-down / layer-up
 *  B. sidebar <-> sidebar by flat sidebar index (unless it is a hierarchy pair reached from outside the sidebar)
 *  C. declared hierarchy (admin pairs, or public depth; equal public depth is a declared lateral -> neutral)
 *  D. browser Back/Forward fallback by history delta (pages whose relationship is otherwise unknown)
 *  E. everything else -> neutral
 */
export function resolvePageDirection(input: DirectionInput): PageDirection {
  const action = input.action ?? "push";
  if (action === "initial" || action === "replace" || input.from === null) return "initial";
  const from = trim(input.from);
  const to = trim(input.to);
  if (from === to) return "none";

  // A page that layers over another surface drops in from above; leaving it lifts it away upward (takes precedence over depth and history)
  if (input.toLayerOver !== undefined && trim(input.toLayerOver) === from) return "layer-down";
  if (input.fromLayerOver !== undefined && trim(input.fromLayerOver) === to) return "layer-up";

  const hierarchy = hierarchyRelation(from, to);
  const fromIndex = navIndex(from);
  const toIndex = navIndex(to);
  if (fromIndex !== null && toIndex !== null && fromIndex !== toIndex) {
    if (hierarchy && input.source !== "sidebar") return hierarchy;
    return toIndex > fromIndex ? "sidebar-down" : "sidebar-up";
  }
  if (hierarchy) return hierarchy;

  if (input.fromDepth !== undefined && input.toDepth !== undefined) {
    // Both pages sit in the declared public hierarchy: a different depth is drill-in / return; the SAME depth is a declared lateral relationship,
    // which stays neutral even when it was reached through browser history (history only breaks ties for pages whose relationship is unknown).
    return input.toDepth === input.fromDepth ? "neutral" : input.toDepth > input.fromDepth ? "forward" : "back";
  }
  if (action === "pop" && typeof input.delta === "number" && input.delta !== 0) return input.delta < 0 ? "back" : "forward";
  return "neutral";
}
