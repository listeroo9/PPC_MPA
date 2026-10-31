export const CALCULATED_AREA_GUIDANCE = "Calculated MPA extent is derived from the geometric union of active top-level spatial components. Overlapping areas are counted once.";

export const DECLARED_ECOSYSTEM_BASELINE_TITLE = "Declared Ecosystem Baseline";

export function getCalculatedAreaDefinition(knownAreaCount: number, totalMpas: number): string {
  return `${CALCULATED_AREA_GUIDANCE} Known current top-level component area across ${knownAreaCount} of ${totalMpas} MPAs.`;
}
