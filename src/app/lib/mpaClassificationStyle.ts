/**
 * Canonical MPA classification styling (whole-MPA `mpas.mpa_type`).
 *
 * Classification sets the base color; boundary lifecycle (Current / Pending /
 * Draft) and selection only change line/fill treatment, never the hue.
 *
 * The hex values are the project's established map palette (previously
 * duplicated in MapView / SimpleMapView / the public legend). The current
 * classifications reuse those exact hues; the legacy zone-style keys keep
 * their original colors so older records are unaffected.
 */

export interface MpaClassificationStyle {
  key: string;
  label: string;
  color: string;
}

/** Current supported classifications (see SUPPORTED_MPA_TYPES in api/mpas.ts). */
export const MPA_CLASSIFICATION_STYLES: readonly MpaClassificationStyle[] = [
  { key: "marine sanctuary", label: "Marine Sanctuary", color: "#0ea5e9" },
  { key: "marine reserve", label: "Marine Reserve", color: "#14b8a6" },
  { key: "locally-managed", label: "Locally Managed MPA", color: "#22c55e" },
  { key: "nipas-seascape", label: "NIPAS Protected Seascape", color: "#eab308" },
];

/** Legacy pre-migration type values; kept so historical records render as before. */
const LEGACY_CLASSIFICATION_STYLES: readonly MpaClassificationStyle[] = [
  { key: "core", label: "Core Protection", color: "#0ea5e9" },
  { key: "buffer", label: "Buffer Zone", color: "#14b8a6" },
  { key: "multiple-use", label: "Multiple Use", color: "#22c55e" },
  { key: "fishery-reserve", label: "Fishery Reserve", color: "#eab308" },
];

/** Existing neutral fallback for null / unknown / unsupported classifications. */
export const UNCLASSIFIED_MPA_STYLE: MpaClassificationStyle = {
  key: "unclassified",
  label: "Unclassified",
  color: "#6b7280",
};

function normalizeClassification(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, " ");
}

const STYLE_BY_KEY = new Map(
  [...MPA_CLASSIFICATION_STYLES, ...LEGACY_CLASSIFICATION_STYLES]
    .map((style) => [normalizeClassification(style.key), style]),
);

export function getMpaClassificationStyle(mpaType: string | null | undefined): MpaClassificationStyle {
  if (typeof mpaType !== "string" || !mpaType.trim()) return UNCLASSIFIED_MPA_STYLE;
  return STYLE_BY_KEY.get(normalizeClassification(mpaType)) ?? UNCLASSIFIED_MPA_STYLE;
}

/**
 * Human-readable label for a stored whole-MPA classification (POL-03). Reads the labels above and never changes the stored value. A
 * value with no known label stays distinguishable: it is shown as written and marked, never as another classification or "Unclassified".
 */
export function mpaClassificationLabel(mpaType: string | null | undefined): string {
  if (typeof mpaType !== "string" || !mpaType.trim()) return "Not recorded";
  const style = STYLE_BY_KEY.get(normalizeClassification(mpaType));
  return style ? style.label : `${mpaType.trim()} (unrecognized classification)`;
}

export function getMpaClassificationColor(mpaType: string | null | undefined): string {
  return getMpaClassificationStyle(mpaType).color;
}

/** Legend rows, derived from the same mapping used for polygons. */
export function getMpaClassificationLegendEntries(): MpaClassificationStyle[] {
  return [...MPA_CLASSIFICATION_STYLES, UNCLASSIFIED_MPA_STYLE];
}

export type BoundaryLifecycleStatus = "current" | "pending" | "draft" | string | undefined;

/**
 * Deterministically darken a #rrggbb color toward black (amount 0..1).
 * Used for strokes so outlines stay in the classification hue family.
 */
export function shadeMpaColor(hex: string, amount: number): string {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return hex;
  const factor = 1 - Math.min(Math.max(amount, 0), 1);
  const value = parseInt(match[1], 16);
  const channel = (shift: number) => Math.round(((value >> shift) & 0xff) * factor)
    .toString(16)
    .padStart(2, "0");
  return `#${channel(16)}${channel(8)}${channel(0)}`;
}

/**
 * How a polygon sits in its MPA's component hierarchy:
 * - standalone: top-level with no active children (e.g. a single-component MPA)
 * - parent: top-level (or intermediate) component that contains children
 * - child: component with a parent component
 */
export type MpaComponentRole = "standalone" | "parent" | "child";

