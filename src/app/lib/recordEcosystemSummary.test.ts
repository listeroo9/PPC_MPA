import assert from "node:assert/strict";
import test from "node:test";

import type { EcosystemRecord } from "../api/ecosystems.ts";
import { hasEcosystemRecords, summarizeRecordEcosystems } from "./recordEcosystemSummary.ts";

let next = 0;
const record = (overrides: Partial<EcosystemRecord>): EcosystemRecord => ({
  id: `eco-${next += 1}`, mpaId: "mpa-1", mpaName: "MPA 1", ecosystemType: "mangrove", areaValue: "12.3000", areaUnit: "hectares",
  recordKind: "baseline", observationDate: null, status: null, sourceReference: null, sourceDocumentId: null, recordedById: null, notes: null,
  verificationStatus: "verified", verifiedAt: null, verifiedById: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
  ...overrides,
});

test("several baseline records for one type are a count, not 'Area not recorded' and not an invented total", () => {
  const [mangrove] = summarizeRecordEcosystems([
    record({ areaValue: "10.0000" }),
    record({ areaValue: "4.0000" }),
  ], "mpa-1");
  assert.deepEqual(mangrove, { type: "mangrove", label: "Mangrove", kind: "multiple", baselineCount: 2, monitoringCount: 0, unclassifiedCount: 0 });
});

test("one baseline record shows its recorded value and unit; a missing value says so", () => {
  const summaries = summarizeRecordEcosystems([
    record({ ecosystemType: "mangrove", areaValue: "12.3000" }),
    record({ ecosystemType: "seagrass", areaValue: "3", areaUnit: "square kilometres", verificationStatus: "unreviewed" }),
    record({ ecosystemType: "coral-reef", areaValue: null }),
  ], "mpa-1");
  assert.deepEqual(summaries[0], { type: "mangrove", label: "Mangrove", kind: "single", value: "12.3000", unit: "hectares", verified: true, monitoringCount: 0, unclassifiedCount: 0 });
  assert.deepEqual(summaries[1], { type: "seagrass", label: "Seagrass", kind: "single", value: "3", unit: "square kilometres", verified: false, monitoringCount: 0, unclassifiedCount: 0 }, "a non-hectare unit is kept, not dropped");
  assert.equal(summaries[2].kind, "single-without-value");
});

test("monitoring observations are counted separately and never added to coverage; other MPAs are ignored", () => {
  const summaries = summarizeRecordEcosystems([
    record({ recordKind: "monitoring", areaValue: "99.0000" }),
    record({ recordKind: "monitoring", areaValue: "98.0000" }),
    record({ mpaId: "mpa-2", areaValue: "7.0000" }),
  ], "mpa-1");
  assert.deepEqual(summaries[0], { type: "mangrove", label: "Mangrove", kind: "none", monitoringCount: 2, unclassifiedCount: 0 });
  assert.equal(hasEcosystemRecords(summaries[0]), true);
  assert.equal(hasEcosystemRecords(summaries[1]), false, "seagrass has no records at all");
});

test("legacy records with no kind are counted as unclassified, never as coverage and never as 'no records'", () => {
  const summaries = summarizeRecordEcosystems([
    record({ ecosystemType: "coral-reef", recordKind: null, areaValue: "50.0000" }),
    record({ ecosystemType: "coral-reef", recordKind: null, areaValue: "51.0000" }),
  ], "mpa-1");
  assert.deepEqual(summaries[2], { type: "coral-reef", label: "Coral reef", kind: "none", monitoringCount: 0, unclassifiedCount: 2 });
  assert.equal(hasEcosystemRecords(summaries[2]), true, "an MPA with only legacy rows still has records");
  assert.deepEqual(summaries.map(hasEcosystemRecords), [false, false, true]);
});
