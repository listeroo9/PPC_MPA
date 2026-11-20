import assert from "node:assert/strict";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { RESEARCH_DATASETS, RESEARCH_DATASET_LIST, type ResearchDatasetId } from "../lib/researchDatasets.ts";
import { ResearchDataError, type ResearchDataErrorKind } from "../lib/researchExport.ts";
import {
  ecosystemRow, effectivenessRow, featureRow, incidentRow, mpaRow, ordinanceRow, severity,
} from "../lib/researchFixtures.testing.ts";
import { readWorkbook, sheetByName } from "../lib/researchXlsx.testing.ts";
import {
  prepareResearchDownload,
  prepareResearchPackage,
  prepareResearchWorkbook,
} from "./researchDownloads.ts";

const BASE = "https://api.example.invalid/api/v1";
const TOKEN = `ppcr_0123456789ab_${"T".repeat(43)}`;
const NOW = () => new Date(2026, 10, 10, 9, 30);
type Row = Record<string, unknown>;

const PATHS: Record<string, ResearchDatasetId> = {
  "/api/v1/research/mpas/": "mpa-records",
  "/api/v1/research/mpas.geojson": "mpa-boundaries",
  "/api/v1/research/ordinances/": "ordinances",
  "/api/v1/research/effectiveness-assessments/": "effectiveness-assessments",
  "/api/v1/research/ecosystems/": "ecosystems",
  "/api/v1/research/incident-statistics/": "incident-statistics",
};

interface Call { url: string; id: ResearchDatasetId | "access"; page: number; size: number; init: RequestInit }

/** The access summary for `data`: every dataset present is granted with all eligible records (unless `grants` says otherwise). */
function accessFor(data: Partial<Record<ResearchDatasetId, Row[]>>, grants: Partial<Record<ResearchDatasetId, Record<string, unknown>>> = {}) {
  return {
    credential: { name: "Study", organization: "Org", token_prefix: "0123456789ab", expires_at: null },
    datasets: RESEARCH_DATASET_LIST.filter((dataset) => data[dataset.id] !== undefined).map((dataset) => ({
      scope: dataset.scope,
      target_kind: dataset.id === "ordinances" ? "ordinance" : "mpa",
      target_mode: "all",
      target_filter: dataset.id === "ordinances" ? "ordinance" : "mpa",
      ...grants[dataset.id],
    })),
    limits: { rate: "120/min", page_size_default: 25, page_size_max: 100 },
  };
}

/**
 * A fake Research API keyed by dataset: `/research/access/` grants exactly the datasets present in `data`; datasets
 * absent from `data` answer 403; `override` can replace any answer.
 */
function fakeApi(
  data: Partial<Record<ResearchDatasetId, Row[]>>,
  override?: (call: Call, index: number) => Response | Error | undefined,
  grants: Partial<Record<ResearchDatasetId, Record<string, unknown>>> = {},
) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v1/research/access/") {
      const call: Call = { url: String(input), id: "access", page: 0, size: 0, init: init ?? {} };
      calls.push(call);
      const forced = override?.(call, calls.length - 1);
      if (forced instanceof Error) throw forced;
      return forced ?? reply(accessFor(data, grants));
    }
    const id = PATHS[url.pathname];
    const page = Number(url.searchParams.get("page"));
    const size = Number(url.searchParams.get("page_size"));
    const call: Call = { url: String(input), id, page, size, init: init ?? {} };
    calls.push(call);
    const forced = override?.(call, calls.length - 1);
    if (forced instanceof Error) throw forced;
    if (forced) return forced;
    const rows = data[id as ResearchDatasetId];
    if (rows === undefined) return reply({ detail: "no scope" }, 403);
    const start = (page - 1) * size;
    const slice = rows.slice(start, start + size);
    const next = start + size < rows.length ? `${BASE}${url.pathname.replace("/api/v1", "")}?page=${page + 1}&page_size=${size}` : null;
    if (id === "mpa-boundaries") {
      return reply({ type: "FeatureCollection", numberMatched: rows.length, numberReturned: slice.length, next, previous: null, features: slice });
    }
    return reply({ count: rows.length, next, previous: null, results: slice });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function fullData(): Partial<Record<ResearchDatasetId, Row[]>> {
  return {
    "mpa-records": [mpaRow("m1"), mpaRow("m2", { name: "../../evil/=cmd" })],
    "mpa-boundaries": [featureRow("c1"), featureRow("c2")],
    ordinances: [ordinanceRow("o1")],
    "effectiveness-assessments": [effectivenessRow("e1")],
    ecosystems: [],
    "incident-statistics": [
      incidentRow("i1"),
      incidentRow("i2", { year: 2025, total_incidents: 7, breakdowns_suppressed: false, by_severity: severity([1, 2, 1, 1, 2]), by_resolution: { resolved: 2, unresolved: 4, archived: 1 } }),
    ],
  };
}

