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

export interface ReportComponent {
  name: string;
  hierarchy: string;
  established: string;
  currentBoundary: string;
}

export interface ReportSpatial {
  status: "loading" | "unavailable" | "ready";
  /** The calculated area in hectares, only when every active component's current boundary is known. */
  areaHa?: number;
  areaState: "value" | "notAvailable" | "loading" | "unavailable" | "noComponents";
  componentLabel: string;
  components: ReportComponent[];
  /** One line for print and CSV; empty until components are loaded. */
  provenance: string;
}

function sourceLabel(reference: MpaOrdinanceReference | undefined, sourceId: string | null | undefined, missing: string) {
  if (reference) return `${ordinanceNumberLabel(reference.number)} — ${reference.title}`;
  return sourceId ? "a recorded ordinance whose details are unavailable" : missing;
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
    return {
      name: component.name?.trim() || "Unnamed component",
      hierarchy: component.parentComponentId ? `nested in ${parent?.name?.trim() || "another component"}` : "top-level",
      established: sourceLabel(component.establishingOrdinance, component.sourceOrdinanceId, "no establishing source recorded"),
      currentBoundary: state === "loading"
        ? "current boundary loading"
        : state === "unavailable"
          ? "current boundary unavailable"
          : boundary
            ? sourceLabel(boundary.sourceOrdinance, boundary.sourceOrdinanceId, "no source recorded")
            : "no current boundary",
    };
  });
  return {
    status: "ready",
    areaHa: areaState === "value" ? summary.currentAreaHa : undefined,
    areaState,
    componentLabel: `${summary.activeComponents} active (${summary.topLevelComponents} top-level, ${summary.nestedComponents} nested)`,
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
