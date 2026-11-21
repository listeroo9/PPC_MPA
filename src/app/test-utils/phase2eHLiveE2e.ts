/**
 * Phase 2E-H final verification: REAL browser-to-backend lifecycle flow (no mocked API).
 *
 * Started by backend/apps/api/test_live_lifecycle_e2e.py, which owns the Django live server (isolated test database), the synthetic
 * fixtures and the final database assertions. Real Chromium sessions drive the actual React app: an Admin (direct lifecycle), two
 * short-lived Admins whose permission is withdrawn mid-dialog (403 and 401), and a Staff member (approval requests).
 *
 * The app's API origin differs from the Vite origin, so a Playwright route forwards each request to the live server from Node and adds
 * CORS headers. Nothing else is stubbed.
 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";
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
const IDS = JSON.parse(need("E2E_IDS")) as Record<string, string>;
const ARTIFACTS = process.env.E2E_ARTIFACT_DIR;
process.env.VITE_API_BASE_URL = API;

class ApiSession {
  private access = "";
  private expires = 0;
  private refresh: string;
  constructor(refresh: string) { this.refresh = refresh; }
  private async token(): Promise<string> {
    if (Date.now() < this.expires) return this.access;
    const response = await fetch(`${API}/auth/refresh/`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh: this.refresh }) });
    assert.equal(response.status, 200, `REST session refresh failed (${response.status})`);
    const body = await response.json() as { access: string; refresh?: string };
    this.access = body.access;
    this.refresh = body.refresh ?? this.refresh;
    this.expires = Date.now() + 5 * 60_000;
    return this.access;
  }
  async call(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    const response = await fetch(`${API}${path}`, { method, headers: { Authorization: `Bearer ${await this.token()}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let json: any = text;
    try { json = JSON.parse(text); } catch { /* keep text */ }
    return { status: response.status, json };
  }
}
const adminApi = new ApiSession(need("E2E_API_ADMIN_REFRESH"));
const staffApi = new ApiSession(need("E2E_API_STAFF_REFRESH"));

async function publicNames(): Promise<string[]> {
  const response = await fetch(`${API}/public/mpas/`, { headers: { "Cache-Control": "no-cache" } });
  assert.equal(response.status, 200);
  return ((await response.json()) as Array<{ name: string }>).map((row) => row.name);
}
async function researchGet(path: string): Promise<{ status: number; json: any }> {
  const response = await fetch(`${API}/research${path}`, { headers: { Authorization: `Bearer ${need("E2E_RESEARCH_TOKEN")}` } });
  const text = await response.text();
  let json: any = text;
  try { json = JSON.parse(text); } catch { /* keep text */ }
  return { status: response.status, json };
}
const researchMpaNames = async () => ((await researchGet("/mpas/")).json.results as Array<{ name: string }>).map((row) => row.name);
const mpaStatus = async (id: string) => (await adminApi.call("GET", `/mpas/${id}/`)).json.status as string;

let appOrigin = "";
const recorded = new WeakMap<BrowserContext, string[]>();

