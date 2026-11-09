import assert from "node:assert/strict";
import test from "node:test";
import { RESEARCH_DATASETS, REQUESTABLE_SCOPES, COMING_SOON_DATASETS } from "./researchDatasets.ts";
import {
  INCONSISTENT_DATASET_MESSAGE,
  RESEARCH_DATA_MESSAGES,
  ResearchDataError,
  assembleBoundaries,
  assembleMpaRecords,
  assembleRecords,
  isEffectivenessRecord,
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
  assert.deepEqual(REQUESTABLE_SCOPES, ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read"]);
  assert.equal(RESEARCH_DATASETS.ordinances.label, "Ordinances");
  assert.equal(RESEARCH_DATASETS.ordinances.format, "JSON");
  assert.equal(RESEARCH_DATASETS.ordinances.path, "/research/ordinances/");
  assert.equal(RESEARCH_DATASETS["mpa-records"].label, "MPA Records");
  assert.equal(RESEARCH_DATASETS["mpa-boundaries"].label, "Spatial Boundaries");
  const labels = COMING_SOON_DATASETS.map((item) => item.label).join(" ").toLowerCase();
  assert.ok(labels.includes("ecosystem"));
  assert.equal(labels.includes("ordinance"), false, "Ordinances is now an available dataset");
  assert.equal(COMING_SOON_DATASETS.length, 1);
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

test("Effectiveness catalog entry is available, noted, and Ecosystems is the only coming-soon dataset", () => {
  assert.deepEqual(REQUESTABLE_SCOPES, ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read"]);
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
  assert.deepEqual(COMING_SOON_DATASETS.map((item) => item.label), ["Ecosystems"]);
  const labels = COMING_SOON_DATASETS.map((item) => item.label).join(" ").toLowerCase();
  assert.equal(labels.includes("effectiveness") || labels.includes("incident"), false);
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
