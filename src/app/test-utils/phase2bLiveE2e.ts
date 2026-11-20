/**
 * Phase 2B B7: REAL browser-to-backend end-to-end flow (no mocked API).
 *
 * Started by backend/apps/api/test_live_browser_e2e.py, which owns the Django live server (isolated test database), the fixtures and the
 * final database assertions. This script drives two real browser sessions, Staff and Admin, through the actual React app against that
 * server, and checks intermediate state over real HTTP (Admin/Staff REST calls, the public map API and the Researcher API).
 *
 * The app's API origin differs from the Vite origin, so a Playwright route forwards each request to the live server from Node and adds
 * CORS headers. Nothing else is stubbed.
 *
 * Environment: E2E_API_URL, E2E_STAFF_REFRESH, E2E_ADMIN_REFRESH, E2E_API_STAFF_REFRESH, E2E_API_ADMIN_REFRESH (independent sessions for
 * REST checks), E2E_RESEARCH_TOKEN, E2E_DOC_ID, E2E_ARTIFACT_DIR (optional screenshots).
 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, type BrowserContext, type Locator, type Page } from "playwright";
import { createServer } from "vite";
import "./publicWelcomeOff.ts";
import { REFRESH_TOKEN_STORAGE_KEY, WELCOME_SEEN_STORAGE_KEY } from "../api/tokenStore.ts";

const need = (key: string): string => {
  const value = process.env[key];
  if (!value) throw new Error(`Missing environment variable ${key}`);
  return value;
};

const API = need("E2E_API_URL").replace(/\/+$/, "");
const API_ORIGIN = new URL(API).origin;
const DOC_ID = need("E2E_DOC_ID");
const ARTIFACTS = process.env.E2E_ARTIFACT_DIR;
process.env.VITE_API_BASE_URL = API;

// --- Real HTTP helpers (independent sessions, so they never rotate the browsers' refresh tokens) -----------------------------

class ApiSession {
  private access = "";
  private expires = 0;
  private refresh: string;
  constructor(refresh: string) { this.refresh = refresh; }

  private async token(): Promise<string> {
    if (Date.now() < this.expires) return this.access;
    const response = await fetch(`${API}/auth/refresh/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh: this.refresh }),
    });
    assert.equal(response.status, 200, `REST session refresh failed (${response.status})`);
    const body = await response.json() as { access: string; refresh?: string };
    this.access = body.access;
    this.refresh = body.refresh ?? this.refresh;
    this.expires = Date.now() + 5 * 60_000;
    return this.access;
  }

  async call(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${await this.token()}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json: any = text;
    try { json = JSON.parse(text); } catch { /* keep text */ }
    return { status: response.status, json };
  }
}

const adminApi = new ApiSession(need("E2E_API_ADMIN_REFRESH"));
const staffApi = new ApiSession(need("E2E_API_STAFF_REFRESH"));

async function publicMpaNames(): Promise<string[]> {
  const response = await fetch(`${API}/public/mpas/`, { headers: { "Cache-Control": "no-cache" } });
  assert.equal(response.status, 200);
  return ((await response.json()) as Array<{ name: string }>).map((row) => row.name);
}

async function research(path: string): Promise<any[]> {
  const response = await fetch(`${API}/research${path}`, { headers: { Authorization: `Bearer ${need("E2E_RESEARCH_TOKEN")}` } });
  assert.equal(response.status, 200, `research ${path} -> ${response.status}`);
  return ((await response.json()) as { results: any[] }).results;
}

async function listAll(api: ApiSession, path: string): Promise<any[]> {
  const response = await api.call("GET", path);
  assert.equal(response.status, 200, `${path} -> ${response.status}`);
  return Array.isArray(response.json) ? response.json : response.json.results;
}

// --- Browser sessions -------------------------------------------------------------------------------------------------------

let appOrigin = "";

async function proxyApi(context: BrowserContext) {
  await context.route(`${API_ORIGIN}/**`, async (route) => {
    const cors = {
      "access-control-allow-origin": appOrigin,
      "access-control-allow-headers": "authorization, content-type",
      "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
      "access-control-expose-headers": "retry-after",
      vary: "Origin",
    };
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), ...cors } });
  });
  await context.route("https://*tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
}

