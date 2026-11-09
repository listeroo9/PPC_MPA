import assert from "node:assert/strict";
import test from "node:test";
import { RESEARCH_DATASETS, REQUESTABLE_SCOPES, COMING_SOON_DATASETS } from "./researchDatasets.ts";
import {
  INCONSISTENT_DATASET_MESSAGE,
  RESEARCH_DATA_MESSAGES,
  ResearchDataError,
  assembleBoundaries,
  assembleMpaRecords,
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
  assert.deepEqual(REQUESTABLE_SCOPES, ["mpas:read", "spatial:read"]);
  assert.equal(RESEARCH_DATASETS["mpa-records"].label, "MPA Records");
  assert.equal(RESEARCH_DATASETS["mpa-boundaries"].label, "Spatial Boundaries");
  const labels = COMING_SOON_DATASETS.map((item) => item.label).join(" ").toLowerCase();
  assert.ok(labels.includes("ordinance") && labels.includes("effectiveness") && labels.includes("ecosystem"));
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
