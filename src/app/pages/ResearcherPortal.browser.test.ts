import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { strFromU8, unzipSync } from "fflate";
import { createServer, loadEnv, type ViteDevServer } from "vite";

const TOKEN = `ppcr_ba9876543210_${"T".repeat(43)}`;
// Same base URL the app resolves (VITE_API_BASE_URL from .env.local, else the localhost default).
const API = (loadEnv("development", process.cwd(), "VITE_").VITE_API_BASE_URL || "http://127.0.0.1:8000/api/v1").replace(/\/+$/, "");
const API_ORIGIN = new URL(API).origin;
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization,accept,content-type",
  "access-control-allow-methods": "GET,POST,OPTIONS",
};
const INCONSISTENT = "The dataset changed while it was being prepared. Please try the download again.";

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({
    configFile: resolve(process.cwd(), "vite.config.ts"),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
  });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

interface Seen { url: string; auth: string | null }
interface Mock {
  /** Per-call behaviour override: return a status/body to replace the default scripted answer. */
  status: number;
  total: number;
  mutate?: (path: string, page: number, body: Record<string, unknown>) => Record<string, unknown>;
  failPage?: { path: string; page: number; once: boolean };
  scopes: Array<"mpas:read" | "spatial:read" | "ordinances:read" | "effectiveness:read" | "ecosystems:read" | "incident-stats:read">;
  seen: Seen[];
  requestBodies: Array<{ headers: Record<string, string>; body: unknown }>;
  submitStatus: number;
}

function newMock(): Mock {
  return { status: 200, total: 250, scopes: ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read", "ecosystems:read", "incident-stats:read"], seen: [], requestBodies: [], submitStatus: 201 };
}

/** A full Phase 5A-shaped ordinance record (nested legal data included). */
function ordinanceRecord(id: string): Record<string, unknown> {
  return {
    id, ordinance_number: `N-${id}`, title: `Ordinance ${id}`, issuing_body: "Council", summary: null,
    legal_status: "active", lifecycle_status: "active", retired_at: null, date_enacted: "2006-11-09", effectivity_date: null,
    dates: [{ id: `d-${id}`, role: "mayor_approved", date: "2006-11-09", source_document_id: null, source_page: null, verification_status: "verified" }],
    mpas: [{ id: "mpa-1", name: "Reef", mpa_type: "locally-managed", relationship_scope: "primary", is_primary: true, research_mpa_available: false }],
    declared_areas: [{ id: `a-${id}`, area_name: "Zone", declared_value: 21.105, unit: "hectares", area_type: "declared", scope: null, component_id: null, source_document_id: null, source_page: 1, verification_status: "verified" }],
    rules: [], relationships: [{ id: `r-${id}`, direction: "incoming", relationship_type: "amends", effective_date: null, affected_section: null, source_page: null, verification_status: "unreviewed", related: { id: "other", ordinance_number: "9", title: "Other", legal_status: "active", lifecycle_status: "active" } }],
    source_documents: [],
  };
}

/** A published Phase 6A-shaped effectiveness assessment (exact 6A key sets, 48 responses). */
function effectivenessRecord(id: string): Record<string, unknown> {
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
      guide_question: "Is it in place?", max_points: 3, is_threshold: index % 5 === 0, actual_points: 3,
    })),
  };
}

/** A published Phase 7B-shaped ecosystem record, deterministic from its id ("id-N"): mixes undated baselines, same-date monitoring and archived-MPA flags. */
function ecosystemRecord(id: string): Record<string, unknown> {
  const index = Number(id.split("-")[1] ?? 0);
  const baseline = index % 7 === 0;
  return {
    id,
    ecosystem_type: ["mangrove", "seagrass", "coral-reef"][index % 3],
    record_kind: baseline ? "baseline" : "monitoring",
    observation_date: baseline ? null : `2026-01-${String((Math.floor(index / 2) % 28) + 1).padStart(2, "0")}`,
    area_value: Number((index % 5 === 0 ? 0 : 10 + index / 10000).toFixed(4)),
    area_unit: "hectares",
    verified_at: "2026-04-01T08:00:00Z",
    mpa: { id: `mpa-${index % 4}`, name: `Reef MPA ${index % 4}`, mpa_type: "locally-managed", research_mpa_available: index % 4 !== 3 },
  };
}

function severityBuckets(count: number): Array<{ severity: string; count: number }> {
  return ["low", "medium", "high", "critical", "unspecified"].map((severity) => ({ severity, count }));
}

/** A Phase 8A-shaped incident statistics row, deterministic from its id ("id-N"): every third row is unsuppressed (breakdowns present), the rest suppressed (null breakdowns). */
function incidentStatisticsRow(id: string): Record<string, unknown> {
  const index = Number(id.split("-")[1] ?? 0);
  const unsuppressed = index % 3 === 0;
  return {
    id,
    mpa: { id: `mpa-${index % 4}`, name: `Reef MPA ${index % 4}`, mpa_type: "locally-managed", research_mpa_available: index % 4 !== 3 },
    year: 2020 + (index % 7),
    total_incidents: unsuppressed ? 7 : 3,
    breakdowns_suppressed: !unsuppressed,
    by_severity: unsuppressed ? severityBuckets(index === 0 ? 0 : 1) : null,
    by_resolution: unsuppressed ? { resolved: 2, unresolved: 4, archived: 1 } : null,
  };
}

function pageBody(path: string, page: number, size: number, total: number): Record<string, unknown> {
  const start = (page - 1) * size;
  const ids = Array.from({ length: Math.max(0, Math.min(size, total - start)) }, (_, i) => `id-${start + i}`);
  const next = start + size < total ? `${API}${path}?page=${page + 1}&page_size=${size}` : null;
  if (path.endsWith(".geojson")) {
    return {
      type: "FeatureCollection", numberMatched: total, numberReturned: ids.length, next, previous: null,
      features: ids.map((id) => ({ type: "Feature", id, geometry: null, properties: { n: id } })),
    };
  }
  if (path.includes("/research/incident-statistics")) {
    return { count: total, next, previous: null, results: ids.map(incidentStatisticsRow) };
  }
  if (path.includes("/research/ecosystems")) {
    return { count: total, next, previous: null, results: ids.map(ecosystemRecord) };
  }
  if (path.includes("/research/effectiveness-assessments")) {
    return { count: total, next, previous: null, results: ids.map(effectivenessRecord) };
  }
  if (path.includes("/research/ordinances")) {
    return { count: total, next, previous: null, results: ids.map(ordinanceRecord) };
  }
  return { count: total, next, previous: null, results: ids.map((id) => ({ id, name: id })) };
}

async function openPortal(browser: Browser, mock: Mock) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await context.addInitScript(() => {
    const w = window as unknown as { __blobs: { created: string[]; revoked: string[] } };
    w.__blobs = { created: [], revoked: [] };
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (obj: Blob | MediaSource) => { const url = create(obj); w.__blobs.created.push(url); return url; };
    URL.revokeObjectURL = (url: string) => { w.__blobs.revoked.push(url); revoke(url); };
  });
  const page = await context.newPage();
  const consoleLines: string[] = [];
  page.on("console", (message) => consoleLines.push(message.text()));
  page.on("pageerror", (error) => consoleLines.push(String(error)));
  const downloads: string[] = [];
  page.on("download", (download) => downloads.push(download.suggestedFilename()));
  const offOrigin: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith("http://127.0.0.1") && !url.startsWith(API_ORIGIN)) offOrigin.push(url);
  });
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const json = (status: number, body: unknown) => route.fulfill({ status, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(body) });
    if (url.pathname.endsWith("/public/research-access/requests/")) {
      mock.requestBodies.push({ headers: request.headers(), body: request.postDataJSON() });
      if (mock.submitStatus === 429) return json(429, { detail: "Request was throttled." });
      if (mock.submitStatus === 400) return json(400, { purpose: ["Purpose is too short."] });
      if (mock.submitStatus === 0) return route.abort();
      return json(201, { status: "received", reference: "4f9c2b1e-0000-4000-8000-000000000001", status_code: `ppcs_0123456789ab_${"Q".repeat(43)}` });
    }
    const path = url.pathname.replace(new URL(API).pathname, "");
    // Phase 2C-F: the data page reads the credential's effective access (all eligible records per granted scope).
    if (path === "/research/access/") {
      const auth = request.headers()["authorization"] ?? null;
      mock.seen.push({ url: request.url(), auth });
      if (auth !== `Bearer ${TOKEN}`) return json(401, { detail: "Invalid or inactive research API credential." });
      if (mock.status !== 200) return json(mock.status, { detail: "x" });
      return json(200, accessBody(mock.scopes));
    }
    if (!path.startsWith("/research/mpas") && !path.startsWith("/research/ordinances") && !path.startsWith("/research/effectiveness-assessments") && !path.startsWith("/research/ecosystems") && !path.startsWith("/research/incident-statistics")) return json(404, {});
    const auth = request.headers()["authorization"] ?? null;
    mock.seen.push({ url: request.url(), auth });
    const pageNo = Number(url.searchParams.get("page") ?? "1");
    const size = Number(url.searchParams.get("page_size") ?? "25");
    const scope = path.startsWith("/research/incident-statistics") ? "incident-stats:read" : path.startsWith("/research/ecosystems") ? "ecosystems:read" : path.startsWith("/research/effectiveness-assessments") ? "effectiveness:read" : path.startsWith("/research/ordinances") ? "ordinances:read" : path.endsWith(".geojson") ? "spatial:read" : "mpas:read";
    if (auth !== `Bearer ${TOKEN}`) return json(401, { detail: "Invalid or inactive research API credential." });
    if (mock.status !== 200) return json(mock.status, { detail: "x" });
    if (!mock.scopes.includes(scope)) return json(403, { detail: "no scope" });
    if (mock.failPage && mock.failPage.path === path && mock.failPage.page === pageNo) {
      if (mock.failPage.once) mock.failPage = undefined;
      return route.abort();
    }
    let body = pageBody(path, pageNo, size, mock.total);
    if (mock.mutate) body = mock.mutate(path, pageNo, body);
    return json(200, body);
  });
  return { page, context, consoleLines, downloads, offOrigin };
}

function accessBody(scopes: Mock["scopes"]) {
  return {
    credential: { name: "Study", organization: "Org", token_prefix: "ba9876543210", expires_at: "2026-12-31T00:00:00Z" },
    datasets: scopes.map((scope) => ({
      scope,
      target_kind: scope === "ordinances:read" ? "ordinance" : "mpa",
      target_mode: "all",
      target_filter: scope === "ordinances:read" ? "ordinance" : "mpa",
    })),
    limits: { rate: "120/min", page_size_default: 25, page_size_max: 100 },
  };
}

/** Phase 2C-F: "Check access" shows the effective access (one /research/access/ call, no dataset probes). */
async function accessConfirmed(page: Page) {
  await page.locator("[data-access-overview]").getByText("Access confirmed.").waitFor();
}

async function storageHolds(page: Page, needle: string): Promise<boolean> {
  return page.evaluate((value) => {
    const dump = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, history.state, location.href]);
    return dump.includes(value);
  }, needle);
}

/** Phase 2C-E builder: choose datasets, request ALL eligible records for each, review, then send. */
async function requestAllRecords(page: Page, labels: RegExp[]) {
  for (const label of labels) await page.getByRole("checkbox", { name: label }).check();
  for (const editor of await page.locator("[data-item-editor]").all()) {
    await editor.getByRole("radio", { name: /^All eligible records/ }).check();
  }
  await page.getByRole("button", { name: "Review request" }).click();
  await page.getByRole("button", { name: "Send request" }).click();
}

/** Scopes of an item-based submission; every item must be an explicit all-records request. */
function itemScopes(body: unknown): string[] {
  const items = (body as { items: Array<{ scope: string; target_mode: string }> }).items;
  assert.ok(items.every((item) => item.target_mode === "all"), JSON.stringify(items));
  return items.map((item) => item.scope);
}

