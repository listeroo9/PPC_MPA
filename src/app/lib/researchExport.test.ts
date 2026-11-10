import assert from "node:assert/strict";
import test from "node:test";
import { RESEARCH_DATASETS, RESEARCH_DATASET_LIST, REQUESTABLE_SCOPES, COMING_SOON_DATASETS, datasetNoun, defaultFormat, formatLabel } from "./researchDatasets.ts";
import {
  INCONSISTENT_DATASET_MESSAGE,
  RESEARCH_DATA_MESSAGES,
  ResearchDataError,
  assembleBoundaries,
  assembleMpaRecords,
  assembleRecords,
  isEcosystemRecord,
  isEffectivenessRecord,
  isIncidentStatisticsRecord,
  isOrdinanceRecord,
  readFeaturesPage,
  readRecordsPage,
  researchFilename,
  safeNextLink,
  saveTextFile,
  type DownloadEnvironment,
} from "./researchExport.ts";

const BASE = "https://api.example.invalid/api/v1";
const LINK_OPTIONS = { apiBaseUrl: BASE, endpointPath: "/research/mpas/", currentPage: 1 };

function recordsPage(ids: string[], count: number, next: string | null = null) {
  return readRecordsPage({ count, next, previous: null, results: ids.map((id) => ({ id, name: `MPA ${id}` })) });
}

function featuresPage(ids: string[], numberMatched: number, next: string | null = null) {
  return readFeaturesPage({
    type: "FeatureCollection",
    numberMatched,
    numberReturned: ids.length,
    next,
    previous: null,
    mpa_count: 9,
    features: ids.map((id) => ({ type: "Feature", id, geometry: { type: "MultiPolygon", coordinates: [] }, properties: { component_id: id } })),
  });
}

function assertInconsistent(action: () => unknown) {
  assert.throws(action, (error: unknown) => {
    assert.ok(error instanceof ResearchDataError);
    assert.equal(error.kind, "inconsistent");
    assert.equal(error.message, "The dataset changed while it was being prepared. Please try the download again.");
    return true;
  });
}

