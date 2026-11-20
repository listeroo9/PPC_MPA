/**
 * Phase 2C-G1: REAL Researcher API integration (no mocked API) against an ISOLATED rehearsal backend.
 *
 * Prerequisites (all supplied by the operator, never defaults):
 *   G1_API_URL        e.g. http://127.0.0.1:8016/api/v1 — a Django backend whose DB_NAME is a rehearsal database
 *   G1_VITE_PORT      port for this script's own Vite dev server (must be in that backend's CORS_ALLOWED_ORIGINS)
 *   G1_FIXTURES       JSON written by the rehearsal seeding script (ids + minted dashboard refresh tokens)
 *   G1_SERVER_LOG     the backend's stdout (console email backend), used only to read the claim link fragment
 *   G1_SQL_HELPER     command that runs psql against the REHEARSAL database (for eligibility changes)
 *
 * The browser may talk ONLY to the Vite origin and G1_API_URL: any other request is aborted and fails the run.
 * Secrets (claim, status code, tokens) are never printed.
 * Run: node --experimental-strip-types src/app/test-utils/phase2cLiveIntegration.ts
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { createServer } from "vite";
import "./publicWelcomeOff.ts";
import { REFRESH_TOKEN_STORAGE_KEY, WELCOME_SEEN_STORAGE_KEY } from "../api/tokenStore.ts";

const need = (key: string): string => {
  const value = process.env[key];
  if (!value) throw new Error(`Missing environment variable ${key}`);
  return value;
};

const API = need("G1_API_URL").replace(/\/+$/, "");
const API_ORIGIN = new URL(API).origin;
const VITE_PORT = Number(need("G1_VITE_PORT"));
const FIX = JSON.parse(readFileSync(need("G1_FIXTURES"), "utf8")) as {
  admin_id: string; staff_id: string; mpas: Record<"A" | "B" | "C", string>; ordinances: Record<"X" | "Y" | "Z", string>;
  admin_browser_refresh: string; admin_rest_refresh: string; staff_rest_refresh: string;
};
const SQL_HELPER = need("G1_SQL_HELPER").split("|");
process.env.VITE_API_BASE_URL = API; // the app's API base: the rehearsal backend, never the dev one

const results: string[] = [];
const step = (label: string) => { results.push(label); console.log(`[g1] ok ${results.length}: ${label}`); };

function sql(statement: string): string {
  const [command, ...args] = SQL_HELPER;
  return execFileSync(command, [...args, "-At", "-c", statement], { encoding: "utf8" }).trim();
}

// ---------------------------------------------------------------- real HTTP helpers
class Session {
  private access = "";
  private expires = 0;
  private refresh: string;
  constructor(refresh: string) { this.refresh = refresh; }
  private async token() {
    if (Date.now() < this.expires) return this.access;
    const response = await fetch(`${API}/auth/refresh/`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh: this.refresh }) });
    assert.equal(response.status, 200, `session refresh failed (${response.status})`);
    const body = await response.json() as { access: string; refresh?: string };
    this.access = body.access;
    this.refresh = body.refresh ?? this.refresh;
    this.expires = Date.now() + 4 * 60_000;
    return this.access;
  }
  async bearer() { return this.token(); }
  async call(method: string, path: string, body?: unknown) {
    const response = await fetch(`${API}${path}`, {
      method, headers: { Authorization: `Bearer ${await this.token()}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, json: text ? JSON.parse(text) : null };
  }
}

async function research(token: string, path: string, init: RequestInit = {}) {
  const response = await fetch(`${API}/research${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
  const text = await response.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  return { status: response.status, json, text };
}

async function publicPost(path: string, body: unknown) {
  const response = await fetch(`${API}/public/research-access/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null, headers: response.headers };
}

/** Every page of a research list, following the server's own next links (which must stay on the API). */
async function allRows(token: string, path: string): Promise<any[]> {
  const rows: any[] = [];
  let url: string | null = `${API}/research${path}${path.includes("?") ? "&" : "?"}page_size=100`;
  for (let guard = 0; url && guard < 50; guard += 1) {
    assert.ok(url.startsWith(API), "next links stay on the Research API");
    const response: Response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200, `${path}: ${response.status}`);
    const body: any = await response.json();
    rows.push(...(body.results ?? body.features));
    url = body.next;
  }
  return rows;
}

