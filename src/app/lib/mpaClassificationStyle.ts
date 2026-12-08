/**
 * Canonical MPA classification styling (whole-MPA `mpas.mpa_type`).
 *
 * Classification sets the base color; boundary lifecycle (Current / Pending /
 * Draft) and selection only change line/fill treatment, never the hue.
 *
 * Classification policy (POL-01): the project's adopted whole-MPA framework is
 * Locally Managed MPA / NIPAS Protected Seascape. Only those two are offered for
 * new records and new classification assignments. Marine Sanctuary and Marine
 * Reserve were offered by earlier versions of the system; records that already
 * hold them keep them (never rewritten, never guessed into another value) and are
 * shown as "earlier classifications". The pre-migration zone-style keys (core,
 * buffer, ...) are older still. Every recorded value keeps its own colour, so no
 * historical value is drawn in a colour the legend gives to another class.
 */

export interface MpaClassificationStyle {
  key: string;
  label: string;
  color: string;
}

/**
 * How a stored whole-MPA classification relates to the adopted framework:
 * - adopted: offered for new records and assignments
 * - earlier: offered by earlier versions (Marine Sanctuary / Marine Reserve); kept on existing records only
 * - legacy: pre-migration zone-style values; kept on existing records only
 * - unrecognized: a recorded value the application does not know
 * - not-recorded: null or blank
 */
export type MpaClassificationKind = "adopted" | "earlier" | "legacy" | "unrecognized" | "not-recorded";

/** The adopted classifications, in their established order (the first is the registration default). */
export const ADOPTED_MPA_CLASSIFICATION_STYLES: readonly MpaClassificationStyle[] = [
  { key: "locally-managed", label: "Locally Managed MPA", color: "#22c55e" },
  { key: "nipas-seascape", label: "NIPAS Protected Seascape", color: "#eab308" },
];

/** Recognised by the backend and kept on existing records, but no longer offered for new assignments. */
export const EARLIER_MPA_CLASSIFICATION_STYLES: readonly MpaClassificationStyle[] = [
  { key: "marine sanctuary", label: "Marine Sanctuary", color: "#0ea5e9" },
  { key: "marine reserve", label: "Marine Reserve", color: "#14b8a6" },
];

/** Every value the backend recognises (SUPPORTED_MPA_TYPES in api/mpas.ts). */
export const MPA_CLASSIFICATION_STYLES: readonly MpaClassificationStyle[] = [
  ...EARLIER_MPA_CLASSIFICATION_STYLES,
  ...ADOPTED_MPA_CLASSIFICATION_STYLES,
];

/**
 * Legacy pre-migration type values; kept so historical records stay readable. POL-01 D3: they used to reuse the four current hues, so a
 * legacy `buffer` MPA was drawn in the colour the legend called "Marine Reserve". Each now has its own colour (labels and stored values
 * are unchanged).
 */