test("the public catalog offers only implemented datasets", () => {
  assert.deepEqual(REQUESTABLE_SCOPES, ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read", "ecosystems:read", "incident-stats:read"]);
  assert.equal(RESEARCH_DATASETS.ordinances.label, "Ordinances");
  assert.equal(RESEARCH_DATASETS.ordinances.format, "JSON");
  assert.equal(RESEARCH_DATASETS.ordinances.path, "/research/ordinances/");
  assert.equal(RESEARCH_DATASETS["mpa-records"].label, "MPA Records");
  assert.equal(RESEARCH_DATASETS["mpa-boundaries"].label, "Spatial Boundaries");
  const labels = COMING_SOON_DATASETS.map((item) => item.label).join(" ").toLowerCase();
  assert.equal(labels, "", "nothing is left in the coming-soon list");
  assert.equal(COMING_SOON_DATASETS.length, 0);
  assert.equal(labels.includes("incident"), false);
});

test("safeNextLink accepts only a Research API link with page/page_size and returns the page", () => {
  assert.equal(safeNextLink(`${BASE}/research/mpas/?page=2&page_size=100`, LINK_OPTIONS), 2);
  assert.equal(safeNextLink(`${BASE}/research/mpas/?page=7`, { ...LINK_OPTIONS, currentPage: 6 }), 7);
  assert.equal(safeNextLink("/api/v1/research/mpas/?page=2", LINK_OPTIONS), 2, "a relative link resolves against the trusted base");
  assert.equal(safeNextLink(`${BASE}/research/mpas.geojson?page=3&page_size=50`, { ...LINK_OPTIONS, endpointPath: "/research/mpas.geojson", currentPage: 2 }), 3);
});

test("safeNextLink rejects anything that could send the token elsewhere", () => {
  const bad: unknown[] = [
    "https://evil.example/api/v1/research/mpas/?page=2",
    "http://api.example.invalid/api/v1/research/mpas/?page=2", // scheme/origin mismatch
    "//evil.example/api/v1/research/mpas/?page=2",
    "https://api.example.invalid:8443/api/v1/research/mpas/?page=2",
    "https://user:pw@api.example.invalid/api/v1/research/mpas/?page=2",
    `${BASE}/research/mpas/?page=2#frag`,
    `${BASE}/research/ordinances/?page=2`,
    `${BASE}/admin/research-api-clients/?page=2`,
    `${BASE}/research/mpas/../mpas.geojson?page=2`,
    `${BASE}/research/mpas/?page=2&token=abc`,
    `${BASE}/research/mpas/?page=2&api_key=abc`,
    `${BASE}/research/mpas/?page=2&page=3`,
    `${BASE}/research/mpas/`,
    `${BASE}/research/mpas/?page=1`,
    `${BASE}/research/mpas/?page=0`,
    `${BASE}/research/mpas/?page=abc`,
    `${BASE}/research/mpas/?page=2&page_size=101`,
    `${BASE}/research/mpas/?page=2&page_size=0`,
    "javascript:alert(1)",
    "data:text/plain,hello",
    "", 42, null, undefined, {},
    `${BASE}/research/mpas/?page=2&${"x".repeat(3000)}=1`,
  ];
  for (const link of bad) {
    assert.throws(() => safeNextLink(link, LINK_OPTIONS), (error: unknown) => error instanceof ResearchDataError && error.kind === "unsafe_pagination", String(link).slice(0, 60));
  }
});

test("MPA record pages combine into one valid export, in API order", () => {
  const pages = [recordsPage(["a", "b"], 5, "n"), recordsPage(["c", "d"], 5, "n"), recordsPage(["e"], 5)];
  const result = assembleMpaRecords(pages, new Date("2026-11-09T10:00:00.000Z"));
  const parsed = JSON.parse(result.text) as { dataset: string; exported_at: string; count: number; results: Array<{ id: string }> };
  assert.equal(result.count, 5);
  assert.deepEqual(parsed.results.map((row) => row.id), ["a", "b", "c", "d", "e"]);
  assert.deepEqual([parsed.dataset, parsed.exported_at, parsed.count], ["mpa-records", "2026-11-09T10:00:00.000Z", 5]);
  const empty = assembleMpaRecords([recordsPage([], 0)], new Date());
  assert.equal(JSON.parse(empty.text).count, 0);
  assert.deepEqual(JSON.parse(empty.text).results, []);
});

test("GeoJSON pages combine into one FeatureCollection: numberMatched kept, paging members dropped, no crs", () => {
  const result = assembleBoundaries([featuresPage(["f1", "f2", "f3"], 5, "n"), featuresPage(["f4", "f5"], 5)]);
  const parsed = JSON.parse(result.text) as Record<string, unknown> & { features: Array<{ id: string }> };
  assert.equal(result.count, 5);
  assert.equal(parsed.type, "FeatureCollection");
  assert.equal(parsed.numberMatched, 5);
  assert.equal(parsed.numberReturned, 5);
  assert.deepEqual(parsed.features.map((feature) => feature.id), ["f1", "f2", "f3", "f4", "f5"]);
  for (const member of ["next", "previous", "mpa_count", "crs"]) assert.equal(member in parsed, false, member);
  const empty = JSON.parse(assembleBoundaries([featuresPage([], 0)]).text);
  assert.deepEqual([empty.numberMatched, empty.numberReturned, empty.features], [0, 0, []]);
});

test("every inconsistency is BLOCKING and yields the generic retry message and no output", () => {
  assert.equal(INCONSISTENT_DATASET_MESSAGE, RESEARCH_DATA_MESSAGES.inconsistent);
  // 1. collected MPA record count != API count
  assertInconsistent(() => assembleMpaRecords([recordsPage(["a", "b"], 3)], new Date()));
  assertInconsistent(() => assembleMpaRecords([recordsPage(["a", "b", "c"], 2)], new Date()));
  // 2. duplicate MPA ids across pages
  assertInconsistent(() => assembleMpaRecords([recordsPage(["a", "b"], 4, "n"), recordsPage(["b", "c"], 4)], new Date()));
  // 3. collected feature count != numberMatched
  assertInconsistent(() => assembleBoundaries([featuresPage(["f1", "f2"], 3)]));
  assertInconsistent(() => assembleBoundaries([featuresPage(["f1", "f2", "f3"], 2)]));
  // 4. duplicate feature ids across pages
  assertInconsistent(() => assembleBoundaries([featuresPage(["f1", "f2"], 4, "n"), featuresPage(["f2", "f3"], 4)]));
  // 5. advertised count / numberMatched changes between pages
  assertInconsistent(() => assembleMpaRecords([recordsPage(["a", "b"], 4, "n"), recordsPage(["c", "d"], 5)], new Date()));
  assertInconsistent(() => assembleBoundaries([featuresPage(["f1", "f2"], 4, "n"), featuresPage(["f3", "f4"], 5)]));
  // Consistent data still passes.
  assert.equal(assembleMpaRecords([recordsPage(["a", "b"], 4, "n"), recordsPage(["c", "d"], 4)], new Date()).count, 4);
});

test("malformed pages are rejected as invalid responses", () => {
  for (const bad of [null, [], { count: "3", results: [] }, { count: 1, next: null, results: [{ name: "no id" }] }, { count: -1, next: null, results: [] }, { count: 1, next: 5, results: [{ id: "a" }] }]) {
    assert.throws(() => readRecordsPage(bad), (error: unknown) => error instanceof ResearchDataError && error.kind === "invalid_response");
  }
  for (const bad of [null, { type: "Feature" }, { type: "FeatureCollection", features: [] }, { type: "FeatureCollection", numberMatched: 1, features: [{ type: "Feature" }] }]) {
    assert.throws(() => readFeaturesPage(bad), (error: unknown) => error instanceof ResearchDataError && error.kind === "invalid_response");
  }
});

test("filenames are deterministic, use the local date and carry no secrets", () => {
  const date = new Date(2026, 10, 9, 23, 59); // local time: 9 November 2026
  assert.equal(researchFilename(RESEARCH_DATASETS["mpa-records"], date), "puerto-princesa-mpa-records-2026-11-09.json");
  assert.equal(researchFilename(RESEARCH_DATASETS["mpa-boundaries"], date), "puerto-princesa-mpa-boundaries-2026-11-09.geojson");
  assert.equal(researchFilename(RESEARCH_DATASETS["mpa-records"], new Date(2026, 0, 5)), "puerto-princesa-mpa-records-2026-01-05.json");
  assert.match(researchFilename(RESEARCH_DATASETS["mpa-boundaries"]), /^puerto-princesa-mpa-boundaries-\d{4}-\d{2}-\d{2}\.geojson$/);
});

function fakeEnvironment(clickThrows = false) {
  const log = { created: [] as Blob[], revoked: [] as string[], anchors: [] as Array<{ href: string; download: string; clicked: boolean; removed: boolean }>, timers: [] as Array<() => void> };
  const environment: DownloadEnvironment = {
    createObjectURL: (blob) => { log.created.push(blob); return `blob:test/${log.created.length}`; },
    revokeObjectURL: (url) => { log.revoked.push(url); },
    document: {
      createElement: () => {
        const anchor = { href: "", download: "", rel: "", style: {} as Record<string, string>, clicked: false, removed: false, click() { if (clickThrows) throw new Error("click failed"); this.clicked = true; }, remove() { this.removed = true; } };
        log.anchors.push(anchor);
        return anchor as unknown as HTMLAnchorElement;
      },
      body: { appendChild: (node: unknown) => node },
    } as unknown as DownloadEnvironment["document"],
    setTimeout: (callback) => { log.timers.push(callback); return 0; },
  };
  return { environment, log };
}

test("saving creates a Blob URL and always schedules its revocation", async () => {
  const { environment, log } = fakeEnvironment();
  saveTextFile("puerto-princesa-mpa-records-2026-11-09.json", "application/json", '{"a":1}', environment);
  assert.equal(log.created.length, 1);
  assert.equal(log.created[0].type, "application/json");
  assert.equal(await log.created[0].text(), '{"a":1}');
  assert.deepEqual([log.anchors[0].download, log.anchors[0].href, log.anchors[0].clicked, log.anchors[0].removed], ["puerto-princesa-mpa-records-2026-11-09.json", "blob:test/1", true, true]);
  assert.deepEqual(log.revoked, [], "revocation is deferred briefly so the browser can start reading the Blob");
  log.timers.forEach((callback) => callback());
  assert.deepEqual(log.revoked, ["blob:test/1"]);

  const failing = fakeEnvironment(true);
  assert.throws(() => saveTextFile("x.json", "application/json", "{}", failing.environment), /click failed/);
  failing.log.timers.forEach((callback) => callback());
  assert.deepEqual(failing.log.revoked, ["blob:test/1"], "the Blob URL is revoked even when the download click fails");
});

function ordinanceRecord(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, ordinance_number: `N-${id}`, title: `Ordinance ${id}`, legal_status: "active", lifecycle_status: "active",
    date_enacted: "2006-11-09", effectivity_date: null,
    dates: [{ id: `d-${id}`, role: "mayor_approved", date: "2006-11-09", verification_status: "verified" }],
    mpas: [{ id: "m1", name: "MPA", mpa_type: "x", relationship_scope: "primary", is_primary: true, research_mpa_available: false }],
    declared_areas: [{ id: "a1", declared_value: 21.105, unit: "hectares" }],
    sections: [{ id: "s1", label: "Sec. 1", content: "Text" }],
    rules: [], relationships: [{ id: "r1", direction: "incoming", relationship_type: "amends", effective_date: null, related: { id: "o2" } }],
    source_documents: [], ...extra,
  };
}

