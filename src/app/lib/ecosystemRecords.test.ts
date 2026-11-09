import assert from "node:assert/strict";
import test from "node:test";
import type { EcosystemRecord } from "../api/ecosystems.ts";
import {
  aggregateBaselineHectares,
  ecosystemRecordActions,
  ecosystemRecordKindLabel,
  ecosystemVerificationLabel,
} from "./ecosystemRecords.ts";

function record(
  id: string,
  overrides: Partial<EcosystemRecord> = {},
): EcosystemRecord {
  return {
    id,
    mpaId: "mpa-1",
    mpaName: "Test MPA",
    ecosystemType: "mangrove",
    areaValue: "4.5000",
    areaUnit: "hectares",
    recordKind: "baseline",
    observationDate: null,
    status: null,
    sourceReference: null,
    sourceDocumentId: null,
    recordedById: null,
    notes: null,
    verificationStatus: "unreviewed",
    verifiedAt: null,
    verifiedById: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

test("baseline hectares aggregate without adding monitoring or unknown legacy records", () => {
  const summary = aggregateBaselineHectares([
    record("baseline", { areaValue: "4.5000" }),
    record("monitoring", {
      id: "monitoring",
      recordKind: "monitoring",
      observationDate: "2026-02-01",
      areaValue: "99",
    }),
    record("legacy", { id: "legacy", recordKind: null, areaValue: "17" }),
    record("reef", {
      id: "reef",
      ecosystemType: "coral-reef",
      areaValue: "8.2500",
    }),
  ]);
  assert.deepEqual(summary.totalsByType, {
    mangrove: 4.5,
    seagrass: 0,
    "coral-reef": 8.25,
  });
  assert.deepEqual(summary.recordCountsByType, {
    mangrove: 1,
    seagrass: 0,
    "coral-reef": 1,
  });
  assert.equal(ecosystemRecordKindLabel(null), "Unknown / legacy");
});

test("ambiguous multiple baselines are kept out of totals, not discarded from records", () => {
  const first = record("first", { areaValue: "4.5" });
  const second = record("second", { id: "second", areaValue: "5.5" });
  const summary = aggregateBaselineHectares([first, second]);
  assert.equal(summary.ambiguousMpaTypeGroups, 1);
  assert.equal(summary.totalsByType.mangrove, 0);
  assert.equal([first, second].length, 2);
});

test("hectare totals do not combine incompatible area units", () => {
  const summary = aggregateBaselineHectares([
    record("hectares"),
    record("other-unit", {
      id: "other-unit",
      ecosystemType: "seagrass",
      areaUnit: "square-kilometers",
    }),
  ]);
  assert.equal(summary.totalsByType.mangrove, 4.5);
  assert.equal(summary.excludedNonHectareRecords, 1);
});

test("empty results and MPA scoping produce zeroed independent summaries", () => {
  const empty = aggregateBaselineHectares([]);
  assert.deepEqual(empty.totalsByType, {
    mangrove: 0,
    seagrass: 0,
    "coral-reef": 0,
  });
  assert.equal(empty.ambiguousMpaTypeGroups, 0);

  const scoped = aggregateBaselineHectares([
    record("in-scope", { areaValue: "4.5" }),
    record("out-of-scope", { id: "out-of-scope", mpaId: "mpa-2", areaValue: "6" }),
  ], new Set(["mpa-2"]));
  assert.equal(scoped.totalsByType.mangrove, 6);
  assert.equal(scoped.recordCountsByType.mangrove, 1);
});

test("a missing area is retained as a record but not added to hectare totals", () => {
  const summary = aggregateBaselineHectares([
    record("known"),
    record("unknown-area", {
      id: "unknown-area",
      ecosystemType: "seagrass",
      areaValue: null,
    }),
  ]);
  assert.equal(summary.totalsByType.mangrove, 4.5);
  assert.equal(summary.recordCountsByType.mangrove, 1);
});

test("verification labels and Admin actions follow the release rule", () => {
  assert.equal(ecosystemVerificationLabel("verified"), "Verified");
  assert.equal(ecosystemVerificationLabel("unreviewed"), "Unreviewed");

  const unreviewed = record("unreviewed");
  const verified = record("verified", { verificationStatus: "verified", verifiedAt: "2026-02-02T00:00:00Z", verifiedById: "admin-1" });

  assert.deepEqual(ecosystemRecordActions(unreviewed, true, true), { canEdit: true, canVerify: true, canUnverify: false });
  assert.deepEqual(ecosystemRecordActions(verified, true, true), { canEdit: false, canVerify: false, canUnverify: true });
  // Staff never get write actions; archived/inactive MPAs are read-only.
  assert.deepEqual(ecosystemRecordActions(unreviewed, false, true), { canEdit: false, canVerify: false, canUnverify: false });
  assert.deepEqual(ecosystemRecordActions(verified, false, true), { canEdit: false, canVerify: false, canUnverify: false });
  assert.deepEqual(ecosystemRecordActions(unreviewed, true, false), { canEdit: false, canVerify: false, canUnverify: false });
});
