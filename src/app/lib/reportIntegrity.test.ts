import assert from "node:assert/strict";
import test from "node:test";
import type { BaselineCoverageSummary } from "./ecosystemRecords.ts";
import {
  assessmentYearScope,
  baselineCoverageDefinition,
  baselineCoverageText,
  documentFigure,
  ecosystemCsvRows,
  ecosystemPdfRows,
  incidentCsvRows,
  incidentOccurredDate,
  incidentPdfRows,
  ANALYTICS_EXPORT_DATASETS,
  datasetAvailabilityText,
  datasetRefusal,
  firstRefusal,
  LEGAL_HISTORY_HEADERS,
  legalRecordEffect,
  NO_QUALIFYING_BASELINE,
  REQUIRED_DATASETS,
  requiresDataset,
  rowsOrEmpty,
  screenFigure,
} from "./reportIntegrity.ts";

test("required datasets: every report needs the report scope; spatial data only where areas and components are the content", () => {
  for (const datasets of Object.values(REQUIRED_DATASETS)) assert.ok(datasets.includes("scope"), "no report without the MPA list");
  assert.deepEqual(Object.entries(REQUIRED_DATASETS).filter(([, datasets]) => datasets.includes("spatial")).map(([type]) => type), ["management", "comprehensive"]);
  assert.equal(requiresDataset("field", "incidents"), true);
  assert.equal(requiresDataset("comprehensive", "incidents"), true);
  assert.equal(requiresDataset("management", "incidents"), false, "incidents are optional in the management summary");
  assert.equal(requiresDataset("field", "meat"), false);
  assert.equal(requiresDataset("effectiveness", "meat"), true);
  assert.deepEqual([...REQUIRED_DATASETS.comprehensive].sort(), ["ecosystems", "incidents", "legal", "meat", "scope", "spatial"]);
  assert.deepEqual([...ANALYTICS_EXPORT_DATASETS], ["scope", "spatial", "meat", "legal"], "the monitoring export needs what its columns show");
});

test("refusals name the first missing dataset; a ready dataset never refuses", () => {
  assert.equal(datasetRefusal("meat", "ready"), "");
  assert.match(datasetRefusal("scope", "error"), /report scope cannot be established/);
  assert.match(datasetRefusal("scope", "loading"), /Wait for the MPA records/);
  assert.match(datasetRefusal("spatial", "error", "Reef Two"), /Spatial data could not be loaded for Reef Two/);
  const status = (dataset: string) => (dataset === "legal" ? "error" : dataset === "meat" ? "loading" : "ready") as "ready" | "loading" | "error";
  assert.match(firstRefusal(REQUIRED_DATASETS.management, status), /Wait for reviewed MEAT assessments/);
  assert.equal(firstRefusal(REQUIRED_DATASETS.field, status), "");
  assert.equal(datasetAvailabilityText("ready"), "Loaded");
  assert.equal(datasetAvailabilityText("error"), "Unavailable (could not be loaded)");
});

test("legal history: only the governing ordinance and its latest amendment read as in effect; historical records say so", () => {
  const record = (id: string, legalStatus: string, lifecycleStatus = "active") => ({ id, legalStatus, lifecycleStatus }) as never;
  const current = { state: "current", currentOrdinanceId: "a", latestAmendmentContext: null, candidateOrdinanceIds: ["a"] } as never;
  const amended = { state: "amended", currentOrdinanceId: "a", latestAmendmentContext: { ordinanceId: "b", relationshipId: "r" }, candidateOrdinanceIds: ["a"] } as never;
  const ambiguous = { state: "ambiguous", currentOrdinanceId: null, latestAmendmentContext: null, candidateOrdinanceIds: ["a", "b"] } as never;
  assert.equal(legalRecordEffect(record("a", "active"), current), "Current governing ordinance");
  assert.equal(legalRecordEffect(record("a", "amended"), amended), "Current governing ordinance (as amended)");
  assert.equal(legalRecordEffect(record("b", "active"), amended), "Latest amendment of the current governing ordinance");
  assert.match(legalRecordEffect(record("a", "active"), ambiguous), /^Ambiguous: .*not determined/);
  assert.equal(legalRecordEffect(record("c", "repealed"), current), "Historical: recorded as repealed; not the current legal basis");
  assert.equal(legalRecordEffect(record("c", "replaced"), current), "Historical: recorded as replaced (superseded); not the current legal basis");
  assert.equal(legalRecordEffect(record("c", "amended"), current), "Historical: recorded as amended; not the current legal basis");
  assert.equal(legalRecordEffect(record("c", "active"), current), "Linked record; not the current legal basis", "a recorded 'active' that is not governing is not presented as in effect");
  assert.match(legalRecordEffect(record("a", "active", "retired"), current), /^Retired record \(administrative\); not the current legal basis/);
  assert.deepEqual(LEGAL_HISTORY_HEADERS.slice(3), ["Recorded legal status", "Administrative lifecycle", "Current Legal Effect"]);
});