const mpaOf = (scope: string, row: any): string => (scope === "mpas:read" ? row.id : scope === "spatial:read" ? row.properties?.mpa_id ?? row.properties?.mpa?.id : row.mpa?.id);

function newestClaimSecret(after: number): string {
  const log = readFileSync(need("G1_SERVER_LOG"), "utf8").slice(after);
  const matches = [...log.matchAll(/#(ppcc_[0-9a-f]{12}_[A-Za-z0-9_-]{43})/g)];
  assert.ok(matches.length > 0, "the approval email (console backend) carries a claim link");
  return matches.at(-1)![1];
}
const logSize = () => readFileSync(need("G1_SERVER_LOG"), "utf8").length;

// ---------------------------------------------------------------- browser helpers
const foreign: string[] = [];
async function isolate(context: BrowserContext, base: string) {
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(base) || url.startsWith(API_ORIGIN) || url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
    foreign.push(url);
    return route.abort();
  });
}

async function researcherContext(browser: Browser, base: string) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
  await isolate(context, base);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  return { context, page };
}

async function adminContext(browser: Browser, base: string, refresh: string) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  await context.addInitScript((seed) => {
    try {
      if (sessionStorage.getItem(seed.refreshKey) === null) sessionStorage.setItem(seed.refreshKey, seed.token);
      if (sessionStorage.getItem(seed.welcomeKey) === null) sessionStorage.setItem(seed.welcomeKey, "1");
    } catch { /* ignore */ }
  }, { refreshKey: REFRESH_TOKEN_STORAGE_KEY, welcomeKey: WELCOME_SEEN_STORAGE_KEY, token: refresh });
  await isolate(context, base);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  return { context, page };
}

async function download(page: Page, click: () => Promise<void>) {
  const [file] = await Promise.all([page.waitForEvent("download"), click()]);
  return { name: file.suggestedFilename(), bytes: new Uint8Array(readFileSync((await file.path())!)) };
}

// ================================================================ run
const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: VITE_PORT, strictPort: true } });
await vite.listen();
const BASE = `http://127.0.0.1:${VITE_PORT}`;
const browser = await chromium.launch({ headless: true });
const admin = new Session(FIX.admin_rest_refresh);
const staff = new Session(FIX.staff_rest_refresh);
const { A, B, C } = FIX.mpas;
const { X, Y, Z } = FIX.ordinances;

