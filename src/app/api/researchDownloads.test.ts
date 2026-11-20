import assert from "node:assert/strict";
import test from "node:test";
import { RESEARCH_DATASETS } from "../lib/researchDatasets.ts";
import { ResearchDataError, type ResearchDataErrorKind } from "../lib/researchExport.ts";
import { getResearchAccess, prepareResearchDownload, prepareResearchWorkbook } from "./researchDownloads.ts";

const BASE = "https://api.example.invalid/api/v1";
const TOKEN = `ppcr_0123456789ab_${"T".repeat(43)}`;
const RECORDS = RESEARCH_DATASETS["mpa-records"];
const BOUNDARIES = RESEARCH_DATASETS["mpa-boundaries"];

interface Call { url: string; init: RequestInit }

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function recordsBody(ids: string[], count: number, nextPage: number | null) {
  return {
    count,
    next: nextPage === null ? null : `${BASE}/research/mpas/?page=${nextPage}&page_size=100`,
    previous: null,
    results: ids.map((id) => ({ id, name: `MPA ${id}` })),
  };
}

function featuresBody(ids: string[], numberMatched: number, nextPage: number | null) {
  return {
    type: "FeatureCollection",
    numberMatched,
    numberReturned: ids.length,
    next: nextPage === null ? null : `${BASE}/research/mpas.geojson?page=${nextPage}&page_size=100`,
    previous: null,
    features: ids.map((id) => ({ type: "Feature", id, geometry: null, properties: {} })),
  };
}

function scripted(responses: Array<Response | Error | ((call: Call) => Response)>) {
  const calls: Call[] = [];
  const queue = [...responses];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    const next = queue.shift();
    if (next === undefined) throw new Error("unexpected extra request");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(call) : next;
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function headerOf(call: Call, name: string): string | null {
  return new Headers(call.init.headers).get(name);
}

async function failureOf(action: Promise<unknown>): Promise<ResearchDataError> {
  try {
    await action;
  } catch (error) {
    assert.ok(error instanceof ResearchDataError, "expected a ResearchDataError");
    return error;
  }
  assert.fail("expected the action to fail");
}

test("every page request carries the Bearer token, safe fetch options and a trusted URL", async () => {
  const { fetchImpl, calls } = scripted([
    json(recordsBody(["a", "b"], 5, 2)),
    json(recordsBody(["c", "d"], 5, 3)),
    json(recordsBody(["e"], 5, null)),
  ]);
  const prepared = await prepareResearchDownload(TOKEN, RECORDS, { fetchImpl, baseUrl: BASE, now: () => new Date(2026, 10, 9) });
  assert.equal(prepared.count, 5);
  assert.equal(prepared.filename, "puerto-princesa-mpa-records-2026-11-09.json");
  assert.deepEqual(JSON.parse(prepared.text).results.map((row: { id: string }) => row.id), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(calls.map((call) => call.url), [
    `${BASE}/research/mpas/?page=1&page_size=100`,
    `${BASE}/research/mpas/?page=2&page_size=100`,
    `${BASE}/research/mpas/?page=3&page_size=100`,
  ]);
  for (const call of calls) {
    assert.equal(headerOf(call, "Authorization"), `Bearer ${TOKEN}`);
    assert.equal(call.init.method, "GET");
    assert.equal(call.init.cache, "no-store");
    assert.equal(call.init.credentials, "omit");
    assert.equal(call.init.referrerPolicy, "no-referrer");
    assert.equal(call.init.redirect, "error");
    assert.equal(call.url.includes("ppcr_"), false, "the token is never placed in a URL");
  }
});

test("GeoJSON downloads follow pages and produce one FeatureCollection", async () => {
  const { fetchImpl, calls } = scripted([json(featuresBody(["f1", "f2"], 3, 2)), json(featuresBody(["f3"], 3, null))]);
  const prepared = await prepareResearchDownload(TOKEN, BOUNDARIES, { fetchImpl, baseUrl: BASE, now: () => new Date(2026, 0, 31) });
  const parsed = JSON.parse(prepared.text);
  assert.equal(prepared.filename, "puerto-princesa-mpa-boundaries-2026-01-31.geojson");
  assert.equal(prepared.mime, "application/geo+json");
  assert.deepEqual([parsed.type, parsed.numberMatched, parsed.numberReturned, parsed.features.length], ["FeatureCollection", 3, 3, 3]);
  assert.ok(calls.every((call) => headerOf(call, "Authorization") === `Bearer ${TOKEN}`));
});

test("a tampered next link aborts without the token ever being sent elsewhere", async () => {
  for (const evil of [
    "https://evil.example/api/v1/research/mpas/?page=2",
    `${BASE}/admin/research-api-clients/?page=2`,
    `${BASE}/research/mpas/?page=2&token=stolen`,
    "javascript:alert(1)",
  ]) {
    const { fetchImpl, calls } = scripted([json({ ...recordsBody(["a"], 2, null), next: evil })]);
    const error = await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl, baseUrl: BASE }));
    assert.equal(error.kind, "unsafe_pagination");
    assert.equal(calls.length, 1, "no request was made to the tampered link");
    assert.ok(calls.every((call) => call.url.startsWith(BASE)));
  }
});

test("non-advancing or runaway pagination is refused", async () => {
  const loop = scripted([json(recordsBody(["a"], 2, 1))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: loop.fetchImpl, baseUrl: BASE }))).kind, "unsafe_pagination");
  const responses = Array.from({ length: 205 }, (_, index) => json(recordsBody([`id-${index}`], 500, index + 2)));
  const runaway = scripted(responses);
  const error = await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: runaway.fetchImpl, baseUrl: BASE }));
  assert.equal(error.kind, "unsafe_pagination");
  assert.equal(runaway.calls.length, 200, "stops at the page cap");
});

test("status codes map to fixed researcher-friendly errors that never contain the token", async () => {
  const cases: Array<[number, ResearchDataErrorKind]> = [[401, "invalid_token"], [403, "scope_denied"], [429, "throttled"], [500, "server"], [503, "server"], [404, "invalid_response"]];
  for (const [status, kind] of cases) {
    const { fetchImpl } = scripted([json({ detail: `secret detail ${TOKEN}` }, status)]);
    const error = await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl, baseUrl: BASE }));
    assert.equal(error.kind, kind, String(status));
    assert.equal(error.message.includes(TOKEN), false);
    assert.equal(error.message.includes("secret detail"), false, "server text is never echoed");
  }
  const garbled = scripted([new Response("<html>nope</html>", { status: 200 })]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: garbled.fetchImpl, baseUrl: BASE }))).kind, "invalid_response");
});

test("401 is one generic message (invalid, expired and revoked are indistinguishable)", async () => {
  const messages = new Set<string>();
  for (const detail of ["Invalid or inactive research API credential.", "Token revoked", "Token expired"]) {
    const { fetchImpl } = scripted([json({ detail }, 401)]);
    messages.add((await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl, baseUrl: BASE }))).message);
  }
  assert.equal(messages.size, 1);
});