function ordinancesPage(ids: string[], count: number, next: string | null = null) {
  return readRecordsPage(
    { count, next, previous: null, results: ids.map((id) => ordinanceRecord(id)) },
    isOrdinanceRecord,
  );
}

test("Ordinances export: envelope, filename and nested legal data pass through untouched", () => {
  const records = [ordinanceRecord("o1"), ordinanceRecord("o2", { legal_status: "repealed", lifecycle_status: "retired" })];
  const pages = [readRecordsPage({ count: 2, next: null, previous: null, results: records }, isOrdinanceRecord)];
  const exportedAt = new Date("2026-11-09T10:00:00.000Z");
  const result = assembleRecords(pages, exportedAt, RESEARCH_DATASETS.ordinances.exportName);
  const parsed = JSON.parse(result.text);
  assert.deepEqual(Object.keys(parsed), ["dataset", "exported_at", "count", "results"]);
  assert.deepEqual([parsed.dataset, parsed.exported_at, parsed.count], ["ordinances", "2026-11-09T10:00:00.000Z", 2]);
  assert.deepEqual(parsed.results, records, "records are exactly what the API returned (no flattening, renaming or derived fields)");
  assert.equal(JSON.stringify(parsed).includes("legal_effect"), false);
  assert.equal(parsed.results[0].dates[0].role, "mayor_approved", "stored date roles are not normalised");
  assert.equal(parsed.results[1].legal_status, "repealed");
  assert.equal(researchFilename(RESEARCH_DATASETS.ordinances, new Date(2026, 10, 9)), "puerto-princesa-ordinances-2026-11-09.json");
  assert.equal(JSON.parse(assembleMpaRecords([recordsPage(["a"], 1)], exportedAt).text).dataset, "mpa-records", "MPA envelope unchanged");
  assert.equal(JSON.parse(assembleRecords([ordinancesPage([], 0)], exportedAt, "ordinances").text).count, 0);
});

test("Ordinances export is blocking on every inconsistency", () => {
  const name = RESEARCH_DATASETS.ordinances.exportName;
  assertInconsistent(() => assembleRecords([ordinancesPage(["a", "b"], 3)], new Date(), name));
  assertInconsistent(() => assembleRecords([ordinancesPage(["a", "b"], 4, "n"), ordinancesPage(["b", "c"], 4)], new Date(), name));
  assertInconsistent(() => assembleRecords([ordinancesPage(["a", "b"], 4, "n"), ordinancesPage(["c", "d"], 5)], new Date(), name));
  assert.equal(assembleRecords([ordinancesPage(["a", "b"], 4, "n"), ordinancesPage(["c", "d"], 4)], new Date(), name).count, 4);
});

test("Ordinance record guard rejects pages that are not Phase 5A-shaped", () => {
  const good = ordinanceRecord("o1");
  const page = (row: unknown) => readRecordsPage({ count: 1, next: null, previous: null, results: [row] }, isOrdinanceRecord);
  assert.equal(page(good).results.length, 1);
  const { ordinance_number: _number, ...noNumber } = good;
  const bad: unknown[] = [noNumber, { ...good, ordinance_number: 325 }, { ...good, dates: null }, { ...good, sections: "x" }, { ...good, relationships: {} }, { ...good, id: "" }];
  for (const row of bad) {
    assert.throws(() => page(row), (error: unknown) => error instanceof ResearchDataError && error.kind === "invalid_response");
  }
  // The guard is opt-in: MPA pages are unaffected.
  assert.equal(readRecordsPage({ count: 1, next: null, previous: null, results: [{ id: "a" }] }).results.length, 1);
});

// ------------------------------------------------------------------ Effectiveness (Phase 6B)
const EFFECTIVENESS = RESEARCH_DATASETS["effectiveness-assessments"];

function effectivenessRecord(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, assessment_date: "2024-06-01", status: "reviewed", reviewed_at: "2024-06-05T08:00:00Z",
    mpa: { id: "mpa-1", name: "Reef MPA", mpa_type: "locally-managed", date_established: "2010-01-01", research_mpa_available: false },
    result: {
      level_scores: { "1": 27, "2": 15, "3": 21, "4": 18 }, total_cumulative_score: 81, overall_rating: "Excellent",
      management_level_achieved: "Sustained", thresholds_satisfied: { "1": true, "2": true, "3": true, "4": false }, age_years: 14,
      management_focus_scores: { financing: { actual: 4, max: 12, percentage: 33.33333333333333, item_codes: ["1.4.3", "2.1.6"] } },
    },
    responses: Array.from({ length: 48 }, (_, index) => ({
      item_code: `1.1.${index + 1}`, sequence: index + 1, level_number: 1, section_code: "1.1", title: `Item ${index + 1}`,
      guide_question: "Is it in place?", max_points: 3, is_threshold: index % 5 === 0, actual_points: index % 2 ? 3 : 0,
    })),
    ...extra,
  };
}

