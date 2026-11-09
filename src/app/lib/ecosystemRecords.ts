import type { EcosystemRecord, EcosystemType } from "../api/ecosystems.ts";

export const ECOSYSTEM_TYPES: EcosystemType[] = ["mangrove", "seagrass", "coral-reef"];

export const ECOSYSTEM_LABELS: Record<EcosystemType, string> = {
  mangrove: "Mangrove",
  seagrass: "Seagrass",
  "coral-reef": "Coral reef",
};

export function ecosystemRecordKindLabel(kind: EcosystemRecord["recordKind"]): string {
  if (kind === "baseline") return "Baseline coverage";
  if (kind === "monitoring") return "Monitoring observation";
  return "Unknown / legacy";
}

export interface BaselineCoverageSummary {
  totalsByType: Record<EcosystemType, number>;
  recordCountsByType: Record<EcosystemType, number>;
  ambiguousMpaTypeGroups: number;
  excludedNonHectareRecords: number;
}

export function ecosystemVerificationLabel(status: EcosystemRecord["verificationStatus"]): string {
  return status === "verified" ? "Verified" : "Unreviewed";
}

export interface EcosystemRecordActions {
  canEdit: boolean;
  canVerify: boolean;
  canUnverify: boolean;
}

/** Admin-only actions. A verified record cannot be edited until it is returned to unreviewed. */
export function ecosystemRecordActions(record: EcosystemRecord, isAdmin: boolean, mpaIsActive: boolean): EcosystemRecordActions {
  const verified = record.verificationStatus === "verified";
  return {
    canEdit: isAdmin && mpaIsActive && !verified,
    canVerify: isAdmin && mpaIsActive && !verified,
    canUnverify: isAdmin && mpaIsActive && verified,
  };
}

export function aggregateBaselineHectares(
  records: EcosystemRecord[],
  mpaIds?: ReadonlySet<string>,
): BaselineCoverageSummary {
  const grouped = new Map<string, EcosystemRecord[]>();
  records.forEach((record) => {
    if (
      record.recordKind !== "baseline"
      || (mpaIds && !mpaIds.has(record.mpaId))
    ) return;
    const key = `${record.mpaId}::${record.ecosystemType}`;
    grouped.set(key, [...(grouped.get(key) ?? []), record]);
  });

  const totalsByType: Record<EcosystemType, number> = {
    mangrove: 0,
    seagrass: 0,
    "coral-reef": 0,
  };
  const recordCountsByType: Record<EcosystemType, number> = {
    mangrove: 0,
    seagrass: 0,
    "coral-reef": 0,
  };
  let ambiguousMpaTypeGroups = 0;
  let excludedNonHectareRecords = 0;
  grouped.forEach((group) => {
    if (group.length > 1) {
      ambiguousMpaTypeGroups += 1;
      return;
    }
    const record = group[0];
    if (record.areaValue === null) return;
    if (record.areaUnit.toLowerCase() !== "hectares") {
      excludedNonHectareRecords += 1;
      return;
    }
    totalsByType[record.ecosystemType] += Number(record.areaValue);
    recordCountsByType[record.ecosystemType] += 1;
  });

  (Object.keys(totalsByType) as EcosystemType[]).forEach((type) => {
    totalsByType[type] = Number(totalsByType[type].toFixed(4));
  });
  return {
    totalsByType,
    recordCountsByType,
    ambiguousMpaTypeGroups,
    excludedNonHectareRecords,
  };
}