test("malformed tokens fail locally with no request", async () => {
  const { fetchImpl, calls } = scripted([]);
  for (const bad of ["", "   ", "not-a-token", "ppcc_0123456789ab_" + "A".repeat(43), "ppcr_short", `Bearer ${TOKEN}`]) {
    assert.equal((await failureOf(prepareResearchDownload(bad, RECORDS, { fetchImpl, baseUrl: BASE }))).kind, "invalid_token");
    assert.equal((await failureOf(prepareResearchDownload(bad, RECORDS, { fetchImpl, baseUrl: BASE }))).kind, "invalid_token");
  }
  assert.equal(calls.length, 0);
  // Surrounding whitespace from a paste is tolerated.
  const ok = scripted([json(recordsBody(["a"], 1, null))]);
  await prepareResearchDownload(`  ${TOKEN}\n`, RECORDS, { fetchImpl: ok.fetchImpl, baseUrl: BASE });
  assert.equal(headerOf(ok.calls[0], "Authorization"), `Bearer ${TOKEN}`);
});

test("Phase 2C-F: no 1-row probes; a single-page download asks for page_size 100 and reports the API count", async () => {
  const records = scripted([json(recordsBody(["a", "b"], 2, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: records.fetchImpl, baseUrl: BASE })).count, 2);
  assert.deepEqual(records.calls.map((call) => call.url), [`${BASE}/research/mpas/?page=1&page_size=100`]);
  const spatial = scripted([json(featuresBody(["f1"], 1, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, BOUNDARIES, { fetchImpl: spatial.fetchImpl, baseUrl: BASE })).count, 1);
  assert.deepEqual(spatial.calls.map((call) => call.url), [`${BASE}/research/mpas.geojson?page=1&page_size=100`]);
  const empty = scripted([json(recordsBody([], 0, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: empty.fetchImpl, baseUrl: BASE })).count, 0);
});

test("an interrupted download leaves nothing behind and a retry with the same token succeeds", async () => {
  const first = scripted([json(recordsBody(["a", "b"], 4, 2)), new TypeError("Failed to fetch")]);
  const interrupted = await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: first.fetchImpl, baseUrl: BASE }));
  assert.equal(interrupted.kind, "network");
  assert.equal(first.calls.length, 2);
  // A dropped connection while reading a body is also a retryable network error.
  const brokenBody = scripted([() => ({ ok: true, status: 200, text: async () => { throw new TypeError("terminated"); } }) as unknown as Response]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: brokenBody.fetchImpl, baseUrl: BASE }))).kind, "network");
  const retry = scripted([json(recordsBody(["a", "b"], 4, 2)), json(recordsBody(["c", "d"], 4, null))]);
  const prepared = await prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: retry.fetchImpl, baseUrl: BASE });
  assert.equal(prepared.count, 4);
  assert.ok(retry.calls.every((call) => headerOf(call, "Authorization") === `Bearer ${TOKEN}`));
});

test("repeated downloads reuse the same token; using it never consumes it", async () => {
  const responses = Array.from({ length: 3 }, () => json(recordsBody(["a", "b"], 2, null)));
  const { fetchImpl, calls } = scripted(responses);
  for (let index = 0; index < 3; index += 1) {
    assert.equal((await prepareResearchDownload(TOKEN, RECORDS, { fetchImpl, baseUrl: BASE })).count, 2);
  }
  assert.equal(calls.length, 3);
  assert.ok(calls.every((call) => headerOf(call, "Authorization") === `Bearer ${TOKEN}`));
});

test("inconsistent data is blocked (no file text) and a retry succeeds once consistent", async () => {
  const changing = scripted([json(recordsBody(["a", "b"], 4, 2)), json(recordsBody(["c", "d"], 5, null))]);
  const error = await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: changing.fetchImpl, baseUrl: BASE }));
  assert.equal(error.kind, "inconsistent");
  assert.equal(error.message, "The dataset changed while it was being prepared. Please try the download again.");
  const duplicate = scripted([json(featuresBody(["f1", "f2"], 4, 2)), json(featuresBody(["f2", "f3"], 4, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, BOUNDARIES, { fetchImpl: duplicate.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  const mismatch = scripted([json(recordsBody(["a"], 3, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: mismatch.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  const retry = scripted([json(recordsBody(["a", "b", "c"], 3, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: retry.fetchImpl, baseUrl: BASE })).count, 3);
});

test("an empty dataset downloads as a valid empty export", async () => {
  const records = scripted([json(recordsBody([], 0, null))]);
  const prepared = await prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: records.fetchImpl, baseUrl: BASE });
  assert.deepEqual([prepared.count, JSON.parse(prepared.text).results], [0, []]);
});

test("cancelling aborts the request and is reported as cancelled, not as a network error", async () => {
  const controller = new AbortController();
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    controller.abort();
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return json(recordsBody(["a"], 1, null));
  }) as typeof fetch;
  const error = await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl, baseUrl: BASE, signal: controller.signal }));
  assert.equal(error.kind, "aborted");
});

test("progress is reported per page and the module never logs", async () => {
  const logged: unknown[] = [];
  const originals = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  for (const key of Object.keys(originals) as Array<keyof typeof originals>) console[key] = (...args: unknown[]) => { logged.push(args); };
  try {
    const pages: number[] = [];
    const { fetchImpl } = scripted([json(recordsBody(["a"], 2, 2)), json(recordsBody(["b"], 2, null))]);
    await prepareResearchDownload(TOKEN, RECORDS, { fetchImpl, baseUrl: BASE, onProgress: ({ page }) => pages.push(page) });
    await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: scripted([json({}, 401)]).fetchImpl, baseUrl: BASE }));
    assert.deepEqual(pages, [1, 2]);
  } finally {
    Object.assign(console, originals);
  }
  assert.deepEqual(logged, [], "no console output at all, so the token cannot leak into logs");
});

// ------------------------------------------------------------------ Ordinances (Phase 5B)
const ORDINANCES = RESEARCH_DATASETS.ordinances;

function ordinanceRow(id: string) {
  return {
    id, ordinance_number: `N-${id}`, title: `Ordinance ${id}`, issuing_body: "Council", summary: null,
    legal_status: "active", lifecycle_status: "active", retired_at: null, date_enacted: null, effectivity_date: null,
    dates: [{ id: `d-${id}`, role: "adoption", date: "2007-04-16", source_document_id: null, source_page: null, verification_status: "unreviewed" }],
    mpas: [{ id: "m1", name: "Reef", mpa_type: "locally-managed", relationship_scope: "primary", is_primary: true, research_mpa_available: true }],
    declared_areas: [],
    rules: [], relationships: [], source_documents: [],
  };
}

function ordinancesBody(ids: string[], count: number, nextPage: number | null) {
  return {
    count,
    next: nextPage === null ? null : `${BASE}/research/ordinances/?page=${nextPage}&page_size=100`,
    previous: null,
    results: ids.map(ordinanceRow),
  };
}

test("Ordinances: a scoped download maps statuses to fixed messages", async () => {
  const ok = scripted([json(ordinancesBody(["o1"], 1, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl: ok.fetchImpl, baseUrl: BASE })).count, 1);
  assert.equal(ok.calls[0].url, `${BASE}/research/ordinances/?page=1&page_size=100`);
  assert.equal(headerOf(ok.calls[0], "Authorization"), `Bearer ${TOKEN}`);
  const cases: Array<[number, ResearchDataErrorKind]> = [[401, "invalid_token"], [403, "scope_denied"], [429, "throttled"], [503, "server"]];
  for (const [status, kind] of cases) {
    const { fetchImpl } = scripted([json({ detail: `secret ${TOKEN}` }, status)]);
    const error = await failureOf(prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl, baseUrl: BASE }));
    assert.equal(error.kind, kind);
    assert.equal(error.message.includes(TOKEN) || error.message.includes("secret"), false);
  }
  const network = scripted([new TypeError("Failed to fetch")]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl: network.fetchImpl, baseUrl: BASE }))).kind, "network");
  const malformed = scripted([json({ count: 1, next: null, results: [{ id: "x" }] })]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl: malformed.fetchImpl, baseUrl: BASE }))).kind, "invalid_response");
});

