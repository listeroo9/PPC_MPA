import type { MPA, MpaOrdinanceReference, MpaSpatialComponent } from "../data/mockData";
import { summarizeMpaSpatialStructure } from "./dashboardReportSelectors.ts";
import { getMpaSpatialComponents } from "./mpaSpatialComponents.ts";
import { ordinanceNumberLabel } from "./ordinanceNumber.ts";

/**
 * Analytics & Reports presentation of an MPA's spatial components, loaded through the shared spatial context. Never reports the
 * legacy single-component fallback as data: nothing is counted or measured until the MPA's components are loaded, and a failed load
 * reads as unavailable (not as "no components"). Areas are the server-calculated current extent (`summarizeMpaSpatialStructure`), never a client calculation.
 */

/** The shared spatial context's state for one MPA's component list. */
export type ComponentLoadState = { kind: "loading" } | { kind: "unavailable" } | { kind: "loaded"; count: number };
/** The shared spatial context's state for one component's current boundary. */
export type BoundaryLoadState = "loading" | "loaded" | "none" | "unavailable";

/** A recorded source as data: the ordinance itself, or the stated condition (the same words as the text fields). */
export type ReportSourceReference =
  | { kind: "ordinance"; ordinance: MpaOrdinanceReference }
  | { kind: "stated"; text: string };

export interface ReportComponent {
  name: string;
  hierarchy: string;
  /** Complete references for the screen, print and CSV exports. */
  established: string;
  currentBoundary: string;
  /** The same sources as data, for the formal PDF's concise citations (lib/reportPdfSources, REPORT-05B). */
  establishedSource: ReportSourceReference;
  currentBoundarySource: ReportSourceReference;
}

export interface ReportSpatial {
  status: "loading" | "unavailable" | "ready";
  /** The calculated area in hectares, only when every active component's current boundary is known. */
  areaHa?: number;
  areaState: "value" | "notAvailable" | "loading" | "unavailable" | "noComponents";
  componentLabel: string;
  /** The counts behind componentLabel (ready with active components only); the printed monitoring summary shows them per line. */
  counts?: { active: number; topLevel: number; nested: number };
  components: ReportComponent[];
  /** One line for print and CSV; empty until components are loaded. */
  provenance: string;
}

function sourceReference(reference: MpaOrdinanceReference | undefined, sourceId: string | null | undefined, missing: string): ReportSourceReference {
  if (reference) return { kind: "ordinance", ordinance: reference };
  return { kind: "stated", text: sourceId ? "a recorded ordinance whose details are unavailable" : missing };
}

function sourceLabel(source: ReportSourceReference) {
  return source.kind === "ordinance" ? `${ordinanceNumberLabel(source.ordinance.number)} — ${source.ordinance.title}` : source.text;
}

export function reportSpatialFor(
  mpa: MPA,
  componentState: ComponentLoadState,
  boundaryState: (componentId: string) => BoundaryLoadState,
): ReportSpatial {
  if (componentState.kind === "loading") {
    return { status: "loading", areaState: "loading", componentLabel: "Loading", components: [], provenance: "" };
  }
  if (componentState.kind === "unavailable") {
    return { status: "unavailable", areaState: "unavailable", componentLabel: "Unavailable", components: [], provenance: "" };
  }
  const active = (mpa.spatialComponents ?? []).filter((component) => component.status !== "retired");
  if (componentState.count === 0 || active.length === 0) {
    return { status: "ready", areaState: "noComponents", componentLabel: "No active components recorded", components: [], provenance: "" };
  }
  const summary = summarizeMpaSpatialStructure(mpa);
  const states = active.map((component) => boundaryState(component.id));
  const areaState: ReportSpatial["areaState"] = states.includes("loading")
    ? "loading"
    : states.includes("unavailable")
      ? "unavailable"
      : summary.currentAreaHa === undefined ? "notAvailable" : "value";
  const ordered = getMpaSpatialComponents(mpa).filter((component) => component.status !== "retired");
  const byId = new Map<string, MpaSpatialComponent>(ordered.map((component) => [component.id, component]));
  const components = ordered.map((component): ReportComponent => {
    const parent = component.parentComponentId ? byId.get(component.parentComponentId) : undefined;
    const boundary = component.boundaryVersions?.find((version) => version.status === "current");
    const state = boundaryState(component.id);
    const establishedSource = sourceReference(component.establishingOrdinance, component.sourceOrdinanceId, "no establishing source recorded");
    const currentBoundarySource: ReportSourceReference = state === "loading"
      ? { kind: "stated", text: "current boundary loading" }
      : state === "unavailable"
        ? { kind: "stated", text: "current boundary unavailable" }
        : boundary
          ? sourceReference(boundary.sourceOrdinance, boundary.sourceOrdinanceId, "no source recorded")
          : { kind: "stated", text: "no current boundary" };
    return {
      name: component.name?.trim() || "Unnamed component",
      hierarchy: component.parentComponentId ? `nested in ${parent?.name?.trim() || "another component"}` : "top-level",
      established: sourceLabel(establishedSource),
      currentBoundary: sourceLabel(currentBoundarySource),
      establishedSource,
      currentBoundarySource,
    };
  });
  return {
    status: "ready",
    areaHa: areaState === "value" ? summary.currentAreaHa : undefined,
    areaState,
    componentLabel: `${summary.activeComponents} active (${summary.topLevelComponents} top-level, ${summary.nestedComponents} nested)`,
    counts: { active: summary.activeComponents, topLevel: summary.topLevelComponents, nested: summary.nestedComponents },
    components,
    provenance: components
      .map((component) => `${component.name} (${component.hierarchy}): established by ${component.established}; current boundary source: ${component.currentBoundary}`)
      .join(" | "),
  };
}