async function newSession(browser: Awaited<ReturnType<typeof chromium.launch>>, refresh: string) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  await context.addInitScript(() => { try { localStorage.setItem("mpa-theme", "dark"); } catch { /* ignore */ } });
  // Seed the refresh token only when the tab has none. The real backend rotates it on first use, so re-seeding the original on every
  // navigation (as the mocked suites' helper does) would present a revoked token and end the session.
  await context.addInitScript((seed) => {
    try {
      if (sessionStorage.getItem(seed.refreshKey) === null) sessionStorage.setItem(seed.refreshKey, seed.token);
      if (sessionStorage.getItem(seed.welcomeKey) === null) sessionStorage.setItem(seed.welcomeKey, "1");
    } catch { /* ignore */ }
  }, { refreshKey: REFRESH_TOKEN_STORAGE_KEY, welcomeKey: WELCOME_SEEN_STORAGE_KEY, token: refresh });
  await proxyApi(context);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  return { context, page };
}

const results: string[] = [];
async function step(page: Page | null, name: string, fn: () => Promise<void>) {
  const started = Date.now();
  try {
    await fn();
    results.push(name);
    console.log(`[e2e] PASS ${name} (${Math.round((Date.now() - started) / 1000)}s)`);
  } catch (error) {
    console.log(`[e2e] FAIL ${name}`);
    if (page && ARTIFACTS) await page.screenshot({ path: resolve(ARTIFACTS, `${name.replace(/[^a-z0-9]+/gi, "-")}.png`), fullPage: true }).catch(() => undefined);
    throw error;
  }
}

const row = (page: Page, title: string) => page.locator("main li").filter({ has: page.getByRole("heading", { name: title, exact: true }) });