async function readDownload(page: Page, click: () => Promise<void>) {
  const [download] = await Promise.all([page.waitForEvent("download"), click()]);
  const path = await download.path();
  const { readFile } = await import("node:fs/promises");
  return { name: download.suggestedFilename(), text: await readFile(path, "utf8") };
}

/** Select a dataset and its canonical machine-readable format (JSON, or GeoJSON for Spatial): the pre-Excel behaviour. */
async function pick(page: Page, datasetId: string, format?: string) {
  await page.locator("#rd-dataset").selectOption(datasetId);
  await page.locator("#rd-format").selectOption(format ?? (datasetId === "mpa-boundaries" ? "geojson" : "json"));
}

async function enterToken(page: Page, base: string, token = TOKEN) {
  await page.goto(`${base}/researchers/data`);
  await page.locator("#rd-token").fill(token);
  await page.locator("#rd-format").selectOption("json");
}

test("navigation and request form: public, only implemented datasets, safe error handling", { timeout: 120_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page } = await openPortal(browser, mock);
    await page.goto(`${base}/`);
    // UI-6: the landing page offers real links (header, hero and footer) to the Researcher Portal
    await page.getByRole("link", { name: "Researcher Portal" }).first().waitFor();
    assert.equal(await page.getByRole("banner").getByRole("link", { name: "Admin & Staff Login" }).count(), 1, "the Admin & Staff login is in the header");
    await page.locator("section[aria-labelledby=landing-title]").getByRole("link", { name: "Researcher Portal" }).click();
    await page.waitForURL("**/researchers");
    await page.getByText("Downloading data does not use up your token.").waitFor();
    assert.equal(await page.getByRole("link", { name: /login|admin|dashboard/i }).count(), 0);
    await page.getByRole("link", { name: "Request access" }).first().click();
    await page.waitForURL("**/researchers/request");

    await page.getByText("Approval or rejection updates will be sent to this email address. Please make sure it is correct.").waitFor();
    assert.equal(await page.getByText(/unverified|not verified/i).count(), 0);
    assert.equal(await page.getByRole("checkbox").count(), 6);
    assert.equal(await page.getByRole("checkbox", { disabled: true }).count(), 0, "no dataset is left coming soon");
    assert.deepEqual(await page.locator("label span.font-medium").allInnerTexts(), DATASET_LABELS, "exactly the six datasets, no raw incident dataset");

    await page.getByRole("button", { name: "Review request" }).click();
    await page.getByRole("alert").getByText("Please fill in").waitFor();
    await page.locator("#rr-name").fill("Dr. Test");
    await page.locator("#rr-email").fill("not-an-email");
    await page.locator("#rr-purpose").fill("Coral cover study");
    await page.getByRole("button", { name: "Review request" }).click();
    await page.getByText("valid email address").waitFor();
    await page.locator("#rr-email").fill("dr.test@example.invalid");
    await page.getByRole("button", { name: "Review request" }).click();
    await page.getByText("choose at least one dataset").waitFor();
    await page.getByRole("checkbox", { name: /MPA Records/ }).check();
    await page.getByRole("button", { name: "Review request" }).click();
    await page.getByText("Choose which records you need for this dataset.").waitFor();
    assert.equal(mock.requestBodies.length, 0, "nothing is sent until the form is valid");

    await page.locator('[data-item-editor="mpas:read"]').getByRole("radio", { name: /^All eligible records/ }).check();
    await page.getByRole("button", { name: "Review request" }).click();
    mock.submitStatus = 429;
    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByText("Too many requests from this network.").waitFor();
    mock.submitStatus = 400;
    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByText("Purpose is too short.").waitFor();
    mock.submitStatus = 0;
    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByText("Unable to connect.").waitFor();

    mock.submitStatus = 201;
    await page.getByRole("button", { name: "Edit request" }).click();
    await page.getByRole("checkbox", { name: /Spatial Boundaries/ }).check();
    await page.locator('[data-item-editor="spatial:read"]').getByRole("radio", { name: /^All eligible records/ }).check();
    await page.getByRole("button", { name: "Review request" }).click();
    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByText("Request received.").waitFor();
    const last = mock.requestBodies.at(-1)!;
    assert.deepEqual(last.body, {
      requester_name: "Dr. Test", requester_email: "dr.test@example.invalid", organization: null,
      purpose: "Coral cover study",
      items: [{ scope: "mpas:read", target_mode: "all" }, { scope: "spatial:read", target_mode: "all" }],
    });
    assert.equal(last.headers["authorization"], undefined, "anonymous: no Authorization header");
    assert.equal(await page.getByText(/otp|password|account/i).count(), 0);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: full multi-page downloads, token never leaks, Blob URLs revoked, repeat downloads", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page, consoleLines, downloads, offOrigin } = await openPortal(browser, mock);
    await enterToken(page, base);
    assert.equal(await page.locator("#rd-token").getAttribute("type"), "password");
    assert.equal(await page.locator("form").count(), 0, "no <form> so password managers don't offer to save it");
    assert.equal(await page.locator('meta[name="referrer"][content="no-referrer"]').count(), 1);
    await page.getByRole("button", { name: "Check access" }).click();
    await accessConfirmed(page);
    assert.deepEqual(mock.seen.map((call) => call.url), [`${API}/research/access/`], "Check access reads the access summary only");

    const first = await readDownload(page, () => page.getByRole("button", { name: /Download MPA Records/ }).click());
    assert.equal(first.name, `puerto-princesa-mpa-records-${new Date().toLocaleDateString("en-CA")}.json`);
    const parsed = JSON.parse(first.text);
    assert.deepEqual([parsed.dataset, parsed.count, parsed.results.length], ["mpa-records", 250, 250]);
    await page.getByText(/Downloaded 250 records as puerto-princesa-mpa-records-/).waitFor();
    // Repeated download with the same token.
    const second = await readDownload(page, () => page.getByRole("button", { name: /Download MPA Records/ }).click());
    assert.equal(JSON.parse(second.text).count, 250);
    assert.equal(mock.seen.some((call) => call.url.includes("page_size=1&") || call.url.endsWith("page_size=1")), false, "no 1-row probes");

    // Spatial boundaries.
    await pick(page, "mpa-boundaries");
    await page.getByRole("button", { name: "Check access" }).click();
    await accessConfirmed(page);
    const geo = await readDownload(page, () => page.getByRole("button", { name: /Download Spatial Boundaries/ }).click());
    assert.match(geo.name, /^puerto-princesa-mpa-boundaries-\d{4}-\d{2}-\d{2}\.geojson$/);
    const collection = JSON.parse(geo.text);
    assert.deepEqual([collection.type, collection.numberMatched, collection.numberReturned, collection.features.length], ["FeatureCollection", 250, 250, 250]);
    assert.equal("next" in collection, false);

    assert.ok(mock.seen.every((call) => call.auth === `Bearer ${TOKEN}`), "Bearer header on every research request");
    assert.ok(mock.seen.every((call) => !call.url.includes("ppcr_")), "token never in a URL");
    assert.deepEqual(offOrigin.filter((url) => !url.startsWith(API)), [], "no requests to other origins");
    const blobs = await page.evaluate(() => (window as unknown as { __blobs: { created: string[]; revoked: string[] } }).__blobs);
    assert.equal(blobs.created.length, 3);
    await page.waitForTimeout(800);
    const after = await page.evaluate(() => (window as unknown as { __blobs: { created: string[]; revoked: string[] } }).__blobs);
    assert.deepEqual([...after.revoked].sort(), [...after.created].sort(), "every Blob URL is revoked");
    assert.equal(downloads.length, 3);

    assert.equal(await storageHolds(page, TOKEN), false, "not in URL/history/storage/cookies");
    assert.equal(consoleLines.some((line) => line.includes(TOKEN)), false, "never in console output");
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: token is cleared by Finish, pagehide and SPA navigation", { timeout: 120_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const { page } = await openPortal(browser, newMock());
    await enterToken(page, base);
    await page.getByRole("button", { name: "Show" }).click();
    assert.equal(await page.locator("#rd-token").getAttribute("type"), "text");
    await page.getByRole("button", { name: "Finish and clear token" }).click();
    assert.equal(await page.locator("#rd-token").inputValue(), "");

    await page.locator("#rd-token").fill(TOKEN);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    assert.equal(await page.locator("#rd-token").inputValue(), "", "pagehide clears the token");

    await page.locator("#rd-token").fill(TOKEN);
    await page.getByRole("link", { name: "Portal", exact: true }).click();
    await page.waitForURL("**/researchers");
    // Wait for the Portal page itself: during the route transition the outgoing page (and its links) is still on screen.
    await page.getByRole("heading", { name: /Research data from Puerto Princesa/, level: 1 }).waitFor();
    await page.getByRole("link", { name: "Download data" }).first().click();
    await page.waitForURL("**/researchers/data");
    assert.equal(await page.locator("#rd-token").inputValue(), "", "coming back shows an empty field");
    await page.goBack();
    await page.goForward();
    assert.equal(await page.locator("#rd-token").inputValue(), "");
    assert.equal(await storageHolds(page, TOKEN), false);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: errors are generic; interrupted download retries with the same token", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page, downloads } = await openPortal(browser, mock);

    await enterToken(page, base, `ppcr_000000000000_${"X".repeat(43)}`);
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("This token isn't valid or is no longer active.").waitFor();
    await page.locator("#rd-token").fill(TOKEN);

    mock.scopes = ["mpas:read"];
    await pick(page, "mpa-boundaries");
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("Your approved access doesn't include this dataset.").waitFor();
    assert.equal(await page.getByRole("button", { name: /Download/ }).count(), 0);

    mock.status = 429;
    await pick(page, "mpa-records");
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("The service is busy.").waitFor();
    mock.status = 200;

    // Empty: learnt from the real download (no probe); the message shows and nothing is saved.
    mock.total = 0;
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByRole("button", { name: /Download MPA Records/ }).click();
    await page.getByText("no data is currently available").waitFor();
    assert.equal(downloads.length, 0, "an empty dataset saves no file");

    // Interrupted mid-download, then retry with the same token.
    mock.total = 250;
    await page.getByRole("button", { name: "Check access" }).click();
    await accessConfirmed(page);
    mock.failPage = { path: "/research/mpas/", page: 2, once: true };
    await page.getByRole("button", { name: /Download MPA Records/ }).click();
    await page.getByText("Couldn't reach the server.").waitFor();
    assert.equal(downloads.length, 0, "no partial file");
    const retried = await readDownload(page, () => page.getByRole("button", { name: /Download MPA Records/ }).click());
    assert.equal(JSON.parse(retried.text).count, 250);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: inconsistent datasets are blocked with no file or Blob; tampered next never receives the token", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page, downloads, offOrigin } = await openPortal(browser, mock);
    await enterToken(page, base);
    await page.getByRole("button", { name: "Check access" }).click();
    await accessConfirmed(page);
    const blobCount = () => page.evaluate(() => (window as unknown as { __blobs: { created: string[] } }).__blobs.created.length);

    const scenarios: Array<[string, Mock["mutate"], string]> = [
      ["count changes between pages", (_p, n, body) => (n === 2 ? { ...body, count: 251 } : body), "mpa-records"],
      ["duplicate ids", (_p, n, body) => (n === 2 ? { ...body, results: (body.results as Array<{ id: string }>).map((row, i) => (i === 0 ? { ...row, id: "id-0" } : row)) } : body), "mpa-records"],
      ["count mismatch", (_p, n, body) => (n === 1 ? { ...body, count: 300 } : { ...body, count: 300 }), "mpa-records"],
      ["geojson numberMatched mismatch", (_p, _n, body) => ({ ...body, numberMatched: 999 }), "mpa-boundaries"],
      ["geojson duplicate ids", (_p, n, body) => (n === 2 ? { ...body, features: (body.features as Array<{ id: string }>).map((f, i) => (i === 0 ? { ...f, id: "id-0" } : f)) } : body), "mpa-boundaries"],
    ];
    for (const [label, mutate, dataset] of scenarios) {
      mock.mutate = undefined;
      await pick(page, dataset);
      await page.getByRole("button", { name: "Check access" }).click();
      await page.getByRole("button", { name: /^Download / }).waitFor();
      mock.mutate = mutate;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText(INCONSISTENT).waitFor();
      assert.equal(downloads.length, 0, `${label}: no download event`);
      assert.equal(await blobCount(), 0, `${label}: no Blob created`);
    }

    // Retry succeeds once the data is consistent, with the same token.
    mock.mutate = undefined;
    await pick(page, "mpa-records");
    await page.getByRole("button", { name: "Check access" }).click();
    const ok = await readDownload(page, () => page.getByRole("button", { name: /^Download / }).click());
    assert.equal(JSON.parse(ok.text).count, 250);

    // Tampered next link: other origin, then another API path with an extra query key.
    for (const evil of ["https://evil.example/api/v1/research/mpas/?page=2", `${API}/admin/research-api-clients/?page=2&token=x`]) {
      mock.mutate = (_p, n, body) => (n === 1 ? { ...body, next: evil } : body);
      const before = mock.seen.length;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText("The service returned something unexpected.").waitFor();
      assert.equal(mock.seen.length - before, 1, "no follow-up request was made");
      assert.equal(offOrigin.some((url) => url.includes("evil.example")), false, "token never sent to another origin");
      await page.getByRole("button", { name: "Check access" }).click();
      await page.getByRole("button", { name: /^Download / }).waitFor();
    }
    assert.equal(downloads.length, 1, "only the consistent download produced a file");
  } finally {
    await browser?.close();
    await vite.close();
  }
});

