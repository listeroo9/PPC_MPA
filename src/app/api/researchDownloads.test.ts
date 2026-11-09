import assert from "node:assert/strict";
import test from "node:test";
import { RESEARCH_DATASETS } from "../lib/researchDatasets.ts";
import { ResearchDataError, type ResearchDataErrorKind } from "../lib/researchExport.ts";
import { checkResearchAccess, prepareResearchDownload } from "./researchDownloads.ts";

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
    const error = await failureOf(checkResearchAccess(TOKEN, RECORDS, { fetchImpl, baseUrl: BASE }));
    assert.equal(error.kind, kind, String(status));
    assert.equal(error.message.includes(TOKEN), false);
    assert.equal(error.message.includes("secret detail"), false, "server text is never echoed");
  }
  const garbled = scripted([new Response("<html>nope</html>", { status: 200 })]);
  assert.equal((await failureOf(checkResearchAccess(TOKEN, RECORDS, { fetchImpl: garbled.fetchImpl, baseUrl: BASE }))).kind, "invalid_response");
});

test("401 is one generic message (invalid, expired and revoked are indistinguishable)", async () => {
  const messages = new Set<string>();
  for (const detail of ["Invalid or inactive research API credential.", "Token revoked", "Token expired"]) {
    const { fetchImpl } = scripted([json({ detail }, 401)]);
    messages.add((await failureOf(checkResearchAccess(TOKEN, RECORDS, { fetchImpl, baseUrl: BASE }))).message);
  }
  assert.equal(messages.size, 1);
});

test("malformed tokens fail locally with no request", async () => {
  const { fetchImpl, calls } = scripted([]);
  for (const bad of ["", "   ", "not-a-token", "ppcc_0123456789ab_" + "A".repeat(43), "ppcr_short", `Bearer ${TOKEN}`]) {
    assert.equal((await failureOf(checkResearchAccess(bad, RECORDS, { fetchImpl, baseUrl: BASE }))).kind, "invalid_token");
    assert.equal((await failureOf(prepareResearchDownload(bad, RECORDS, { fetchImpl, baseUrl: BASE }))).kind, "invalid_token");
  }
  assert.equal(calls.length, 0);
  // Surrounding whitespace from a paste is tolerated.
  const ok = scripted([json(recordsBody(["a"], 1, null))]);
  await prepareResearchDownload(`  ${TOKEN}\n`, RECORDS, { fetchImpl: ok.fetchImpl, baseUrl: BASE });
  assert.equal(headerOf(ok.calls[0], "Authorization"), `Bearer ${TOKEN}`);
});

test("access check returns availability from one scoped one-row call", async () => {
  const records = scripted([json(recordsBody(["a"], 12, 2))]);
  assert.deepEqual(await checkResearchAccess(TOKEN, RECORDS, { fetchImpl: records.fetchImpl, baseUrl: BASE }), { available: 12 });
  assert.equal(records.calls[0].url, `${BASE}/research/mpas/?page=1&page_size=1`);
  const spatial = scripted([json(featuresBody(["f1"], 6, 2))]);
  assert.deepEqual(await checkResearchAccess(TOKEN, BOUNDARIES, { fetchImpl: spatial.fetchImpl, baseUrl: BASE }), { available: 6 });
  assert.equal(spatial.calls[0].url, `${BASE}/research/mpas.geojson?page=1&page_size=1`);
  const empty = scripted([json(recordsBody([], 0, null))]);
  assert.deepEqual(await checkResearchAccess(TOKEN, RECORDS, { fetchImpl: empty.fetchImpl, baseUrl: BASE }), { available: 0 });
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