test("Ordinances: multi-page download sends Bearer on every page and keeps records unchanged", async () => {
  const bodies = [ordinancesBody(["o1", "o2"], 5, 2), ordinancesBody(["o3", "o4"], 5, 3), ordinancesBody(["o5"], 5, null)];
  const { fetchImpl, calls } = scripted(bodies.map((body) => json(body)));
  const prepared = await prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl, baseUrl: BASE, now: () => new Date(2026, 10, 9) });
  assert.equal(prepared.filename, "puerto-princesa-ordinances-2026-11-09.json");
  assert.equal(prepared.count, 5);
  const parsed = JSON.parse(prepared.text);
  assert.deepEqual([parsed.dataset, parsed.count], ["ordinances", 5]);
  assert.deepEqual(parsed.results, bodies.flatMap((body) => body.results));
  assert.deepEqual(calls.map((call) => call.url), [1, 2, 3].map((page) => `${BASE}/research/ordinances/?page=${page}&page_size=100`));
  for (const call of calls) {
    assert.equal(headerOf(call, "Authorization"), `Bearer ${TOKEN}`);
    assert.deepEqual([call.init.cache, call.init.credentials, call.init.referrerPolicy, call.init.redirect], ["no-store", "omit", "no-referrer", "error"]);
    assert.equal(call.url.includes("ppcr_"), false);
  }
  assert.equal(prepared.text.includes(TOKEN), false);
});

test("Ordinances: tampered or unsafe next links abort without any follow-up request", async () => {
  for (const evil of [
    "https://evil.example/api/v1/research/ordinances/?page=2",
    `${BASE}/research/mpas/?page=2`,
    `${BASE}/research/ordinances/?page=2&token=stolen`,
    `${BASE}/research/ordinances/?page=1`,
    `${BASE}/research/ordinances/?page=2#x`,
  ]) {
    const { fetchImpl, calls } = scripted([json({ ...ordinancesBody(["o1"], 2, null), next: evil })]);
    assert.equal((await failureOf(prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl, baseUrl: BASE }))).kind, "unsafe_pagination", evil);
    assert.equal(calls.length, 1);
  }
  const runaway = scripted(Array.from({ length: 205 }, (_, index) => json(ordinancesBody([`o-${index}`], 900, index + 2))));
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl: runaway.fetchImpl, baseUrl: BASE }))).kind, "unsafe_pagination");
  assert.equal(runaway.calls.length, 200, "page cap");
});

test("Ordinances: inconsistent or malformed data is blocked and a retry with the same token succeeds", async () => {
  const changing = scripted([json(ordinancesBody(["o1", "o2"], 4, 2)), json(ordinancesBody(["o3", "o4"], 5, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl: changing.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  const duplicate = scripted([json(ordinancesBody(["o1", "o2"], 4, 2)), json(ordinancesBody(["o2", "o3"], 4, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl: duplicate.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  const mismatch = scripted([json(ordinancesBody(["o1"], 3, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl: mismatch.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  const malformed = scripted([json({ count: 1, next: null, results: [{ id: "o1", ordinance_number: "1", dates: [] }] })]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl: malformed.fetchImpl, baseUrl: BASE }))).kind, "invalid_response");
  const interrupted = scripted([json(ordinancesBody(["o1", "o2"], 4, 2)), new TypeError("Failed to fetch")]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl: interrupted.fetchImpl, baseUrl: BASE }))).kind, "network");
  const retry = scripted([json(ordinancesBody(["o1", "o2"], 4, 2)), json(ordinancesBody(["o3", "o4"], 4, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl: retry.fetchImpl, baseUrl: BASE })).count, 4);
  assert.ok(retry.calls.every((call) => headerOf(call, "Authorization") === `Bearer ${TOKEN}`));
});

test("Ordinances: repeated downloads reuse the token and an empty dataset is a valid empty export", async () => {
  const repeated = scripted(Array.from({ length: 3 }, () => json(ordinancesBody(["o1", "o2"], 2, null))));
  for (let index = 0; index < 3; index += 1) {
    assert.equal((await prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl: repeated.fetchImpl, baseUrl: BASE })).count, 2);
  }
  assert.equal(repeated.calls.length, 3);
  const empty = scripted([json(ordinancesBody([], 0, null))]);
  const prepared = await prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl: empty.fetchImpl, baseUrl: BASE });
  assert.deepEqual([prepared.count, JSON.parse(prepared.text).results], [0, []]);
});

// ------------------------------------------------------------------ Effectiveness (Phase 6B)
const EFFECTIVENESS = RESEARCH_DATASETS["effectiveness-assessments"];

function effectivenessRow(id: string) {
  return {
    id, assessment_date: "2024-06-01", status: "reviewed", reviewed_at: "2024-06-05T08:00:00Z",
    mpa: { id: "mpa-1", name: "Reef MPA", mpa_type: "locally-managed", date_established: "2010-01-01", research_mpa_available: true },
    result: {
      level_scores: { "1": 27, "2": 15, "3": 21, "4": 21 }, total_cumulative_score: 84, overall_rating: "Excellent",
      management_level_achieved: "Institutionalized", thresholds_satisfied: { "1": true, "2": true, "3": true, "4": true }, age_years: 14,
      management_focus_scores: { financing: { actual: 12, max: 12, percentage: 100, item_codes: ["1.4.3"] }, iec: { actual: 5, max: 7, percentage: 71.42857142857143, item_codes: ["1.4.4"] } },
    },
    responses: Array.from({ length: 48 }, (_, index) => ({
      item_code: `1.1.${index + 1}`, sequence: index + 1, level_number: 1 + (index % 4), section_code: "1.1", title: `Item ${index + 1}`,
      guide_question: "Is it in place?", max_points: 3, is_threshold: false, actual_points: 3,
    })),
  };
}

function effectivenessBody(ids: string[], count: number, nextPage: number | null) {
  return {
    count,
    next: nextPage === null ? null : `${BASE}/research/effectiveness-assessments/?page=${nextPage}&page_size=100`,
    previous: null,
    results: ids.map(effectivenessRow),
  };
}

test("Effectiveness: a scoped download maps statuses to fixed messages", async () => {
  const ok = scripted([json(effectivenessBody(["e1"], 1, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl: ok.fetchImpl, baseUrl: BASE })).count, 1);
  assert.equal(ok.calls[0].url, `${BASE}/research/effectiveness-assessments/?page=1&page_size=100`);
  assert.equal(headerOf(ok.calls[0], "Authorization"), `Bearer ${TOKEN}`);
  assert.deepEqual([ok.calls[0].init.cache, ok.calls[0].init.credentials, ok.calls[0].init.referrerPolicy, ok.calls[0].init.redirect], ["no-store", "omit", "no-referrer", "error"]);
  const empty = scripted([json(effectivenessBody([], 0, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl: empty.fetchImpl, baseUrl: BASE })).count, 0);
  const cases: Array<[number, ResearchDataErrorKind]> = [[401, "invalid_token"], [403, "scope_denied"], [429, "throttled"], [500, "server"], [503, "server"]];
  for (const [status, kind] of cases) {
    const { fetchImpl } = scripted([json({ detail: `secret ${TOKEN}` }, status)]);
    const error = await failureOf(prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl, baseUrl: BASE }));
    assert.equal(error.kind, kind);
    assert.equal(error.message.includes(TOKEN) || error.message.includes("secret"), false);
  }
  const network = scripted([new TypeError("Failed to fetch")]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl: network.fetchImpl, baseUrl: BASE }))).kind, "network");
  const malformed = scripted([json({ count: 1, next: null, results: [{ ...effectivenessRow("e1"), status: "draft" }] })]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl: malformed.fetchImpl, baseUrl: BASE }))).kind, "invalid_response");
});