test("an unavailable or loading figure is never a zero, and a real zero is kept", () => {
  assert.equal(documentFigure("ready", 0), "0");
  assert.equal(documentFigure("loading", 0), "Not available (still loading when generated)");
  assert.equal(documentFigure("error", 0), "Unavailable (could not be loaded)");
  assert.equal(screenFigure("ready", 0), 0);
  assert.equal(screenFigure("loading", 0), "Loading");
  assert.equal(screenFigure("error", 0), "Unavailable");
});

const summary = (overrides: Partial<BaselineCoverageSummary> = {}): BaselineCoverageSummary => ({
  totalsByType: { mangrove: 0, seagrass: 12.5, "coral-reef": 0 },
  recordCountsByType: { mangrove: 0, seagrass: 2, "coral-reef": 1 },
  ambiguousMpaTypeGroups: 0,
  excludedNonHectareRecords: 0,
  ...overrides,
});

test("baseline coverage distinguishes 'no qualifying record' from a recorded 0 ha", () => {
  assert.equal(baselineCoverageText(summary(), "mangrove"), NO_QUALIFYING_BASELINE);
  assert.equal(baselineCoverageText(summary(), "seagrass"), "12.500 ha (2 records)");
  assert.equal(baselineCoverageText(summary(), "coral-reef"), "0.000 ha (1 record)", "a qualifying record of 0 ha is a real zero");
  assert.doesNotMatch(baselineCoverageDefinition(summary()), /not counted/);
  const excluded = baselineCoverageDefinition(summary({ ambiguousMpaTypeGroups: 1, excludedNonHectareRecords: 3 }));
  assert.match(excluded, /1 MPA\/ecosystem pair has more than one baseline record and is not counted/);
  assert.match(excluded, /3 baseline records are not in hectares and are not counted/);
});

test("an empty section gets one message row with the other cells blank", () => {
  assert.deepEqual(rowsOrEmpty([], 3, "Nothing"), [["Nothing", "", ""]]);
  assert.deepEqual(rowsOrEmpty([["a", "b"]], 2, "Nothing"), [["a", "b"]]);
});

test("the assessment year is stated as applying to MEAT assessments only", () => {
  assert.match(assessmentYearScope("2025"), /^Assessment year: 2025 \(evaluation date\), applied to MEAT assessments only; field incidents, ecosystem records and ordinances are not filtered by date$/);
  assert.match(assessmentYearScope("all"), /no date filter is applied to any section/);
});

test("incident rows: MPA and the Manila occurrence date, never the report date; nothing personal", () => {
  assert.equal(incidentOccurredDate("2026-01-15T17:30:00Z"), "2026-01-16", "the Asia/Manila calendar date");
  assert.equal(incidentOccurredDate(null), "Not recorded");
  assert.equal(incidentOccurredDate("not a date"), "Not recorded");
  const incident = {
    id: "00000003-0000-4000-8000-000000000001", mpaName: null, occurredAt: null, violationType: null, status: "Open" as const, priority: null, locationDescription: null,
    reportedAt: "2026-01-20T00:00:00Z", reportedByName: "Reporter Person", suspects: "Suspect Person", latitude: 9.7, longitude: 118.7,
  };
  const [pdf] = incidentPdfRows([incident]);
  assert.deepEqual(pdf, ["No MPA recorded", "Not recorded", "Not recorded", "Open", "Not assessed", "Not recorded"]);
  const [csv] = incidentCsvRows([{ ...incident, mpaName: "Turtle Bay", occurredAt: "2026-01-15T03:00:00Z" }]);
  assert.deepEqual(csv, ["00000003-0000-4000-8000-000000000001", "Turtle Bay", "2026-01-15", "2026-01-15T03:00:00Z", "Not recorded", "Open", "Not assessed", "Not recorded"]);
  assert.doesNotMatch(JSON.stringify([pdf, csv]), /Reporter Person|Suspect Person|9\.7|118\.7|2026-01-20/);
});

test("ecosystem rows: the CSV keeps the stored value at full precision; the PDF formats it with its unit; verification is labelled", () => {
  const record = {
    mpaName: "Turtle Bay", ecosystemType: "mangrove" as const, recordKind: "baseline" as const, areaValue: "12345.6789", areaUnit: "hectares",
    observationDate: null, status: null, verificationStatus: "unreviewed" as const, sourceReference: null, notes: "Line one\n\nLine two",
  };
  const [csv] = ecosystemCsvRows([record]);
  assert.deepEqual(csv, ["Turtle Bay", "Mangrove", "Baseline coverage", "12345.6789", "hectares", "Not recorded", "", "Unreviewed", "", "Line one\n\nLine two"]);
  const [pdf] = ecosystemPdfRows([record]);
  assert.deepEqual(pdf, ["Turtle Bay", "Mangrove", "Baseline coverage", "12,345.679 hectares", "Not recorded", "Not recorded", "Unreviewed", "Not recorded"]);
  assert.equal(ecosystemCsvRows([{ ...record, areaValue: null }])[0][3], "Not recorded");
});