/** The table/export wording of an area state. */
export function calculatedAreaText(spatial: ReportSpatial, format: (value: number) => string): string {
  switch (spatial.areaState) {
    case "value": return `${format(spatial.areaHa as number)} ha`;
    case "loading": return "Loading";
    case "unavailable": return "Unavailable";
    case "noComponents": return "Not available (no active components)";
    case "notAvailable": return "Not available";
  }
}

/**
 * The headline calculated area of the MPAs in scope: the sum of the per-MPA server extents.
 * - "loading" / "unavailable": a spatial load is pending or failed for at least one MPA (a technical state): no total at all,
 *   never a sum of the MPAs that did load.
 * - "complete": every MPA in scope has a calculated extent.
 * - "partial": the spatial data loaded, but some MPAs legitimately have no calculated extent (no active components, or no
 *   complete set of current boundaries); the sum covers only the measured MPAs and is always labelled partial.
 * - "none": no MPA in scope has a calculated extent (or there is no MPA in scope).
 * Nothing is ever substituted for a missing extent: no zero, no declared area, no component sum.
 */
export type CalculatedAreaTotal =
  | { kind: "loading"; total: number }
  | { kind: "unavailable"; total: number; failed: number }
  | { kind: "complete"; total: number; measured: number; areaHa: number }
  | { kind: "partial"; total: number; measured: number; areaHa: number; noComponents: number; incomplete: number }
  | { kind: "none"; total: number; noComponents: number; incomplete: number };

/** Decimal places of a number as JavaScript writes it, including exponent forms (1e-7 -> 7, 1.25e-5 -> 7). */
function decimalPlaces(value: number): number {
  const [mantissa, exponent = "0"] = String(value).toLowerCase().split("e");
  return Math.max(0, (mantissa.split(".")[1] ?? "").length - Number(exponent));
}

export function calculatedAreaTotal(spatials: readonly Pick<ReportSpatial, "areaState" | "areaHa">[]): CalculatedAreaTotal {
  const total = spatials.length;
  const failed = spatials.filter((spatial) => spatial.areaState === "unavailable").length;
  if (spatials.some((spatial) => spatial.areaState === "loading")) return { kind: "loading", total };
  if (failed > 0) return { kind: "unavailable", total, failed };
  const measured = spatials.filter((spatial) => spatial.areaState === "value" && spatial.areaHa !== undefined);
  const noComponents = spatials.filter((spatial) => spatial.areaState === "noComponents").length;
  const incomplete = total - measured.length - noComponents;
  if (!measured.length) return { kind: "none", total, noComponents, incomplete };
  // The sum is rounded to the largest number of decimal places among the server values it adds, which removes binary
  // floating-point noise (59.19937999999999 -> 59.19938; 1237057.29859399 -> 1237057.298594) without dropping a real digit.
  const places = Math.min(20, Math.max(...measured.map((spatial) => decimalPlaces(spatial.areaHa as number))));
  const areaHa = Number(measured.reduce((sum, spatial) => sum + (spatial.areaHa as number), 0).toFixed(places));
  return measured.length === total
    ? { kind: "complete", total, measured: total, areaHa }
    : { kind: "partial", total, measured: measured.length, areaHa, noComponents, incomplete };
}

/** The value of the headline figure; a partial sum always says so in the value itself. */
export function calculatedAreaTotalText(summary: CalculatedAreaTotal, format: (value: number) => string): string {
  switch (summary.kind) {
    case "loading": return "Loading";
    case "unavailable": return "Unavailable";
    case "none": return "Not available";
    case "complete": return `${format(summary.areaHa)} ha`;
    case "partial": return `${format(summary.areaHa)} ha (partial: ${summary.measured} of ${summary.total} MPAs)`;
  }
}

/** Why the headline figure is partial, unavailable or not available (empty for a complete total). */
export function calculatedAreaTotalNote(summary: CalculatedAreaTotal): string {
  const mpas = (count: number) => `${count} MPA${count === 1 ? "" : "s"}`;
  const gaps = (noComponents: number, incomplete: number) => [
    noComponents ? `${mpas(noComponents)} with no active components` : "",
    incomplete ? `${mpas(incomplete)} without a complete set of current boundaries` : "",
  ].filter(Boolean).join(", ");
  switch (summary.kind) {
    case "loading": return "Spatial data is still loading; no total is given.";
    case "unavailable": return `Spatial data could not be loaded for ${mpas(summary.failed)}; no total is given.`;
    case "complete": return "";
    case "none": return summary.total ? `No MPA in scope has a calculated extent (${gaps(summary.noComponents, summary.incomplete)}).` : "";
    case "partial": return `Partial: not a complete total. Not included: ${gaps(summary.noComponents, summary.incomplete)}.`;
  }
}