async function failureOf(action: Promise<unknown>): Promise<ResearchDataError> {
  try {
    await action;
  } catch (error) {
    assert.ok(error instanceof ResearchDataError, `expected a ResearchDataError, got ${String(error)}`);
    return error;
  }
  assert.fail("expected the action to fail");
}

const unzip = (bytes: Uint8Array) => unzipSync(bytes);
const text = (files: Record<string, Uint8Array>, name: string) => strFromU8(files[name]);

// ---------------------------------------------------------------- authorization (Phase 2C-F: the access summary, no probes)
test("package: access comes from one /research/access/ call; datasets outside it are never requested", async () => {
  const { fetchImpl, calls } = fakeApi({ "mpa-records": [mpaRow("m1")], ecosystems: [], "incident-statistics": [incidentRow("i")] });
  const prepared = await prepareResearchPackage(TOKEN, { fetchImpl, baseUrl: BASE, now: NOW });
  assert.deepEqual(calls.map((call) => [call.id, call.size]), [["access", 0], ["mpa-records", 100], ["ecosystems", 100], ["incident-statistics", 100]]);
  assert.equal(calls.some((call) => call.size === 1), false, "no 1-row probes");
  for (const call of calls) assert.equal(new Headers(call.init.headers).get("Authorization"), `Bearer ${TOKEN}`);
  assert.deepEqual(prepared.summary, { included: ["MPA Records", "Incident Statistics"], empty: ["Ecosystems"], notIncluded: ["Spatial Boundaries", "Ordinances", "Effectiveness Assessments"] });
});

test("package: 401, 429, 5xx, network and malformed access summaries abort before any dataset is fetched", async () => {
  const cases: Array<[Response | Error, ResearchDataErrorKind]> = [
    [reply({}, 401), "invalid_token"], [reply({}, 429), "throttled"], [reply({}, 500), "server"], [reply({}, 503), "server"],
    [new TypeError("Failed to fetch"), "network"], [reply({ nope: true }), "invalid_response"],
  ];
  for (const [response, kind] of cases) {
    const api = fakeApi(fullData(), (call) => (call.id === "access" ? response : undefined));
    assert.equal((await failureOf(prepareResearchPackage(TOKEN, { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW }))).kind, kind, kind);
    assert.deepEqual(api.calls.map((call) => call.id), ["access"], `${kind}: nothing else was requested`);
  }
});

test("package: the manifest describes each dataset's record scope without scope names, unavailable labels or credential data", async () => {
  const A = "00000000-0000-4000-8000-00000000000a";
  const B = "00000000-0000-4000-8000-00000000000b";
  const api = fakeApi({ "mpa-records": [mpaRow("m1")], ecosystems: [], ordinances: [ordinanceRow("o1")] }, undefined, {
    "mpa-records": { target_mode: "selected", targets: [{ id: A, label: "Reef A", currently_available: true }, { id: B, label: null, currently_available: false }] },
  });
  const prepared = await prepareResearchPackage(TOKEN, { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW });
  const manifest = JSON.parse(text(unzip(prepared.bytes), "manifest.json"));
  assert.equal(manifest.manifest_version, 2);
  const byId = Object.fromEntries(manifest.datasets.map((entry: { id: string }) => [entry.id, entry]));
  assert.deepEqual(byId["mpa-records"].record_scope, {
    mode: "selected_records",
    records: [{ id: A, label: "Reef A" }],
    unavailable_record_count: 1,
    description: "Only the approved records listed here. Some approved records were not available at export time and are not included.",
  });
  assert.deepEqual(byId.ordinances.record_scope, { mode: "all_eligible_records", description: "Every record of this dataset that was eligible for research at export time." });
  assert.equal(byId.ecosystems.status, "empty");
  assert.equal(byId.ecosystems.record_scope.mode, "all_eligible_records", "an authorized but empty dataset still says what it covered");
  assert.equal(byId["mpa-boundaries"].record_scope, null, "nothing is described for a dataset outside the access");
  const raw = JSON.stringify(manifest);
  for (const needle of [B, ":read", "ppcr_", "0123456789ab", "credential", "Study", "Org"]) assert.equal(raw.includes(needle), false, needle);
  // The package downloads the whole grant: no target filter is ever sent.
  assert.equal(api.calls.some((call) => /[?&](mpa|ordinance)=/.test(call.url)), false);
});