test("Effectiveness: single- and multi-page downloads send Bearer on every page and keep records unchanged", async () => {
  const single = scripted([json(effectivenessBody(["e1", "e2"], 2, null))]);
  const one = await prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl: single.fetchImpl, baseUrl: BASE, now: () => new Date(2026, 10, 9) });
  assert.equal(one.count, 2);
  assert.equal(one.filename, "puerto-princesa-effectiveness-assessments-2026-11-09.json");

  const bodies = [effectivenessBody(["e1", "e2"], 5, 2), effectivenessBody(["e3", "e4"], 5, 3), effectivenessBody(["e5"], 5, null)];
  const { fetchImpl, calls } = scripted(bodies.map((body) => json(body)));
  const prepared = await prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl, baseUrl: BASE });
  const parsed = JSON.parse(prepared.text);
  assert.deepEqual([parsed.dataset, parsed.count, prepared.mime], ["effectiveness-assessments", 5, "application/json"]);
  assert.deepEqual(parsed.results, bodies.flatMap((body) => body.results), "records and nested result/responses are unchanged");
  assert.equal(parsed.results[0].responses.length, 48);
  assert.equal(parsed.results[0].result.management_focus_scores.iec.percentage, 71.42857142857143);
  assert.deepEqual(calls.map((call) => call.url), [1, 2, 3].map((page) => `${BASE}/research/effectiveness-assessments/?page=${page}&page_size=100`));
  for (const call of calls) {
    assert.equal(headerOf(call, "Authorization"), `Bearer ${TOKEN}`);
    assert.deepEqual([call.init.method, call.init.cache, call.init.credentials, call.init.referrerPolicy, call.init.redirect], ["GET", "no-store", "omit", "no-referrer", "error"]);
    assert.equal(call.url.includes("ppcr_"), false);
  }
  assert.equal(prepared.text.includes(TOKEN), false);
});

test("Effectiveness: tampered or unsafe next links abort without any follow-up request", async () => {
  for (const evil of [
    "https://evil.example/api/v1/research/effectiveness-assessments/?page=2",
    `${BASE}/research/ordinances/?page=2`,
    `${BASE}/research/effectiveness-assessments/?page=2&token=stolen`,
    `${BASE}/research/effectiveness-assessments/?page=1`,
    `${BASE}/research/effectiveness-assessments/?page=2#x`,
    `${BASE}/research/effectiveness-assessments/?page=2&page=3`,
  ]) {
    const { fetchImpl, calls } = scripted([json({ ...effectivenessBody(["e1"], 2, null), next: evil })]);
    assert.equal((await failureOf(prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl, baseUrl: BASE }))).kind, "unsafe_pagination", evil);
    assert.equal(calls.length, 1);
  }
  const runaway = scripted(Array.from({ length: 205 }, (_, index) => json(effectivenessBody([`e-${index}`], 900, index + 2))));
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl: runaway.fetchImpl, baseUrl: BASE }))).kind, "unsafe_pagination");
  assert.equal(runaway.calls.length, 200, "page cap");
});

test("Effectiveness: inconsistent or malformed data is blocked, and a retry with the same token succeeds", async () => {
  const changing = scripted([json(effectivenessBody(["e1", "e2"], 4, 2)), json(effectivenessBody(["e3", "e4"], 5, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl: changing.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  const duplicate = scripted([json(effectivenessBody(["e1", "e2"], 4, 2)), json(effectivenessBody(["e2", "e3"], 4, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl: duplicate.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  const mismatch = scripted([json(effectivenessBody(["e1"], 3, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl: mismatch.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  // A guard failure on a LATER page aborts the whole download (nothing partial).
  const laterBad = scripted([json(effectivenessBody(["e1", "e2"], 4, 2)), json({ ...effectivenessBody(["e3", "e4"], 4, null), results: [effectivenessRow("e3"), { ...effectivenessRow("e4"), responses: [] }] })]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl: laterBad.fetchImpl, baseUrl: BASE }))).kind, "invalid_response");
  const interrupted = scripted([json(effectivenessBody(["e1", "e2"], 4, 2)), new TypeError("Failed to fetch")]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl: interrupted.fetchImpl, baseUrl: BASE }))).kind, "network");
  const retry = scripted([json(effectivenessBody(["e1", "e2"], 4, 2)), json(effectivenessBody(["e3", "e4"], 4, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl: retry.fetchImpl, baseUrl: BASE })).count, 4);
  assert.ok(retry.calls.every((call) => headerOf(call, "Authorization") === `Bearer ${TOKEN}`));
});

test("Effectiveness: repeated downloads reuse the token, an empty dataset is a valid empty export, and nothing logs", async () => {
  const logged: unknown[] = [];
  const originals = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  for (const key of Object.keys(originals) as Array<keyof typeof originals>) console[key] = (...args: unknown[]) => { logged.push(args); };
  try {
    const repeated = scripted(Array.from({ length: 3 }, () => json(effectivenessBody(["e1", "e2"], 2, null))));
    for (let index = 0; index < 3; index += 1) {
      assert.equal((await prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl: repeated.fetchImpl, baseUrl: BASE })).count, 2);
    }
    assert.equal(repeated.calls.length, 3);
    const empty = scripted([json(effectivenessBody([], 0, null))]);
    const prepared = await prepareResearchDownload(TOKEN, EFFECTIVENESS, { fetchImpl: empty.fetchImpl, baseUrl: BASE });
    assert.deepEqual([prepared.count, JSON.parse(prepared.text).results], [0, []]);
  } finally {
    Object.assign(console, originals);
  }
  assert.deepEqual(logged, []);
});

// ------------------------------------------------------------------ Ecosystems (Phase 7C)
const ECOSYSTEMS = RESEARCH_DATASETS.ecosystems;

function ecosystemRow(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, ecosystem_type: "mangrove", record_kind: "monitoring", observation_date: "2026-03-03", area_value: 18.4,
    area_unit: "hectares", verified_at: "2026-04-01T08:00:00Z",
    mpa: { id: "mpa-1", name: "Reef MPA", mpa_type: "locally-managed", research_mpa_available: true },
    ...extra,
  };
}

function ecosystemsBody(ids: string[], count: number, nextPage: number | null, rows?: Array<Record<string, unknown>>) {
  return {
    count,
    next: nextPage === null ? null : `${BASE}/research/ecosystems/?page=${nextPage}&page_size=100`,
    previous: null,
    results: rows ?? ids.map((id) => ecosystemRow(id)),
  };
}

test("Ecosystems: a scoped download reports the API total and maps statuses", async () => {
  const ok = scripted([json(ecosystemsBody(["x1"], 1, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: ok.fetchImpl, baseUrl: BASE })).count, 1);
  assert.equal(ok.calls[0].url, `${BASE}/research/ecosystems/?page=1&page_size=100`);
  assert.equal(headerOf(ok.calls[0], "Authorization"), `Bearer ${TOKEN}`);
  assert.deepEqual([ok.calls[0].init.cache, ok.calls[0].init.credentials, ok.calls[0].init.referrerPolicy, ok.calls[0].init.redirect], ["no-store", "omit", "no-referrer", "error"]);
  const empty = scripted([json(ecosystemsBody([], 0, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: empty.fetchImpl, baseUrl: BASE })).count, 0);
  const cases: Array<[number, ResearchDataErrorKind]> = [[401, "invalid_token"], [403, "scope_denied"], [429, "throttled"], [500, "server"], [503, "server"]];
  for (const [status, kind] of cases) {
    const { fetchImpl } = scripted([json({ detail: `secret ${TOKEN}` }, status)]);
    const error = await failureOf(prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl, baseUrl: BASE }));
    assert.equal(error.kind, kind);
    assert.equal(error.message.includes(TOKEN) || error.message.includes("secret"), false);
  }
  const network = scripted([new TypeError("Failed to fetch")]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: network.fetchImpl, baseUrl: BASE }))).kind, "network");
  const malformed = scripted([json(ecosystemsBody([], 1, null, [ecosystemRow("x1", { record_kind: "latest" })]))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: malformed.fetchImpl, baseUrl: BASE }))).kind, "invalid_response", "a malformed record fails closed");
});