async function newSession(browser: Awaited<ReturnType<typeof chromium.launch>>, refresh: string, width = 1366) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  await context.addInitScript(() => { try { localStorage.setItem("mpa-theme", "dark"); } catch { /* ignore */ } });
  await context.addInitScript((seed) => {
    try {
      if (sessionStorage.getItem(seed.refreshKey) === null) sessionStorage.setItem(seed.refreshKey, seed.token);
      if (sessionStorage.getItem(seed.welcomeKey) === null) sessionStorage.setItem(seed.welcomeKey, "1");
    } catch { /* ignore */ }
  }, { refreshKey: REFRESH_TOKEN_STORAGE_KEY, welcomeKey: WELCOME_SEEN_STORAGE_KEY, token: refresh });
  const writes: string[] = [];
  recorded.set(context, writes);
  await context.route(`${API_ORIGIN}/**`, async (route) => {
    const request = route.request();
    const cors = {
      "access-control-allow-origin": appOrigin,
      "access-control-allow-headers": "authorization, content-type",
      "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
      "access-control-expose-headers": "retry-after",
      vary: "Origin",
    };
    if (request.method() === "OPTIONS") { await route.fulfill({ status: 204, headers: cors }); return; }
    const response = await route.fetch();
    if (request.method() !== "GET" && !request.url().includes("/auth/")) writes.push(`${request.method()} ${new URL(request.url()).pathname} -> ${response.status()}`);
    await route.fulfill({ response, headers: { ...response.headers(), ...cors } });
  });
  await context.route("https://*tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  return { context, page, writes };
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

const actions = (page: Page) => page.getByRole("region", { name: "Manage components & lifecycle" });

async function openMpa(page: Page, name: RegExp) {
  await page.goto(`${appOrigin}/dashboard/map/edit`);
  await page.locator("main").waitFor();
  await page.getByRole("complementary", { name: "MPA list and selection details" }).getByRole("button", { name }).first().click();
  await actions(page).waitFor();
}
async function selectComponent(page: Page, name: RegExp) {
  await page.getByRole("region", { name: "Backend spatial data" }).getByRole("button", { name }).first().click();
  await actions(page).getByRole("heading", { name: new RegExp(`Selected component: ${name.source}`) }).waitFor();
}

const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
await vite.listen();
const address = vite.httpServer?.address();
assert.ok(address && typeof address !== "string");
appOrigin = `http://127.0.0.1:${address.port}`;
const browser = await chromium.launch({ headless: true });

try {
  const admin = await newSession(browser, need("E2E_ADMIN_REFRESH"));
  const staff = await newSession(browser, need("E2E_STAFF_REFRESH"));
  // Warm the dev server so a late dependency re-optimisation does not reload a page mid-test.
  await admin.page.goto(`${appOrigin}/dashboard/map/edit`);
  await admin.page.locator("main").waitFor();
  await admin.page.waitForTimeout(3000);

  await step(admin.page, "01 Admin archives an MPA directly: validation first, then one POST to the Admin endpoint, no approval request", async () => {
    assert.ok((await publicNames()).includes("Life MPA"));
    await openMpa(admin.page, /Life MPA/);
    assert.equal(await actions(admin.page).getByRole("button", { name: /^Request / }).count(), 0, "no request wording for an Admin");
    await actions(admin.page).getByRole("button", { name: "Archive MPA" }).click();
    const dialog = admin.page.getByRole("dialog", { name: "Archive MPA" });
    await dialog.getByRole("button", { name: "Archive MPA" }).click();
    await dialog.getByText("A reason is required for this request.").waitFor();
    assert.equal(admin.writes.length, 0, "a blank reason sends nothing");
    await dialog.getByLabel(/Reason/).fill("E2E seasonal closure");
    await dialog.getByRole("button", { name: "Archive MPA" }).click();
    await admin.page.getByText("MPA archived.").waitFor();
    assert.deepEqual(admin.writes, [`POST /api/v1/mpas/${IDS.mpa}/archive/ -> 200`]);
    assert.equal(await mpaStatus(IDS.mpa), "archived");
    assert.equal((await publicNames()).includes("Life MPA"), false, "public map no longer shows it");
    assert.equal((await researchMpaNames()).includes("Life MPA"), false, "Researcher MPA list no longer shows it");
    assert.equal((await researchGet(`/mpas/${IDS.mpa}/boundary/`)).status, 404, "Researcher boundary is unavailable");
  });

  await step(admin.page, "02 Admin reactivates it directly; the existing boundary is public again", async () => {
    admin.writes.length = 0;
    await openMpa(admin.page, /Life MPA/);
    await actions(admin.page).getByRole("button", { name: "Reactivate MPA" }).click();
    const dialog = admin.page.getByRole("dialog", { name: "Reactivate MPA" });
    await dialog.getByRole("button", { name: "Reactivate MPA" }).click();
    await admin.page.getByText("MPA reactivated.").waitFor();
    assert.deepEqual(admin.writes, [`POST /api/v1/mpas/${IDS.mpa}/reactivate/ -> 200`]);
    assert.equal(await mpaStatus(IDS.mpa), "active");
    assert.ok((await publicNames()).includes("Life MPA"));
    assert.ok((await researchMpaNames()).includes("Life MPA"));
    assert.equal((await researchGet(`/mpas/${IDS.mpa}/boundary/`)).status, 200);
  });

  await step(admin.page, "03 Admin retires and reactivates a component directly", async () => {
    admin.writes.length = 0;
    await openMpa(admin.page, /Life MPA/);
    await selectComponent(admin.page, /Life Child/);
    await actions(admin.page).getByRole("button", { name: "Retire component" }).click();
    const retire = admin.page.getByRole("dialog", { name: "Retire component" });
    await retire.getByText("In Life MPA").waitFor();
    await retire.getByLabel(/Reason/).fill("E2E merged");
    await retire.getByRole("button", { name: "Retire component" }).click();
    await admin.page.getByText("Component retired.").waitFor();
    assert.deepEqual(admin.writes, [`POST /api/v1/components/${IDS.child}/retire/ -> 200`]);
    assert.ok((await publicNames()).includes("Life MPA"), "retiring a nested component keeps the MPA public");
    await selectComponent(admin.page, /Life Child/);
    await actions(admin.page).getByRole("button", { name: "Reactivate component" }).click();
    await admin.page.getByRole("dialog", { name: "Reactivate component" }).getByRole("button", { name: "Reactivate component" }).click();
    await admin.page.getByText("Component reactivated.").waitFor();
    assert.deepEqual(admin.writes, [
      `POST /api/v1/components/${IDS.child}/retire/ -> 200`,
      `POST /api/v1/components/${IDS.child}/reactivate/ -> 200`,
    ]);
    assert.ok(admin.writes.every((write) => !write.includes("/approvals/")));
  });

  await step(admin.page, "04 A stale direct change shows the 409 message in the dialog and changes nothing", async () => {
    admin.writes.length = 0;
    await openMpa(admin.page, /Life MPA/);
    await actions(admin.page).getByRole("button", { name: "Archive MPA" }).click();
    const dialog = admin.page.getByRole("dialog", { name: "Archive MPA" });
    await dialog.getByLabel(/Reason/).fill("E2E stale");
    assert.equal((await adminApi.call("POST", `/mpas/${IDS.mpa}/archive/`, { reason: "Archived elsewhere" })).status, 200);
    await dialog.getByRole("button", { name: "Archive MPA" }).click();
    await dialog.getByRole("alert").getByText(/already has the requested lifecycle status/).waitFor();
    assert.deepEqual(admin.writes, [`POST /api/v1/mpas/${IDS.mpa}/archive/ -> 409`]);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    assert.equal((await adminApi.call("POST", `/mpas/${IDS.mpa}/reactivate/`, {})).status, 200);
  });

  await step(null, "05 An Admin demoted or disabled mid-dialog is refused with 401 and signed out; nothing changes", async () => {
    const demoted = await newSession(browser, need("E2E_ADMIN2_REFRESH"));
    await openMpa(demoted.page, /Life MPA/);
    await actions(demoted.page).getByRole("button", { name: "Archive MPA" }).click();
    const dialog = demoted.page.getByRole("dialog", { name: "Archive MPA" });
    await dialog.getByLabel(/Reason/).fill("E2E demoted");
    assert.equal((await adminApi.call("PATCH", `/auth/users/${IDS.admin2}/`, { role: "staff" })).status, 200);
    await dialog.getByRole("button", { name: "Archive MPA" }).click();
    await demoted.page.waitForTimeout(2500);
    // Changing an Admin's role revokes their sessions, so the stale dashboard is refused with 401 (not 403) and signs out.
    console.log(`[e2e] demoted-admin outcome: writes=${demoted.writes.join(" | ")} url=${new URL(demoted.page.url()).pathname}`);
    assert.deepEqual(demoted.writes, [`POST /api/v1/mpas/${IDS.mpa}/archive/ -> 401`]);
    assert.equal(new URL(demoted.page.url()).pathname, "/login", "the app returns to sign-in");
    assert.equal(await mpaStatus(IDS.mpa), "active");
    await demoted.context.close();

    const disabled = await newSession(browser, need("E2E_ADMIN3_REFRESH"));
    await openMpa(disabled.page, /Life MPA/);
    await actions(disabled.page).getByRole("button", { name: "Archive MPA" }).click();
    const dialog3 = disabled.page.getByRole("dialog", { name: "Archive MPA" });
    await dialog3.getByLabel(/Reason/).fill("E2E disabled");
    assert.equal((await adminApi.call("PATCH", `/auth/users/${IDS.admin3}/`, { status: "inactive" })).status, 200);
    await dialog3.getByRole("button", { name: "Archive MPA" }).click();
    await disabled.page.waitForTimeout(2500);
    const outcome = disabled.writes.join(" | ");
    console.log(`[e2e] 401 outcome: writes=${outcome} url=${disabled.page.url()} dialogOpen=${await dialog3.isVisible().catch(() => false)}`);
    assert.ok(/-> 401/.test(outcome), `the backend answered 401 (${outcome})`);
    assert.equal(await mpaStatus(IDS.mpa), "active");
    await disabled.context.close();
  });

  await step(staff.page, "06 Staff still submit approval requests, never direct calls, and the direct endpoints refuse them", async () => {
    await openMpa(staff.page, /Life MPA/);
    assert.equal(await actions(staff.page).getByRole("button", { name: "Archive MPA" }).count(), 0, "Staff see request wording");
    await actions(staff.page).getByRole("button", { name: "Request archive" }).click();
    const dialog = staff.page.getByRole("dialog", { name: "Request MPA archive" });
    await dialog.getByText(/Nothing changes until an Admin approves it/).waitFor();
    await dialog.getByLabel(/Reason/).fill("E2E staff request");
    await dialog.getByRole("button", { name: "Submit request" }).click();
    await staff.page.getByText("Lifecycle request submitted.").waitFor();
    assert.deepEqual(staff.writes, ["POST /api/v1/approvals/ -> 201"]);
    assert.equal(await mpaStatus(IDS.mpa), "active", "a request changes nothing");
    for (const [path, body] of [[`/mpas/${IDS.mpa}/archive/`, { reason: "x" }], [`/mpas/${IDS.mpa}/reactivate/`, {}], [`/components/${IDS.child}/retire/`, { reason: "x" }], [`/components/${IDS.child}/reactivate/`, {}]] as const) {
      assert.equal((await staffApi.call("POST", path, body)).status, 403, `${path} must be forbidden for Staff`);
    }
  });

  await step(admin.page, "07 A pending Staff request cannot overwrite a newer direct decision (stale approval refused, still pending)", async () => {
    assert.equal((await adminApi.call("POST", `/mpas/${IDS.mpa}/archive/`, { reason: "Direct Admin decision" })).status, 200);
    await admin.page.goto(`${appOrigin}/dashboard/admin-approvals`);
    await admin.page.locator("main").waitFor();
    const item = admin.page.locator("main li").filter({ hasText: "Life MPA" }).first();
    await item.getByRole("button", { name: "Review details" }).click();
    const detail = admin.page.getByRole("dialog", { name: "Backend approval request" });
    await detail.getByRole("button", { name: /^Approve/ }).click();
    const confirm = admin.page.getByRole("dialog", { name: /^Approve/ });
    await confirm.getByRole("button", { name: /^Confirm approval/ }).click();
    await admin.page.waitForTimeout(1500);
    const pending = (await adminApi.call("GET", "/approvals/?status=pending")).json.results as Array<{ target_mpa_id: string; action: string }>;
    assert.ok(pending.some((request) => request.target_mpa_id === IDS.mpa && request.action === "archive"), "the stale request is still pending");
    const mpa = (await adminApi.call("GET", `/mpas/${IDS.mpa}/`)).json;
    assert.equal(mpa.archive_reason, "Direct Admin decision", "the direct decision was not overwritten");
    assert.equal((await adminApi.call("POST", `/mpas/${IDS.mpa}/reactivate/`, {})).status, 200);
    const stale = pending.find((request: any) => request.target_mpa_id === IDS.mpa && request.action === "archive") as any;
    await confirm.getByRole("button", { name: "Cancel" }).click().catch(() => undefined);
    const rejected = await adminApi.call("POST", `/approvals/${stale.approval_request_id}/reject/`, { reason: "E2E: superseded by a direct decision." });
    assert.equal(rejected.status, 200);
  });

  await step(staff.page, "08 Staff request to retire the last top-level component: the Admin is warned, must acknowledge, and the public map and Researcher API follow", async () => {
    staff.writes.length = 0;
    await openMpa(staff.page, /Solo MPA/);
    await selectComponent(staff.page, /Solo Parent/);
    await actions(staff.page).getByRole("button", { name: "Request retirement" }).click();
    const dialog = staff.page.getByRole("dialog", { name: "Request component retirement" });
    await dialog.getByLabel(/Reason/).fill("E2E last top-level component");
    await dialog.getByRole("button", { name: "Submit request" }).click();
    await staff.page.getByText("Lifecycle request submitted.").waitFor();
    assert.deepEqual(staff.writes, ["POST /api/v1/approvals/ -> 201"]);
    assert.ok((await publicNames()).includes("Solo MPA"));

    await admin.page.goto(`${appOrigin}/dashboard/admin-approvals`);
    await admin.page.locator("main").waitFor();
    const item = admin.page.locator("main li").filter({ hasText: "Solo" }).first();
    await item.getByRole("button", { name: "Review details" }).click();
    const detail = admin.page.getByRole("dialog", { name: "Backend approval request" });
    await detail.getByText("Public map impact").waitFor();
    await detail.getByText(/last active top-level component/).waitFor();
    await detail.getByRole("button", { name: /^Approve/ }).click();
    const confirm = admin.page.getByRole("dialog", { name: /^Approve/ });
    await confirm.getByRole("button", { name: /^Confirm approval/ }).click();
    // The server refused without an acknowledgement: nothing changed, and the dialog now asks for it.
    await confirm.getByText(/Public map impact: Solo MPA/).waitFor();
    await confirm.getByText(/no longer have any active top-level component/).waitFor();
    assert.ok((await publicNames()).includes("Solo MPA"), "still public: the unacknowledged approval was rolled back");
    const unacknowledged = confirm.getByRole("button", { name: "Confirm approval and public map change" });
    assert.equal(await unacknowledged.isDisabled(), true);
    await confirm.getByRole("checkbox", { name: /I understand/ }).check();
    await unacknowledged.click();
    await admin.page.getByText("Approval recorded by the backend.").waitFor();
    assert.equal((await publicNames()).includes("Solo MPA"), false, "the public map reflects the retirement");
    assert.ok((await researchMpaNames()).includes("Solo MPA"), "the MPA itself stays in the Researcher metadata list");
    assert.equal((await researchGet(`/mpas/${IDS.solo}/boundary/`)).status === 200 && JSON.stringify((await researchGet(`/mpas/${IDS.solo}/boundary/`)).json).includes(IDS.soloParent), false, "the retired component is not in Researcher spatial output");
  });

  console.log(`[e2e] COMPLETE ${results.length} steps`);
} finally {
  await browser.close();
  await vite.close();
}