// ---------------------------------------------------------------- full package
test("package: authorized datasets with both files, empty dataset only in the manifest, static trusted paths", async () => {
  const api = fakeApi(fullData());
  const prepared = await prepareResearchPackage(TOKEN, { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW });
  assert.equal(prepared.filename, "puerto-princesa-research-data-2026-11-10.zip");
  assert.equal(prepared.mime, "application/zip");
  const files = unzip(prepared.bytes);
  assert.deepEqual(Object.keys(files).sort(), [
    "effectiveness-assessments/effectiveness-assessments.json", "effectiveness-assessments/effectiveness-assessments.xlsx",
    "incident-statistics/incident-statistics.json", "incident-statistics/incident-statistics.xlsx",
    "manifest.json",
    "mpa-records/mpa-records.json", "mpa-records/mpa-records.xlsx",
    "ordinances/ordinances.json", "ordinances/ordinances.xlsx",
    "spatial-boundaries/spatial-boundaries-attributes.xlsx", "spatial-boundaries/spatial-boundaries.geojson",
  ]);
  for (const name of Object.keys(files)) assert.match(name, /^(manifest\.json|[a-z0-9-]+\/[a-z0-9-]+\.(xlsx|json|geojson))$/, name);
  assert.equal(Object.keys(files).some((name) => name.startsWith("ecosystems/")), false, "an authorized but empty dataset has no files");
  assert.equal(Object.keys(files).some((name) => /evil|cmd|\.\./.test(name)), false, "API text never reaches a path");

  const manifest = JSON.parse(text(files, "manifest.json"));
  assert.deepEqual(Object.keys(manifest), ["package", "manifest_version", "exported_at", "source", "datasets"]);
  assert.deepEqual([manifest.package, manifest.manifest_version], ["puerto-princesa-research-data", 2]);
  assert.deepEqual(manifest.datasets.map((entry: { id: string }) => entry.id), RESEARCH_DATASET_LIST.map((dataset) => dataset.id), "all six, in catalog order");
  const byId = Object.fromEntries(manifest.datasets.map((entry: { id: string }) => [entry.id, entry]));
  assert.deepEqual([byId.ecosystems.status, byId.ecosystems.record_count, byId.ecosystems.files], ["empty", 0, []]);
  assert.deepEqual([byId["mpa-records"].status, byId["mpa-records"].record_count], ["included", 2]);
  assert.deepEqual(byId["mpa-records"].files, [{ path: "mpa-records/mpa-records.xlsx", format: "xlsx" }, { path: "mpa-records/mpa-records.json", format: "json" }]);
  assert.deepEqual(byId["mpa-boundaries"].files, [{ path: "spatial-boundaries/spatial-boundaries-attributes.xlsx", format: "xlsx" }, { path: "spatial-boundaries/spatial-boundaries.geojson", format: "geojson" }]);
  assert.equal(byId["mpa-boundaries"].record_count, 2);
  assert.match(byId["incident-statistics"].note, /observational indicators/);
  assert.match(byId["mpa-boundaries"].note, /no usable geometry/);
  assert.deepEqual(prepared.summary, { included: ["MPA Records", "Spatial Boundaries", "Ordinances", "Effectiveness Assessments", "Incident Statistics"], empty: ["Ecosystems"], notIncluded: [] });

  // The canonical files equal the standalone JSON/GeoJSON downloads (same envelopes, same rows).
  for (const dataset of RESEARCH_DATASET_LIST.filter((item) => item.id !== "ecosystems")) {
    const standalone = await prepareResearchDownload(TOKEN, dataset, { fetchImpl: fakeApi(fullData()).fetchImpl, baseUrl: BASE, now: NOW });
    const entry = byId[dataset.id].files.find((file: { format: string }) => file.format !== "xlsx");
    const inZip = JSON.parse(text(files, entry.path));
    const alone = JSON.parse(standalone.text);
    if (dataset.kind === "records") {
      assert.deepEqual(inZip.results, alone.results, dataset.id);
      assert.deepEqual([inZip.dataset, inZip.count], [alone.dataset, alone.count]);
    } else {
      assert.deepEqual(inZip, alone, "GeoJSON identical to the standalone export (geometry untouched)");
      assert.equal(inZip.features[0].geometry.type, "Polygon");
    }
  }

  // The workbooks open and carry the data.
  const mpas = sheetByName(readWorkbook(files["mpa-records/mpa-records.xlsx"]), "MPAs");
  assert.equal(mpas.rows.length, 2);
  const incidents = readWorkbook(files["incident-statistics/incident-statistics.xlsx"]);
  assert.equal(sheetByName(incidents, "Incident Statistics").rows.length, 2);
  assert.equal(sheetByName(incidents, "Severity Breakdown").rows.length, 5, "only the unsuppressed row has breakdown rows");
  const spatial = readWorkbook(files["spatial-boundaries/spatial-boundaries-attributes.xlsx"]);
  assert.equal(sheetByName(spatial, "Boundary Components").rows.length, 2);
  assert.equal(JSON.stringify(spatial).includes("Polygon"), false);

  // Phase 2C-F: the access summary first (no probes), then every granted dataset with page_size 100 (an empty one too:
  // emptiness is learnt from the real download, so it costs one page).
  assert.deepEqual(api.calls.map((call) => [call.id, call.size]), [
    ["access", 0], ["mpa-records", 100], ["mpa-boundaries", 100], ["ordinances", 100], ["effectiveness-assessments", 100], ["ecosystems", 100], ["incident-statistics", 100],
  ]);
});