test("Ecosystems: multi-page download sends Bearer on every page and keeps records unchanged", async () => {
  const bodies = [
    ecosystemsBody([], 5, 2, [ecosystemRow("e1", { record_kind: "baseline", observation_date: null, area_value: 12.3456 }), ecosystemRow("e2", { observation_date: "2026-05-05" })]),
    ecosystemsBody([], 5, 3, [ecosystemRow("e3", { observation_date: "2026-05-05" }), ecosystemRow("e4", { mpa: { id: "m2", name: "Old", mpa_type: "x", research_mpa_available: false } })]),
    ecosystemsBody(["e5"], 5, null),
  ];
  const { fetchImpl, calls } = scripted(bodies.map((body) => json(body)));
  const prepared = await prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl, baseUrl: BASE, now: () => new Date(2026, 10, 10) });
  assert.equal(prepared.filename, "puerto-princesa-ecosystems-2026-11-10.json");
  assert.equal(prepared.mime, "application/json");
  assert.equal(prepared.count, 5);
  const parsed = JSON.parse(prepared.text);
  assert.deepEqual([parsed.dataset, parsed.count], ["ecosystems", 5]);
  assert.deepEqual(parsed.results, bodies.flatMap((body) => body.results), "records are unchanged and in API order");
  assert.equal(parsed.results[0].observation_date, null);
  assert.deepEqual([parsed.results[1].observation_date, parsed.results[2].observation_date], ["2026-05-05", "2026-05-05"]);
  assert.equal(parsed.results[3].mpa.research_mpa_available, false);
  assert.deepEqual(calls.map((call) => call.url), [1, 2, 3].map((page) => `${BASE}/research/ecosystems/?page=${page}&page_size=100`));
  for (const call of calls) {
    assert.equal(headerOf(call, "Authorization"), `Bearer ${TOKEN}`);
    assert.deepEqual([call.init.method, call.init.cache, call.init.credentials, call.init.referrerPolicy, call.init.redirect], ["GET", "no-store", "omit", "no-referrer", "error"]);
    assert.equal(call.url.includes("ppcr_"), false);
  }
  assert.equal(prepared.text.includes(TOKEN), false);
});

test("Ecosystems: tampered, repeated or runaway pagination aborts without any follow-up request", async () => {
  for (const evil of [
    "https://evil.example/api/v1/research/ecosystems/?page=2",
    `${BASE}/research/ordinances/?page=2`,
    `${BASE}/research/ecosystems/?page=2&token=stolen`,
    `${BASE}/research/ecosystems/?page=2&page_size=100&extra=1`,
    `${BASE}/research/ecosystems/?page=1`,
    `${BASE}/research/ecosystems/?page=0`,
    `${BASE}/research/ecosystems/?page=2#x`,
    `${BASE}/research/ecosystems/?page=2&page=3`,
    `${BASE}/research/ecosystems/?page=2&page_size=101`,
  ]) {
    const { fetchImpl, calls } = scripted([json({ ...ecosystemsBody(["e1"], 2, null), next: evil })]);
    assert.equal((await failureOf(prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl, baseUrl: BASE }))).kind, "unsafe_pagination", evil);
    assert.equal(calls.length, 1, evil);
  }
  const repeated = scripted([json(ecosystemsBody(["e1"], 3, 2)), json(ecosystemsBody(["e2"], 3, 2))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: repeated.fetchImpl, baseUrl: BASE }))).kind, "unsafe_pagination", "a non-advancing page is refused");
  const runaway = scripted(Array.from({ length: 205 }, (_, index) => json(ecosystemsBody([`e-${index}`], 900, index + 2))));
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: runaway.fetchImpl, baseUrl: BASE }))).kind, "unsafe_pagination");
  assert.equal(runaway.calls.length, 200, "page cap");
});

test("Ecosystems: the serialized-size cap aborts before anything is produced", async () => {
  const { fetchImpl } = scripted([json(ecosystemsBody(["e1", "e2"], 2, null))]);
  const error = await failureOf(prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl, baseUrl: BASE, maxChars: 50 }));
  assert.equal(error.kind, "too_large");
  const fine = scripted([json(ecosystemsBody(["e1", "e2"], 2, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: fine.fetchImpl, baseUrl: BASE })).count, 2, "the default cap is unchanged");
});