async function adminDecide(
  page: Page,
  title: string,
  decision: { kind: "approve" } | { kind: "reject"; reason: string },
  inspect?: (detail: Locator) => Promise<void>,
) {
  await page.goto(`${appOrigin}/dashboard/admin-approvals`);
  await page.locator("main").waitFor();
  const item = row(page, title);
  await item.waitFor();
  await item.getByRole("button", { name: "Review details" }).click();
  const detail = page.getByRole("dialog", { name: "Backend approval request" });
  await detail.getByRole("heading", { name: title, exact: true }).waitFor();
  if (inspect) await inspect(detail);
  if (decision.kind === "approve") {
    await detail.getByRole("button", { name: /^Approve/ }).click();
    const confirm = page.getByRole("dialog", { name: /^Approve/ });
    await confirm.getByRole("button", { name: /^Confirm (boundary )?approval/ }).click();
    await page.getByText("Approval recorded by the backend.").waitFor();
  } else {
    await detail.getByRole("button", { name: "Reject", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Reject request" });
    await confirm.getByLabel("Rejection reason").fill(decision.reason);
    await confirm.getByRole("button", { name: "Confirm rejection" }).click();
    await page.getByText("Rejection recorded by the backend.").waitFor();
  }
}

async function openStaffManagement(page: Page, mpaName: RegExp) {
  await page.goto(`${appOrigin}/dashboard/map/edit`);
  await page.locator("main").waitFor();
  await page.getByRole("button", { name: mpaName }).first().click();
  // The selected MPA's panel carries the management actions (Phase 2E-C; the separate Boundary Management view was removed).
  await page.getByRole("region", { name: "Manage components & lifecycle" }).waitFor();
}

async function fillNewMpaForm(page: Page, name: string) {
  const dialog = page.getByTestId("mpa-record-dialog");
  await dialog.waitFor();
  await dialog.getByRole("textbox", { name: "MPA Name / Complete Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "Short Name" }).fill("E2E Short");
  await dialog.getByRole("textbox", { name: "Municipality / City" }).fill("Puerto Princesa City");
  await dialog.getByRole("textbox", { name: "Province" }).fill("Palawan");
  await dialog.getByRole("textbox", { name: "Ordinance Number" }).fill("E2E-345");
  await dialog.getByRole("textbox", { name: "Ordinance Title" }).fill("E2E Sanctuary Ordinance");
  await dialog.getByRole("textbox", { name: "Issuing Body" }).fill("City Council");
  const component = dialog.getByRole("article", { name: "Boundary component 1" });
  await component.getByRole("textbox", { name: "Component Name *" }).fill("E2E Main Reserve");
  await component.getByLabel("Component Role / Zone Type *").selectOption("reserve");
  const points: Array<[string, string]> = [["9.7", "118.7"], ["9.7", "118.72"], ["9.71", "118.71"]];
  for (const [index, [lat, lng]] of points.entries()) {
    await component.getByRole("textbox", { name: `Point ${index + 1} latitude` }).fill(lat);
    await component.getByRole("textbox", { name: `Point ${index + 1} longitude` }).fill(lng);
  }
  return dialog;
}

// --- The flow --------------------------------------------------------------------------------------------------------------------

const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
await vite.listen();
const address = vite.httpServer?.address();
assert.ok(address && typeof address !== "string");
appOrigin = `http://127.0.0.1:${address.port}`;
const browser = await chromium.launch({ headless: true });

try {
  const staff = await newSession(browser, need("E2E_STAFF_REFRESH"));
  const admin = await newSession(browser, need("E2E_ADMIN_REFRESH"));

  // Warm the dev server (dependency optimisation reloads the first page load).
  await staff.page.goto(`${appOrigin}/dashboard/map/edit`);
  await staff.page.locator("main").waitFor();
  await staff.page.waitForLoadState("networkidle").catch(() => undefined);

  await step(staff.page, "1 Staff proposes a new MPA through the real form", async () => {
    await staff.page.goto(`${appOrigin}/dashboard/map/edit`);
    await staff.page.locator("main").waitFor();
    await staff.page.getByRole("button", { name: "Propose MPA Record" }).click();
    const dialog = await fillNewMpaForm(staff.page, "E2E Sanctuary");
    await dialog.getByRole("button", { name: "Send to Admin" }).click();
    await staff.page.getByText('New MPA "E2E Sanctuary" proposed.').waitFor();
    const mpas = await listAll(adminApi, "/mpas/");
    assert.equal(mpas.some((mpa) => mpa.name === "E2E Sanctuary"), false, "a pending proposal creates no MPA");
    const pending = await listAll(adminApi, "/approvals/?status=pending");
    assert.ok(pending.some((request) => request.proposal_label === "E2E Sanctuary (new MPA)"));
  });

  await step(admin.page, "2 Admin reviews and approves the new MPA in the real approvals page", async () => {
    await adminDecide(admin.page, "E2E Sanctuary (new MPA)", { kind: "approve" });
    const mpas = await listAll(adminApi, "/mpas/");
    const created = mpas.find((mpa) => mpa.name === "E2E Sanctuary");
    assert.ok(created, "approval created the MPA");
    assert.equal((await publicMpaNames()).includes("E2E Sanctuary"), false, "it is not on the public map yet");
  });

  await step(admin.page, "3 Proposed geometry is an unpublished draft owned by the Staff author", async () => {
    const mpas = await listAll(adminApi, "/mpas/");
    const created = mpas.find((mpa) => mpa.name === "E2E Sanctuary");
    const components = await listAll(adminApi, `/mpas/${created.id}/components/`);
    assert.equal(components.length, 1);
    const history = await listAll(adminApi, `/components/${components[0].component_id}/boundaries/`);
    assert.deepEqual(history.map((version) => version.status), ["draft"]);
    assert.notEqual(history[0].verification_status, "verified");
    const current = await adminApi.call("GET", `/components/${components[0].component_id}/current-boundary/`);
    assert.equal(current.status, 404, "no current boundary exists");
  });

  await step(staff.page, "4 Staff submits the boundary draft for verification", async () => {
    await openStaffManagement(staff.page, /E2E Sanctuary/);
    await staff.page.getByRole("region", { name: "Backend spatial data" }).getByRole("button", { name: /E2E Main Reserve/ }).first().click();
    // Only the author may continue the draft (this also proves the draft owner was assigned on approval); it is submitted from its dialog.
    await staff.page.getByRole("region", { name: "Manage components & lifecycle" }).getByRole("button", { name: "Continue boundary draft" }).click();
    const draft = staff.page.getByRole("dialog").filter({ hasText: "Submit for Approval" });
    const submitted = staff.page.waitForResponse((response) => /\/boundaries\/[^/]+\/submit\/$/.test(response.url()) && response.request().method() === "POST");
    await draft.getByRole("button", { name: "Submit for Approval" }).click();
    assert.equal((await submitted).status(), 201);
    assert.equal((await publicMpaNames()).includes("E2E Sanctuary"), false, "a pending boundary is not public");
  });

  await step(admin.page, "5 Admin verifies and publishes the boundary", async () => {
    await adminDecide(admin.page, "E2E Main Reserve boundary update", { kind: "approve" });
    assert.ok((await publicMpaNames()).includes("E2E Sanctuary"), "the MPA is public only after verification");
  });

  const researchBefore = {
    ordinances: (await research("/ordinances/")).map((row) => `${row.ordinance_number}|${row.title}`).sort(),
    mpas: (await research("/mpas/")).map((row) => `${row.name}|${row.short_name ?? ""}`).sort(),
  };

  await step(staff.page, "6 Staff proposes an existing MPA metadata change", async () => {
    await openStaffManagement(staff.page, /E2E Existing MPA/);
    await staff.page.getByRole("button", { name: "Propose metadata change" }).click();
    const dialog = staff.page.getByRole("dialog", { name: "Propose MPA metadata change" });
    await dialog.getByLabel("Short name").fill("E2E Short Updated");
    await dialog.getByLabel("Municipality / City").fill("Puerto Princesa City");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await staff.page.getByText("MPA metadata change proposed.").waitFor();
  });

  await step(staff.page, "7 Staff proposes a component change", async () => {
    await staff.page.getByRole("region", { name: "Backend spatial data" }).getByRole("button", { name: /E2E Existing Zone/ }).first().click();
    await staff.page.getByRole("button", { name: "Propose component change" }).click();
    const dialog = staff.page.getByRole("dialog", { name: "Propose component change" });
    await dialog.getByLabel("Component name").fill("E2E Existing Zone (Revised)");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await staff.page.getByText("Component change proposed.").waitFor();
  });

  await step(staff.page, "8a Staff proposes a new ordinance", async () => {
    await staff.page.goto(`${appOrigin}/dashboard/ordinances`);
    await staff.page.getByRole("heading", { name: "E2E-100", exact: true }).waitFor();
    await staff.page.getByRole("button", { name: "Propose Ordinance" }).click();
    const dialog = staff.page.getByRole("dialog", { name: "Propose new Ordinance" });
    await dialog.getByLabel(/Ordinance Number/).fill("E2E-200");
    await dialog.getByLabel(/Ordinance Title/).fill("E2E New Ordinance");
    await dialog.getByLabel("Issuing Body").fill("City Council");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await staff.page.getByText("New Ordinance proposed.").waitFor();
  });

  await step(staff.page, "8b Staff proposes an ordinance correction with a verified source document", async () => {
    await staff.page.goto(`${appOrigin}/dashboard/ordinances`);
    await staff.page.getByRole("heading", { name: "E2E-100", exact: true }).waitFor();
    await staff.page.getByRole("button", { name: "More actions for Ordinance E2E-100" }).click();
    await staff.page.getByRole("menuitem", { name: "Propose correction" }).click();
    const dialog = staff.page.getByRole("dialog", { name: "Propose Ordinance correction" });
    await dialog.waitFor();
    await dialog.getByLabel("Verified source document (optional)").selectOption(DOC_ID);
    await dialog.getByLabel(/Ordinance Title/).fill("E2E Existing Ordinance (Corrected)");
    await dialog.getByLabel("Reason for correction (required)").fill("Title typo in the encoded record.");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await staff.page.getByText("Ordinance correction proposed.").waitFor();
  });

  await step(null, "9a Pending proposals change nothing official, public or researcher-visible", async () => {
    const pending = await listAll(staffApi, "/approvals/?status=pending");
    assert.equal(pending.length, 4, "Staff see their four pending proposals");
    const after = {
      ordinances: (await research("/ordinances/")).map((row) => `${row.ordinance_number}|${row.title}`).sort(),
      mpas: (await research("/mpas/")).map((row) => `${row.name}|${row.short_name ?? ""}`).sort(),
    };
    assert.deepEqual(after, researchBefore, "the Researcher API shows no pending change");
    assert.equal(after.ordinances.some((entry) => entry.startsWith("E2E-200")), false);
  });

  await step(null, "12 Staff cannot bypass approval through any direct-write endpoint", async () => {
    const mpas = await listAll(adminApi, "/mpas/");
    const existing = mpas.find((mpa) => mpa.name === "E2E Existing MPA");
    const components = await listAll(adminApi, `/mpas/${existing.id}/components/`);
    const ordinances = await listAll(adminApi, "/ordinances/");
    const ordinance = ordinances.find((row) => row.ordinance_number === "E2E-100");
    const pending = await listAll(staffApi, "/approvals/?status=pending");
    const attempts: Array<[string, string, unknown]> = [
      ["POST", "/mpas/", { name: "Direct MPA", mpa_type: "marine sanctuary" }],
      ["PATCH", `/mpas/${existing.id}/`, { short_name: "Direct" }],
      ["POST", `/mpas/${existing.id}/components/`, { name: "Direct", component_type: "zone", display_order: 1 }],
      ["PATCH", `/components/${components[0].component_id}/`, { name: "Direct" }],
      ["POST", "/ordinances/", { metadata: { ordinance_number: "DIRECT", title: "Direct", issuing_body: "X" } }],
      ["PATCH", `/ordinances/${ordinance.ordinance_id}/corrections/`, { correction_reason: "x", source_reference: "y", metadata: { title: "Direct" } }],
      ["POST", `/approvals/${pending[0].approval_request_id}/approve/`, {}],
      ["POST", `/approvals/${pending[0].approval_request_id}/reject/`, { reason: "x" }],
    ];
    for (const [method, path, body] of attempts) {
      assert.equal((await staffApi.call(method, path, body)).status, 403, `${method} ${path} must be forbidden for Staff`);
    }
  });

  await step(admin.page, "9b Admin approves three proposals and rejects the new ordinance", async () => {
    await adminDecide(admin.page, "E2E Existing MPA", { kind: "approve" });
    await adminDecide(admin.page, "E2E Existing Zone", { kind: "approve" });
    await adminDecide(admin.page, "Ordinance E2E-100", { kind: "approve" });
    await adminDecide(admin.page, "Ordinance E2E-200 (new)", { kind: "reject", reason: "E2E: this ordinance is not yet enacted." });
  });

  await step(null, "11 Approved changes are visible, rejected ones never are (public and Researcher APIs)", async () => {
    const ordinances = (await research("/ordinances/")).map((row) => `${row.ordinance_number}|${row.title}`);
    assert.ok(ordinances.includes("E2E-100|E2E Existing Ordinance (Corrected)"), "the approved correction is visible");
    assert.equal(ordinances.some((entry) => entry.startsWith("E2E-200")), false, "the rejected ordinance never appears");
    const mpas = (await research("/mpas/")).map((row) => `${row.name}|${row.short_name ?? ""}`);
    assert.ok(mpas.includes("E2E Existing MPA|E2E Short Updated"));
    const names = await publicMpaNames();
    assert.ok(names.includes("E2E Existing MPA") && names.includes("E2E Sanctuary"));
  });

  await step(staff.page, "10 Staff see the correct outcomes and the rejection reason", async () => {
    await staff.page.goto(`${appOrigin}/dashboard/notifications`);
    await staff.page.getByRole("tab", { name: /Approved/ }).click();
    await staff.page.getByText("Ordinance correction", { exact: true }).waitFor();
    await staff.page.getByText("MPA details update", { exact: true }).waitFor();
    await staff.page.getByRole("tab", { name: /Rejected/ }).click();
    await staff.page.getByRole("heading", { name: "Ordinance E2E-200 (new)" }).waitFor();
    await staff.page.getByText(/E2E: this ordinance is not yet enacted\./).waitFor();
    assert.equal((await staff.page.getByRole("tab", { name: /Pending/ }).innerText()).includes("(0)"), true, "nothing is left pending");
  });

  await step(admin.page, "13 A cancelled multi-request Admin save reports exactly what persisted", async () => {
    await admin.page.goto(`${appOrigin}/dashboard/map/edit`);
    await admin.page.locator("main").waitFor();
    await admin.page.getByRole("button", { name: /E2E Sanctuary/ }).first().click();
    await admin.page.getByRole("button", { name: "Open MPA record" }).click();
    const dialog = admin.page.getByTestId("mpa-record-dialog");
    await dialog.getByRole("button", { name: "Edit", exact: true }).click();
    await dialog.getByRole("textbox", { name: "MPA Name / Complete Name" }).fill("E2E Sanctuary II");
    await dialog.getByRole("button", { name: "Add component" }).click();
    const added = dialog.getByRole("article", { name: "Boundary component 2" });
    await added.getByRole("textbox", { name: "Component Name *" }).fill("E2E Outer Buffer");
    await added.getByLabel("Component Role / Zone Type *").selectOption("reserve");
    await dialog.getByRole("button", { name: "Save Changes" }).click();
    // The MPA is public, so a new top-level component without a boundary would hide it: the server asks, the Admin cancels.
    const impact = admin.page.getByRole("dialog", { name: /Public map impact/ });
    await impact.waitFor();
    await impact.getByRole("button", { name: "Cancel" }).click();
    const inline = dialog.getByTestId("mpa-submit-error");
    await inline.waitFor();
    const message = await inline.innerText();
    assert.match(message, /Saving was cancelled\. Already saved before it stopped: MPA details\./);
    assert.doesNotMatch(message, /E2E Outer Buffer/, "the cancelled component is not reported as saved");
    const mpas = await listAll(adminApi, "/mpas/");
    const renamed = mpas.find((mpa) => mpa.name === "E2E Sanctuary II");
    assert.ok(renamed, "the MPA details that were saved are really persisted");
    const components = await listAll(adminApi, `/mpas/${renamed.id}/components/`);
    assert.deepEqual(components.map((component) => component.name), ["E2E Main Reserve"], "the cancelled component was not created");
    assert.ok((await publicMpaNames()).includes("E2E Sanctuary II"), "the MPA stays on the public map");
  });

  // ---- B8d: ordinance legal lifecycle (amend, replace, repeal) through the real forms, approvals page and database ------------------

  const CITATION = "Ordinance No. 101, Series of 2024, Section 4";
  const ordinanceByNumber = async (number: string) => {
    const rows = await listAll(adminApi, "/ordinances/?page_size=100");
    return rows.find((row) => row.ordinance_number === number);
  };
  const mpaIdByName = async (name: string) => (await listAll(adminApi, "/mpas/?page_size=100")).find((mpa) => mpa.name === name)?.id as string;

  async function proposeLegal(
    action: "amend" | "replace" | "repeal",
    target: string,
    newNumber: string,
    effective: string,
    options: { untick?: string[]; expectScope?: string[] } = {},
  ) {
    const noun = { amend: "amendment", replace: "replacement", repeal: "repeal" }[action];
    await staff.page.goto(`${appOrigin}/dashboard/ordinances`);
    await staff.page.getByRole("heading", { name: target, exact: true }).waitFor();
    await staff.page.getByRole("button", { name: `More actions for Ordinance ${target}` }).click();
    await staff.page.getByRole("menuitem", { name: `Propose ${noun}` }).click();
    const dialog = staff.page.getByRole("dialog", { name: `Propose ordinance ${noun}` });
    await dialog.waitFor();
    assert.match(await dialog.getByTestId("legal-proposal-banner").innerText(), new RegExp(`proposing the ${noun} of Ordinance ${target}`));
    const scope = dialog.getByTestId("legal-scope");
    if (options.expectScope) {
      const boxes = scope.getByRole("checkbox");
      assert.equal(await boxes.count(), options.expectScope.length);
      for (const name of options.expectScope) assert.equal(await scope.getByRole("checkbox", { name: new RegExp(name) }).isChecked(), true, `${name} starts ticked`);
    }
    for (const name of options.untick ?? []) await scope.getByRole("checkbox", { name: new RegExp(name) }).uncheck();
    await dialog.getByRole("textbox", { name: "Ordinance Number" }).fill(newNumber);
    await dialog.getByLabel(/Ordinance Title/).fill(`Legal instrument ${newNumber}`);
    await dialog.getByLabel("Issuing Body").fill("City Council");
    await dialog.getByLabel(/Written legal citation/).fill(CITATION);
    await dialog.getByLabel(/Legal relationship effective date/).fill(effective);
    await dialog.getByLabel("Relationship note (optional)").fill(`E2E ${noun}.`);
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await staff.page.getByText(`Ordinance ${noun} proposed.`).waitFor();
  }

  const pendingLegal = async () => (await listAll(staffApi, "/approvals/?status=pending")).filter((request) => ["amend", "replace", "repeal"].includes(request.action));
  const researchOrdinanceNumbers = async () => (await research("/ordinances/")).map((row) => row.ordinance_number as string);

  await step(staff.page, "14 Staff proposes an amendment through the real legal-proposal form; nothing official changes", async () => {
    const before = await researchOrdinanceNumbers();
    await proposeLegal("amend", "LEG-A", "LEG-A1", "2024-01-01", { expectScope: ["Legal Alpha"] });
    const [request] = await pendingLegal();
    assert.equal(request.request_type, "ordinance");
    assert.equal(request.action, "amend");
    assert.equal(request.proposal_label, "Amendment of Ordinance LEG-A by Ordinance LEG-A1");
    assert.equal(await ordinanceByNumber("LEG-A1"), undefined, "a pending proposal creates no ordinance");
    assert.deepEqual(await researchOrdinanceNumbers(), before, "the Researcher API shows nothing pending");
    const target = await ordinanceByNumber("LEG-A");
    const detail = (await adminApi.call("GET", `/ordinances/${target.ordinance_id}/`)).json;
    assert.equal(detail.legal_effect.state, "no_effect", "no relationship exists yet");
    assert.equal(detail.legal_status, "active");
  });

  await step(admin.page, "15 Admin reviews the amendment (unverified citation, standing, expected result) and approves it", async () => {
    await adminDecide(admin.page, "Amendment of Ordinance LEG-A by Ordinance LEG-A1", { kind: "approve" }, async (detail) => {
      await detail.getByTestId("legal-operation").waitFor();
      assert.match(await detail.getByTestId("legal-evidence").innerText(), /Written legal citation[\s\S]*Unverified/);
      assert.match(await detail.getByTestId("legal-no-verification-note").innerText(), /does not verify the citation/);
      await detail.getByTestId("legal-current-standing").waitFor();
      assert.match(await detail.getByTestId("legal-expected-summary").innerText(), /Ordinance LEG-A would be amended by Ordinance LEG-A1 effective 2024-01-01/);
      assert.match(await detail.getByTestId("legal-scope-summary").innerText(), /Affected MPAs: Legal Alpha\./);
    });
    const created = await ordinanceByNumber("LEG-A1");
    assert.ok(created, "approval created the new instrument");
    const target = await ordinanceByNumber("LEG-A");
    const detail = (await adminApi.call("GET", `/ordinances/${target.ordinance_id}/`)).json;
    assert.equal(detail.legal_status, "active", "the recorded status is never rewritten");
    assert.equal(detail.legal_effect.state, "amended", "the derived effect reflects the approved amendment");
    assert.equal(detail.legal_effect.recorded_status_consistent, false);
    const alpha = detail.mpa_legal_standing.find((row: any) => row.mpa_name === "Legal Alpha");
    assert.equal(alpha.state, "amended");
    assert.equal(alpha.is_current_ordinance, true, "the base stays the current ordinance, as amended");
    assert.ok((await researchOrdinanceNumbers()).includes("LEG-A1"), "the approved instrument is visible to researchers");
  });

  await step(staff.page, "16 Staff proposes a replacement of a two-MPA ordinance, choosing only one MPA; the backend refuses a non-overlapping scope", async () => {
    await proposeLegal("replace", "LEG-R", "LEG-R1", "2024-01-01", { expectScope: ["Legal Beta", "Legal Gamma"], untick: ["Legal Gamma"] });
    const pending = await pendingLegal();
    assert.equal(pending.length, 1);
    const detail = (await staffApi.call("GET", `/approvals/${pending[0].approval_request_id}/`)).json;
    const beta = await mpaIdByName("Legal Beta");
    assert.deepEqual(detail.proposed_payload.mpa_associations.map((item: any) => item.mpa_id), [beta], "exactly the ticked MPA is proposed");
    assert.equal(detail.proposed_payload.effective_date, "2024-01-01");
    assert.equal(detail.proposed_payload.metadata.source_reference, CITATION);
    assert.equal(await ordinanceByNumber("LEG-R1"), undefined);
    // Real HTTP: a proposal whose new instrument shares no MPA with the target is refused by the backend.
    const target = await ordinanceByNumber("LEG-R");
    const refused = await staffApi.call("POST", "/approvals/", {
      request_type: "ordinance", action: "repeal", target_ordinance_id: target.ordinance_id,
      proposed_payload: {
        metadata: { ordinance_number: "LEG-X1", title: "Elsewhere", issuing_body: "City Council", source_reference: CITATION },
        mpa_associations: [{ mpa_id: await mpaIdByName("Legal Alpha"), relationship_scope: "applicable", is_primary: false }],
        effective_date: "2024-06-01",
      },
    });
    assert.equal(refused.status, 400, JSON.stringify(refused.json));
    assert.match(JSON.stringify(refused.json), /legal_layer_mpa_scope_invalid/);
    assert.equal((await pendingLegal()).length, 1, "the refused attempt left no request");
  });

  await step(admin.page, "17 Admin sees the explicit MPA scope and approves; the unrelated MPA keeps its standing", async () => {
    await adminDecide(admin.page, "Replacement of Ordinance LEG-R by Ordinance LEG-R1", { kind: "approve" }, async (detail) => {
      await detail.getByTestId("legal-scope-summary").waitFor();
      const scopeText = await detail.getByTestId("legal-scope-summary").innerText();
      assert.match(scopeText, /Affected MPAs: Legal Beta\./);
      assert.match(scopeText, /their legal standing does not change\): Legal Gamma\./);
      const expected = detail.getByTestId("legal-expected-mpas").locator("li");
      assert.equal(await expected.count(), 2);
    });
    const target = await ordinanceByNumber("LEG-R");
    const newer = await ordinanceByNumber("LEG-R1");
    assert.ok(newer);
    const detail = (await adminApi.call("GET", `/ordinances/${target.ordinance_id}/`)).json;
    assert.equal(detail.legal_status, "active");
    assert.equal(detail.legal_effect.state, "replaced");
    const beta = detail.mpa_legal_standing.find((row: any) => row.mpa_name === "Legal Beta");
    const gamma = detail.mpa_legal_standing.find((row: any) => row.mpa_name === "Legal Gamma");
    assert.equal(beta.is_current_ordinance, false);
    assert.equal(beta.current_ordinance.ordinance_number, "LEG-R1", "in the affected MPA the replacement is now current");
    assert.equal(gamma.state, "current");
    assert.equal(gamma.is_current_ordinance, true, "the MPA the new instrument is not linked to keeps its standing");
    const listed = (await listAll(adminApi, "/ordinances/?page_size=100")).find((row) => row.ordinance_number === "LEG-R");
    assert.equal(listed.legal_effect.mpa_scope, "some_linked_mpas");
  });

  await step(staff.page, "18 Staff proposes a future-dated repeal and the Admin rejects it with a reason; no instrument or relationship exists", async () => {
    await proposeLegal("repeal", "LEG-P", "LEG-P1", "2099-01-01", { expectScope: ["Legal Delta"] });
    const before = await researchOrdinanceNumbers();
    assert.equal(before.includes("LEG-P1"), false);
    await adminDecide(admin.page, "Repeal of Ordinance LEG-P by Ordinance LEG-P1", { kind: "reject", reason: "E2E: the repeal has not been enacted." }, async (detail) => {
      await detail.getByTestId("legal-scheduled").waitFor();
      assert.match(await detail.getByTestId("legal-expected-summary").innerText(), /from 2099-01-01 \(scheduled, not yet in effect\)/);
    });
    assert.equal(await ordinanceByNumber("LEG-P1"), undefined, "a rejected proposal creates no ordinance");
    const target = await ordinanceByNumber("LEG-P");
    const detail = (await adminApi.call("GET", `/ordinances/${target.ordinance_id}/`)).json;
    assert.equal(detail.legal_effect.state, "no_effect");
    assert.equal(detail.legal_effect.scheduled_incoming_count, 0, "no relationship was created, not even a scheduled one");
    assert.equal((await researchOrdinanceNumbers()).includes("LEG-P1"), false);
  });

  await step(staff.page, "19 Staff see the correct outcomes and the rejection reason", async () => {
    await staff.page.goto(`${appOrigin}/dashboard/notifications`);
    await staff.page.getByRole("tab", { name: /Approved/ }).click();
    await staff.page.getByText("Ordinance amendment", { exact: true }).waitFor();
    await staff.page.getByText("Ordinance replacement", { exact: true }).waitFor();
    await staff.page.getByRole("tab", { name: /Rejected/ }).click();
    await staff.page.getByRole("heading", { name: "Repeal of Ordinance LEG-P by Ordinance LEG-P1" }).waitFor();
    await staff.page.getByText(/E2E: the repeal has not been enacted\./).waitFor();
    assert.equal((await staff.page.getByRole("tab", { name: /Pending/ }).innerText()).includes("(0)"), true);
  });

  await step(null, "20 Staff cannot bypass approval through the Admin-only legal-layer endpoints", async () => {
    const target = await ordinanceByNumber("LEG-A");
    const direct = {
      metadata: { ordinance_number: "LEG-DIRECT", title: "Direct", issuing_body: "City Council", source_reference: CITATION },
      mpa_associations: [{ mpa_id: await mpaIdByName("Legal Alpha"), relationship_scope: "applicable", is_primary: false }],
      effective_date: "2024-03-01",
    };
    for (const route of ["amendments", "replacements", "repeals"]) {
      assert.equal((await staffApi.call("POST", `/ordinances/${target.ordinance_id}/${route}/`, direct)).status, 403, `${route} must be forbidden for Staff`);
    }
    const decided = (await listAll(adminApi, "/approvals/?status=approved")).find((request) => request.action === "amend");
    assert.equal((await staffApi.call("POST", `/approvals/${decided.approval_request_id}/approve/`, {})).status, 403);
    assert.equal(await ordinanceByNumber("LEG-DIRECT"), undefined);
  });

  console.log(`[e2e] COMPLETE ${results.length} steps`);
} finally {
  await browser.close();
  await vite.close();
}