test("package: multi-page datasets are walked in full and every request is Bearer-only with safe fetch options", async () => {
  const many = Array.from({ length: 230 }, (_, index) => mpaRow(`m${index}`));
  const api = fakeApi({ "mpa-records": many });
  const prepared = await prepareResearchPackage(TOKEN, { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW });
  const files = unzip(prepared.bytes);
  assert.equal(JSON.parse(text(files, "mpa-records/mpa-records.json")).results.length, 230);
  assert.equal(sheetByName(readWorkbook(files["mpa-records/mpa-records.xlsx"]), "MPAs").rows.length, 230);
  assert.deepEqual(api.calls.filter((call) => call.size === 100).map((call) => call.page), [1, 2, 3]);
  for (const call of api.calls) {
    assert.equal(new Headers(call.init.headers).get("Authorization"), `Bearer ${TOKEN}`);
    assert.deepEqual([call.init.method, call.init.cache, call.init.credentials, call.init.referrerPolicy, call.init.redirect], ["GET", "no-store", "omit", "no-referrer", "error"]);
    assert.equal(call.url.includes("ppcr_"), false);
  }
});

test("package: partial access skips 403 datasets and lists them generically (no scope names)", async () => {
  const api = fakeApi({ "mpa-records": [mpaRow("m1")], "incident-statistics": [incidentRow("i1")] });
  const prepared = await prepareResearchPackage(TOKEN, { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW });
  const files = unzip(prepared.bytes);
  assert.deepEqual(Object.keys(files).sort(), ["incident-statistics/incident-statistics.json", "incident-statistics/incident-statistics.xlsx", "manifest.json", "mpa-records/mpa-records.json", "mpa-records/mpa-records.xlsx"]);
  const manifest = JSON.parse(text(files, "manifest.json"));
  const status = Object.fromEntries(manifest.datasets.map((entry: { id: string; status: string }) => [entry.id, entry.status]));
  assert.deepEqual(status, { "mpa-records": "included", "mpa-boundaries": "not_included", ordinances: "not_included", "effectiveness-assessments": "not_included", ecosystems: "not_included", "incident-statistics": "included" });
  const skipped = manifest.datasets.find((entry: { id: string }) => entry.id === "ordinances");
  assert.deepEqual([skipped.record_count, skipped.files, skipped.note], [0, [], "Not included in this access."]);
  assert.equal(JSON.stringify(manifest).includes(":read"), false, "no scope names");
  assert.deepEqual(prepared.summary.notIncluded, ["Spatial Boundaries", "Ordinances", "Effectiveness Assessments", "Ecosystems"]);
});

