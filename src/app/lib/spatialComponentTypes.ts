/**
 * Spatial component types (`mpa_spatial_components.component_type`) and their one authoritative presentation (POL-02).
 *
 * A component type describes one geographic component inside an MPA. It is distinct from the whole-MPA classification
 * (`mpas.mpa_type`, see mpaClassificationStyle.ts): the same words can occur at both levels ("Marine Sanctuary"), so every surface
 * names the level it shows. The supported identifiers mirror the backend's SUPPORTED_COMPONENT_TYPES.
 *
 * Each type has ONE entry holding its stored identifier, readable label, map glyph and fill colour. The map polygons, the map-name
 * glyphs (mapLabels.ts derives COMPONENT_TYPE_GLYPHS from here), the legend and the component indicators all read this table, so they
 * cannot drift apart. Lookups are exact-key, exactly like the glyph lookup: a stored value is never trimmed, re-cased or guessed from a
 * component name. A recorded value outside the table is "Unrecognized type"; a boundary with no component (a legacy whole-MPA
 * geometry) or a blank value is "Type not recorded". The two are never merged.
 *
 * The colours are cartographic only. They are not a legal permission or prohibition and not a management-effectiveness result (they avoid
 * red/green and the MEAT violet ramp). Colour is never the only cue: the glyph and the label always accompany it.
 */

export const SUPPORTED_SPATIAL_COMPONENT_TYPES = [
  "reserve",
  "sanctuary",
  "fish-sanctuary",
  "zone",
  "reef",
  "island",
  "buffer",
] as const;

export type SupportedSpatialComponentType = typeof SUPPORTED_SPATIAL_COMPONENT_TYPES[number];

/** One small monochrome shape per type, drawn beside map names. Unknown / legacy types get a plain dot. */
export type ComponentGlyphShape = "square" | "diamond" | "triangle" | "ring" | "hexagon" | "circle" | "bar" | "dot";

export interface SpatialComponentTypeStyle {
  /** The stored identifier, or `unrecognized` / `not-recorded` for the two fallback rows. */
  key: string;
  label: string;
  /** Null only for "Type not recorded": a whole-MPA boundary has no component, so nothing is drawn beside its name. */
  glyph: ComponentGlyphShape | null;
  color: string;
}

export const SPATIAL_COMPONENT_TYPE_STYLES: Readonly<Record<SupportedSpatialComponentType, SpatialComponentTypeStyle>> = {
  sanctuary: { key: "sanctuary", label: "Marine Sanctuary", glyph: "diamond", color: "#1d4ed8" },
  "fish-sanctuary": { key: "fish-sanctuary", label: "Fish Sanctuary", glyph: "triangle", color: "#0891b2" },
  reserve: { key: "reserve", label: "Reserve", glyph: "square", color: "#0f766e" },
  reef: { key: "reef", label: "Reef", glyph: "hexagon", color: "#db2777" },
  zone: { key: "zone", label: "Zone", glyph: "ring", color: "#d97706" },
  buffer: { key: "buffer", label: "Buffer Zone", glyph: "bar", color: "#facc15" },
  island: { key: "island", label: "Island", glyph: "circle", color: "#92400e" },
};

/** A recorded component type outside the supported set (kept as stored; its own value stays in the text). */
export const UNRECOGNIZED_COMPONENT_TYPE_STYLE: SpatialComponentTypeStyle = {
  key: "unrecognized",
  label: "Unrecognized type",
  glyph: "dot",
  color: "#57534e",
};

/** No component type at all: a legacy whole-MPA boundary (no spatial component) or a blank stored value. */
export const COMPONENT_TYPE_NOT_RECORDED_STYLE: SpatialComponentTypeStyle = {
  key: "not-recorded",
  label: "Type not recorded (whole-MPA boundary)",
  glyph: null,
  color: "#a8a29e",
};

function isSupported(value: string): value is SupportedSpatialComponentType {
  return Object.prototype.hasOwnProperty.call(SPATIAL_COMPONENT_TYPE_STYLES, value);
}

/** The presentation of one stored component type. `undefined`, null and blank mean "not recorded"; anything else unknown is "unrecognized". */
export function getSpatialComponentTypeStyle(type: string | null | undefined): SpatialComponentTypeStyle {
  if (typeof type !== "string" || !type.trim()) return COMPONENT_TYPE_NOT_RECORDED_STYLE;
  return isSupported(type) ? SPATIAL_COMPONENT_TYPE_STYLES[type] : UNRECOGNIZED_COMPONENT_TYPE_STYLE;
}

export function spatialComponentTypeLabel(value: string): string {
  if (isSupported(value)) return SPATIAL_COMPONENT_TYPE_STYLES[value].label;
  return value.replace(/[-_]/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/**
 * Legend rows for the Component Type colouring: the seven supported types always (a stable, learnable key), then a fallback row only
 * when the displayed data actually has that case.
 */
export function getSpatialComponentTypeLegendEntries(presence: { unrecognized?: boolean; notRecorded?: boolean } = {}): SpatialComponentTypeStyle[] {
  return [
    ...SUPPORTED_SPATIAL_COMPONENT_TYPES.map((type) => SPATIAL_COMPONENT_TYPE_STYLES[type]),
    ...(presence.unrecognized ? [UNRECOGNIZED_COMPONENT_TYPE_STYLE] : []),
    ...(presence.notRecorded ? [COMPONENT_TYPE_NOT_RECORDED_STYLE] : []),
  ];
}