function effectivenessPage(ids: string[], count: number, next: string | null = null) {
  return readRecordsPage(
    { count, next, previous: null, results: ids.map((id) => effectivenessRecord(id)) },
    isEffectivenessRecord,
  );
}

test("Effectiveness catalog entry is available and noted", () => {
  assert.deepEqual(REQUESTABLE_SCOPES, ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read", "ecosystems:read", "incident-stats:read"]);
  assert.equal(EFFECTIVENESS.label, "Effectiveness Assessments");
  assert.equal(EFFECTIVENESS.format, "JSON");
  assert.equal(EFFECTIVENESS.path, "/research/effectiveness-assessments/");
  assert.equal(EFFECTIVENESS.exportName, "effectiveness-assessments");
  assert.equal(EFFECTIVENESS.filenameStem, "puerto-princesa-effectiveness-assessments");
  assert.match(EFFECTIVENESS.note ?? "", /current scoring rules and the MPA.s current establishment date/);
  assert.equal(EFFECTIVENESS.emptyMessage, "Access confirmed, but no reviewed effectiveness assessments are currently available.");
  for (const other of [RESEARCH_DATASETS["mpa-records"], RESEARCH_DATASETS["mpa-boundaries"], RESEARCH_DATASETS.ordinances]) {
    assert.equal(other.emptyMessage, undefined, "other datasets keep the generic empty message");
  }
  assert.deepEqual(COMING_SOON_DATASETS, []);
});

test("Effectiveness export: envelope, filename and nested assessment pass through untouched", () => {
  const records = [effectivenessRecord("e1"), effectivenessRecord("e2", { assessment_date: "2021-03-04" })];
  const pages = [readRecordsPage({ count: 2, next: null, previous: null, results: records }, isEffectivenessRecord)];
  const exportedAt = new Date("2026-11-09T10:00:00.000Z");
  const result = assembleRecords(pages, exportedAt, EFFECTIVENESS.exportName);
  const parsed = JSON.parse(result.text);
  assert.deepEqual(Object.keys(parsed), ["dataset", "exported_at", "count", "results"]);
  assert.deepEqual([parsed.dataset, parsed.exported_at, parsed.count], ["effectiveness-assessments", "2026-11-09T10:00:00.000Z", 2]);
  assert.deepEqual(parsed.results, records, "exported records deep-equal the API records");
  assert.equal(parsed.results[0].result.management_focus_scores.financing.percentage, 33.33333333333333, "percentages are not rounded");
  assert.equal(parsed.results[0].mpa.research_mpa_available, false);
  assert.equal(parsed.results[0].responses.length, 48);
  assert.equal(parsed.results[0].mpa.date_established, "2010-01-01");
  assert.equal(parsed.results.length, 2, "historical assessments are not suppressed");
  const text = JSON.stringify(parsed);
  for (const added of ["latest", "is_current", "legal_effect", "evaluator", "reviewed_by"]) assert.equal(text.includes(added), false, added);
  assert.equal(researchFilename(EFFECTIVENESS, new Date(2026, 10, 9)), "puerto-princesa-effectiveness-assessments-2026-11-09.json");
  assert.equal(JSON.parse(assembleMpaRecords([recordsPage(["a"], 1)], exportedAt).text).dataset, "mpa-records", "MPA envelope unchanged");
  assert.equal(JSON.parse(assembleRecords([ordinancesPage(["o1"], 1)], exportedAt, "ordinances").text).dataset, "ordinances", "Ordinance envelope unchanged");
  assert.equal(JSON.parse(assembleRecords([effectivenessPage([], 0)], exportedAt, EFFECTIVENESS.exportName).text).count, 0);
});

test("Effectiveness export is blocking on every inconsistency", () => {
  const name = EFFECTIVENESS.exportName;
  assertInconsistent(() => assembleRecords([effectivenessPage(["a", "b"], 3)], new Date(), name));
  assertInconsistent(() => assembleRecords([effectivenessPage(["a", "b"], 4, "n"), effectivenessPage(["b", "c"], 4)], new Date(), name));
  assertInconsistent(() => assembleRecords([effectivenessPage(["a", "b"], 4, "n"), effectivenessPage(["c", "d"], 5)], new Date(), name));
  assert.equal(assembleRecords([effectivenessPage(["a", "b"], 4, "n"), effectivenessPage(["c", "d"], 4)], new Date(), name).count, 4);
});

test("Effectiveness record guard rejects anything that is not a Phase 6A published record", () => {
  const good = effectivenessRecord("e1");
  const page = (row: unknown) => readRecordsPage({ count: 1, next: null, previous: null, results: [row] }, isEffectivenessRecord);
  assert.equal(page(good).results.length, 1);
  const { id: _id, ...noId } = good;
  const { status: _status, ...noStatus } = good;
  const { result: _result, ...noResult } = good;
  const bad: unknown[] = [
    noId, noStatus, noResult,
    { ...good, status: "draft" }, { ...good, status: "submitted" }, { ...good, status: "Reviewed" },
    { ...good, assessment_date: 20240601 }, { ...good, assessment_date: undefined },
    { ...good, result: null }, { ...good, result: [] }, { ...good, result: "x" },
    { ...good, responses: null }, { ...good, responses: {} },
    { ...good, responses: good.responses.slice(0, 47) }, { ...good, responses: [...good.responses, good.responses[0]] }, { ...good, responses: [] },
    { ...good, mpa: null }, { ...good, mpa: [] },
    { ...good, mpa: { ...good.mpa, id: 5 } }, { ...good, mpa: { ...good.mpa, name: undefined } },
    { ...good, mpa: { ...good.mpa, date_established: null } }, { ...good, mpa: { ...good.mpa, date_established: 2010 } },
    { ...good, mpa: { ...good.mpa, research_mpa_available: "yes" } }, { ...good, mpa: { ...good.mpa, research_mpa_available: undefined } },
  ];
  for (const row of bad) {
    assert.throws(() => page(row), (error: unknown) => error instanceof ResearchDataError && error.kind === "invalid_response");
  }
  // The guard is opt-in and never inspects scoring values.
  assert.equal(readRecordsPage({ count: 1, next: null, previous: null, results: [{ id: "a" }] }).results.length, 1);
  assert.equal(isEffectivenessRecord({ ...good, result: { anything: "goes" } }), true, "scoring content is not validated");
});

// ------------------------------------------------------------------ Ecosystems (Phase 7C)
const ECOSYSTEMS = RESEARCH_DATASETS.ecosystems;

function ecosystemRecord(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, ecosystem_type: "mangrove", record_kind: "monitoring", observation_date: "2026-03-03", area_value: 18.4,
    area_unit: "hectares", verified_at: "2026-04-01T08:00:00Z",
    mpa: { id: "mpa-1", name: "Reef MPA", mpa_type: "locally-managed", research_mpa_available: true },
    ...extra,
  };
}