// ------------------------------------------------------------------ Ordinances (Phase 5B)
const ORDINANCE_KEYS = ["id", "ordinance_number", "title", "legal_status", "lifecycle_status", "dates", "mpas", "declared_areas", "rules", "relationships", "source_documents"];

test("request form: Ordinances is selectable and only the selected scopes are sent", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page } = await openPortal(browser, mock);
    await page.goto(`${base}/researchers/request`);
    await page.locator("#rr-name").waitFor();
    assert.equal(await page.getByRole("checkbox").count(), 6);
    assert.equal(await page.getByRole("checkbox", { disabled: true }).count(), 0, "no dataset is left coming soon");
    assert.equal(await page.getByRole("checkbox", { name: /Ordinances/ }).isEnabled(), true);
    await page.getByText("Legal ordinance records: dates, rules, declared areas, linked MPAs, ordinance relationships and source-document references available for research.").waitFor();
    await page.getByText("should not be interpreted as legal advice").first().waitFor();
    assert.deepEqual(await page.locator("label span.font-medium").allInnerTexts(), DATASET_LABELS, "exactly the six datasets, no raw incident dataset");

    async function submitWith(labels: RegExp[], email: string) {
      await page.goto(`${base}/researchers/request`);
      await page.locator("#rr-name").fill("Dr. Legal");
      await page.locator("#rr-email").fill(email);
      await page.locator("#rr-purpose").fill("Marine law study");
      await requestAllRecords(page, labels);
      await page.getByText("Request received.").waitFor();
      return mock.requestBodies.at(-1)!;
    }
    const only = await submitWith([/Ordinances/], "legal-only@example.invalid");
    assert.deepEqual(itemScopes(only.body), ["ordinances:read"]);
    const all = await submitWith([/MPA Records/, /Spatial Boundaries/, /Ordinances/], "legal-all@example.invalid");
    assert.deepEqual(itemScopes(all.body), ["mpas:read", "spatial:read", "ordinances:read"]);
    const mpaOnly = await submitWith([/MPA Records/], "legal-mpa@example.invalid");
    assert.deepEqual(itemScopes(mpaOnly.body), ["mpas:read"], "unselected datasets are never sent");
    for (const entry of [only, all, mpaOnly]) assert.equal(entry.headers["authorization"], undefined);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: Ordinances access check, multi-page JSON download, repeat, Blob revoked, no token leaks", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    mock.total = 250;
    const { page, consoleLines, downloads, offOrigin } = await openPortal(browser, mock);
    await enterToken(page, base);
    await pick(page, "ordinances");
    assert.equal(await page.locator("#rd-dataset option:checked").innerText(), "Ordinances");
    await page.getByText("should not be interpreted as legal advice").waitFor();
    await page.getByRole("button", { name: "Check access" }).click();
    await accessConfirmed(page);
    assert.equal(mock.seen.at(-1)!.url, `${API}/research/access/`, "no Ordinances probe");

    const first = await readDownload(page, () => page.getByRole("button", { name: /Download Ordinances/ }).click());
    assert.equal(first.name, `puerto-princesa-ordinances-${new Date().toLocaleDateString("en-CA")}.json`);
    const parsed = JSON.parse(first.text);
    assert.deepEqual(Object.keys(parsed), ["dataset", "exported_at", "count", "results"]);
    assert.deepEqual([parsed.dataset, parsed.count, parsed.results.length], ["ordinances", 250, 250]);
    assert.deepEqual(parsed.results[0], ordinanceRecord("id-0"), "nested Phase 5A record is unchanged");
    for (const key of ORDINANCE_KEYS) assert.ok(key in parsed.results[249], key);
    assert.equal(first.text.includes("legal_effect"), false);
    await page.getByText(/Downloaded 250 ordinances as puerto-princesa-ordinances-/).waitFor();

    const second = await readDownload(page, () => page.getByRole("button", { name: /Download Ordinances/ }).click());
    assert.equal(JSON.parse(second.text).count, 250, "repeat download with the same token");

    const ordinanceCalls = mock.seen.filter((call) => call.url.includes("/research/ordinances/"));
    assert.ok(ordinanceCalls.length >= 6, "two full 3-page downloads (no probe call any more)");
    assert.ok(ordinanceCalls.every((call) => call.auth === `Bearer ${TOKEN}`), "Bearer header on every page");
    assert.ok(ordinanceCalls.every((call) => !call.url.includes("ppcr_")));
    assert.deepEqual(offOrigin.filter((url) => !url.startsWith(API)), []);
    assert.equal(first.text.includes(TOKEN) || first.name.includes("ppcr"), false);
    const blobs = () => page.evaluate(() => (window as unknown as { __blobs: { created: string[]; revoked: string[] } }).__blobs);
    assert.equal((await blobs()).created.length, 2);
    await page.waitForTimeout(800);
    const after = await blobs();
    assert.deepEqual([...after.revoked].sort(), [...after.created].sort(), "every Blob URL is revoked");
    assert.equal(downloads.length, 2);
    assert.equal(await storageHolds(page, TOKEN), false);
    assert.equal(consoleLines.some((line) => line.includes(TOKEN)), false);

    // MPA Records still download as before.
    await pick(page, "mpa-records");
    await page.getByRole("button", { name: "Check access" }).click();
    const records = await readDownload(page, () => page.getByRole("button", { name: /Download MPA Records/ }).click());
    assert.equal(JSON.parse(records.text).dataset, "mpa-records");
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: Ordinances errors are generic; blocked downloads leave no file or Blob; retry works", { timeout: 200_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page, downloads, offOrigin } = await openPortal(browser, mock);
    const blobCount = () => page.evaluate(() => (window as unknown as { __blobs: { created: string[] } }).__blobs.created.length);

    await enterToken(page, base, `ppcr_000000000000_${"X".repeat(43)}`);
    await pick(page, "ordinances");
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("This token isn't valid or is no longer active.").waitFor();
    await page.locator("#rd-token").fill(TOKEN);

    mock.scopes = ["mpas:read"];
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("Your approved access doesn't include this dataset.").waitFor();
    assert.equal(await page.getByRole("button", { name: /Download Ordinances/ }).count(), 0, "no download offered without the scope");
    mock.scopes = ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read", "ecosystems:read"];

    mock.status = 429;
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("The service is busy.").waitFor();
    mock.status = 200;

    // A dropped connection now surfaces on the download (the access check reads no dataset).
    mock.failPage = { path: "/research/ordinances/", page: 1, once: true };
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByRole("button", { name: /Download Ordinances/ }).click();
    await page.getByText("Couldn't reach the server.").waitFor();

    mock.total = 0;
    await page.getByRole("button", { name: /Download Ordinances/ }).click();
    await page.getByText("no data is currently available").waitFor();
    assert.equal(downloads.length, 0, "an empty dataset saves no file");
    mock.total = 250;

    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByRole("button", { name: /^Download / }).waitFor();
    const scenarios: Array<[string, Mock["mutate"]]> = [
      ["count changes between pages", (_p, n, body) => (n === 2 ? { ...body, count: 251 } : body)],
      ["duplicate ids", (_p, n, body) => (n === 2 ? { ...body, results: (body.results as Array<{ id: string }>).map((row, i) => (i === 0 ? { ...row, id: "id-0" } : row)) } : body)],
      ["count mismatch", (_p, _n, body) => ({ ...body, count: 300 })],
    ];
    for (const [label, mutate] of scenarios) {
      mock.mutate = mutate;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText(INCONSISTENT).waitFor();
      assert.equal(downloads.length, 0, `${label}: no download event`);
      assert.equal(await blobCount(), 0, `${label}: no Blob created`);
    }
    // Malformed page (a record missing its nested legal arrays).
    mock.mutate = (_p, _n, body) => ({ ...body, results: (body.results as Array<Record<string, unknown>>).map(({ dates: _dates, ...rest }) => rest) });
    await page.getByRole("button", { name: /^Download / }).click();
    await page.getByText("The service returned something unexpected.").waitFor();
    assert.equal(downloads.length, 0);
    assert.equal(await blobCount(), 0);

    // Retry succeeds with the same token once consistent.
    mock.mutate = undefined;
    const ok = await readDownload(page, () => page.getByRole("button", { name: /^Download / }).click());
    assert.equal(JSON.parse(ok.text).count, 250);

    // Tampered next links never receive the token.
    for (const evil of ["https://evil.example/api/v1/research/ordinances/?page=2", `${API}/research/mpas/?page=2`, `${API}/admin/research-api-clients/?page=2&token=x`]) {
      mock.mutate = (_p, n, body) => (n === 1 ? { ...body, next: evil } : body);
      const before = mock.seen.length;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText("The service returned something unexpected.").waitFor();
      assert.equal(mock.seen.length - before, 1, "no follow-up request");
      assert.equal(offOrigin.some((url) => url.includes("evil.example")), false);
    }
    assert.equal(downloads.length, 1, "only the consistent download produced a file");
  } finally {
    await browser?.close();
    await vite.close();
  }
});

// ------------------------------------------------------------------ Effectiveness (Phase 6B)
const EFFECTIVENESS_NOTE = "Effectiveness results are calculated from reviewed MEAT assessments using the system’s current scoring rules and the MPA’s current establishment date.";
const EFFECTIVENESS_EMPTY = "Access confirmed, but no reviewed effectiveness assessments are currently available.";
const EFFECTIVENESS_KEYS = ["id", "assessment_date", "status", "reviewed_at", "mpa", "result", "responses"];