const LEGACY_CLASSIFICATION_STYLES: readonly MpaClassificationStyle[] = [
  { key: "core", label: "Core Protection", color: "#c2410c" },
  { key: "buffer", label: "Buffer Zone", color: "#a21caf" },
  { key: "multiple-use", label: "Multiple Use", color: "#4338ca" },
  { key: "fishery-reserve", label: "Fishery Reserve", color: "#713f12" },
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

const KIND_BY_KEY = new Map<string, MpaClassificationKind>([
  ...ADOPTED_MPA_CLASSIFICATION_STYLES.map((style) => [normalizeClassification(style.key), "adopted"] as const),
  ...EARLIER_MPA_CLASSIFICATION_STYLES.map((style) => [normalizeClassification(style.key), "earlier"] as const),
  ...LEGACY_CLASSIFICATION_STYLES.map((style) => [normalizeClassification(style.key), "legacy"] as const),
]);

const STYLE_BY_KEY = new Map(
  [...MPA_CLASSIFICATION_STYLES, ...LEGACY_CLASSIFICATION_STYLES]
    .map((style) => [normalizeClassification(style.key), style]),
);

export function getMpaClassificationKind(mpaType: string | null | undefined): MpaClassificationKind {
  if (typeof mpaType !== "string" || !mpaType.trim()) return "not-recorded";
  return KIND_BY_KEY.get(normalizeClassification(mpaType)) ?? "unrecognized";
}

/** True only for the two classifications offered for new records and new assignments (exact stored identifiers). */
export function isAdoptedMpaClassification(mpaType: string | null | undefined): boolean {
  return ADOPTED_MPA_CLASSIFICATION_STYLES.some((style) => style.key === mpaType);
}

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

/** Suffix that marks a recorded value as outside the adopted framework (empty for adopted, unknown and missing values). */
export const EARLIER_CLASSIFICATION_NOTE = "earlier classification";

/**
 * The label shown wherever a whole-MPA classification is displayed on its own (map lists, selected-MPA information, popups, reviews). An
 * earlier or legacy value is marked, so a whole-MPA "Marine Sanctuary" is never mistaken for an adopted class or for the Marine Sanctuary
 * component type.
 */
export function mpaClassificationDisplayLabel(mpaType: string | null | undefined): string {
  const label = mpaClassificationLabel(mpaType);
  const kind = getMpaClassificationKind(mpaType);
  return kind === "earlier" || kind === "legacy" ? `${label} (${EARLIER_CLASSIFICATION_NOTE})` : label;
}

export function getMpaClassificationColor(mpaType: string | null | undefined): string {
  return getMpaClassificationStyle(mpaType).color;
}

export interface MpaClassificationLegendEntry extends MpaClassificationStyle {
  kind: MpaClassificationKind;
}

/**
 * Legend rows, derived from the same mapping used for polygons.
 *
 * With `presentValues` (the classifications of the MPAs on the map): the two adopted classifications always, then every earlier, legacy
 * or unclassified value only when it is actually present, each with its own colour. Without it: every recognised value plus Unclassified.
 */
export function getMpaClassificationLegendEntries(presentValues?: Iterable<string | null | undefined>): MpaClassificationLegendEntry[] {
  const withKind = (style: MpaClassificationStyle, kind: MpaClassificationKind) => ({ ...style, kind });
  if (!presentValues) {
    return [
      ...MPA_CLASSIFICATION_STYLES.map((style) => withKind(style, getMpaClassificationKind(style.key))),
      withKind(UNCLASSIFIED_MPA_STYLE, "unrecognized"),
    ];
  }
  const present = new Map<string, MpaClassificationLegendEntry>();
  let unclassified = false;
  for (const value of presentValues) {
    const kind = getMpaClassificationKind(value);
    if (kind === "adopted") continue;
    if (kind === "earlier" || kind === "legacy") {
      const style = getMpaClassificationStyle(value);
      present.set(style.key, withKind(style, kind));
    } else unclassified = true;
  }
  const order = [...EARLIER_MPA_CLASSIFICATION_STYLES, ...LEGACY_CLASSIFICATION_STYLES].map((style) => style.key);
  return [
    ...ADOPTED_MPA_CLASSIFICATION_STYLES.map((style) => withKind(style, "adopted")),
    ...[...present.values()].sort((left, right) => order.indexOf(left.key) - order.indexOf(right.key)),
    ...(unclassified ? [withKind(UNCLASSIFIED_MPA_STYLE, "unrecognized")] : []),
  ];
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

/** Parent fill in the Component Type colouring when it has rendered children (POL-02 D5: 0.12-0.15). */
export const REDUCED_PARENT_FILL_OPACITY = 0.13;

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
  /**
   * Component Type colouring only (POL-02 D5): a parent drawn under children of other types keeps its own hue but only a faint fill, so
   * the children's colours stay readable through it. Its outline is unchanged. No effect on standalone or child polygons.
   */
  reduceParentFill?: boolean;
}) {
  const {
    classificationColor,
    strokeBase,
    boundaryStatus,
    role = "standalone",
    selectedPart = false,
    hoveredPart = false,
    emphasized = false,
    reduceParentFill = false,
  } = input;
  const treatment = ROLE_TREATMENT[role];
  const baseFill = role === "parent" && reduceParentFill ? REDUCED_PARENT_FILL_OPACITY : treatment.fillOpacity;
  const lifecycleFactor = boundaryStatus ? LIFECYCLE_FILL_FACTOR[boundaryStatus] ?? 1 : 1;
  const emphasisFill = selectedPart ? 0.15 : emphasized ? 0.07 : 0;
  const fillOpacity = Math.min(0.65, Number((baseFill * lifecycleFactor + emphasisFill).toFixed(3)));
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
