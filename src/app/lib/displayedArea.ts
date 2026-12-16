import type { MPA, MpaBoundaryVersion, MpaSpatialComponent, MpaSpatialGeometry } from "../data/mockData";
import { type DisplayedArea, type GisArea, estimateGeometryAreaHa, gisGeometryKey } from "./gisArea.ts";
import { analyzeMpaSpatialExtent, getMpaSpatialComponents, validateMpaSpatialGeometry } from "./mpaSpatialComponents.ts";

/**
 * Chooses what may be shown for one displayed geometry.
 * - A server value is shown only when it was measured on this exact geometry (key match), so an edited geometry never shows the old value.
 * - Saved geometry never falls back to an estimate: a missing or mismatched server value is "unavailable".
 * - Unsaved geometry is estimated only when its topology is valid; invalid geometry is never estimated.
 */
export function resolveDisplayedArea(
  geometry: MpaSpatialGeometry | null | undefined,
  gisArea: GisArea | undefined,
  context: "saved" | "unsaved",
): DisplayedArea {
  if (gisArea && geometry && gisArea.geometryKey === gisGeometryKey(geometry)) {
    return gisArea.areaHa === null || !Number.isFinite(gisArea.areaHa) || gisArea.areaHa < 0
      ? { kind: "unavailable" }
      : { kind: "calculated", areaHa: gisArea.areaHa };
  }
  if (context === "unsaved" && geometry && validateMpaSpatialGeometry(geometry).length === 0) {
    const estimate = estimateGeometryAreaHa(geometry);
    if (estimate) return { kind: "estimate", ...estimate };
  }
  return { kind: "unavailable" };
}

/** The one version a component is drawn from: its only attached version, else its single current version. */
function displayedVersion(component: MpaSpatialComponent): MpaBoundaryVersion | undefined {
  const versions = component.boundaryVersions ?? [];
  if (versions.length === 1) return versions[0];
  const current = versions.filter((version) => version.status === "current");
  return current.length === 1 ? current[0] : undefined;
}

function sameIdSet(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const set = new Set(left);
  return set.size === right.length && right.every((id) => set.has(id));
}

/**
 * Whole-MPA area for an operational MPA as it is drawn.
 * - Every active top-level component is drawn from its current version: the server's current-only extent, but only when it measured
 *   exactly those versions (version-id set match) and was complete; otherwise "unavailable" (stale or incomplete, never an estimate).
 * - Any other selection (pending/draft display, local preview): a labelled estimate when `allowEstimate`, else "unavailable".
 * Totals are not sums: the server unions top-level components (overlaps once, children excluded) and the estimate does the same.
 */
export function resolveDisplayedExtent(mpa: MPA, options: { allowEstimate: boolean }): DisplayedArea {
  if (!mpa.spatialComponents?.length) return { kind: "unavailable" };
  // The geometry each component is drawn with (its unique current version is projected onto it, as the maps do).
  const components = getMpaSpatialComponents(mpa);
  const topLevel = components.filter((component) => !component.parentComponentId && component.status !== "retired");
  const drawn = topLevel.map((component) => ({ component, version: displayedVersion(component) }));
  const allCurrent = drawn.every(({ component, version }) => version
    && version.status === "current"
    && gisGeometryKey(version.geometry) === gisGeometryKey(component.geometry));
  if (allCurrent) {
    const extent = mpa.gisExtent;
    if (!extent || !extent.complete || extent.areaHa === null || !Number.isFinite(extent.areaHa)) return { kind: "unavailable" };
    const ids = drawn.map(({ version }) => version!.id);
    return sameIdSet(extent.boundaryVersionIds, ids) ? { kind: "calculated", areaHa: extent.areaHa } : { kind: "unavailable" };
  }
  if (!options.allowEstimate) return { kind: "unavailable" };
  const analysis = analyzeMpaSpatialExtent(components);
  return analysis.estimateAreaHa === undefined || !analysis.estimateAccuracy
    ? { kind: "unavailable" }
    : { kind: "estimate", areaHa: analysis.estimateAreaHa, accuracy: analysis.estimateAccuracy };
}