function ecosystemsPage(ids: string[], count: number, next: string | null = null) {
  return readRecordsPage(
    { count, next, previous: null, results: ids.map((id) => ecosystemRecord(id)) },
    isEcosystemRecord,
  );
}

test("Ecosystems catalog entry is an available dataset with no coming-soon items left", () => {
  assert.deepEqual(REQUESTABLE_SCOPES, ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read", "ecosystems:read", "incident-stats:read"]);
  assert.equal(Object.values(RESEARCH_DATASETS).filter((dataset) => dataset.id === "ecosystems").length, 1, "no duplicate Ecosystems entry");
  assert.equal(ECOSYSTEMS.label, "Ecosystems");
  assert.equal(ECOSYSTEMS.format, "JSON");
  assert.equal(ECOSYSTEMS.kind, "records");
  assert.equal(ECOSYSTEMS.path, "/research/ecosystems/");
  assert.equal(ECOSYSTEMS.mime, "application/json");
  assert.equal(ECOSYSTEMS.filenameStem, "puerto-princesa-ecosystems");
  assert.equal(ECOSYSTEMS.exportName, "ecosystems");
  assert.deepEqual([ECOSYSTEMS.availableNoun, ECOSYSTEMS.downloadedNoun], ["ecosystem records", "ecosystem records"]);
  assert.equal(ECOSYSTEMS.description, "Verified ecosystem baseline and monitoring records for Puerto Princesa MPAs, including recorded area values and observation dates where applicable.");
  assert.equal(ECOSYSTEMS.note, "Ecosystem areas are recorded values from verified baseline or monitoring records. They are not GIS-calculated MPA areas, legal declared areas or percentages.");
  assert.equal(ECOSYSTEMS.emptyMessage, "Access confirmed, but no verified ecosystem records are currently available.");
  assert.equal(RESEARCH_DATASETS.ordinances.emptyMessage, undefined);
  assert.deepEqual(COMING_SOON_DATASETS, []);
  const text = JSON.stringify(RESEARCH_DATASETS).toLowerCase();
  assert.equal(text.includes("coming soon"), false);
  for (const wording of ["official gis", "calculated area", "current habitat"]) assert.equal((ECOSYSTEMS.description + (ECOSYSTEMS.note ?? "")).toLowerCase().includes(wording), false, wording);
});

test("Ecosystems export: envelope, filename and records pass through untouched", () => {
  const records = [
    ecosystemRecord("baseline-null-date", { record_kind: "baseline", observation_date: null, area_value: 12.3456 }),
    ecosystemRecord("monitoring-a", { observation_date: "2026-05-05", area_value: 0 }),
    ecosystemRecord("monitoring-b", { observation_date: "2026-05-05", ecosystem_type: "seagrass" }),
    ecosystemRecord("archived-mpa", { mpa: { id: "mpa-2", name: "Old MPA", mpa_type: "x", research_mpa_available: false } }),
  ];
  const pages = [readRecordsPage({ count: 4, next: null, previous: null, results: records }, isEcosystemRecord)];
  const exportedAt = new Date("2026-11-10T10:00:00.000Z");
  const result = assembleRecords(pages, exportedAt, ECOSYSTEMS.exportName);
  const parsed = JSON.parse(result.text);
  assert.deepEqual(Object.keys(parsed), ["dataset", "exported_at", "count", "results"]);
  assert.deepEqual([parsed.dataset, parsed.exported_at, parsed.count], ["ecosystems", "2026-11-10T10:00:00.000Z", 4]);
  assert.deepEqual(parsed.results, records, "exported records deep-equal the API records (same order, no added/removed fields)");
  assert.equal(parsed.results[0].observation_date, null, "a null observation date is preserved");
  assert.equal(parsed.results[0].area_value, 12.3456);
  assert.equal(parsed.results[1].area_value, 0);
  assert.deepEqual([parsed.results[1].observation_date, parsed.results[2].observation_date], ["2026-05-05", "2026-05-05"], "same-date monitoring records both survive");
  assert.equal(parsed.results[3].mpa.research_mpa_available, false);
  assert.ok(parsed.results.every((row: { area_unit: string }) => row.area_unit === "hectares"), "no hectares -> ha conversion");
  const text = JSON.stringify(parsed);
  for (const added of ["percent", "latest", "is_current", "source_reference", "source_document", "recorded_by", "verified_by", "notes"]) assert.equal(text.includes(added), false, added);
  assert.equal(researchFilename(ECOSYSTEMS, new Date(2026, 10, 10)), "puerto-princesa-ecosystems-2026-11-10.json");
  assert.equal(JSON.parse(assembleMpaRecords([recordsPage(["a"], 1)], exportedAt).text).dataset, "mpa-records", "MPA envelope unchanged");
  assert.equal(JSON.parse(assembleRecords([ordinancesPage(["o1"], 1)], exportedAt, "ordinances").text).dataset, "ordinances", "Ordinance envelope unchanged");
  assert.equal(JSON.parse(assembleRecords([effectivenessPage(["e1"], 1)], exportedAt, "effectiveness-assessments").text).dataset, "effectiveness-assessments", "Effectiveness envelope unchanged");
  assert.equal(JSON.parse(assembleRecords([ecosystemsPage([], 0)], exportedAt, ECOSYSTEMS.exportName).text).count, 0);
});

test("Ecosystems export is blocking on every inconsistency", () => {
  const name = ECOSYSTEMS.exportName;
  assertInconsistent(() => assembleRecords([ecosystemsPage(["a", "b"], 3)], new Date(), name));
  assertInconsistent(() => assembleRecords([ecosystemsPage(["a", "b"], 4, "n"), ecosystemsPage(["b", "c"], 4)], new Date(), name));
  assertInconsistent(() => assembleRecords([ecosystemsPage(["a", "b"], 4, "n"), ecosystemsPage(["c", "d"], 5)], new Date(), name));
  assert.equal(assembleRecords([ecosystemsPage(["a", "b"], 4, "n"), ecosystemsPage(["c", "d"], 4)], new Date(), name).count, 4);
});

test("Ecosystem record guard accepts valid Phase 7B records and rejects structurally invalid ones", () => {
  const page = (row: unknown) => readRecordsPage({ count: 1, next: null, previous: null, results: [row] }, isEcosystemRecord);
  const good = ecosystemRecord("e1");
  const valid: unknown[] = [
    good,
    ecosystemRecord("baseline", { record_kind: "baseline", observation_date: null }),
    ecosystemRecord("zero", { area_value: 0 }),
    ecosystemRecord("four-decimals", { area_value: 12.3456 }),
    ecosystemRecord("archived", { mpa: { ...good.mpa, research_mpa_available: false } }),
    // Domain semantics belong to the backend: any string type/unit and any finite number pass the structural guard.
    ecosystemRecord("loose", { ecosystem_type: "anything", area_unit: "ha", area_value: -1 }),
  ];
  for (const row of valid) assert.equal(page(row).results.length, 1, JSON.stringify(row).slice(0, 60));

  const { id: _id, ...noId } = good;
  const { record_kind: _kind, ...noKind } = good;
  const { observation_date: _date, ...noDate } = good;
  const { area_value: _area, ...noArea } = good;
  const { verified_at: _verified, ...noVerified } = good;
  const { mpa: _mpa, ...noMpa } = good;
  const invalid: unknown[] = [
    noId, { ...good, id: "" }, noKind, { ...good, record_kind: "current" }, { ...good, record_kind: "Baseline" }, { ...good, record_kind: null },
    noDate, { ...good, observation_date: 20260303 }, { ...good, observation_date: undefined },
    noArea, { ...good, area_value: "18.4" }, { ...good, area_value: null }, { ...good, area_value: Number.NaN }, { ...good, area_value: Infinity }, { ...good, area_value: -Infinity },
    { ...good, area_unit: undefined }, { ...good, area_unit: 5 }, { ...good, ecosystem_type: 5 }, { ...good, ecosystem_type: undefined },
    noVerified, { ...good, verified_at: null }, { ...good, verified_at: 123 },
    noMpa, { ...good, mpa: null }, { ...good, mpa: [] }, { ...good, mpa: "mpa-1" },
    { ...good, mpa: { ...good.mpa, id: 1 } }, { ...good, mpa: { ...good.mpa, name: undefined } }, { ...good, mpa: { ...good.mpa, mpa_type: null } },
    { ...good, mpa: { ...good.mpa, research_mpa_available: "true" } }, { ...good, mpa: { ...good.mpa, research_mpa_available: undefined } },
  ];
  for (const row of invalid) {
    assert.throws(() => page(row), (error: unknown) => error instanceof ResearchDataError && error.kind === "invalid_response", JSON.stringify(row)?.slice(0, 80));
  }
  assert.equal(readRecordsPage({ count: 1, next: null, previous: null, results: [{ id: "a" }] }).results.length, 1, "the guard is opt-in");
});

// ------------------------------------------------------------------ Incident Statistics (Phase 8B)
const INCIDENT_STATS = RESEARCH_DATASETS["incident-statistics"];
const SEVERITIES = ["low", "medium", "high", "critical", "unspecified"];

function severityBuckets(counts: number[] = [1, 1, 1, 1, 1]) {
  return SEVERITIES.map((severity, index) => ({ severity, count: counts[index] }));
}

function statsRow(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, mpa: { id: "mpa-1", name: "St. Paul Bay Marine Reserve", mpa_type: "marine reserve", research_mpa_available: true },
    year: 2026, total_incidents: 3, breakdowns_suppressed: true, by_severity: null, by_resolution: null, ...extra,
  };
}