test("package: every authorized dataset empty still yields a manifest-only ZIP", async () => {
  const api = fakeApi({ ecosystems: [], "incident-statistics": [] });
  const prepared = await prepareResearchPackage(TOKEN, { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW });
  const files = unzip(prepared.bytes);
  assert.deepEqual(Object.keys(files), ["manifest.json"]);
  const manifest = JSON.parse(text(files, "manifest.json"));
  for (const id of ["ecosystems", "incident-statistics"]) {
    const entry = manifest.datasets.find((candidate: { id: string }) => candidate.id === id);
    assert.deepEqual([entry.status, entry.record_count, entry.files], ["empty", 0, []], id);
  }
  assert.equal(manifest.datasets.filter((entry: { status: string }) => entry.status === "not_included").length, 4);
  assert.deepEqual(api.calls.filter((call) => call.size === 100).map((call) => [call.id, call.page]), [["ecosystems", 1], ["incident-statistics", 1]], "one page each, nothing saved for them");
});

test("package: an access covering no dataset produces no file and requests no data", async () => {
  const api = fakeApi({});
  const error = await failureOf(prepareResearchPackage(TOKEN, { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW }));
  assert.equal(error.kind, "scope_denied");
  assert.deepEqual(api.calls.map((call) => call.id), ["access"]);
});

// ---------------------------------------------------------------- fail closed
test("package: any failure after the access check aborts the whole package (nothing is returned)", async () => {
  const scenarios: Array<[string, (call: Call) => Response | Error | undefined, ResearchDataErrorKind]> = [
    ["scope revoked mid-run (403 on a download page)", (call) => (call.id === "ordinances" && call.size === 100 ? reply({}, 403) : undefined), "scope_denied"],
    ["token invalid mid-run (401)", (call) => (call.id === "ordinances" && call.size === 100 ? reply({}, 401) : undefined), "invalid_token"],
    ["throttled mid-run", (call) => (call.id === "mpa-records" && call.size === 100 ? reply({}, 429) : undefined), "throttled"],
    ["server error mid-run", (call) => (call.id === "ecosystems" || call.id === "incident-statistics" ? (call.size === 100 ? reply({}, 500) : undefined) : undefined), "server"],
    ["network drop mid-run", (call) => (call.id === "effectiveness-assessments" && call.size === 100 ? new TypeError("Failed to fetch") : undefined), "network"],
    ["malformed row in a later dataset", (call) => (call.id === "incident-statistics" && call.size === 100 ? reply({ count: 1, next: null, previous: null, results: [{ id: "x", breakdowns_suppressed: true }] }) : undefined), "invalid_response"],
    ["total changes between pages", (call) => (call.id === "mpa-records" && call.size === 100 ? reply({ count: 3, next: null, previous: null, results: [mpaRow("only-one")] }) : undefined), "inconsistent"],
    ["unsafe next link", (call) => (call.id === "ordinances" && call.size === 100 ? reply({ count: 2, next: "https://evil.example/api/v1/research/ordinances/?page=2", previous: null, results: [ordinanceRow("o1")] }) : undefined), "unsafe_pagination"],
  ];
  for (const [label, override, kind] of scenarios) {
    const api = fakeApi(fullData(), (call) => override(call));
    const error = await failureOf(prepareResearchPackage(TOKEN, { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW }));
    assert.equal(error.kind, kind, label);
    assert.equal(JSON.stringify(error.message).includes(TOKEN), false);
    const evil = api.calls.filter((call) => call.url.includes("evil.example"));
    assert.deepEqual(evil, [], `${label}: a tampered link is never followed`);
  }
});