const ROLE_TREATMENT: Record<MpaComponentRole, { fillOpacity: number; strokeShade: number; weight: number; opacity: number }> = {
  // Unchanged look for single-component MPAs (previous default fill 0.4, weight 2).
  standalone: { fillOpacity: 0.4, strokeShade: 0.15, weight: 2, opacity: 0.9 },
  // Calmer fill so internal components stay readable; firm outer edge.
  parent: { fillOpacity: 0.28, strokeShade: 0.2, weight: 2.5, opacity: 0.95 },
  // Same hue, slightly denser fill, much darker and heavier edge over the parent fill.
  child: { fillOpacity: 0.32, strokeShade: 0.45, weight: 2.5, opacity: 1 },
};

/** Lifecycle reduces fill only; the outline stays strong so dashing remains readable. */
const LIFECYCLE_FILL_FACTOR: Record<string, number> = { pending: 0.3, draft: 0.25 };

export const SELECTED_STROKE_SHADE = 0.6;

/**
 * Leaflet path style for one component polygon.
 * classification → hue; role → fill/edge balance; lifecycle → dash + reduced fill;
 * selection → heavier, deeper same-hue outline. The fill always keeps the
 * classification color.
 */
export function getMpaComponentPolygonStyle(input: {
  classificationColor: string;
  /** Darker tone the outline is derived from (the effectiveness colouring needs it; classification derives it from the fill). */
  strokeBase?: string;
  boundaryStatus?: BoundaryLifecycleStatus;
  role?: MpaComponentRole;
  selectedPart?: boolean;
  hoveredPart?: boolean;
  emphasized?: boolean;
}) {
  const {
    classificationColor,
    strokeBase,
    boundaryStatus,
    role = "standalone",
    selectedPart = false,
    hoveredPart = false,
    emphasized = false,
  } = input;
  const treatment = ROLE_TREATMENT[role];
  const lifecycleFactor = boundaryStatus ? LIFECYCLE_FILL_FACTOR[boundaryStatus] ?? 1 : 1;
  const emphasisFill = selectedPart ? 0.15 : emphasized ? 0.07 : 0;
  const fillOpacity = Math.min(0.65, Number((treatment.fillOpacity * lifecycleFactor + emphasisFill).toFixed(3)));
  return {
    color: shadeMpaColor(strokeBase ?? classificationColor, selectedPart ? SELECTED_STROKE_SHADE : treatment.strokeShade),
    fillColor: classificationColor,
    fillOpacity,
    opacity: emphasized || selectedPart ? 1 : treatment.opacity,
    weight: treatment.weight + (selectedPart ? 2.5 : hoveredPart ? 1.5 : emphasized ? 0.5 : 0),
    dashArray: boundaryStatus === "pending" ? "8 5" : boundaryStatus === "draft" ? "3 5" : undefined,
  };
}

/** Depth of a component in its MPA hierarchy (0 = top-level). Cycle-safe. */
export function getMpaComponentDepth(
  componentId: string | undefined,
  parentById: ReadonlyMap<string, string | undefined>,
): number {
  let depth = 0;
  let parentId = componentId ? parentById.get(componentId) : undefined;
  const seen = new Set<string>(componentId ? [componentId] : []);
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    depth += 1;
    parentId = parentById.get(parentId);
  }
  return depth;
}

/** Planar ring area in degree² — only used to rank draw order, not for reporting. */
export function approximateRingArea(ring: ReadonlyArray<readonly [number, number]>): number {
  let sum = 0;
  for (let index = 0; index < ring.length; index += 1) {
    const [x1, y1] = ring[index];
    const [x2, y2] = ring[(index + 1) % ring.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

export interface MpaComponentDrawOrderEntry {
  depth: number;
  area: number;
  /** 0 = normal, 1 = its MPA is selected/hovered, 2 = this part is selected/hovered. */
  emphasis: number;
}

/**
 * Bottom-to-top ordering: parents below children (depth), then within a depth
 * band larger polygons below smaller ones (so an overlapping smaller MPA is not
 * buried), and emphasized geometry raised last within its band. Selection never
 * lifts a parent above its own children.
 */
export function compareMpaComponentDrawOrder(
  left: MpaComponentDrawOrderEntry,
  right: MpaComponentDrawOrderEntry,
): number {
  return left.depth - right.depth
    || left.emphasis - right.emphasis
    || right.area - left.area;
}
