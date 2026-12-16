import type { MPA } from "../../data/mockData";
import { getMpaSpatialComponents } from "../../lib/mpaSpatialComponents.ts";
import { resolveDisplayedExtent } from "../../lib/displayedArea.ts";
import { estimateAccuracySuffix } from "../../lib/gisArea.ts";

export type MpaBoundaryState = "current" | "pending" | "draft" | "none";

export interface MpaBoundarySummary {
  state: MpaBoundaryState;
  hasCurrent: boolean;
  hasDraft: boolean;
  hasPending: boolean;
  /**
   * Whole-MPA area of the geometry that is drawn (hectares); never the declared legal area. The server's current-only extent when every
   * drawn component is its current version, otherwise (pending/draft display) a client estimate; undefined when neither is available.
   */
  calculatedAreaHa: number | undefined;
  /** Says what the value is: the server-calculated current extent, or an estimate of the displayed (recorded) boundaries. */
  calculatedAreaLabel: string;
  calculatedAreaKind: "calculated" | "estimate" | "unavailable";
  componentCount: number;
}

/**
 * Operational boundary summary for the MPA list and detail panel. The numbers and labels mirror what the Map Editor already
 * showed ("Calculated Current GIS Area" / "Calculated Recorded Boundary Area" / "Calculated Displayed Boundary Area").
 */
export function summarizeMpaBoundaries(mpa: MPA): MpaBoundarySummary {
  const components = getMpaSpatialComponents(mpa);
  const versions = components.flatMap((component) => component.boundaryVersions ?? []);
  const hasCurrent = versions.some((version) => version.status === "current");
  const hasPending = versions.some((version) => version.status === "pending");
  const hasDraft = versions.some((version) => version.status === "draft");
  const hasRecorded = hasPending || hasDraft;
  const extent = resolveDisplayedExtent(mpa, { allowEstimate: true });
  // A pending or draft display is never labeled as the current GIS area; with no value it is named neutrally.
  const boundaryKind = hasRecorded && !hasCurrent ? "recorded" : "displayed";
  return {
    state: hasPending ? "pending" : hasDraft ? "draft" : hasCurrent || extent.kind !== "unavailable" ? "current" : "none",
    hasCurrent,
    hasDraft,
    hasPending,
    calculatedAreaHa: extent.kind === "unavailable" ? undefined : extent.areaHa,
    calculatedAreaKind: extent.kind,
    calculatedAreaLabel: extent.kind === "estimate"
      ? `Estimated ${boundaryKind} boundary area${estimateAccuracySuffix(extent.accuracy)}`
      : extent.kind === "unavailable" && hasRecorded
        ? `${boundaryKind === "recorded" ? "Recorded" : "Displayed"} boundary area`
        : "Calculated current GIS area",
    componentCount: components.length,
  };
}