test("package: a workbook that cannot be built (over-long cell) aborts the whole package", async () => {
  const data = fullData();
  data.ordinances = [ordinanceRow("o1", { rules: [{ id: "r", rule_type: "x", label: null, description: "x".repeat(32768), scope: null, applies_to: "entire_mpa", component_id: null, component_name: null, penalty_amount: null, penalty_currency: null, source_document_id: null, source_page: null, verification_status: "verified" }] })];
  const api = fakeApi(data);
  assert.equal((await failureOf(prepareResearchPackage(TOKEN, { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW }))).kind, "too_large");
});

test("package: cancelling aborts and returns nothing", async () => {
  const controller = new AbortController();
  const api = fakeApi(fullData(), (call) => { if (call.size === 100 && call.id === "mpa-records") controller.abort(); return undefined; });
  const error = await failureOf(prepareResearchPackage(TOKEN, { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW, signal: controller.signal }));
  assert.equal(error.kind, "aborted");
});

// ---------------------------------------------------------------- size budgets
test("package: the shared fetched-JSON cap and the binary budget are enforced before anything is returned", async () => {
  const everything = { fetchImpl: fakeApi(fullData()).fetchImpl, baseUrl: BASE, now: NOW };
  // Each dataset alone is tiny; a shared fetched-JSON budget below their sum fails the package.
  const sharedCap = await failureOf(prepareResearchPackage(TOKEN, { ...everything, fetchImpl: fakeApi(fullData()).fetchImpl, maxChars: 4_000 }));
  assert.equal(sharedCap.kind, "too_large");
  // Generated bytes: the retained files (JSON + XLSX + manifest) must fit, and so must the final archive.
  const retained = await failureOf(prepareResearchPackage(TOKEN, { ...everything, fetchImpl: fakeApi(fullData()).fetchImpl, maxBytes: 3_000 }));
  assert.equal(retained.kind, "too_large");
  const ok = await prepareResearchPackage(TOKEN, { ...everything, fetchImpl: fakeApi(fullData()).fetchImpl });
  const archiveSize = ok.bytes.length;
  const retainedTotal = Object.values(unzip(ok.bytes)).reduce((sum, file) => sum + file.length, 0);
  assert.ok(retainedTotal > archiveSize, "the uncompressed files are larger than the archive");
  const justUnder = await failureOf(prepareResearchPackage(TOKEN, { ...everything, fetchImpl: fakeApi(fullData()).fetchImpl, maxBytes: retainedTotal - 1 }));
  assert.equal(justUnder.kind, "too_large");
  const exact = await prepareResearchPackage(TOKEN, { ...everything, fetchImpl: fakeApi(fullData()).fetchImpl, maxBytes: retainedTotal + 20_000 });
  assert.ok(exact.bytes.length > 0);
});

test("the per-dataset serialized cap still applies independently inside a package", async () => {
  const api = fakeApi(fullData());
  const error = await failureOf(prepareResearchPackage(TOKEN, { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW, maxChars: 200 }));
  assert.equal(error.kind, "too_large");
});

// ---------------------------------------------------------------- security
test("no token, scope name or credential data appears in any generated file or name", async () => {
  const api = fakeApi(fullData());
  const prepared = await prepareResearchPackage(TOKEN, { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW });
  const files = unzip(prepared.bytes);
  const everything = Object.entries(files).map(([name, data]) => `${name}\n${name.endsWith(".xlsx") ? Object.values(unzip(data)).map((part) => strFromU8(part)).join("\n") : strFromU8(data)}`).join("\n");
  for (const needle of [TOKEN, TOKEN.slice(18), "ppcr_", "Bearer", ":read", "credential", "claim"]) assert.equal(everything.includes(needle), false, needle);
  assert.equal(prepared.filename.includes("ppcr"), false);
});