test("request form: Effectiveness Assessments is selectable; exact scopes are sent", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page } = await openPortal(browser, mock);
    await page.goto(`${base}/researchers/request`);
    await page.locator("#rr-name").waitFor();
    assert.equal(await page.getByRole("checkbox").count(), 6);
    assert.equal(await page.getByRole("checkbox", { disabled: true }).count(), 0, "no dataset is left coming soon");
    assert.equal(await page.getByRole("checkbox", { name: /Effectiveness Assessments/ }).isEnabled(), true);
    await page.getByText("Reviewed MPA effectiveness assessments with MEAT scores, management levels and item-level results available for research.").waitFor();
    await page.getByText(EFFECTIVENESS_NOTE).waitFor();
    assert.equal(await page.getByText(/ecosystems/i).count() >= 1, true);
    assert.deepEqual(await page.locator("label span.font-medium").allInnerTexts(), DATASET_LABELS, "exactly the six datasets, no raw incident dataset");

    async function submitWith(labels: RegExp[], email: string) {
      await page.goto(`${base}/researchers/request`);
      await page.locator("#rr-name").fill("Dr. Effect");
      await page.locator("#rr-email").fill(email);
      await page.locator("#rr-purpose").fill("Management effectiveness study");
      await requestAllRecords(page, labels);
      await page.getByText("Request received.").waitFor();
      return mock.requestBodies.at(-1)!;
    }
    const scopesOf = (entry: { body: unknown }) => itemScopes(entry.body);
    const only = await submitWith([/Effectiveness Assessments/], "eff-only@example.invalid");
    assert.deepEqual(scopesOf(only), ["effectiveness:read"]);
    const all = await submitWith([/MPA Records/, /Spatial Boundaries/, /Ordinances/, /Effectiveness Assessments/], "eff-all@example.invalid");
    assert.deepEqual(scopesOf(all), ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read"]);
    const combo = await submitWith([/Ordinances/, /Effectiveness Assessments/], "eff-combo@example.invalid");
    assert.deepEqual(scopesOf(combo), ["ordinances:read", "effectiveness:read"]);
    const mpaOnly = await submitWith([/MPA Records/], "eff-mpa@example.invalid");
    assert.deepEqual(scopesOf(mpaOnly), ["mpas:read"], "unselected datasets are never sent");
    for (const entry of [only, all, combo, mpaOnly]) assert.equal(entry.headers["authorization"], undefined);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: Effectiveness access check, multi-page JSON download, repeat, Blob revoked, no token leaks", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    mock.total = 250;
    const { page, consoleLines, downloads, offOrigin } = await openPortal(browser, mock);
    await enterToken(page, base);
    await pick(page, "effectiveness-assessments");
    assert.equal(await page.locator("#rd-dataset option:checked").innerText(), "Effectiveness Assessments");
    await page.getByText(EFFECTIVENESS_NOTE).waitFor();
    await page.getByRole("button", { name: "Check access" }).click();
    await accessConfirmed(page);
    assert.equal(mock.seen.at(-1)!.url, `${API}/research/access/`, "no Effectiveness probe");

    const first = await readDownload(page, () => page.getByRole("button", { name: /Download Effectiveness Assessments/ }).click());
    assert.equal(first.name, `puerto-princesa-effectiveness-assessments-${new Date().toLocaleDateString("en-CA")}.json`);
    const parsed = JSON.parse(first.text);
    assert.deepEqual(Object.keys(parsed), ["dataset", "exported_at", "count", "results"]);
    assert.deepEqual([parsed.dataset, parsed.count, parsed.results.length], ["effectiveness-assessments", 250, 250]);
    assert.deepEqual(parsed.results[0], effectivenessRecord("id-0"), "the exported assessment deep-equals the API record");
    assert.deepEqual(parsed.results[249], effectivenessRecord("id-249"));
    for (const key of EFFECTIVENESS_KEYS) assert.ok(key in parsed.results[100], key);
    const exported = parsed.results[0] as { responses: unknown[]; result: { management_focus_scores: { iec: { percentage: number } } } };
    assert.equal(exported.responses.length, 48);
    assert.equal(exported.result.management_focus_scores.iec.percentage, 71.42857142857143, "percentage is not rounded");
    for (const forbidden of ["legal_effect", "evaluator", "reviewed_by", "submitted_by", "remarks", "latest"]) {
      assert.equal(first.text.includes(forbidden), false, forbidden);
    }
    await page.getByText(/Downloaded 250 effectiveness assessments as puerto-princesa-effectiveness-assessments-/).waitFor();

    const second = await readDownload(page, () => page.getByRole("button", { name: /Download Effectiveness Assessments/ }).click());
    assert.equal(JSON.parse(second.text).count, 250, "repeat download with the same token");

    const calls = mock.seen.filter((call) => call.url.includes("/research/effectiveness-assessments/"));
    assert.ok(calls.length >= 6, "two full 3-page downloads (no probe call any more)");
    assert.ok(calls.every((call) => call.auth === `Bearer ${TOKEN}`), "Bearer header on every page");
    assert.ok(calls.every((call) => !call.url.includes("ppcr_")));
    assert.deepEqual(offOrigin.filter((url) => !url.startsWith(API)), []);
    assert.equal(first.text.includes(TOKEN) || first.name.includes("ppcr"), false);
    const blobs = () => page.evaluate(() => (window as unknown as { __blobs: { created: string[]; revoked: string[] } }).__blobs);
    assert.equal((await blobs()).created.length, 2);
    await page.waitForTimeout(800);
    const after = await blobs();
    assert.deepEqual([...after.revoked].sort(), [...after.created].sort(), "every Blob URL is revoked");
    assert.equal(downloads.length, 2);
    assert.equal(await storageHolds(page, TOKEN), false);
    assert.equal(consoleLines.some((line) => line.includes(TOKEN)), false);

    // Ordinances and MPA Records downloads are unchanged.
    await pick(page, "ordinances");
    await page.getByRole("button", { name: "Check access" }).click();
    const ordinances = await readDownload(page, () => page.getByRole("button", { name: /Download Ordinances/ }).click());
    assert.equal(JSON.parse(ordinances.text).dataset, "ordinances");
    await pick(page, "mpa-records");
    await page.getByRole("button", { name: "Check access" }).click();
    const records = await readDownload(page, () => page.getByRole("button", { name: /Download MPA Records/ }).click());
    assert.equal(JSON.parse(records.text).dataset, "mpa-records");
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: Effectiveness errors are generic; empty means valid access and nothing is saved; blocked downloads leave nothing", { timeout: 240_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page, downloads, offOrigin } = await openPortal(browser, mock);
    const blobCount = () => page.evaluate(() => (window as unknown as { __blobs: { created: string[] } }).__blobs.created.length);

    await enterToken(page, base, `ppcr_000000000000_${"X".repeat(43)}`);
    await pick(page, "effectiveness-assessments");
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("This token isn't valid or is no longer active.").waitFor();
    await page.locator("#rd-token").fill(TOKEN);

    mock.scopes = ["mpas:read"];
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("Your approved access doesn't include this dataset.").waitFor();
    assert.equal(await page.getByRole("button", { name: /Download Effectiveness/ }).count(), 0, "no download offered without the scope");
    mock.scopes = ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read", "ecosystems:read"];

    mock.status = 429;
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("The service is busy.").waitFor();
    mock.status = 200;
    mock.status = 503;
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("The service had a problem.").waitFor();
    mock.status = 200;

    mock.failPage = { path: "/research/effectiveness-assessments/", page: 1, once: true };
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByRole("button", { name: /Download Effectiveness/ }).click();
    await page.getByText("Couldn't reach the server.").waitFor();

    // Valid access but no reviewed assessments yet (the live dev state): clear message on download, nothing saved.
    mock.total = 0;
    await page.getByRole("button", { name: /Download Effectiveness/ }).click();
    await page.getByText(EFFECTIVENESS_EMPTY).waitFor();
    assert.equal(downloads.length, 0, "an empty dataset saves no file");
    // Other datasets keep the generic empty message.
    await pick(page, "ordinances");
    await page.getByRole("button", { name: /Download Ordinances/ }).click();
    await page.getByText("no data is currently available for your access").waitFor();
    await pick(page, "effectiveness-assessments");
    mock.total = 250;

    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByRole("button", { name: /^Download / }).waitFor();
    const scenarios: Array<[string, Mock["mutate"]]> = [
      ["count changes between pages", (_p, n, body) => (n === 2 ? { ...body, count: 251 } : body)],
      ["duplicate ids", (_p, n, body) => (n === 2 ? { ...body, results: (body.results as Array<{ id: string }>).map((row, i) => (i === 0 ? { ...row, id: "id-0" } : row)) } : body)],
      ["count mismatch", (_p, _n, body) => ({ ...body, count: 300 })],
    ];
    for (const [label, mutate] of scenarios) {
      mock.mutate = mutate;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText(INCONSISTENT).waitFor();
      assert.equal(downloads.length, 0, `${label}: no download event`);
      assert.equal(await blobCount(), 0, `${label}: no Blob created`);
    }
    const malformed: Array<[string, Mock["mutate"]]> = [
      ["47 responses", (_p, _n, body) => ({ ...body, results: (body.results as Array<Record<string, unknown>>).map((row) => ({ ...row, responses: (row.responses as unknown[]).slice(0, 47) })) })],
      ["draft status", (_p, n, body) => (n === 2 ? { ...body, results: (body.results as Array<Record<string, unknown>>).map((row, i) => (i === 0 ? { ...row, status: "draft" } : row)) } : body)],
      ["missing result", (_p, _n, body) => ({ ...body, results: (body.results as Array<Record<string, unknown>>).map(({ result: _result, ...rest }) => rest) })],
      ["mpa without research_mpa_available", (_p, _n, body) => ({ ...body, results: (body.results as Array<Record<string, unknown>>).map((row) => ({ ...row, mpa: { id: "m", name: "n", date_established: "2010-01-01" } })) })],
    ];
    for (const [label, mutate] of malformed) {
      mock.mutate = mutate;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText("The service returned something unexpected.").waitFor();
      assert.equal(downloads.length, 0, `${label}: no download event`);
      assert.equal(await blobCount(), 0, `${label}: no Blob created`);
    }

    mock.mutate = undefined;
    const ok = await readDownload(page, () => page.getByRole("button", { name: /^Download / }).click());
    assert.equal(JSON.parse(ok.text).count, 250, "retry succeeds with the same token");

    for (const evil of [
      "https://evil.example/api/v1/research/effectiveness-assessments/?page=2",
      `${API}/research/ordinances/?page=2`,
      `${API}/admin/research-api-clients/?page=2&token=x`,
    ]) {
      mock.mutate = (_p, n, body) => (n === 1 ? { ...body, next: evil } : body);
      const before = mock.seen.length;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText("The service returned something unexpected.").waitFor();
      assert.equal(mock.seen.length - before, 1, "no follow-up request");
      assert.equal(offOrigin.some((url) => url.includes("evil.example")), false);
    }
    assert.equal(downloads.length, 1, "only the consistent download produced a file");
    assert.equal(await storageHolds(page, TOKEN), false);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

// ------------------------------------------------------------------ Ecosystems (Phase 7C)
const ECOSYSTEMS_NOTE = "Ecosystem areas are recorded values from verified baseline or monitoring records. They are not GIS-calculated MPA areas, legal declared areas or percentages.";
const ECOSYSTEMS_EMPTY = "Access confirmed, but no verified ecosystem records are currently available.";
const ECOSYSTEM_KEYS = ["id", "ecosystem_type", "record_kind", "observation_date", "area_value", "area_unit", "verified_at", "mpa"];
const ALL_SCOPES: Mock["scopes"] = ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read", "ecosystems:read", "incident-stats:read"];

test("request form: Ecosystems is selectable, nothing is left coming soon, and exact scopes are sent", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page } = await openPortal(browser, mock);
    await page.goto(`${base}/researchers/request`);
    await page.locator("#rr-name").waitFor();
    assert.equal(await page.getByRole("checkbox").count(), 6);
    assert.equal(await page.getByRole("checkbox", { disabled: true }).count(), 0, "no disabled/coming-soon dataset remains");
    assert.equal(await page.getByText(/coming soon/i).count(), 0);
    assert.equal(await page.getByRole("checkbox", { name: /Ecosystems/ }).isEnabled(), true);
    await page.getByText("Verified ecosystem baseline and monitoring records for Puerto Princesa MPAs, including recorded area values and observation dates where applicable.").waitFor();
    await page.getByText(ECOSYSTEMS_NOTE).waitFor();
    assert.deepEqual(await page.locator("label span.font-medium").allInnerTexts(), DATASET_LABELS, "exactly the six datasets, no raw incident dataset");

    async function submitWith(labels: RegExp[], email: string) {
      await page.goto(`${base}/researchers/request`);
      await page.locator("#rr-name").fill("Dr. Eco");
      await page.locator("#rr-email").fill(email);
      await page.locator("#rr-purpose").fill("Mangrove and seagrass study");
      await requestAllRecords(page, labels);
      await page.getByText("Request received.").waitFor();
      return mock.requestBodies.at(-1)!;
    }
    const scopesOf = (entry: { body: unknown }) => itemScopes(entry.body);
    const only = await submitWith([/Ecosystems/], "eco-only@example.invalid");
    assert.deepEqual(scopesOf(only), ["ecosystems:read"]);
    const all = await submitWith([/MPA Records/, /Spatial Boundaries/, /Ordinances/, /Effectiveness Assessments/, /Ecosystems/], "eco-all@example.invalid");
    assert.deepEqual(scopesOf(all), ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read", "ecosystems:read"]);
    const others = await submitWith([/Spatial Boundaries/, /Effectiveness Assessments/], "eco-others@example.invalid");
    assert.deepEqual(scopesOf(others), ["spatial:read", "effectiveness:read"], "existing scopes behave unchanged and Ecosystems is never added implicitly");
    for (const entry of [only, all, others]) assert.equal(entry.headers["authorization"], undefined);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: Ecosystems access check, multi-page JSON export unchanged, repeat, Blob revoked, no token or Admin JWT leaks", { timeout: 180_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    mock.total = 250;
    const { page, consoleLines, downloads, offOrigin } = await openPortal(browser, mock);
    // A real Admin session must never be used or refreshed for researcher data calls.
    await page.addInitScript(() => localStorage.setItem("mpa_auth_refresh", "admin-refresh-token-must-not-be-used"));
    const apiRequests: Array<{ url: string; method: string; auth: string | undefined; body: string | null }> = [];
    page.on("request", (request) => {
      if (request.url().startsWith(API)) apiRequests.push({ url: request.url(), method: request.method(), auth: request.headers()["authorization"], body: request.postData() });
    });
    await enterToken(page, base);
    const optionLabels = await page.locator("#rd-dataset option").allInnerTexts();
    assert.deepEqual(optionLabels, ["MPA Records", "Spatial Boundaries", "Ordinances", "Effectiveness Assessments", "Ecosystems", "Incident Statistics", "All available datasets (ZIP)"]);
    await pick(page, "ecosystems");
    await page.getByText(ECOSYSTEMS_NOTE).waitFor();
    await page.getByRole("button", { name: "Check access" }).click();
    await accessConfirmed(page);
    assert.equal(mock.seen.at(-1)!.url, `${API}/research/access/`, "no Ecosystems probe");

    const first = await readDownload(page, () => page.getByRole("button", { name: /Download Ecosystems/ }).click());
    assert.equal(first.name, `puerto-princesa-ecosystems-${new Date().toLocaleDateString("en-CA")}.json`);
    const parsed = JSON.parse(first.text);
    assert.deepEqual(Object.keys(parsed), ["dataset", "exported_at", "count", "results"]);
    assert.deepEqual([parsed.dataset, parsed.count, parsed.results.length], ["ecosystems", 250, 250]);
    assert.deepEqual(parsed.results[0], ecosystemRecord("id-0"), "the exported record deep-equals the API record");
    assert.deepEqual(parsed.results[249], ecosystemRecord("id-249"));
    assert.deepEqual(parsed.results.map((row: { id: string }) => row.id), Array.from({ length: 250 }, (_, i) => `id-${i}`), "API order is preserved");
    for (const key of ECOSYSTEM_KEYS) assert.ok(key in parsed.results[100], key);
    assert.ok(parsed.results.some((row: { record_kind: string; observation_date: unknown }) => row.record_kind === "baseline" && row.observation_date === null), "a null observation date is preserved");
    const byDate = new Map<string, number>();
    for (const row of parsed.results as Array<{ record_kind: string; observation_date: string | null; ecosystem_type: string }>) {
      if (row.record_kind === "monitoring" && row.observation_date) byDate.set(row.observation_date, (byDate.get(row.observation_date) ?? 0) + 1);
    }
    assert.ok([...byDate.values()].some((n) => n >= 2), "same-date monitoring records are preserved");
    assert.ok(parsed.results.some((row: { mpa: { research_mpa_available: boolean } }) => row.mpa.research_mpa_available === false), "the archived-MPA flag is preserved");
    assert.ok(parsed.results.every((row: { area_unit: string }) => row.area_unit === "hectares"));
    for (const forbidden of ["percent", "latest", "is_current", "source_reference", "source_document", "recorded_by", "verified_by", "notes", "legal_effect"]) {
      assert.equal(first.text.includes(forbidden), false, forbidden);
    }
    await page.getByText(/Downloaded 250 ecosystem records as puerto-princesa-ecosystems-/).waitFor();

    const second = await readDownload(page, () => page.getByRole("button", { name: /Download Ecosystems/ }).click());
    assert.equal(JSON.parse(second.text).count, 250, "repeat download with the same token");

    const calls = mock.seen.filter((call) => call.url.includes("/research/ecosystems/"));
    assert.ok(calls.length >= 6, "two full 3-page downloads (no probe call any more)");
    assert.ok(calls.every((call) => call.auth === `Bearer ${TOKEN}`), "Bearer header on every page");
    assert.ok(calls.every((call) => !call.url.includes("ppcr_")));
    assert.deepEqual(offOrigin.filter((url) => !url.startsWith(API)), []);
    assert.equal(first.text.includes(TOKEN) || first.name.includes("ppcr"), false);
    // The app shell may restore an Admin session at startup (the planted refresh token), but the two credentials never cross.
    const researchRequests = apiRequests.filter((request) => request.url.includes("/research/"));
    assert.ok(researchRequests.length >= 7);
    assert.ok(researchRequests.every((request) => request.auth === `Bearer ${TOKEN}`), "researcher calls carry only the Research token (never an Admin JWT)");
    const adminSide = apiRequests.filter((request) => !request.url.includes("/research/"));
    assert.ok(adminSide.every((request) => !request.url.includes("ppcr_") && !(request.auth ?? "").includes("ppcr_") && !(request.body ?? "").includes("ppcr_")), "the Research token is never sent to any non-Research endpoint");
    assert.ok(researchRequests.every((request) => !(request.auth ?? "").includes("admin-refresh") && !(request.body ?? "").includes("admin-refresh")), "the Admin refresh token is never used for Research calls");
    const blobs = () => page.evaluate(() => (window as unknown as { __blobs: { created: string[]; revoked: string[] } }).__blobs);
    assert.equal((await blobs()).created.length, 2);
    await page.waitForTimeout(800);
    const after = await blobs();
    assert.deepEqual([...after.revoked].sort(), [...after.created].sort(), "every Blob URL is revoked");
    assert.equal(downloads.length, 2);
    assert.equal(await storageHolds(page, TOKEN), false);
    assert.equal(consoleLines.some((line) => line.includes(TOKEN)), false);

    // The other four datasets still download unchanged.
    for (const [id, label, dataset] of [["mpa-records", /Download MPA Records/, "mpa-records"], ["ordinances", /Download Ordinances/, "ordinances"], ["effectiveness-assessments", /Download Effectiveness Assessments/, "effectiveness-assessments"]] as const) {
      await pick(page, id);
      await page.getByRole("button", { name: "Check access" }).click();
      const other = await readDownload(page, () => page.getByRole("button", { name: label }).click());
      assert.equal(JSON.parse(other.text).dataset, dataset);
    }
    await pick(page, "mpa-boundaries");
    await page.getByRole("button", { name: "Check access" }).click();
    const geo = await readDownload(page, () => page.getByRole("button", { name: /Download Spatial Boundaries/ }).click());
    assert.equal(JSON.parse(geo.text).type, "FeatureCollection");
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: Ecosystems errors are generic, empty means valid access and nothing is saved, blocked downloads leave nothing", { timeout: 260_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page, downloads, offOrigin } = await openPortal(browser, mock);
    const blobCount = () => page.evaluate(() => (window as unknown as { __blobs: { created: string[] } }).__blobs.created.length);

    await enterToken(page, base, `ppcr_000000000000_${"X".repeat(43)}`);
    await pick(page, "ecosystems");
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("This token isn't valid or is no longer active.").waitFor();
    await page.locator("#rd-token").fill(TOKEN);

    mock.scopes = ["mpas:read"];
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("Your approved access doesn't include this dataset.").waitFor();
    assert.equal(await page.getByRole("button", { name: /Download Ecosystems/ }).count(), 0, "no download offered without the scope");
    mock.scopes = ALL_SCOPES;

    mock.status = 429;
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("The service is busy.").waitFor();
    mock.status = 503;
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("The service had a problem.").waitFor();
    mock.status = 200;

    mock.failPage = { path: "/research/ecosystems/", page: 1, once: true };
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByRole("button", { name: /Download Ecosystems/ }).click();
    await page.getByText("Couldn't reach the server.").waitFor();

    // A malformed record fails closed (now on the download's first page).
    mock.mutate = (_p, _n, body) => ({ ...body, results: (body.results as Array<Record<string, unknown>>).map((row) => ({ ...row, record_kind: "latest" })) });
    await page.getByRole("button", { name: /Download Ecosystems/ }).click();
    await page.getByText("The service returned something unexpected.").waitFor();
    assert.equal(downloads.length, 0);
    mock.mutate = undefined;

    // Valid access but nothing verified yet (the live dev state): exact message on download, nothing saved.
    mock.total = 0;
    await page.getByRole("button", { name: /Download Ecosystems/ }).click();
    await page.getByText(ECOSYSTEMS_EMPTY).waitFor();
    assert.equal(downloads.length, 0);
    mock.total = 250;

    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByRole("button", { name: /^Download / }).waitFor();
    const scenarios: Array<[string, Mock["mutate"]]> = [
      ["count changes between pages", (_p, n, body) => (n === 2 ? { ...body, count: 251 } : body)],
      ["duplicate ids", (_p, n, body) => (n === 2 ? { ...body, results: (body.results as Array<{ id: string }>).map((row, i) => (i === 0 ? { ...row, id: "id-0" } : row)) } : body)],
      ["count mismatch", (_p, _n, body) => ({ ...body, count: 300 })],
    ];
    for (const [label, mutate] of scenarios) {
      mock.mutate = mutate;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText(INCONSISTENT).waitFor();
      assert.equal(downloads.length, 0, `${label}: no download event`);
      assert.equal(await blobCount(), 0, `${label}: no Blob created`);
    }
    const malformed: Array<[string, Mock["mutate"]]> = [
      ["invalid record_kind on page 1", (_p, n, body) => (n === 1 ? { ...body, results: (body.results as Array<Record<string, unknown>>).map((row, i) => (i === 0 ? { ...row, record_kind: "current" } : row)) } : body)],
      ["string area_value on a later page", (_p, n, body) => (n === 3 ? { ...body, results: (body.results as Array<Record<string, unknown>>).map((row, i) => (i === 0 ? { ...row, area_value: "18.4" } : row)) } : body)],
      ["missing mpa on a later page", (_p, n, body) => (n === 2 ? { ...body, results: (body.results as Array<Record<string, unknown>>).map(({ mpa: _mpa, ...rest }) => rest) } : body)],
      ["non-boolean research_mpa_available", (_p, n, body) => (n === 2 ? { ...body, results: (body.results as Array<Record<string, unknown>>).map((row) => ({ ...row, mpa: { ...(row.mpa as object), research_mpa_available: "yes" } })) } : body)],
    ];
    for (const [label, mutate] of malformed) {
      mock.mutate = mutate;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText("The service returned something unexpected.").waitFor();
      assert.equal(downloads.length, 0, `${label}: no download event`);
      assert.equal(await blobCount(), 0, `${label}: no Blob created`);
    }

    mock.mutate = undefined;
    const ok = await readDownload(page, () => page.getByRole("button", { name: /^Download / }).click());
    assert.equal(JSON.parse(ok.text).count, 250, "retry succeeds with the same token");

    for (const evil of [
      "https://evil.example/api/v1/research/ecosystems/?page=2",
      `${API}/research/ordinances/?page=2`,
      `${API}/research/ecosystems/?page=2&extra=1`,
      `${API}/admin/research-api-clients/?page=2&token=x`,
    ]) {
      mock.mutate = (_p, n, body) => (n === 1 ? { ...body, next: evil } : body);
      const before = mock.seen.length;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText("The service returned something unexpected.").waitFor();
      assert.equal(mock.seen.length - before, 1, "no follow-up request");
      assert.equal(offOrigin.some((url) => url.includes("evil.example")), false);
    }
    assert.equal(downloads.length, 1, "only the consistent download produced a file");
    assert.equal(await storageHolds(page, TOKEN), false);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

// ------------------------------------------------------------------ Incident Statistics (Phase 8B)
const DATASET_LABELS = ["MPA Records", "Spatial Boundaries", "Ordinances", "Effectiveness Assessments", "Ecosystems", "Incident Statistics"];
const STATS_NOTE = "Incident Statistics provides aggregated yearly counts from approved incident reports. It does not expose individual reports, exact locations, identities or free-text incident details. Incident statistics are observational indicators, not direct measures of ordinance effectiveness or compliance, and should not be interpreted by themselves as proof that an ordinance is effective or ineffective. Counts may also reflect patrol intensity, reporting behaviour and monitoring coverage.";
const STATS_DESCRIPTION = "Aggregated yearly incident statistics for Puerto Princesa MPAs, based on approved field incident reports. Individual reports, exact locations, identities and free-text incident details are not included.";
const STATS_EMPTY = "Access confirmed, but no research-visible incident statistics are currently available.";
const STATS_KEYS = ["id", "mpa", "year", "total_incidents", "breakdowns_suppressed", "by_severity", "by_resolution"];

test("request form: Incident Statistics is the sixth selectable dataset and exact scopes are sent", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page } = await openPortal(browser, mock);
    await page.goto(`${base}/researchers/request`);
    await page.locator("#rr-name").waitFor();
    assert.equal(await page.getByRole("checkbox").count(), 6);
    assert.equal(await page.getByRole("checkbox", { disabled: true }).count(), 0, "no disabled/coming-soon dataset remains");
    assert.equal(await page.getByText(/coming soon/i).count(), 0);
    assert.equal(await page.getByRole("checkbox", { name: /Incident Statistics/ }).count(), 1, "appears once");
    assert.equal(await page.getByRole("checkbox", { name: /Incident Statistics/ }).isEnabled(), true);
    assert.deepEqual(await page.locator("label span.font-medium").allInnerTexts(), DATASET_LABELS, "exactly the six datasets, no raw incident dataset");
    await page.getByText(STATS_DESCRIPTION).waitFor();
    await page.getByText(STATS_NOTE).waitFor();

    async function submitWith(labels: RegExp[], email: string) {
      await page.goto(`${base}/researchers/request`);
      await page.locator("#rr-name").fill("Dr. Stats");
      await page.locator("#rr-email").fill(email);
      await page.locator("#rr-purpose").fill("Incident frequency and management study");
      await requestAllRecords(page, labels);
      await page.getByText("Request received.").waitFor();
      return mock.requestBodies.at(-1)!;
    }
    const scopesOf = (entry: { body: unknown }) => itemScopes(entry.body);
    const only = await submitWith([/Incident Statistics/], "stats-only@example.invalid");
    assert.deepEqual(scopesOf(only), ["incident-stats:read"]);
    const all = await submitWith([/MPA Records/, /Spatial Boundaries/, /Ordinances/, /Effectiveness Assessments/, /Ecosystems/, /Incident Statistics/], "stats-all@example.invalid");
    assert.deepEqual(scopesOf(all), ["mpas:read", "spatial:read", "ordinances:read", "effectiveness:read", "ecosystems:read", "incident-stats:read"]);
    const others = await submitWith([/Ordinances/, /Ecosystems/], "stats-others@example.invalid");
    assert.deepEqual(scopesOf(others), ["ordinances:read", "ecosystems:read"], "existing scopes behave unchanged and Incident Statistics is never added implicitly");
    for (const entry of [only, all, others]) {
      assert.equal(entry.headers["authorization"], undefined);
      assert.equal(JSON.stringify(entry.body).includes("incidents:read"), false);
    }
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: Incident Statistics access check, multi-page JSON export unchanged, repeat, Blob revoked, no token or Admin JWT leaks", { timeout: 200_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    mock.total = 1;
    const { page, consoleLines, downloads, offOrigin } = await openPortal(browser, mock);
    await page.addInitScript(() => localStorage.setItem("mpa_auth_refresh", "admin-refresh-token-must-not-be-used"));
    const apiRequests: Array<{ url: string; auth: string | undefined; body: string | null }> = [];
    page.on("request", (request) => {
      if (request.url().startsWith(API)) apiRequests.push({ url: request.url(), auth: request.headers()["authorization"], body: request.postData() });
    });
    await enterToken(page, base);
    const optionLabels = await page.locator("#rd-dataset option").allInnerTexts();
    assert.deepEqual(optionLabels, ["MPA Records", "Spatial Boundaries", "Ordinances", "Effectiveness Assessments", "Ecosystems", "Incident Statistics", "All available datasets (ZIP)"]);
    await pick(page, "incident-statistics");
    await page.getByText(STATS_NOTE).waitFor();

    // One research-visible aggregate row: singular wording (the real dev state).
    await page.getByRole("button", { name: "Check access" }).click();
    await accessConfirmed(page);
    assert.equal(mock.seen.at(-1)!.url, `${API}/research/access/`, "no Incident Statistics probe");
    const single = await readDownload(page, () => page.getByRole("button", { name: /Download Incident Statistics/ }).click());
    assert.equal(single.name, `puerto-princesa-incident-statistics-${new Date().toLocaleDateString("en-CA")}.json`);
    const one = JSON.parse(single.text);
    assert.deepEqual([one.dataset, one.count, one.results.length], ["incident-statistics", 1, 1]);
    assert.deepEqual(one.results[0], incidentStatisticsRow("id-0"));
    assert.deepEqual([one.results[0].breakdowns_suppressed, one.results[0].by_severity, one.results[0].by_resolution], [false, severityBuckets(0), { resolved: 2, unresolved: 4, archived: 1 }]);
    await page.getByText(/^Downloaded 1 incident statistic record as puerto-princesa-incident-statistics-/).waitFor();

    // Many rows: plural wording, multiple pages, suppressed and unsuppressed rows.
    mock.total = 250;
    await page.getByRole("button", { name: "Check access" }).click();
    await accessConfirmed(page);
    const first = await readDownload(page, () => page.getByRole("button", { name: /Download Incident Statistics/ }).click());
    const parsed = JSON.parse(first.text);
    assert.deepEqual(Object.keys(parsed), ["dataset", "exported_at", "count", "results"]);
    assert.deepEqual([parsed.dataset, parsed.count, parsed.results.length], ["incident-statistics", 250, 250]);
    assert.deepEqual(parsed.results.map((row: { id: string }) => row.id), Array.from({ length: 250 }, (_, i) => `id-${i}`), "API order is preserved");
    for (const index of [0, 1, 3, 100, 249]) assert.deepEqual(parsed.results[index], incidentStatisticsRow(`id-${index}`), `row ${index} deep-equals the API row`);
    const suppressed = parsed.results.filter((row: { breakdowns_suppressed: boolean }) => row.breakdowns_suppressed);
    const open = parsed.results.filter((row: { breakdowns_suppressed: boolean }) => !row.breakdowns_suppressed);
    assert.ok(suppressed.length > 0 && open.length > 0, "both kinds of row are exported");
    assert.ok(suppressed.every((row: { by_severity: unknown; by_resolution: unknown }) => row.by_severity === null && row.by_resolution === null), "suppressed rows keep their null breakdowns");
    assert.ok(open.every((row: { by_severity: unknown[]; by_resolution: { archived: number } }) => row.by_severity.length === 5 && row.by_resolution.archived === 1), "unsuppressed breakdowns (incl. archived) are preserved");
    assert.ok(parsed.results.some((row: { mpa: { research_mpa_available: boolean } }) => row.mpa.research_mpa_available === false), "MPA availability is preserved");
    assert.ok(parsed.results.every((row: object) => JSON.stringify(Object.keys(row)) === JSON.stringify(STATS_KEYS)), "no added or removed fields");
    for (const forbidden of ["incident_id", "violation_type", "by_category", "by_cause", "coordinates", "latitude", "narrative", "reported_by", "reviewed_by", "priority", "report_source", "effectiveness_score", "compliance"]) {
      assert.equal(first.text.includes(forbidden), false, forbidden);
    }
    await page.getByText(/Downloaded 250 incident statistic records as puerto-princesa-incident-statistics-/).waitFor();
    const second = await readDownload(page, () => page.getByRole("button", { name: /Download Incident Statistics/ }).click());
    assert.equal(JSON.parse(second.text).count, 250, "repeat download with the same token");

    const calls = mock.seen.filter((call) => call.url.includes("/research/incident-statistics/"));
    assert.ok(calls.length >= 7, "a 1-page and two 3-page downloads (no probe calls any more)");
    assert.ok(calls.every((call) => call.auth === `Bearer ${TOKEN}`), "Bearer header on every page");
    assert.ok(calls.every((call) => !call.url.includes("ppcr_")));
    assert.deepEqual(offOrigin.filter((url) => !url.startsWith(API)), []);
    assert.equal(first.text.includes(TOKEN) || first.name.includes("ppcr"), false);
    const researchRequests = apiRequests.filter((request) => request.url.includes("/research/"));
    assert.ok(researchRequests.every((request) => request.auth === `Bearer ${TOKEN}`), "researcher calls carry only the Research token (never an Admin JWT)");
    assert.ok(apiRequests.filter((request) => !request.url.includes("/research/")).every((request) => !request.url.includes("ppcr_") && !(request.auth ?? "").includes("ppcr_") && !(request.body ?? "").includes("ppcr_")), "the Research token is never sent to a non-Research endpoint");
    assert.ok(researchRequests.every((request) => !(request.auth ?? "").includes("admin-refresh") && !(request.body ?? "").includes("admin-refresh")));
    const blobs = () => page.evaluate(() => (window as unknown as { __blobs: { created: string[]; revoked: string[] } }).__blobs);
    assert.equal((await blobs()).created.length, 3);
    await page.waitForTimeout(800);
    const after = await blobs();
    assert.deepEqual([...after.revoked].sort(), [...after.created].sort(), "every Blob URL is revoked");
    assert.equal(downloads.length, 3);
    assert.equal(await storageHolds(page, TOKEN), false);
    assert.equal(consoleLines.some((line) => line.includes(TOKEN)), false);

    // The other five datasets still download unchanged, with their existing (plural) wording.
    for (const [id, label, dataset] of [["mpa-records", /Download MPA Records/, "mpa-records"], ["ordinances", /Download Ordinances/, "ordinances"], ["effectiveness-assessments", /Download Effectiveness Assessments/, "effectiveness-assessments"], ["ecosystems", /Download Ecosystems/, "ecosystems"]] as const) {
      await pick(page, id);
      await page.getByRole("button", { name: "Check access" }).click();
      const other = await readDownload(page, () => page.getByRole("button", { name: label }).click());
      assert.equal(JSON.parse(other.text).dataset, dataset);
    }
    await pick(page, "mpa-boundaries");
    await page.getByRole("button", { name: "Check access" }).click();
    assert.equal(JSON.parse((await readDownload(page, () => page.getByRole("button", { name: /Download Spatial Boundaries/ }).click())).text).type, "FeatureCollection");
    mock.total = 1;
    await pick(page, "ordinances");
    await page.getByRole("button", { name: "Check access" }).click();
    await readDownload(page, () => page.getByRole("button", { name: /Download Ordinances/ }).click());
    await page.getByText(/Downloaded 1 ordinances as /).waitFor();
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: Incident Statistics errors are generic, empty means valid access and nothing is saved, blocked downloads leave nothing", { timeout: 280_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page, downloads, offOrigin } = await openPortal(browser, mock);
    const blobCount = () => page.evaluate(() => (window as unknown as { __blobs: { created: string[] } }).__blobs.created.length);
    const rowsOf = (body: Record<string, unknown>) => body.results as Array<Record<string, unknown>>;

    await enterToken(page, base, `ppcr_000000000000_${"X".repeat(43)}`);
    await pick(page, "incident-statistics");
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("This token isn't valid or is no longer active.").waitFor();
    await page.locator("#rd-token").fill(TOKEN);

    mock.scopes = ["mpas:read"];
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("Your approved access doesn't include this dataset.").waitFor();
    assert.equal(await page.getByRole("button", { name: /Download Incident Statistics/ }).count(), 0, "no download offered without the scope");
    mock.scopes = ALL_SCOPES;

    mock.status = 429;
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("The service is busy.").waitFor();
    mock.status = 503;
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("The service had a problem.").waitFor();
    mock.status = 200;

    mock.failPage = { path: "/research/incident-statistics/", page: 1, once: true };
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByRole("button", { name: /Download Incident Statistics/ }).click();
    await page.getByText("Couldn't reach the server.").waitFor();

    // A malformed row fails closed (suppressed flag without matching null breakdowns), now on the download.
    mock.mutate = (_p, _n, body) => ({ ...body, results: rowsOf(body).map((row) => ({ ...row, breakdowns_suppressed: !row.breakdowns_suppressed })) });
    await page.getByRole("button", { name: /Download Incident Statistics/ }).click();
    await page.getByText("The service returned something unexpected.").waitFor();
    assert.equal(downloads.length, 0);
    mock.mutate = undefined;

    // Valid access but no research-visible statistics: exact message on download, nothing saved.
    mock.total = 0;
    await page.getByRole("button", { name: /Download Incident Statistics/ }).click();
    await page.getByText(STATS_EMPTY).waitFor();
    assert.equal(downloads.length, 0);
    mock.total = 250;

    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByRole("button", { name: /^Download / }).waitFor();
    const scenarios: Array<[string, Mock["mutate"]]> = [
      ["count changes between pages", (_p, n, body) => (n === 2 ? { ...body, count: 251 } : body)],
      ["duplicate ids", (_p, n, body) => (n === 2 ? { ...body, results: rowsOf(body).map((row, i) => (i === 0 ? { ...row, id: "id-0" } : row)) } : body)],
      ["count mismatch", (_p, _n, body) => ({ ...body, count: 300 })],
    ];
    for (const [label, mutate] of scenarios) {
      mock.mutate = mutate;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText(INCONSISTENT).waitFor();
      assert.equal(downloads.length, 0, `${label}: no download event`);
      assert.equal(await blobCount(), 0, `${label}: no Blob created`);
    }
    const hit = (n: number, change: (row: Record<string, unknown>) => Record<string, unknown>): Mock["mutate"] =>
      (_p, page, body) => (page === n ? { ...body, results: rowsOf(body).map((row, i) => (i === 0 ? change(row) : row)) } : body);
    const malformed: Array<[string, Mock["mutate"]]> = [
      ["suppressed row that still carries a breakdown (page 1)", hit(1, (row) => ({ ...row, breakdowns_suppressed: true, by_severity: severityBuckets(0), by_resolution: { resolved: 0, unresolved: 0, archived: 0 } }))],
      ["unsuppressed row missing its breakdown (later page)", hit(3, (row) => ({ ...row, breakdowns_suppressed: false, by_severity: null, by_resolution: null }))],
      ["bad severity value (later page)", hit(2, (row) => ({ ...row, breakdowns_suppressed: false, by_severity: [{ severity: "severe", count: 1 }, ...severityBuckets(0).slice(1)], by_resolution: { resolved: 0, unresolved: 0, archived: 0 } }))],
      ["negative total (later page)", hit(2, (row) => ({ ...row, total_incidents: -1 }))],
      ["non-integer year (later page)", hit(2, (row) => ({ ...row, year: "2026" }))],
      ["missing mpa (later page)", hit(2, ({ mpa: _mpa, ...rest }) => rest)],
    ];
    for (const [label, mutate] of malformed) {
      mock.mutate = mutate;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText("The service returned something unexpected.").waitFor();
      assert.equal(downloads.length, 0, `${label}: no download event`);
      assert.equal(await blobCount(), 0, `${label}: no Blob created`);
    }

    mock.mutate = undefined;
    const ok = await readDownload(page, () => page.getByRole("button", { name: /^Download / }).click());
    assert.equal(JSON.parse(ok.text).count, 250, "retry succeeds with the same token");

    for (const evil of [
      "https://evil.example/api/v1/research/incident-statistics/?page=2",
      `${API}/research/ecosystems/?page=2`,
      `${API}/research/incident-statistics/?page=2&extra=1`,
      `${API}/admin/research-api-clients/?page=2&token=x`,
    ]) {
      mock.mutate = (_p, n, body) => (n === 1 ? { ...body, next: evil } : body);
      const before = mock.seen.length;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText("The service returned something unexpected.").waitFor();
      assert.equal(mock.seen.length - before, 1, "no follow-up request");
      assert.equal(offOrigin.some((url) => url.includes("evil.example")), false);
    }
    assert.equal(downloads.length, 1, "only the consistent download produced a file");
    assert.equal(await storageHolds(page, TOKEN), false);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

// ------------------------------------------------------------------ Excel export, format selection and "All available datasets"
async function readDownloadBytes(page: Page, click: () => Promise<void>) {
  const [download] = await Promise.all([page.waitForEvent("download"), click()]);
  const path = await download.path();
  const { readFile } = await import("node:fs/promises");
  return { name: download.suggestedFilename(), bytes: new Uint8Array(await readFile(path)) };
}

const sheetNames = (bytes: Uint8Array): string[] => {
  const parts = unzipSync(bytes);
  const workbook = strFromU8(parts["xl/workbook.xml"]);
  return [...workbook.matchAll(/<sheet name="([^"]*)"/g)].map((match) => match[1]);
};
const zipText = (bytes: Uint8Array) => Object.values(unzipSync(bytes)).map((part) => strFromU8(part)).join("\n");

test("data page: format select per dataset, Excel is the default, JSON/GeoJSON remain, Spatial keeps GeoJSON first", { timeout: 200_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    mock.total = 3;
    const { page, consoleLines, downloads, offOrigin } = await openPortal(browser, mock);
    await page.goto(`${base}/researchers/data`);
    await page.locator("#rd-token").fill(TOKEN);
    const formats = async () => page.locator("#rd-format option").allInnerTexts();

    assert.deepEqual(await page.locator("#rd-dataset option").allInnerTexts(), [...DATASET_LABELS, "All available datasets (ZIP)"]);
    assert.equal(await page.locator("#rd-dataset option", { hasText: "All available datasets" }).count(), 1, "appears exactly once");
    assert.equal(await page.locator("#rd-dataset").inputValue(), "mpa-records");
    assert.equal(await page.locator("#rd-format").inputValue(), "xlsx", "Excel is the default for tabular datasets");
    assert.deepEqual(await formats(), ["Excel (.xlsx)", "JSON"]);
    await page.locator("#rd-dataset").selectOption("mpa-boundaries");
    assert.equal(await page.locator("#rd-format").inputValue(), "geojson", "GeoJSON stays the primary spatial export");
    assert.deepEqual(await formats(), ["GeoJSON", "Excel — attributes only (no geometry)"]);
    assert.equal(await page.locator("#rd-format-note").count(), 0);
    await page.locator("#rd-format").selectOption("xlsx");
    await page.locator("#rd-format-note").waitFor();
    assert.match(await page.locator("#rd-format-note").innerText(), /boundary attributes only.*no usable geometry.*GeoJSON for GIS/);

    // Every tabular dataset: Excel by default (a real workbook with the expected sheets), JSON still available.
    const expectedSheets: Record<string, string[]> = {
      "mpa-records": ["MPAs", "About"],
      ordinances: ["Ordinances", "Dates", "Linked MPAs", "Declared Areas", "Rules", "Relationships", "Source Documents", "About"],
      "effectiveness-assessments": ["Assessments", "Level Scores", "Focus Scores", "Responses", "About"],
      ecosystems: ["Ecosystem Records", "About"],
      "incident-statistics": ["Incident Statistics", "Severity Breakdown", "Resolution Breakdown", "About"],
      "mpa-boundaries": ["Boundary Components", "About"],
    };
    const today = new Date().toLocaleDateString("en-CA");
    for (const [id, sheets] of Object.entries(expectedSheets)) {
      await page.locator("#rd-dataset").selectOption(id);
      if (id !== "mpa-boundaries") assert.equal(await page.locator("#rd-format").inputValue(), "xlsx", `${id}: Excel by default`);
      else await page.locator("#rd-format").selectOption("xlsx");
      await page.getByRole("button", { name: "Check access" }).click();
      const label = RESEARCH_DATASETS_LABEL[id];
      const file = await readDownloadBytes(page, () => page.getByRole("button", { name: new RegExp(`Download ${label} \\(Excel\\)`) }).click());
      assert.match(file.name, new RegExp(`^puerto-princesa-.*-${today}\\.xlsx$`), id);
      assert.deepEqual(sheetNames(file.bytes), sheets, `${id}: sheets`);
      const firstSheet = strFromU8(unzipSync(file.bytes)["xl/worksheets/sheet1.xml"]);
      if (id === "mpa-records") {
        for (const header of ["MPA Name", "Declared Legal Area (ha)", "Verified Boundary Available", "Calculated GIS Area (ha)", "Boundary Components", "Reference ID"]) assert.ok(firstSheet.includes(`>${header}<`), `MPAs sheet has "${header}"`);
        assert.equal(/coordinates|geometry|Polygon/.test(firstSheet), false, "no coordinates in the MPA workbook");
      }
      if (id === "ordinances") {
        assert.equal(sheetNames(file.bytes).some((name) => /section/i.test(name)), false, "no Sections sheet");
        assert.ok(firstSheet.includes(">Ordinance Number<") && firstSheet.includes(">Reference ID<"));
      }
      const all = zipText(file.bytes);
      assert.equal(all.includes(TOKEN) || all.includes("ppcr_"), false, `${id}: no token in the workbook`);
      assert.equal(/<f[ >]/.test(all), false, `${id}: no formulas`);
      assert.equal(await page.locator("#rd-format").count() === 1, true);
    }
    // The spatial workbook is attributes only: its data sheet has no geometry (the About sheet only explains that).
    const spatialFile = await readDownloadBytes(page, () => page.getByRole("button", { name: /Download Spatial Boundaries \(Excel\)/ }).click());
    assert.equal(/geometry|Polygon|coordinates/.test(strFromU8(unzipSync(spatialFile.bytes)["xl/worksheets/sheet1.xml"])), false);
    assert.match(strFromU8(unzipSync(spatialFile.bytes)["xl/worksheets/sheet2.xml"]), /no usable geometry/);

    // JSON / GeoJSON remain available and unchanged in shape.
    for (const [id, label, dataset] of [["mpa-records", /Download MPA Records \(JSON\)/, "mpa-records"], ["incident-statistics", /Download Incident Statistics \(JSON\)/, "incident-statistics"]] as const) {
      await pick(page, id);
      await page.getByRole("button", { name: "Check access" }).click();
      const other = await readDownload(page, () => page.getByRole("button", { name: label }).click());
      assert.equal(JSON.parse(other.text).dataset, dataset);
      assert.match(other.name, /\.json$/);
    }
    await pick(page, "mpa-boundaries");
    await page.getByRole("button", { name: "Check access" }).click();
    const geo = await readDownload(page, () => page.getByRole("button", { name: /Download Spatial Boundaries \(GeoJSON\)/ }).click());
    assert.equal(JSON.parse(geo.text).type, "FeatureCollection");
    assert.match(geo.name, /\.geojson$/);

    assert.equal(await storageHolds(page, TOKEN), false);
    assert.equal(consoleLines.some((line) => line.includes(TOKEN)), false);
    assert.deepEqual(offOrigin.filter((url) => !url.startsWith(API)), []);
    assert.ok(downloads.length >= 9);
    const blobs = await page.evaluate(() => (window as unknown as { __blobs: { created: string[]; revoked: string[] } }).__blobs);
    await page.waitForTimeout(800);
    const after = await page.evaluate(() => (window as unknown as { __blobs: { created: string[]; revoked: string[] } }).__blobs);
    assert.deepEqual([...after.revoked].sort(), [...after.created].sort(), "every Blob URL is revoked");
    assert.ok(blobs.created.length >= 9);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

const RESEARCH_DATASETS_LABEL: Record<string, string> = {
  "mpa-records": "MPA Records", "mpa-boundaries": "Spatial Boundaries", ordinances: "Ordinances",
  "effectiveness-assessments": "Effectiveness Assessments", ecosystems: "Ecosystems", "incident-statistics": "Incident Statistics",
};

test("data page: All available datasets builds one ZIP of what the token can read, skips the rest and records it in the manifest", { timeout: 220_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    mock.total = 120;
    mock.scopes = ["mpas:read", "ordinances:read", "incident-stats:read"];
    const { page, consoleLines, downloads, offOrigin } = await openPortal(browser, mock);
    const apiRequests: Array<{ url: string; auth: string | undefined; body: string | null }> = [];
    page.on("request", (request) => { if (request.url().startsWith(API)) apiRequests.push({ url: request.url(), auth: request.headers()["authorization"], body: request.postData() }); });
    await page.addInitScript(() => localStorage.setItem("mpa_auth_refresh", "admin-refresh-token-must-not-be-used"));
    await page.goto(`${base}/researchers/data`);
    await page.locator("#rd-token").fill(TOKEN);
    await page.locator("#rd-dataset").selectOption("all");
    assert.equal(await page.locator("#rd-format").count(), 0, "no per-dataset format for All");
    await page.locator("#rd-all-note").waitFor();
    await page.getByRole("button", { name: "Check access" }).click();
    await accessConfirmed(page);
    const overview = page.locator("[data-access-overview]");
    for (const id of ["mpa-boundaries", "effectiveness-assessments", "ecosystems"]) await overview.locator(`[data-access-dataset="${id}"]`).getByText("Not in your access").waitFor();
    for (const id of ["mpa-records", "ordinances", "incident-statistics"]) await overview.locator(`[data-access-dataset="${id}"]`).getByText("All eligible records").waitFor();
    assert.deepEqual(mock.seen.map((call) => call.url), [`${API}/research/access/`], "one access-summary call, no 1-row probes");

    const zip = await readDownloadBytes(page, () => page.getByRole("button", { name: "Download all available datasets (ZIP)" }).click());
    assert.equal(zip.name, `puerto-princesa-research-data-${new Date().toLocaleDateString("en-CA")}.zip`);
    const files = unzipSync(zip.bytes);
    assert.deepEqual(Object.keys(files).sort(), [
      "incident-statistics/incident-statistics.json", "incident-statistics/incident-statistics.xlsx", "manifest.json",
      "mpa-records/mpa-records.json", "mpa-records/mpa-records.xlsx", "ordinances/ordinances.json", "ordinances/ordinances.xlsx",
    ]);
    const manifest = JSON.parse(strFromU8(files["manifest.json"]));
    const byId = Object.fromEntries(manifest.datasets.map((entry: { id: string }) => [entry.id, entry]));
    assert.deepEqual(manifest.datasets.map((entry: { id: string }) => entry.id), ["mpa-records", "mpa-boundaries", "ordinances", "effectiveness-assessments", "ecosystems", "incident-statistics"]);
    assert.deepEqual(["mpa-records", "ordinances", "incident-statistics"].map((id) => [byId[id].status, byId[id].record_count]), [["included", 120], ["included", 120], ["included", 120]]);
    assert.deepEqual(["mpa-boundaries", "effectiveness-assessments", "ecosystems"].map((id) => [byId[id].status, byId[id].files.length, byId[id].note]), Array(3).fill(["not_included", 0, "Not included in this access."]));
    const stats = JSON.parse(strFromU8(files["incident-statistics/incident-statistics.json"]));
    assert.deepEqual(stats.results[0], incidentStatisticsRow("id-0"), "rows are unchanged in the package");
    assert.ok(stats.results.some((row: { breakdowns_suppressed: boolean; by_severity: unknown }) => row.breakdowns_suppressed && row.by_severity === null));
    assert.deepEqual(sheetNames(files["incident-statistics/incident-statistics.xlsx"]), ["Incident Statistics", "Severity Breakdown", "Resolution Breakdown", "About"]);
    await page.getByText(/^Downloaded puerto-princesa-research-data-.*\.zip\. Datasets with data: MPA Records, Ordinances, Incident Statistics\. Not included in your access: Spatial Boundaries, Effectiveness Assessments, Ecosystems\./).waitFor();

    // Security: the token is in no generated file, URL, storage or console, and only Research calls were made with it.
    const everything = `${strFromU8(files["manifest.json"])}\n${Object.entries(files).filter(([name]) => !name.endsWith("xlsx")).map(([, data]) => strFromU8(data)).join("\n")}\n${Object.entries(files).filter(([name]) => name.endsWith("xlsx")).map(([, data]) => zipText(data)).join("\n")}`;
    assert.equal(everything.includes(TOKEN) || everything.includes("ppcr_") || everything.includes(":read"), false);
    assert.equal(await storageHolds(page, TOKEN), false);
    assert.equal(consoleLines.some((line) => line.includes(TOKEN)), false);
    assert.deepEqual(offOrigin.filter((url) => !url.startsWith(API)), []);
    const research = apiRequests.filter((request) => request.url.includes("/research/"));
    assert.ok(research.every((request) => request.auth === `Bearer ${TOKEN}` && !request.url.includes("ppcr_")), "Bearer only, never in a URL");
    assert.ok(research.every((request) => !(request.auth ?? "").includes("admin-refresh")), "never an Admin JWT");
    assert.equal(downloads.length, 1);
    const blobs = () => page.evaluate(() => (window as unknown as { __blobs: { created: string[]; revoked: string[] } }).__blobs);
    await page.waitForTimeout(800);
    const after = await blobs();
    assert.equal(after.created.length, 1);
    assert.deepEqual(after.revoked, after.created, "the Blob URL is revoked");
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: All with everything authorized but empty yields a manifest-only ZIP; no access yields no file", { timeout: 200_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page, downloads } = await openPortal(browser, mock);
    const blobCount = () => page.evaluate(() => (window as unknown as { __blobs: { created: string[] } }).__blobs.created.length);
    await page.goto(`${base}/researchers/data`);
    await page.locator("#rd-token").fill(TOKEN);
    await page.locator("#rd-dataset").selectOption("all");

    // Every scope granted, every dataset empty (emptiness is reported after the package is built).
    mock.total = 0;
    await page.getByRole("button", { name: "Check access" }).click();
    await accessConfirmed(page);
    const zip = await readDownloadBytes(page, () => page.getByRole("button", { name: "Download all available datasets (ZIP)" }).click());
    const files = unzipSync(zip.bytes);
    assert.deepEqual(Object.keys(files), ["manifest.json"]);
    const manifest = JSON.parse(strFromU8(files["manifest.json"]));
    assert.ok(manifest.datasets.every((entry: { status: string; record_count: number; files: unknown[] }) => entry.status === "empty" && entry.record_count === 0 && entry.files.length === 0));
    assert.equal(downloads.length, 1);
    await page.getByText("None of the datasets you can read has any records. Authorized but empty: MPA Records, Spatial Boundaries, Ordinances, Effectiveness Assessments, Ecosystems, Incident Statistics.", { exact: false }).waitFor();

    // No scope at all: the usual no-access message and no file.
    mock.scopes = [];
    mock.total = 120;
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("Your approved access doesn't include this dataset.").waitFor();
    assert.equal(await page.getByRole("button", { name: /Download all available datasets/ }).count(), 0);
    assert.equal(downloads.length, 1);
    assert.equal(await blobCount(), 1);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: a failure in any included dataset aborts the whole package with no file or Blob", { timeout: 260_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    mock.total = 120;
    const { page, downloads, offOrigin } = await openPortal(browser, mock);
    const blobCount = () => page.evaluate(() => (window as unknown as { __blobs: { created: string[] } }).__blobs.created.length);
    await page.goto(`${base}/researchers/data`);
    await page.locator("#rd-token").fill(TOKEN);
    await page.locator("#rd-dataset").selectOption("all");
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByRole("button", { name: "Download all available datasets (ZIP)" }).waitFor();

    const scenarios: Array<[string, () => void, string]> = [
      ["malformed row in a later dataset", () => { mock.mutate = (path, n, body) => (path.includes("/research/incident-statistics") && n === 2 ? { ...body, results: (body.results as Array<Record<string, unknown>>).map((row) => ({ ...row, year: "2026" })) } : body); }, "The service returned something unexpected."],
      ["duplicate ids in a dataset", () => { mock.mutate = (path, n, body) => (path.includes("/research/ordinances") && n === 2 ? { ...body, results: (body.results as Array<{ id: string }>).map((row, i) => (i === 0 ? { ...row, id: "id-0" } : row)) } : body); }, "The dataset changed while it was being prepared. Please try the download again."],
      ["count changes between pages", () => { mock.mutate = (path, n, body) => (path.includes("/research/mpas/") && n === 2 ? { ...body, count: 999 } : body); }, "The dataset changed while it was being prepared. Please try the download again."],
      ["tampered next link", () => { mock.mutate = (path, n, body) => (path.includes("/research/effectiveness") && n === 1 ? { ...body, next: "https://evil.example/api/v1/research/effectiveness-assessments/?page=2" } : body); }, "The service returned something unexpected."],
    ];
    for (const [label, arm, message] of scenarios) {
      mock.mutate = undefined;
      arm();
      await page.getByRole("button", { name: "Download all available datasets (ZIP)" }).click();
      await page.getByText(message).waitFor();
      assert.equal(downloads.length, 0, `${label}: no download event`);
      assert.equal(await blobCount(), 0, `${label}: no Blob created`);
    }
    assert.equal(offOrigin.some((url) => url.includes("evil.example")), false, "a tampered link is never followed");

    // A dropped connection mid-package.
    mock.mutate = undefined;
    mock.failPage = { path: "/research/ordinances/", page: 2, once: true };
    await page.getByRole("button", { name: "Download all available datasets (ZIP)" }).click();
    await page.getByText("Couldn't reach the server.").waitFor();
    assert.equal(downloads.length, 0);
    assert.equal(await blobCount(), 0);

    // Retrying with the same token and healthy data succeeds.
    const zip = await readDownloadBytes(page, () => page.getByRole("button", { name: "Download all available datasets (ZIP)" }).click());
    assert.ok(Object.keys(unzipSync(zip.bytes)).includes("manifest.json"));
    assert.equal(downloads.length, 1);
    assert.equal(await storageHolds(page, TOKEN), false);
  } finally {
    await browser?.close();
    await vite.close();
  }
});