test("Ecosystems: inconsistent or malformed data is blocked, and a retry with the same token succeeds", async () => {
  const changing = scripted([json(ecosystemsBody(["e1", "e2"], 4, 2)), json(ecosystemsBody(["e3", "e4"], 5, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: changing.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  const duplicate = scripted([json(ecosystemsBody(["e1", "e2"], 4, 2)), json(ecosystemsBody(["e2", "e3"], 4, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: duplicate.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  const mismatch = scripted([json(ecosystemsBody(["e1"], 3, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: mismatch.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  const laterBad = scripted([
    json(ecosystemsBody(["e1", "e2"], 4, 2)),
    json(ecosystemsBody([], 4, null, [ecosystemRow("e3"), ecosystemRow("e4", { area_value: "18.4" })])),
  ]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: laterBad.fetchImpl, baseUrl: BASE }))).kind, "invalid_response", "a malformed record on a later page aborts everything");
  const interrupted = scripted([json(ecosystemsBody(["e1", "e2"], 4, 2)), new TypeError("Failed to fetch")]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: interrupted.fetchImpl, baseUrl: BASE }))).kind, "network");
  const retry = scripted([json(ecosystemsBody(["e1", "e2"], 4, 2)), json(ecosystemsBody(["e3", "e4"], 4, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: retry.fetchImpl, baseUrl: BASE })).count, 4);
  assert.ok(retry.calls.every((call) => headerOf(call, "Authorization") === `Bearer ${TOKEN}`));
});

test("Ecosystems: repeated downloads reuse the token, empty is a valid empty export, nothing logs, and no Admin client is used", async () => {
  const logged: unknown[] = [];
  const originals = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  for (const key of Object.keys(originals) as Array<keyof typeof originals>) console[key] = (...args: unknown[]) => { logged.push(args); };
  try {
    const repeated = scripted(Array.from({ length: 3 }, () => json(ecosystemsBody(["e1", "e2"], 2, null))));
    for (let index = 0; index < 3; index += 1) {
      assert.equal((await prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: repeated.fetchImpl, baseUrl: BASE })).count, 2);
    }
    assert.equal(repeated.calls.length, 3);
    const empty = scripted([json(ecosystemsBody([], 0, null))]);
    const prepared = await prepareResearchDownload(TOKEN, ECOSYSTEMS, { fetchImpl: empty.fetchImpl, baseUrl: BASE });
    assert.deepEqual([prepared.count, JSON.parse(prepared.text).results], [0, []]);
  } finally {
    Object.assign(console, originals);
  }
  assert.deepEqual(logged, []);
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./researchDownloads.ts", import.meta.url), "utf8");
  // Inspect code only: the file's own doc comment legitimately mentions the shared client it avoids.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const imports = code.split(/\r?\n/).filter((line) => line.startsWith("import "));
  assert.deepEqual(imports.filter((line) => line.includes("client.ts")), ['import { apiBaseUrl } from "./client.ts";'], "only the base URL is taken from the shared client");
  for (const forbidden of ["tokenStore", "authTokenStore", "ApiClient", "api.get", "api.post", "mpa_auth_refresh"]) assert.equal(code.includes(forbidden), false, forbidden);
});

// ------------------------------------------------------------------ Incident Statistics (Phase 8B)
const INCIDENT_STATS = RESEARCH_DATASETS["incident-statistics"];
const SEVERITY_KEYS = ["low", "medium", "high", "critical", "unspecified"];

function statsRow(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, mpa: { id: "mpa-1", name: "St. Paul Bay Marine Reserve", mpa_type: "marine reserve", research_mpa_available: true },
    year: 2026, total_incidents: 3, breakdowns_suppressed: true, by_severity: null, by_resolution: null, ...extra,
  };
}

function unsuppressedStatsRow(id: string, extra: Record<string, unknown> = {}) {
  return statsRow(id, {
    total_incidents: 7, breakdowns_suppressed: false,
    by_severity: SEVERITY_KEYS.map((severity, index) => ({ severity, count: [1, 2, 1, 1, 2][index] })),
    by_resolution: { resolved: 2, unresolved: 4, archived: 1 }, ...extra,
  });
}

function statsBody(ids: string[], count: number, nextPage: number | null, rows?: Array<Record<string, unknown>>) {
  return {
    count,
    next: nextPage === null ? null : `${BASE}/research/incident-statistics/?page=${nextPage}&page_size=100`,
    previous: null,
    results: rows ?? ids.map((id) => statsRow(id)),
  };
}

test("Incident Statistics: a scoped download reports the API total and maps statuses", async () => {
  const ok = scripted([json(statsBody(["x1"], 1, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: ok.fetchImpl, baseUrl: BASE })).count, 1);
  assert.equal(ok.calls[0].url, `${BASE}/research/incident-statistics/?page=1&page_size=100`);
  assert.equal(headerOf(ok.calls[0], "Authorization"), `Bearer ${TOKEN}`);
  assert.deepEqual([ok.calls[0].init.cache, ok.calls[0].init.credentials, ok.calls[0].init.referrerPolicy, ok.calls[0].init.redirect], ["no-store", "omit", "no-referrer", "error"]);
  const empty = scripted([json(statsBody([], 0, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: empty.fetchImpl, baseUrl: BASE })).count, 0);
  const cases: Array<[number, ResearchDataErrorKind]> = [[401, "invalid_token"], [403, "scope_denied"], [429, "throttled"], [500, "server"], [503, "server"]];
  for (const [status, kind] of cases) {
    const { fetchImpl } = scripted([json({ detail: `secret ${TOKEN}` }, status)]);
    const error = await failureOf(prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl, baseUrl: BASE }));
    assert.equal(error.kind, kind);
    assert.equal(error.message.includes(TOKEN) || error.message.includes("secret"), false);
  }
  const network = scripted([new TypeError("Failed to fetch")]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: network.fetchImpl, baseUrl: BASE }))).kind, "network");
  const malformed = scripted([json(statsBody([], 1, null, [statsRow("x1", { breakdowns_suppressed: false })]))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: malformed.fetchImpl, baseUrl: BASE }))).kind, "invalid_response", "a malformed row fails closed");
});

test("Incident Statistics: multi-page download sends Bearer on every page and keeps rows unchanged", async () => {
  const bodies = [
    statsBody([], 5, 2, [statsRow("m1-2026"), unsuppressedStatsRow("m2-2026", { mpa: { id: "m2", name: "Old", mpa_type: "x", research_mpa_available: false } })]),
    statsBody([], 5, 3, [unsuppressedStatsRow("m1-2025", { year: 2025, by_resolution: { resolved: 0, unresolved: 0, archived: 7 } }), statsRow("m3-2026", { total_incidents: 4 })]),
    statsBody([], 5, null, [statsRow("m4-2024", { year: 2024, total_incidents: 1 })]),
  ];
  const { fetchImpl, calls } = scripted(bodies.map((body) => json(body)));
  const prepared = await prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl, baseUrl: BASE, now: () => new Date(2026, 10, 10) });
  assert.equal(prepared.filename, "puerto-princesa-incident-statistics-2026-11-10.json");
  assert.equal(prepared.mime, "application/json");
  assert.equal(prepared.count, 5);
  const parsed = JSON.parse(prepared.text);
  assert.deepEqual([parsed.dataset, parsed.count], ["incident-statistics", 5]);
  assert.deepEqual(parsed.results, bodies.flatMap((body) => body.results), "rows are unchanged and in API order");
  assert.deepEqual([parsed.results[0].breakdowns_suppressed, parsed.results[0].by_severity, parsed.results[0].by_resolution], [true, null, null]);
  assert.equal(parsed.results[1].by_severity.length, 5);
  assert.equal(parsed.results[2].by_resolution.archived, 7);
  assert.equal(parsed.results[1].mpa.research_mpa_available, false);
  assert.deepEqual(calls.map((call) => call.url), [1, 2, 3].map((page) => `${BASE}/research/incident-statistics/?page=${page}&page_size=100`));
  for (const call of calls) {
    assert.equal(headerOf(call, "Authorization"), `Bearer ${TOKEN}`);
    assert.deepEqual([call.init.method, call.init.cache, call.init.credentials, call.init.referrerPolicy, call.init.redirect], ["GET", "no-store", "omit", "no-referrer", "error"]);
    assert.equal(call.url.includes("ppcr_"), false);
  }
  assert.equal(prepared.text.includes(TOKEN), false);
});

test("Incident Statistics: tampered, repeated or runaway pagination aborts without any follow-up request", async () => {
  for (const evil of [
    "https://evil.example/api/v1/research/incident-statistics/?page=2",
    `${BASE}/research/ecosystems/?page=2`,
    `${BASE}/research/incident-statistics/?page=2&token=stolen`,
    `${BASE}/research/incident-statistics/?page=2&page_size=100&extra=1`,
    `${BASE}/research/incident-statistics/?page=1`,
    `${BASE}/research/incident-statistics/?page=0`,
    `${BASE}/research/incident-statistics/?page=2#x`,
    `${BASE}/research/incident-statistics/?page=2&page=3`,
    `${BASE}/research/incident-statistics/?page=2&page_size=101`,
  ]) {
    const { fetchImpl, calls } = scripted([json({ ...statsBody(["a"], 2, null), next: evil })]);
    assert.equal((await failureOf(prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl, baseUrl: BASE }))).kind, "unsafe_pagination", evil);
    assert.equal(calls.length, 1, evil);
  }
  const repeated = scripted([json(statsBody(["a"], 3, 2)), json(statsBody(["b"], 3, 2))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: repeated.fetchImpl, baseUrl: BASE }))).kind, "unsafe_pagination", "a non-advancing page is refused");
  const runaway = scripted(Array.from({ length: 205 }, (_, index) => json(statsBody([`s-${index}`], 900, index + 2))));
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: runaway.fetchImpl, baseUrl: BASE }))).kind, "unsafe_pagination");
  assert.equal(runaway.calls.length, 200, "page cap");
});

