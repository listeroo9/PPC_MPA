/**
 * How the calculated area is produced (backend `calculate_current_extents`): PostGIS unions the current boundary versions of an
 * MPA's active top-level components; nested components are not added; the headline total adds the per-MPA extents.
 */
export const CALCULATED_AREA_GUIDANCE = "Calculated MPA extent is computed by PostGIS from the current boundaries of each MPA's active top-level spatial components, combined by geometric union within the MPA. Overlapping areas are counted once; nested components are not added. The headline total is the sum of these per-MPA extents. Calculated GIS area is separate from the official declared (legal) area.";

/** Short on-screen form of the same description. */
export const CALCULATED_AREA_SHORT = "Sum of per-MPA extents; each is the PostGIS union of the MPA's active top-level components (overlaps counted once).";

export const DECLARED_ECOSYSTEM_BASELINE_TITLE = "Declared Ecosystem Baseline";

export function getCalculatedAreaDefinition(knownAreaCount: number, totalMpas: number): string {
  // The short form: a report table cell cannot hold the full guidance without overflowing its row (REPORT-01 L1).
  return `${CALCULATED_AREA_SHORT} Known for ${knownAreaCount} of ${totalMpas} MPAs.`;
}