test("hostile API text stays data: formula text is text, never a formula, and never a path", async () => {
  const data = fullData();
  data["mpa-records"] = [mpaRow("m1", { name: "=cmd|' /C calc'!A0", barangay: "+SUM(1,1)", public_description: "@SUM(A1)" })];
  const prepared = await prepareResearchPackage(TOKEN, { fetchImpl: fakeApi(data).fetchImpl, baseUrl: BASE, now: NOW });
  const files = unzip(prepared.bytes);
  const sheetXml = strFromU8(unzip(files["mpa-records/mpa-records.xlsx"])["xl/worksheets/sheet1.xml"]);
  assert.equal(/<f[ >]/.test(sheetXml), false);
  const mpas = sheetByName(readWorkbook(files["mpa-records/mpa-records.xlsx"]), "MPAs");
  assert.equal(mpas.rows[0][mpas.header.indexOf("MPA Name")], "=cmd|' /C calc'!A0");
  assert.equal(mpas.rows[0][mpas.header.indexOf("Barangay")], "+SUM(1,1)");
  assert.equal(Object.keys(files).some((name) => /cmd|calc|SUM/.test(name)), false);
});

// ---------------------------------------------------------------- single-dataset workbook
test("single Excel download: filename, count, sheets, and nothing is returned when validation fails", async () => {
  const api = fakeApi({ ordinances: [ordinanceRow("o1"), ordinanceRow("o2")] });
  const prepared = await prepareResearchWorkbook(TOKEN, RESEARCH_DATASETS.ordinances, { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW });
  assert.equal(prepared.filename, "puerto-princesa-ordinances-2026-11-10.xlsx");
  assert.equal(prepared.mime, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.equal(prepared.count, 2);
  const sheets = readWorkbook(prepared.bytes);
  assert.equal(sheetByName(sheets, "Ordinances").rows.length, 2);
  assert.equal(sheets.at(-1)?.name, "About");

  const bad = fakeApi({ ordinances: [ordinanceRow("o1"), { ...ordinanceRow("o2"), dates: "oops" }] });
  assert.equal((await failureOf(prepareResearchWorkbook(TOKEN, RESEARCH_DATASETS.ordinances, { fetchImpl: bad.fetchImpl, baseUrl: BASE }))).kind, "invalid_response");
  const dup = fakeApi({ ordinances: [ordinanceRow("o1"), ordinanceRow("o1")] });
  assert.equal((await failureOf(prepareResearchWorkbook(TOKEN, RESEARCH_DATASETS.ordinances, { fetchImpl: dup.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  const small = fakeApi({ ordinances: [ordinanceRow("o1")] });
  assert.equal((await failureOf(prepareResearchWorkbook(TOKEN, RESEARCH_DATASETS.ordinances, { fetchImpl: small.fetchImpl, baseUrl: BASE, maxBytes: 100 }))).kind, "too_large");
  const denied = fakeApi({});
  assert.equal((await failureOf(prepareResearchWorkbook(TOKEN, RESEARCH_DATASETS.ordinances, { fetchImpl: denied.fetchImpl, baseUrl: BASE }))).kind, "scope_denied");
});

test("existing JSON and GeoJSON downloads are unchanged (same text as before the Excel work)", async () => {
  const api = fakeApi({ "mpa-records": [mpaRow("m1")], "mpa-boundaries": [featureRow("c1")] });
  const json = await prepareResearchDownload(TOKEN, RESEARCH_DATASETS["mpa-records"], { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW });
  assert.equal(json.filename, "puerto-princesa-mpa-records-2026-11-10.json");
  assert.equal(json.mime, "application/json");
  assert.equal(json.text, JSON.stringify({ dataset: "mpa-records", exported_at: NOW().toISOString(), count: 1, results: [mpaRow("m1")] }, null, 2));
  const geo = await prepareResearchDownload(TOKEN, RESEARCH_DATASETS["mpa-boundaries"], { fetchImpl: api.fetchImpl, baseUrl: BASE, now: NOW });
  assert.equal(geo.filename, "puerto-princesa-mpa-boundaries-2026-11-10.geojson");
  assert.equal(geo.text, JSON.stringify({ type: "FeatureCollection", numberMatched: 1, numberReturned: 1, features: [featureRow("c1")] }, null, 2));
});