function unsuppressedRow(id: string, extra: Record<string, unknown> = {}) {
  return statsRow(id, {
    total_incidents: 7, breakdowns_suppressed: false, by_severity: severityBuckets([1, 2, 1, 1, 2]),
    by_resolution: { resolved: 2, unresolved: 4, archived: 1 }, ...extra,
  });
}

function statsPage(rows: Array<Record<string, unknown>>, count: number, next: string | null = null) {
  return readRecordsPage({ count, next, previous: null, results: rows }, isIncidentStatisticsRecord);
}

test("Incident Statistics catalog entry is the sixth available dataset, aggregate-only, with no raw incident dataset", () => {
  assert.deepEqual(REQUESTABLE_SCOPES, ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read", "ecosystems:read", "incident-stats:read"]);
  assert.equal(RESEARCH_DATASET_LIST.length, 6);
  assert.equal(RESEARCH_DATASET_LIST[5], INCIDENT_STATS);
  assert.equal(RESEARCH_DATASET_LIST.filter((dataset) => dataset.id === "incident-statistics").length, 1, "appears once");
  assert.equal(INCIDENT_STATS.scope, "incident-stats:read");
  assert.equal(INCIDENT_STATS.label, "Incident Statistics");
  assert.equal(INCIDENT_STATS.format, "JSON");
  assert.equal(INCIDENT_STATS.kind, "records");
  assert.equal(INCIDENT_STATS.path, "/research/incident-statistics/");
  assert.equal(INCIDENT_STATS.mime, "application/json");
  assert.equal(INCIDENT_STATS.filenameStem, "puerto-princesa-incident-statistics");
  assert.equal(INCIDENT_STATS.exportName, "incident-statistics");
  assert.deepEqual([INCIDENT_STATS.availableNoun, INCIDENT_STATS.downloadedNoun], ["incident statistic records", "incident statistic records"]);
  assert.deepEqual([INCIDENT_STATS.availableNounSingular, INCIDENT_STATS.downloadedNounSingular], ["incident statistic record", "incident statistic record"]);
  assert.equal(INCIDENT_STATS.emptyMessage, "Access confirmed, but no research-visible incident statistics are currently available.");
  assert.match(INCIDENT_STATS.note ?? "", /aggregated yearly counts from approved incident reports/);
  assert.match(INCIDENT_STATS.note ?? "", /does not expose individual reports, exact locations, identities or free-text incident details/);
  assert.match(INCIDENT_STATS.note ?? "", /observational indicators, not direct measures of ordinance effectiveness or compliance/);
  assert.match(INCIDENT_STATS.description, /^Aggregated yearly incident statistics for Puerto Princesa MPAs, based on approved field incident reports\./);
  assert.deepEqual(COMING_SOON_DATASETS, []);
  assert.equal(Object.keys(RESEARCH_DATASETS).some((id) => id === "incidents"), false, "no raw incident dataset");
  assert.equal(JSON.stringify(RESEARCH_DATASETS).includes("incidents:read"), false);
  assert.equal(REQUESTABLE_SCOPES.some((scope) => scope === ("incidents:read" as string)), false);
});

test("datasetNoun uses the singular only for count 1 and only when a singular is defined", () => {
  assert.equal(datasetNoun(INCIDENT_STATS, "available", 1), "incident statistic record");
  assert.equal(datasetNoun(INCIDENT_STATS, "downloaded", 1), "incident statistic record");
  for (const count of [0, 2, 37]) assert.equal(datasetNoun(INCIDENT_STATS, "available", count), "incident statistic records");
  for (const dataset of RESEARCH_DATASET_LIST.filter((item) => item.id !== "incident-statistics")) {
    assert.equal(datasetNoun(dataset, "available", 1), dataset.availableNoun, `${dataset.id} wording is unchanged`);
    assert.equal(datasetNoun(dataset, "downloaded", 1), dataset.downloadedNoun, `${dataset.id} wording is unchanged`);
  }
});

test("Incident Statistics export: envelope, filename and rows pass through untouched", () => {
  const rows = [
    statsRow("m1-2026"),
    unsuppressedRow("m2-2026", { mpa: { id: "m2", name: "Old MPA", mpa_type: "x", research_mpa_available: false } }),
    unsuppressedRow("m1-2025", { year: 2025, by_resolution: { resolved: 0, unresolved: 0, archived: 7 } }),
  ];
  const exportedAt = new Date("2026-11-10T10:00:00.000Z");
  const result = assembleRecords([statsPage(rows, 3)], exportedAt, INCIDENT_STATS.exportName);
  const parsed = JSON.parse(result.text);
  assert.deepEqual(Object.keys(parsed), ["dataset", "exported_at", "count", "results"]);
  assert.deepEqual([parsed.dataset, parsed.exported_at, parsed.count], ["incident-statistics", "2026-11-10T10:00:00.000Z", 3]);
  assert.deepEqual(parsed.results, rows, "deep-equal to the API rows (same order, nothing added or removed)");
  assert.deepEqual([parsed.results[0].breakdowns_suppressed, parsed.results[0].by_severity, parsed.results[0].by_resolution], [true, null, null], "suppression is preserved, never reconstructed");
  assert.deepEqual(parsed.results[1].by_severity, severityBuckets([1, 2, 1, 1, 2]));
  assert.equal(parsed.results[1].mpa.research_mpa_available, false);
  assert.equal(parsed.results[2].by_resolution.archived, 7, "archived count is preserved");
  assert.equal(parsed.results[2].year, 2025, "years are never merged or changed");
  const text = JSON.stringify(parsed);
  for (const added of ["incident_id", "violation_type", "category", "cause", "latitude", "coordinates", "narrative", "reported_by", "score", "compliance"]) assert.equal(text.includes(added), false, added);
  assert.equal(researchFilename(INCIDENT_STATS, new Date(2026, 10, 10)), "puerto-princesa-incident-statistics-2026-11-10.json");
  assert.equal(JSON.parse(assembleRecords([ecosystemsPage(["e1"], 1)], exportedAt, "ecosystems").text).dataset, "ecosystems", "Ecosystem envelope unchanged");
  assert.equal(JSON.parse(assembleRecords([statsPage([], 0)], exportedAt, INCIDENT_STATS.exportName).text).count, 0);
});

test("Incident Statistics export is blocking on every inconsistency", () => {
  const name = INCIDENT_STATS.exportName;
  assertInconsistent(() => assembleRecords([statsPage([statsRow("a"), statsRow("b")], 3)], new Date(), name));
  assertInconsistent(() => assembleRecords([statsPage([statsRow("a"), statsRow("b")], 4, "n"), statsPage([statsRow("b"), statsRow("c")], 4)], new Date(), name));
  assertInconsistent(() => assembleRecords([statsPage([statsRow("a"), statsRow("b")], 4, "n"), statsPage([statsRow("c"), statsRow("d")], 5)], new Date(), name));
  assert.equal(assembleRecords([statsPage([statsRow("a"), statsRow("b")], 4, "n"), statsPage([statsRow("c"), statsRow("d")], 4)], new Date(), name).count, 4);
});

test("Incident Statistics guard accepts valid Phase 8A rows", () => {
  const valid: Array<Record<string, unknown>> = [
    statsRow("suppressed"),
    unsuppressedRow("unsuppressed"),
    unsuppressedRow("archived", { by_resolution: { resolved: 0, unresolved: 0, archived: 7 } }),
    statsRow("unavailable", { mpa: { id: "m", name: "Archived MPA", mpa_type: "x", research_mpa_available: false } }),
    unsuppressedRow("zero-total", { total_incidents: 0, by_severity: severityBuckets([0, 0, 0, 0, 0]), by_resolution: { resolved: 0, unresolved: 0, archived: 0 } }),
    unsuppressedRow("any-order", { by_severity: [...severityBuckets()].reverse() }),
    // The backend owns policy: the portal enforces no threshold and no sums.
    statsRow("total-4-suppressed", { total_incidents: 4 }),
    unsuppressedRow("total-4-unsuppressed", { total_incidents: 4 }),
    statsRow("total-9-suppressed", { total_incidents: 9 }),
    unsuppressedRow("sums-do-not-match-total", { total_incidents: 100 }),
    statsRow("extra-key-tolerated", { future_field: 1 }),
    statsRow("old-year", { year: 1999 }),
  ];
  for (const row of valid) assert.equal(statsPage([row], 1).results.length, 1, String(row.id));
});

test("Incident Statistics guard rejects structurally invalid rows", () => {
  const good = unsuppressedRow("g");
  const { id: _id, ...noId } = good;
  const { mpa: _mpa, ...noMpa } = good;
  const { year: _year, ...noYear } = good;
  const { total_incidents: _total, ...noTotal } = good;
  const { breakdowns_suppressed: _flag, ...noFlag } = good;
  const { by_severity: _sev, ...noSeverityKey } = good;
  const { by_resolution: _res, ...noResolutionKey } = good;
  const mpa = good.mpa as Record<string, unknown>;
  const bad = (counts: unknown[]) => unsuppressedRow("b", { by_severity: counts });
  const resolution = (value: unknown) => unsuppressedRow("r", { by_resolution: value });
  const swap = (index: number, patch: Record<string, unknown> | null | string) =>
    severityBuckets().map((entry, position) => (position === index ? (typeof patch === "object" && patch !== null ? { ...entry, ...patch } : patch) : entry));
  const invalid: unknown[] = [
    noId, { ...good, id: "" }, { ...good, id: 5 },
    noMpa, { ...good, mpa: null }, { ...good, mpa: [] }, { ...good, mpa: "m" },
    { ...good, mpa: { ...mpa, id: 1 } }, { ...good, mpa: { ...mpa, name: undefined } }, { ...good, mpa: { ...mpa, mpa_type: null } },
    { ...good, mpa: { ...mpa, research_mpa_available: "true" } }, { ...good, mpa: { ...mpa, research_mpa_available: undefined } },
    noYear, { ...good, year: "2026" }, { ...good, year: 2026.5 }, { ...good, year: null }, { ...good, year: Number.NaN },
    noTotal, { ...good, total_incidents: -1 }, { ...good, total_incidents: 1.5 }, { ...good, total_incidents: "7" }, { ...good, total_incidents: null }, { ...good, total_incidents: Infinity },
    noFlag, { ...good, breakdowns_suppressed: "false" }, { ...good, breakdowns_suppressed: 0 }, { ...good, breakdowns_suppressed: null },
    // flag / breakdown coupling
    statsRow("s1", { by_severity: severityBuckets() }),
    statsRow("s2", { by_resolution: { resolved: 0, unresolved: 0, archived: 0 } }),
    statsRow("s3", { by_severity: severityBuckets(), by_resolution: { resolved: 1, unresolved: 1, archived: 1 } }),
    unsuppressedRow("u1", { by_severity: null }),
    unsuppressedRow("u2", { by_resolution: null }),
    unsuppressedRow("u3", { by_severity: null, by_resolution: null }),
    noSeverityKey, noResolutionKey,
    // severity buckets
    { ...good, by_severity: "low" }, { ...good, by_severity: {} }, { ...good, by_severity: [] },
    bad(severityBuckets().slice(0, 4)),
    bad([...severityBuckets(), { severity: "low", count: 1 }]),
    bad(swap(0, { severity: "severe" })),
    bad(swap(0, { severity: "Low" })),
    bad(swap(1, { severity: "low" })),
    bad(swap(4, { severity: "other" })),
    bad(swap(0, { count: -1 })),
    bad(swap(0, { count: 1.5 })),
    bad(swap(0, { count: "1" })),
    bad(swap(0, { count: undefined })),
    bad(swap(0, null)),
    bad(swap(0, "low")),
    // resolution
    resolution("resolved"), resolution([]), resolution({}),
    resolution({ resolved: 1, unresolved: 1 }), resolution({ resolved: 1, archived: 1 }), resolution({ unresolved: 1, archived: 1 }),
    resolution({ resolved: -1, unresolved: 1, archived: 1 }), resolution({ resolved: 1, unresolved: 1.5, archived: 1 }), resolution({ resolved: 1, unresolved: 1, archived: "1" }),
    resolution({ resolved: null, unresolved: 1, archived: 1 }), resolution({ resolved: undefined, unresolved: 1, archived: 1 }),
  ];
  for (const row of invalid) {
    assert.throws(() => statsPage([row as Record<string, unknown>], 1), (error: unknown) => error instanceof ResearchDataError && error.kind === "invalid_response", JSON.stringify(row)?.slice(0, 90));
  }
  assert.equal(readRecordsPage({ count: 1, next: null, previous: null, results: [{ id: "a" }] }).results.length, 1, "the guard is opt-in");
});

// ------------------------------------------------------------------ Export formats (Excel export phase)
test("each dataset offers Excel plus its canonical format; Spatial keeps GeoJSON first and its Excel is attributes-only", () => {
  for (const dataset of RESEARCH_DATASET_LIST) {
    if (dataset.id === "mpa-boundaries") continue;
    assert.deepEqual(dataset.formats, ["xlsx", "json"], dataset.id);
    assert.equal(defaultFormat(dataset), "xlsx", `${dataset.id}: Excel is the default`);
  }
  const spatial = RESEARCH_DATASETS["mpa-boundaries"];
  assert.deepEqual(spatial.formats, ["geojson", "xlsx"]);
  assert.equal(defaultFormat(spatial), "geojson", "GeoJSON stays the primary spatial export");
  assert.equal(formatLabel(spatial, "geojson"), "GeoJSON");
  assert.equal(formatLabel(spatial, "xlsx"), "Excel — attributes only (no geometry)");
  assert.equal(formatLabel(RESEARCH_DATASETS.ordinances, "xlsx"), "Excel (.xlsx)");
  assert.equal(formatLabel(RESEARCH_DATASETS.ordinances, "json"), "JSON");
  for (const dataset of RESEARCH_DATASET_LIST) assert.ok(dataset.formats.includes(dataset.extension as "json" | "geojson"), `${dataset.id} keeps its canonical format`);
  assert.equal(RESEARCH_DATASET_LIST.length, 6, '"All available datasets" is a page choice, never a catalog dataset');
  assert.equal(REQUESTABLE_SCOPES.length, 6);
});
