import type { MPA } from "../../data/mockData";
import { analyzeMpaSpatialExtent, getMpaSpatialComponents } from "../../lib/mpaSpatialComponents.ts";

export type MpaBoundaryState = "current" | "pending" | "draft" | "none";

export interface MpaBoundarySummary {
  state: MpaBoundaryState;
  hasCurrent: boolean;
  hasDraft: boolean;
  hasPending: boolean;
  /** Calculated GIS area (hectares) from the geometry that is drawn; never the declared legal area. */
  calculatedAreaHa: number | undefined;
  /** Says which geometry the calculated area was computed from (current vs. recorded draft/pending). */
  calculatedAreaLabel: string;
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
  const extent = analyzeMpaSpatialExtent(components);
  return {
    state: hasPending ? "pending" : hasDraft ? "draft" : hasCurrent || extent.areaHa !== undefined ? "current" : "none",
    hasCurrent,
    hasDraft,
    hasPending,
    calculatedAreaHa: extent.areaHa,
    calculatedAreaLabel: hasRecorded
      ? hasCurrent ? "Calculated displayed boundary area" : "Calculated recorded boundary area"
      : "Calculated current GIS area",
    componentCount: components.length,
  };
}