test("Incident Statistics: the serialized-size cap aborts before anything is produced", async () => {
  const { fetchImpl } = scripted([json(statsBody(["a", "b"], 2, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl, baseUrl: BASE, maxChars: 50 }))).kind, "too_large");
  const fine = scripted([json(statsBody(["a", "b"], 2, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: fine.fetchImpl, baseUrl: BASE })).count, 2, "the default cap is unchanged");
});

test("Incident Statistics: inconsistent or malformed data is blocked, and a retry with the same token succeeds", async () => {
  const changing = scripted([json(statsBody(["a", "b"], 4, 2)), json(statsBody(["c", "d"], 5, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: changing.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  const duplicate = scripted([json(statsBody(["a", "b"], 4, 2)), json(statsBody(["b", "c"], 4, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: duplicate.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  const mismatch = scripted([json(statsBody(["a"], 3, null))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: mismatch.fetchImpl, baseUrl: BASE }))).kind, "inconsistent");
  for (const bad of [
    statsRow("d", { year: "2026" }),
    statsRow("d", { by_severity: [] }),
    unsuppressedStatsRow("d", { by_resolution: null }),
    unsuppressedStatsRow("d", { by_severity: [{ severity: "low", count: 1 }] }),
  ]) {
    const laterBad = scripted([json(statsBody(["a", "b"], 4, 2)), json(statsBody([], 4, null, [statsRow("c"), bad]))]);
    assert.equal((await failureOf(prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: laterBad.fetchImpl, baseUrl: BASE }))).kind, "invalid_response", "a malformed row on a later page aborts everything");
  }
  const interrupted = scripted([json(statsBody(["a", "b"], 4, 2)), new TypeError("Failed to fetch")]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: interrupted.fetchImpl, baseUrl: BASE }))).kind, "network");
  const retry = scripted([json(statsBody(["a", "b"], 4, 2)), json(statsBody(["c", "d"], 4, null))]);
  assert.equal((await prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: retry.fetchImpl, baseUrl: BASE })).count, 4);
  assert.ok(retry.calls.every((call) => headerOf(call, "Authorization") === `Bearer ${TOKEN}`));
});

test("Incident Statistics: the backend owns the suppression policy; the portal never recalculates it", async () => {
  // Totals below/above any threshold pass through exactly as the API sent them.
  const rows = [statsRow("low-suppressed", { total_incidents: 4 }), unsuppressedStatsRow("low-unsuppressed", { total_incidents: 4 }), statsRow("high-suppressed", { total_incidents: 50 })];
  const { fetchImpl } = scripted([json(statsBody([], 3, null, rows))]);
  const prepared = await prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl, baseUrl: BASE });
  assert.deepEqual(JSON.parse(prepared.text).results, rows);
});

test("Incident Statistics: repeated downloads reuse the token, empty is a valid empty export, nothing logs, and no Admin client is used", async () => {
  const logged: unknown[] = [];
  const originals = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  for (const key of Object.keys(originals) as Array<keyof typeof originals>) console[key] = (...args: unknown[]) => { logged.push(args); };
  try {
    const repeated = scripted(Array.from({ length: 3 }, () => json(statsBody(["a", "b"], 2, null))));
    for (let index = 0; index < 3; index += 1) {
      assert.equal((await prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: repeated.fetchImpl, baseUrl: BASE })).count, 2);
    }
    assert.equal(repeated.calls.length, 3);
    const empty = scripted([json(statsBody([], 0, null))]);
    const prepared = await prepareResearchDownload(TOKEN, INCIDENT_STATS, { fetchImpl: empty.fetchImpl, baseUrl: BASE });
    assert.deepEqual([prepared.count, JSON.parse(prepared.text).results], [0, []]);
  } finally {
    Object.assign(console, originals);
  }
  assert.deepEqual(logged, []);
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./researchDownloads.ts", import.meta.url), "utf8");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const imports = code.split(/\r?\n/).filter((line) => line.startsWith("import "));
  assert.deepEqual(imports.filter((line) => line.includes("client.ts")), ['import { apiBaseUrl } from "./client.ts";'], "only the base URL is taken from the shared client");
  for (const forbidden of ["tokenStore", "authTokenStore", "ApiClient", "api.get", "api.post", "mpa_auth_refresh"]) assert.equal(code.includes(forbidden), false, forbidden);
});


// ------------------------------------------------------------------ Phase 2C-F: effective access and target filters
const MPA_A = "00000000-0000-4000-8000-00000000000a";
const MPA_B = "00000000-0000-4000-8000-00000000000b";
const ORD_X = "00000000-0000-4000-8000-0000000000aa";

function accessBody(datasets: unknown[], extra: Record<string, unknown> = {}) {
  return {
    credential: { name: "Coral study", organization: "Example University", token_prefix: "0123456789ab", expires_at: "2026-12-31T00:00:00Z" },
    datasets,
    limits: { rate: "120/min", page_size_default: 25, page_size_max: 100 },
    ...extra,
  };
}

const SELECTED_MPAS = {
  scope: "mpas:read", target_kind: "mpa", target_mode: "selected", target_filter: "mpa",
  targets: [
    { id: MPA_A, label: "Reef A", currently_available: true },
    { id: MPA_B, label: null, currently_available: false },
  ],
};
const ALL_ECOSYSTEMS = { scope: "ecosystems:read", target_kind: "mpa", target_mode: "all", target_filter: "mpa" };

test("access summary: one Bearer-only GET of /research/access/, mapped strictly in catalog order", async () => {
  const { fetchImpl, calls } = scripted([json(accessBody([ALL_ECOSYSTEMS, SELECTED_MPAS]))]);
  const access = await getResearchAccess(TOKEN, { fetchImpl, baseUrl: BASE });
  assert.deepEqual(calls.map((call) => call.url), [`${BASE}/research/access/`]);
  assert.equal(headerOf(calls[0], "Authorization"), `Bearer ${TOKEN}`);
  assert.deepEqual([calls[0].init.cache, calls[0].init.credentials, calls[0].init.referrerPolicy, calls[0].init.redirect], ["no-store", "omit", "no-referrer", "error"]);
  assert.deepEqual(access.datasets.map((entry) => [entry.dataset.id, entry.targetMode, entry.filterParameter]), [["mpa-records", "selected", "mpa"], ["ecosystems", "all", "mpa"]]);
  assert.deepEqual(access.datasets[0].targets, [
    { id: MPA_A, label: "Reef A", currentlyAvailable: true },
    { id: MPA_B, label: null, currentlyAvailable: false },
  ]);
  assert.deepEqual(access.datasets[1].targets, [], "an all-records dataset lists no records");
  assert.deepEqual(access.credential, { name: "Coral study", organization: "Example University", tokenPrefix: "0123456789ab", expiresAt: "2026-12-31T00:00:00Z" });
  assert.deepEqual(access.limits, { rate: "120/min", pageSizeDefault: 25, pageSizeMax: 100 });
});