try {
  // ------------------------------------------------------------ 0. public catalog disclosure
  const definitions = await (await fetch(`${API}/public/research-access/catalog/`)).json() as { datasets: Array<{ scope: string; direct_selection: boolean }> };
  const directSelection = Object.fromEntries(definitions.datasets.map((d) => [d.scope, d.direct_selection]));
  assert.equal(directSelection["ordinances:read"], false, "ordinance listing is disabled by default");
  assert.equal(directSelection["mpas:read"], true);
  assert.equal((await fetch(`${API}/public/research-access/catalog/?dataset=ordinances:read`)).status, 404, "no public ordinance list");
  const catalogMpas = await (await fetch(`${API}/public/research-access/catalog/?dataset=mpas:read&page_size=100`)).json() as { results: Array<Record<string, unknown>> };
  for (const row of catalogMpas.results) assert.deepEqual(Object.keys(row).sort(), ["barangay", "id", "mpa_type", "name"], "catalog rows carry public labels only");
  assert.ok([A, B, C].every((id) => catalogMpas.results.some((row) => row.id === id)), "the public-map MPAs are listed");
  step("public catalog: MPAs listed with public labels only; ordinances not listed (disabled by default)");

  // ------------------------------------------------------------ 1-5. researcher builds and sends the request
  const researcher = await researcherContext(browser, BASE);
  let page = researcher.page;
  await page.goto(`${BASE}/researchers/request`);
  await page.locator("#rr-name").fill("G1 Rehearsal Researcher");
  await page.locator("#rr-email").fill("g1-researcher@example.invalid");
  await page.locator("#rr-purpose").fill("Phase 2C-G1 rehearsal: independent dataset and record selection");
  await page.getByRole("checkbox", { name: /MPA Records/ }).check();
  const mpaEditor = page.locator('[data-item-editor="mpas:read"]');
  await mpaEditor.getByRole("radio", { name: /^Several records/ }).check();
  await mpaEditor.getByLabel(/^Search/).fill("G1-");
  await mpaEditor.getByRole("checkbox", { name: /^MPA G1-A/ }).check();
  await mpaEditor.getByRole("checkbox", { name: /^MPA G1-B/ }).check();
  await page.getByRole("checkbox", { name: /Ecosystems/ }).check();
  const ecoEditor = page.locator('[data-item-editor="ecosystems:read"]');
  await ecoEditor.getByRole("radio", { name: /^One record/ }).check();
  await ecoEditor.getByLabel(/^Search/).fill("G1-C");
  await ecoEditor.getByRole("radio", { name: /^MPA G1-C/ }).check();
  await page.getByRole("checkbox", { name: /Ordinances/ }).check();
  const ordEditor = page.locator('[data-item-editor="ordinances:read"]');
  assert.equal(await ordEditor.getByRole("radio", { name: /^One record/ }).count(), 0, "no ordinance picker while listing is disabled");
  await ordEditor.getByRole("radio", { name: /Describe it/ }).check();
  await ordEditor.getByLabel("Describe the records you need").fill("The ordinance that establishes the G1-B reserve");
  await page.getByRole("checkbox", { name: /Spatial Boundaries/ }).check();
  await page.locator('[data-item-editor="spatial:read"]').getByRole("radio", { name: /^All eligible records/ }).check();
  await page.getByRole("checkbox", { name: /Incident Statistics/ }).check();
  await page.locator('[data-item-editor="incident-stats:read"]').getByRole("radio", { name: /^All eligible records/ }).check();
  await page.getByRole("button", { name: "Review request" }).click();
  await page.getByRole("button", { name: "Send request" }).click();
  const reference = await page.locator("#rr-reference").inputValue();
  const statusCode = await page.locator("#rr-status-code").inputValue();
  assert.match(reference, /^[0-9a-f-]{36}$/);
  assert.match(statusCode, /^ppcs_[0-9a-f]{12}_/);
  assert.equal(page.url().includes("ppcs_"), false);
  step("researcher: five datasets with independent selected / one / described / all choices; reference + one-time status code shown");

  const stored = await admin.call("GET", `/admin/research-access-requests/${reference}/`);
  assert.equal(stored.status, 200);
  const items = Object.fromEntries((stored.json.items as any[]).map((item) => [item.scope, item]));
  assert.deepEqual(Object.keys(items).sort(), ["ecosystems:read", "incident-stats:read", "mpas:read", "ordinances:read", "spatial:read"]);
  assert.deepEqual([items["mpas:read"].target_mode, items["mpas:read"].targets.map((t: any) => t.id).sort()], ["selected", [A, B].sort()]);
  assert.deepEqual([items["ecosystems:read"].target_mode, items["ecosystems:read"].targets.map((t: any) => t.id)], ["selected", [C]]);
  assert.deepEqual([items["ordinances:read"].target_mode, items["ordinances:read"].targets], ["assisted", []]);
  assert.equal(items["spatial:read"].target_mode, "all");
  step("backend stored one item per dataset with its own target list (real HTTP)");

  // ------------------------------------------------------------ 6-7. Admin partial approval + matching (real UI)
  const adm = await adminContext(browser, BASE, FIX.admin_browser_refresh);
  await adm.page.goto(`${BASE}/dashboard/research-data-requests/${reference}`);
  const dialog = adm.page.getByRole("dialog", { name: "Request from G1 Rehearsal Researcher" });
  await dialog.locator("[data-request-items]").waitFor();
  await dialog.getByRole("button", { name: "Approve…" }).click();
  await dialog.locator('[data-decision-panel="mpas:read"]').getByRole("checkbox", { name: /MPA G1-B/ }).uncheck();
  await dialog.locator('[data-decision-panel="incident-stats:read"]').getByRole("radio", { name: "Reject this dataset" }).check();
  const ord = dialog.locator('[data-decision-panel="ordinances:read"]');
  await ord.locator("[data-linked-mpa-finder] summary").click();
  await ord.locator("[data-linked-mpa-finder]").getByLabel(/^Search/).fill("G1-B");
  await ord.locator("[data-linked-mpa-finder]").getByRole("radio", { name: /^MPA G1-B/ }).check();
  await ord.getByRole("checkbox", { name: /ORD-G1-Y/ }).check();
  await ord.getByLabel("Matching note").fill("G1-Y is the establishing ordinance of reserve G1-B");
  await dialog.getByRole("button", { name: "Review decision" }).click();
  await dialog.locator("[data-approval-summary]").waitFor();
  const mark = logSize();
  await dialog.getByRole("button", { name: "Approve and email claim link" }).click();
  await dialog.getByText("Approved. A one-time claim link was emailed to the researcher.").waitFor();
  const claimSecret = newestClaimSecret(mark);
  step("Admin (real UI): narrowed MPA records to G1-A, rejected incident statistics, matched ordinance G1-Y via the linked-MPA filter with a note");

  // Researcher status page (real UI): partial approval + confirmation required.
  await page.goto(`${BASE}/researchers/request-status`);
  await page.locator("#rs-reference").fill(reference);
  await page.locator("#rs-code").fill(statusCode);
  await page.getByRole("button", { name: "Check status" }).click();
  const statusBox = page.locator("[data-status-result]");
  await statusBox.locator("[data-partial-approval]").waitFor();
  await statusBox.locator("[data-confirmation-required]").waitFor();
  assert.equal(await statusBox.locator("[data-current-access]").getAttribute("data-current-access"), "awaiting_confirmation");
  assert.equal(await statusBox.locator('[data-status-item="incident-stats:read"]').getByText("Not approved").count(), 1);
  step("status page (real): Partly approved, incident statistics not approved, confirmation required");

  // ------------------------------------------------------------ 8-9. preview, confirmation, credential
  const refused = await publicPost("claims/redeem/", { claim: claimSecret });
  assert.deepEqual([refused.status, refused.json.code], [400, "confirmation_required"], "no credential without confirmation");
  const before = await admin.call("GET", "/admin/research-api-clients/?page_size=100");
  await page.goto(`${BASE}/research/claim#${claimSecret}`);
  await page.locator("[data-claim-preview]").waitFor();
  assert.equal(await page.locator('[data-preview-target="matched_by_admin"]').count(), 1);
  assert.equal(await page.getByRole("button", { name: "Claim my access", exact: true }).count(), 0, "no plain claim while confirmation is required");
  await page.getByRole("button", { name: "Accept matched records and claim my access" }).click();
  const token = await page.locator("#research-claim-token").inputValue();
  assert.match(token, /^ppcr_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
  await page.getByRole("button", { name: "Done" }).click();
  const afterClaim = await admin.call("GET", "/admin/research-api-clients/?page_size=100");
  assert.equal(afterClaim.json.count, before.json.count + 1, "exactly one credential issued, after acceptance");
  step("claim (real UI): preview showed the matched record; plain redeem refused (400 confirmation_required); credential issued only after acceptance");

  // ------------------------------------------------------------ 10. what the token can read (all six datasets, real HTTP)
  const summary = await research(token, "/access/");
  assert.equal(summary.status, 200);
  const granted = Object.fromEntries(summary.json.datasets.map((d: any) => [d.scope, d]));
  assert.deepEqual(Object.keys(granted).sort(), ["ecosystems:read", "mpas:read", "ordinances:read", "spatial:read"]);
  assert.deepEqual(granted["mpas:read"].targets.map((t: any) => t.id), [A]);
  assert.deepEqual(granted["ordinances:read"].targets.map((t: any) => t.id), [Y]);
  assert.equal("targets" in granted["spatial:read"], false, "an all grant lists no records");
  assert.deepEqual((await allRows(token, "/mpas/")).map((row) => row.id), [A], "MPA records: only the approved G1-A");
  assert.deepEqual([...new Set((await allRows(token, "/ecosystems/")).map((row) => row.mpa.id))], [C], "ecosystems: own target list (G1-C), independent of MPA records");
  assert.deepEqual((await allRows(token, "/ordinances/")).map((row) => row.id), [Y], "ordinances: only the matched G1-Y");
  const ordY = (await research(token, `/ordinances/${Y}/`)).json;
  assert.ok(ordY.mpas.some((m: any) => m.id === B), "the nested MPA label is present");
  assert.equal((await research(token, `/mpas/${B}/`)).status, 404, "a nested MPA reference grants nothing");
  for (const scope of ["effectiveness-assessments/", "incident-statistics/"]) assert.equal((await research(token, `/${scope}`)).status, 403, `${scope}: not granted -> 403`);
  const notFound = await research(token, `/mpas/${B}/`);
  const missing = await research(token, `/mpas/${crypto.randomUUID()}/`);
  assert.deepEqual([notFound.status, notFound.text], [missing.status, missing.text], "out-of-grant detail is indistinguishable from a missing record");
  assert.equal((await research(token, `/ordinances/${X}/`)).status, 404);
  step("token: exactly MPA G1-A, ecosystems G1-C, ordinance G1-Y, all eligible boundaries; effectiveness + incident stats 403; out-of-grant 404 identical to missing");

  // Filters / pagination / GeoJSON / writes / cross-authentication
  assert.equal((await research(token, `/mpas/?mpa=${B}`)).json.count, 0, "a filter outside the grant matches nothing");
  assert.equal((await research(token, `/mpas/?mpa=${A}`)).json.count, 1);
  assert.equal((await research(token, "/mpas/?mpa=not-a-uuid")).status, 400);
  assert.equal((await research(token, `/mpas/?ordinance=${Y}`)).status, 400, "wrong-kind filter");
  assert.equal((await research(token, `/mpas/?mpa=${A}&mpa=${B}`)).status, 400, "repeated filter");
  assert.equal((await research(token, `/mpas/?page=2&page_size=1`)).status, 404, "no page beyond the grant");
  assert.equal((await research(token, `/mpas/?token=x`)).status, 400, "credential-like query parameter refused");
  // GeoJSON: numberMatched counts COMPONENT features of the authorized MPAs only.
  const eligibleSpatial = new Set(sql("select m.mpa_id from mpas m where m.deleted_at is null and m.status = 'active' and m.archived_at is null and exists (select 1 from mpa_spatial_components c join mpa_component_boundary_versions v on v.spatial_component_id = c.spatial_component_id where c.mpa_id = m.mpa_id and v.status = 'current' and v.verification_status = 'verified')").split(String.fromCharCode(10)).map((line) => line.trim()).filter(Boolean));
  const geoFirst = await research(token, "/mpas.geojson?page_size=100");
  const geoFeatures = await allRows(token, "/mpas.geojson");
  assert.equal(geoFirst.json.numberMatched, geoFeatures.length, "numberMatched equals the features actually served");
  assert.ok(geoFeatures.every((f: any) => eligibleSpatial.has(f.properties.mpa_id)), "every feature belongs to a spatially eligible MPA");
  const spatialA = await admin.call("POST", "/admin/research-api-clients/", {
    name: "G1 spatial A", organization: "G1 Lab", contact_email: "g1-lab@example.invalid", purpose: "G1 numberMatched check",
    items: [{ scope: "spatial:read", target_mode: "selected", target_ids: [A] }],
  });
  assert.equal(spatialA.status, 201);
  const geoOnlyA = await allRows(spatialA.json.credential, "/mpas.geojson");
  const geoOnlyAFirst = await research(spatialA.json.credential, "/mpas.geojson");
  assert.ok(geoOnlyA.length >= 1 && geoOnlyA.every((f: any) => f.properties.mpa_id === A), "a selected spatial grant serves only its MPA");
  assert.equal(geoOnlyAFirst.json.numberMatched, geoOnlyA.length, "numberMatched reveals only the authorized count");
  assert.equal((await research(spatialA.json.credential, "/mpas/")).status, 403, "spatial access does not grant MPA records");
  assert.equal((await research(spatialA.json.credential, `/mpas/${B}/boundary.geojson`)).status, 404, "boundary of an MPA outside the spatial grant: 404");
  assert.equal((await research(spatialA.json.credential, `/mpas/${A}/boundary.geojson`)).status, 200, "boundary routes use the SPATIAL grant");
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal((await research(token, "/mpas/", { method })).status, 405, `${method} is not available`);
  for (const path of ["/admin/research-api-clients/", "/admin/research-access-requests/", "/auth/me/"]) {
    const response = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.ok([401, 403].includes(response.status), `${path}: research token refused (${response.status})`);
  }
  assert.equal((await research(await admin.bearer(), "/mpas/")).status, 401, "a dashboard JWT cannot read research data");
  assert.equal((await staff.call("GET", "/admin/research-api-clients/")).status, 403, "Staff cannot open credential management");
  step("filters only narrow, bad filters 400, pagination bounded, GeoJSON numberMatched within the authorized set, no writes (405), no cross-authentication either way, Staff 403");

  // ------------------------------------------------------------ 11. target-aware downloads and ZIP (real UI)
  await page.goto(`${BASE}/researchers/data`);
  await page.locator("#rd-token").fill(token);
  await page.getByRole("button", { name: "Check access" }).click();
  await page.locator("[data-access-overview]").getByText("Access confirmed.").waitFor();
  assert.equal(await page.locator('[data-access-dataset="incident-statistics"]').getByText("Not in your access").count(), 1);
  await page.locator("#rd-dataset").selectOption("mpa-records");
  await page.locator("#rd-format").selectOption("json");
  await page.locator("#rd-filter").selectOption(A);
  const filtered = await download(page, () => page.getByRole("button", { name: "Download MPA Records (JSON)" }).click());
  assert.match(filtered.name, /-filtered-/);
  assert.deepEqual(JSON.parse(strFromU8(filtered.bytes)).results.map((row: any) => row.id), [A]);
  await page.locator("#rd-dataset").selectOption("all");
  const zip = await download(page, () => page.getByRole("button", { name: "Download all available datasets (ZIP)" }).click());
  const files = unzipSync(zip.bytes);
  const manifest = JSON.parse(strFromU8(files["manifest.json"]));
  const byId = Object.fromEntries(manifest.datasets.map((d: any) => [d.id, d]));
  assert.deepEqual(byId["mpa-records"].record_scope.records.map((r: any) => r.id), [A]);
  assert.deepEqual([byId["incident-statistics"].status, byId["effectiveness-assessments"].status], ["not_included", "not_included"]);
  assert.equal(byId["mpa-boundaries"].record_scope.mode, "all_eligible_records");
  assert.deepEqual(JSON.parse(strFromU8(files["ordinances/ordinances.json"])).results.map((row: any) => row.id), [Y]);
  assert.equal(strFromU8(files["manifest.json"]).includes(token), false);
  step("data page (real): filtered JSON = only G1-A, ZIP manifest v2 record scopes match the grant, ungranted datasets not included");

  // ------------------------------------------------------------ 12. Admin revokes one dataset (real UI) -> immediate effect
  const clients = (await admin.call("GET", "/admin/research-api-clients/?page_size=100")).json.results as any[];
  const mine = clients.find((client) => client.token_prefix === token.slice(5, 17));
  await adm.page.goto(`${BASE}/dashboard/research-api-access`);
  const row = adm.page.locator(`[data-research-client="${mine.id}"]`);
  await row.getByRole("button", { name: "View" }).click();
  const detail = adm.page.getByRole("dialog", { name: mine.name });
  await detail.locator('[data-grant-item="ecosystems:read"]').getByRole("button", { name: "Revoke dataset…" }).click();
  await adm.page.getByLabel("Reason").fill("G1 rehearsal: dataset revocation check");
  await adm.page.getByRole("button", { name: "Revoke dataset" }).click();
  await detail.locator('[data-client-dataset="ecosystems:read"][data-dataset-state="revoked"]').waitFor();
  assert.equal((await research(token, "/ecosystems/")).status, 403, "revoked dataset: 403 immediately");
  assert.equal((await research(token, "/mpas/")).status, 200, "other datasets keep working");
  await adm.page.keyboard.press("Escape");
  await adm.page.reload();
  await adm.page.locator(`[data-research-client="${mine.id}"] [data-scope-chip="ecosystems:read"][data-scope-state="revoked"]`).waitFor();
  step("Admin (real UI) revoked ecosystems: 403 at once, other datasets 200; the credential LIST now marks it revoked (fix A, real payload)");

  // ------------------------------------------------------------ 13. expiry, rotation, full revocation, live eligibility, availability
  const direct = async (items: unknown[], extra: Record<string, unknown> = {}) => {
    const response = await admin.call("POST", "/admin/research-api-clients/", { name: `G1 direct ${Date.now()}`, organization: "G1 Lab", contact_email: "g1-lab@example.invalid", purpose: "G1 rehearsal", items, ...extra });
    assert.equal(response.status, 201, JSON.stringify(response.json));
    return response.json as { client: any; credential: string };
  };
  // All-eligible grants follow live eligibility.
  const live = await direct([{ scope: "mpas:read", target_mode: "all" }]);
  const ids = async () => new Set((await allRows(live.credential, "/mpas/")).map((r) => r.id));
  assert.ok((await ids()).has(C));
  sql(`update mpas set status = 'archived', archived_at = now(), archived_by = '${FIX.admin_id}', archive_reason = 'G1 eligibility check' where mpa_id = '${C}'`);
  assert.equal((await ids()).has(C), false, "archived MPA leaves an all-records grant immediately");
  // Admin availability indicator (fix C) on a selected grant that includes the now-ineligible MPA.
  const selected = await direct([{ scope: "mpas:read", target_mode: "selected", target_ids: [A, B] }]);
  sql(`update mpas set status = 'archived', archived_at = now(), archived_by = '${FIX.admin_id}', archive_reason = 'G1 availability check' where mpa_id = '${B}'`);
  const adminDetail = await admin.call("GET", `/admin/research-api-clients/${selected.client.id}/`);
  const flags = Object.fromEntries(adminDetail.json.grant.items[0].targets.map((t: any) => [t.id, t.currently_available]));
  assert.deepEqual([flags[A], flags[B]], [true, false], "Admin detail shows the unavailable approved record");
  const selectedSummary = (await research(selected.credential, "/access/")).json.datasets[0].targets;
  assert.deepEqual(selectedSummary.map((t: any) => [t.id === A ? "A" : "B", t.currently_available]).sort(), [["A", true], ["B", false]]);
  sql(`update mpas set status = 'active', archived_at = null, archived_by = null, archive_reason = null where mpa_id in ('${B}', '${C}')`);
  assert.ok((await ids()).has(C), "restored MPA returns to the all grant");
  // Rotation keeps the grant; the old token stops at once.
  const rotated = await admin.call("POST", `/admin/research-api-clients/${selected.client.id}/rotate/`, {});
  assert.equal(rotated.status, 201);
  assert.equal((await research(selected.credential, "/mpas/")).status, 401, "rotated-out token: 401");
  assert.equal((await research(rotated.json.credential, "/mpas/")).status, 200);
  const rotatedDetail = await admin.call("GET", `/admin/research-api-clients/${rotated.json.client.id}/`);
  assert.equal(rotatedDetail.json.grant.id, selected.client.grant.id, "rotation keeps the grant (same grant id on the new credential)");
  // Expiry is checked on every request.
  const expiring = await direct([{ scope: "mpas:read", target_mode: "all" }], { expires_at: new Date(Date.now() + 6_000).toISOString() });
  assert.equal((await research(expiring.credential, "/mpas/")).status, 200);
  await new Promise((done) => setTimeout(done, 7_000));
  assert.equal((await research(expiring.credential, "/mpas/")).status, 401, "expired credential: 401");
  // Full revocation of the claimed credential; the status page reports ended access (fix B).
  assert.equal((await admin.call("POST", `/admin/research-api-clients/${mine.id}/revoke/`, { reason: "G1 rehearsal: full revocation" })).status, 200);
  assert.equal((await research(token, "/mpas/")).status, 401, "revoked credential: 401");
  await page.goto(`${BASE}/researchers/request-status`);
  await page.locator("#rs-reference").fill(reference);
  await page.locator("#rs-code").fill(statusCode);
  await page.getByRole("button", { name: "Check status" }).click();
  await page.locator('[data-status-result] [data-current-access="ended"]').waitFor();
  assert.equal(await page.locator("[data-overall-status]").innerText(), "Approved — access ended");
  step("live eligibility (archive -> gone -> restore -> back), Admin availability flags (fix C), rotation keeps grant + old token 401, expiry 401, full revocation 401, status page 'Approved — access ended' (fix B)");

  // Declined confirmations never yield access.
  const declinedRequest = await publicPost("requests/", {
    requester_name: "G1 Decliner", requester_email: "g1-decliner@example.invalid", organization: null, purpose: "G1 decline check",
    items: [{ scope: "ordinances:read", target_mode: "assisted", description: "The G1-Z ordinance" }],
  });
  assert.equal(declinedRequest.status, 201);
  const declinedItems = (await admin.call("GET", `/admin/research-access-requests/${declinedRequest.json.reference}/`)).json.items;
  const mark2 = logSize();
  assert.equal((await admin.call("POST", `/admin/research-access-requests/${declinedRequest.json.reference}/approve/`, {
    items: [{ request_item_id: declinedItems[0].id, decision: "approved", target_mode: "selected", target_ids: [], matched_target_ids: [Z], resolution_note: "G1-Z" }],
    claim_lifetime_days: 1, token_lifetime_days: 1,
  })).status, 200);
  const declineSecret = newestClaimSecret(mark2);
  assert.equal((await publicPost("claims/decline/", { claim: declineSecret })).status, 200);
  assert.equal((await publicPost("claims/redeem/", { claim: declineSecret, accept_matched_targets: true })).status, 400, "a declined grant can never be redeemed");
  const declinedStatus = await publicPost("requests/status/", { reference: declinedRequest.json.reference, status_code: declinedRequest.json.status_code });
  assert.equal(declinedStatus.json.access, "ended");
  step("declined assisted confirmation: redeem refused, status access 'ended'");

  // Retry-After is readable cross-origin (fix D): exhaust the per-IP status lookup budget, then the browser shows the real wait.
  let throttled: Awaited<ReturnType<typeof publicPost>> | null = null;
  for (let attempt = 0; attempt < 40 && !throttled; attempt += 1) {
    const answer = await publicPost("requests/status/", { reference, status_code: "ppcs_000000000000_" + "x".repeat(43) });
    if (answer.status === 429) throttled = answer;
  }
  assert.ok(throttled, "the status lookup is rate limited");
  assert.ok(Number(throttled.headers.get("retry-after")) > 0, "Retry-After is sent");
  await page.goto(`${BASE}/researchers/request-status`);
  await page.locator("#rs-reference").fill(reference);
  await page.locator("#rs-code").fill(statusCode);
  await page.getByRole("button", { name: "Check status" }).click();
  await page.getByRole("alert").getByText(/Too many status checks from this network\. Please try again in about \d+ minutes?\./).waitFor();
  step("real 429 with Retry-After; the browser reads it cross-origin (CORS expose) and shows the wait (fix D)");

  assert.deepEqual(foreign, [], "the browser contacted no origin other than Vite and the rehearsal API");
  step("isolation: zero requests to any other origin (the dev backend on :8000 was never contacted)");
  console.log(`[g1] COMPLETE ${results.length} steps`);
} finally {
  await browser.close();
  await vite.close();
}
