import type { EcosystemRecord, EcosystemType } from "../api/ecosystems.ts";

/**
 * Phase 2E-D: what the MPA record shows for each ecosystem type in section D, read-only. The Ecosystem Inventory owns these records.
 *
 * Records have three kinds: baseline (declared coverage), monitoring (a dated observation) and unclassified (legacy rows with no kind).
 * Only baseline records describe coverage. Monitoring observations and unclassified rows are counted separately, never added to
 * coverage and never reported as missing. Nothing is summed or inferred: one baseline record shows its recorded value and unit as
 * stored; several baseline records for the same type are shown as a count (they may overlap or conflict, so no total is invented); a
 * baseline record without a value says so.
 */
interface EcosystemCounts {
  type: EcosystemType;
  label: string;
  monitoringCount: number;
  /** Legacy records with no record kind (neither baseline nor monitoring). */
  unclassifiedCount: number;
}

export type EcosystemTypeSummary =
  | (EcosystemCounts & { kind: "none" })
  | (EcosystemCounts & { kind: "single"; value: string; unit: string; verified: boolean })
  | (EcosystemCounts & { kind: "single-without-value"; verified: boolean })
  | (EcosystemCounts & { kind: "multiple"; baselineCount: number });

export const ECOSYSTEM_TYPE_ORDER: ReadonlyArray<[EcosystemType, string]> = [
  ["mangrove", "Mangrove"],
  ["seagrass", "Seagrass"],
  ["coral-reef", "Coral reef"],
];

/** Whether the type has any record of any kind for this MPA. */
export function hasEcosystemRecords(summary: EcosystemTypeSummary): boolean {
  return summary.kind !== "none" || summary.monitoringCount > 0 || summary.unclassifiedCount > 0;
}

export function summarizeRecordEcosystems(records: readonly EcosystemRecord[], mpaId: string): EcosystemTypeSummary[] {
  const forMpa = records.filter((record) => record.mpaId === mpaId);
  return ECOSYSTEM_TYPE_ORDER.map(([type, label]) => {
    const ofType = forMpa.filter((record) => record.ecosystemType === type);
    const baseline = ofType.filter((record) => record.recordKind === "baseline");
    const counts: EcosystemCounts = {
      type,
      label,
      monitoringCount: ofType.filter((record) => record.recordKind === "monitoring").length,
      unclassifiedCount: ofType.filter((record) => record.recordKind !== "baseline" && record.recordKind !== "monitoring").length,
    };
    if (baseline.length > 1) return { ...counts, kind: "multiple", baselineCount: baseline.length };
    if (baseline.length === 1) {
      const [record] = baseline;
      const verified = record.verificationStatus === "verified";
      if (record.areaValue === null || !String(record.areaValue).trim()) return { ...counts, kind: "single-without-value", verified };
      return { ...counts, kind: "single", value: String(record.areaValue), unit: record.areaUnit, verified };
    }
    return { ...counts, kind: "none" };
  });
}