test("access summary: off-contract or secret-bearing answers fail closed; statuses map to fixed messages", async () => {
  const bad: unknown[] = [
    accessBody([{ ...ALL_ECOSYSTEMS, targets: [] }]),
    accessBody([{ ...SELECTED_MPAS, targets: [] }]),
    accessBody([{ ...SELECTED_MPAS, targets: [{ id: MPA_A, label: null, currently_available: true }] }]),
    accessBody([{ ...SELECTED_MPAS, targets: [{ id: MPA_B, label: "leak", currently_available: false }] }]),
    accessBody([{ ...SELECTED_MPAS, target_filter: "ordinance" }]),
    accessBody([{ ...SELECTED_MPAS, target_mode: "assisted" }]),
    accessBody([SELECTED_MPAS, SELECTED_MPAS]),
    accessBody([], { token_hash: "x" }),
    accessBody([{ ...SELECTED_MPAS, targets: [{ id: "ppcr_0123456789ab_x", label: "x", currently_available: true }] }]),
    { datasets: [] },
  ];
  for (const body of bad) {
    const { fetchImpl } = scripted([json(body)]);
    assert.equal((await failureOf(getResearchAccess(TOKEN, { fetchImpl, baseUrl: BASE }))).kind, "invalid_response", JSON.stringify(body).slice(0, 120));
  }
  const unknownScope = scripted([json(accessBody([{ scope: "future:read", target_kind: "mpa", target_mode: "all", target_filter: "mpa" }, ALL_ECOSYSTEMS]))]);
  assert.deepEqual((await getResearchAccess(TOKEN, { fetchImpl: unknownScope.fetchImpl, baseUrl: BASE })).datasets.map((entry) => entry.dataset.id), ["ecosystems"], "an unknown dataset is never offered");
  for (const [status, kind] of [[401, "invalid_token"], [429, "throttled"], [503, "server"]] as Array<[number, ResearchDataErrorKind]>) {
    const { fetchImpl } = scripted([json({ detail: `secret ${TOKEN}` }, status)]);
    const error = await failureOf(getResearchAccess(TOKEN, { fetchImpl, baseUrl: BASE }));
    assert.equal(error.kind, kind);
    assert.equal(error.message.includes(TOKEN) || error.message.includes("secret"), false);
  }
  const offline = scripted([]);
  assert.equal((await failureOf(getResearchAccess("not-a-token", { fetchImpl: offline.fetchImpl, baseUrl: BASE }))).kind, "invalid_token");
  assert.equal(offline.calls.length, 0);
});

function filteredBody(path: string, filter: string, ids: string[], count: number, nextPage: number | null, nextFilter = filter) {
  return {
    count,
    next: nextPage === null ? null : `${BASE}${path}?${nextFilter}&page=${nextPage}&page_size=100`,
    previous: null,
    results: ids.map((id) => ({ id, name: `MPA ${id}` })),
  };
}

test("target filter: a filtered multi-page download keeps the filter on every page and the token off the URL", async () => {
  const { fetchImpl, calls } = scripted([
    json(filteredBody("/research/mpas/", `mpa=${MPA_A}`, ["a", "b"], 5, 2)),
    json(filteredBody("/research/mpas/", `mpa=${MPA_A}`, ["c", "d"], 5, 3)),
    json(filteredBody("/research/mpas/", `mpa=${MPA_A}`, ["e"], 5, null)),
  ]);
  const prepared = await prepareResearchDownload(TOKEN, RECORDS, { fetchImpl, baseUrl: BASE, now: () => new Date(2026, 10, 20), filter: { id: MPA_A.toUpperCase(), label: "Reef A" } });
  assert.equal(prepared.count, 5);
  assert.equal(prepared.filename, "puerto-princesa-mpa-records-filtered-2026-11-20.json", "fixed marker; the record name never reaches the filename");
  assert.deepEqual(calls.map((call) => call.url), [1, 2, 3].map((page) => `${BASE}/research/mpas/?page=${page}&page_size=100&mpa=${MPA_A}`), "canonical lower-case id on every page");
  assert.ok(calls.every((call) => headerOf(call, "Authorization") === `Bearer ${TOKEN}` && !call.url.includes("ppcr_")));
  const unfiltered = JSON.parse(prepared.text);
  assert.deepEqual([unfiltered.dataset, unfiltered.count], ["mpa-records", 5], "the canonical envelope is unchanged");
});

test("target filter: a next link that drops, changes or adds a filter aborts without following it", async () => {
  const cases = [
    filteredBody("/research/mpas/", `mpa=${MPA_A}`, ["a"], 2, 2, `mpa=${MPA_B}`),
    filteredBody("/research/mpas/", `mpa=${MPA_A}`, ["a"], 2, 2, `ordinance=${ORD_X}&mpa=${MPA_A}`),
    filteredBody("/research/mpas/", `mpa=${MPA_A}`, ["a"], 2, 2, `mpa=${MPA_A}&mpa=${MPA_B}`),
    { count: 2, previous: null, results: [{ id: "a", name: "a" }], next: `${BASE}/research/mpas/?page=2&page_size=100` },
  ];
  for (const body of cases) {
    const { fetchImpl, calls } = scripted([json(body)]);
    const error = await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl, baseUrl: BASE, filter: { id: MPA_A } }));
    assert.equal(error.kind, "unsafe_pagination", String(body.next));
    assert.equal(calls.length, 1, "the tampered link is never requested");
  }
  // Unfiltered downloads still refuse any filter in a link.
  const sneaky = scripted([json(filteredBody("/research/mpas/", `mpa=${MPA_A}`, ["a"], 2, 2))]);
  assert.equal((await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: sneaky.fetchImpl, baseUrl: BASE }))).kind, "unsafe_pagination");
});

test("target filter: Ordinances use ?ordinance=, malformed ids fail locally, and the workbook records the filtered record", async () => {
  const ord = scripted([json({ count: 1, next: null, previous: null, results: [ordinanceRow("o1")] })]);
  await prepareResearchDownload(TOKEN, ORDINANCES, { fetchImpl: ord.fetchImpl, baseUrl: BASE, filter: { id: ORD_X } });
  assert.equal(ord.calls[0].url, `${BASE}/research/ordinances/?page=1&page_size=100&ordinance=${ORD_X}`);
  const none = scripted([]);
  for (const id of ["", "x", "../mpas", `${MPA_A}&page=9`]) {
    assert.equal((await failureOf(prepareResearchDownload(TOKEN, RECORDS, { fetchImpl: none.fetchImpl, baseUrl: BASE, filter: { id } }))).kind, "invalid_filter", id);
  }
  assert.equal(none.calls.length, 0, "an invalid filter sends nothing");
  const workbook = scripted([json(recordsBody(["a"], 1, null))]);
  const prepared = await prepareResearchWorkbook(TOKEN, RECORDS, { fetchImpl: workbook.fetchImpl, baseUrl: BASE, now: () => new Date(2026, 10, 20), filter: { id: MPA_A, label: "Reef A" } });
  assert.equal(prepared.filename, "puerto-princesa-mpa-records-filtered-2026-11-20.xlsx");
  const { unzipSync, strFromU8 } = await import("fflate");
  const xml = Object.values(unzipSync(prepared.bytes)).map((part) => strFromU8(part)).join("\n");
  assert.ok(xml.includes("Only one approved record: Reef A"), "the About sheet says which record the workbook covers");
  assert.equal(xml.includes(TOKEN), false);
});
