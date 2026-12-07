import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { scanAccessibility } from "../test-utils/axe.ts";

/**
 * Guided validation (lib/guidedValidation): a blocked submission marks every invalid field (aria-invalid + an inline message), scrolls the
 * first into view inside its own scroll container and focuses it; values are kept, each error clears when its value becomes valid, and
 * nothing is written. Manual MPA entry (Admin and Staff), MPA metadata, and the Staff field incident form. Mocked API; writes are recorded.
 * (Ordinance registration and correction: OrdinanceLegalDates.browser.test.ts.)
 */

const SHOTS = process.env.GUIDED_SHOTS_DIR;

async function withServer(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn(browser, `http://127.0.0.1:${address.port}`); } finally { await browser.close(); await vite.close(); }
}

const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
const MPA = {
  id: "mpa-1", name: "Reef Sanctuary of Santa Lourdes", short_name: null, municipality: "Puerto Princesa City", province: "Palawan", mpa_type: "locally-managed", sitio: null, barangay: "Santa Lourdes",
  declared_area_ha: "10.2500", status: "active", date_established: null, archived: false, archived_at: null, component_count: 0, location_description: null,
  public_description: null, public_history: null, archive_reason: null, primary_ordinance_status: "available", primary_ordinance: null,
};

async function open(browser: Browser, base: string, path: string, role: "Admin" | "Staff", theme: "dark" | "light" = "dark", options: { holdCreates?: boolean } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, theme);
  await seedAuthenticatedSession(context, "guided-refresh");
  const page = await context.newPage();
  const writes: string[] = [];
  const held: Array<() => void> = [];
  await page.route((url) => url.hostname !== "127.0.0.1", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const p = new URL(request.url()).pathname;
    const method = request.method();
    let status = 200;
    let body: unknown = list([]);
    if (method !== "GET" && !p.endsWith("/auth/refresh/")) writes.push(`${method} ${p}`);
    if (p.endsWith("/auth/refresh/")) body = { access: "a", refresh: "guided-refresh" };
    else if (p.endsWith("/auth/me/")) body = { id: "user-1", email: "user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (method === "PATCH" && p === "/api/v1/mpas/mpa-1/") body = { ...MPA, ...(request.postDataJSON() as object) };
    else if (options.holdCreates && method === "POST" && (p === "/api/v1/manual-mpa-entries/" || p === "/api/v1/approvals/")) {
      // Pending until the test releases it, then failing (so a retry can be shown).
      await new Promise<void>((release) => held.push(release));
      status = 500;
      body = { detail: "The server could not save this record (simulated)." };
    }
    else if (method !== "GET") { status = 400; body = { detail: "Not handled by this mock." }; }
    else if (p === "/api/v1/mpas/") body = list([MPA]);
    else if (p === "/api/v1/mpas/mpa-1/") body = MPA;
    else if (/current-boundary/.test(p)) { status = 404; body = { detail: "No current authoritative boundary." }; }
    else if (p.includes("system-settings")) body = {};
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  await page.locator("main").waitFor();
  return { page, context, writes, release: () => { held.splice(0).forEach((release) => release()); } };
}

const invalidIds = (scope: Locator) => scope.evaluate((root) => [...root.querySelectorAll('[aria-invalid="true"]')].map((element) => element.id));
const activeId = (page: Page) => page.evaluate(() => document.activeElement?.id ?? "");
/** The focused control is on screen, inside the viewport and inside every scrolling ancestor. */
const focusedInView = (page: Page) => page.evaluate(() => {
  const element = document.activeElement as HTMLElement | null;
  if (!element) return false;
  const rect = element.getBoundingClientRect();
  if (rect.top < 0 || rect.bottom > window.innerHeight) return false;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (!/(auto|scroll)/.test(style.overflowY)) continue;
    const box = parent.getBoundingClientRect();
    if (rect.top < box.top - 1 || rect.bottom > box.bottom + 1) return false;
  }
  return true;
});
async function guided(page: Page, expectedFirst: string) {
  await page.waitForFunction((id) => document.activeElement?.id === id, expectedFirst, { timeout: 10_000 });
  await page.waitForTimeout(700); // the smooth scroll settles
  assert.equal(await focusedInView(page), true, `${expectedFirst} is scrolled into view`);
}
const errorText = (scope: Locator, id: string) => scope.locator(`[id="${id}-error"]`).innerText();
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, `${name}.png`) });
}

for (const role of ["Admin", "Staff"] as const) {
  test(`Manual MPA entry (${role}): a blocked save marks the required fields, focuses the first and sends nothing`, { timeout: 180_000 }, async () => {
    await withServer(async (browser, base) => {
      const { page, context, writes } = await open(browser, base, "/dashboard/map/edit", role, role === "Admin" ? "dark" : "light");
      await page.getByRole("button", { name: role === "Admin" ? "Add MPA Record" : "Propose MPA Record" }).first().click();
      const dialog = page.getByTestId("mpa-record-dialog");
      await dialog.getByText("Manual encoded entry", { exact: true }).waitFor();
      await page.waitForTimeout(600);
      assert.deepEqual(await invalidIds(dialog), [], "an untouched form shows no field errors");
      assert.equal(await dialog.getByTestId("mpa-validation-message").count(), 0, "and no premature required-field warning");
      // an optional field stays blank throughout: Date established is not required
      const submit = dialog.getByRole("button", { name: role === "Admin" ? "Save MPA Record" : "Send to Admin", exact: true });
      assert.equal(await submit.isEnabled(), true, "the action stays available so it can explain what is missing");
      await submit.click();
      await guided(page, "mpa-name");
      const invalid = await invalidIds(dialog);
      for (const id of ["mpa-name", "ordinance-number", "ordinance-title", "issuing-body"]) assert.ok(invalid.includes(id), `${id} is marked`);
      assert.ok(invalid.some((id) => id.endsWith("-name") && id !== "mpa-name"), "the component name is marked");
      assert.equal(await errorText(dialog, "mpa-name"), "MPA Name / Complete Name is required.");
      assert.equal(await dialog.getByTestId("mpa-validation-message").innerText(), "MPA Name / Complete Name is required.", "the general warning appears after the attempt");
      assert.equal(await dialog.locator("#mpa-name").getAttribute("aria-describedby"), "mpa-name-error");
      await shot(page, `manual-mpa-${role.toLowerCase()}-${role === "Admin" ? "dark" : "light"}`);
      assert.deepEqual(await scanAccessibility(page, { include: '[data-testid="mpa-record-dialog"]' }).then((found) => found.filter((item) => item.impact === "critical" || item.impact === "serious").map((item) => item.id)), [], "axe: no serious findings with errors shown");

      await dialog.locator("#mpa-name").fill("Guided Reef");
      await page.waitForTimeout(200);
      assert.equal(await dialog.locator("#mpa-name").getAttribute("aria-invalid"), null, "the corrected field clears");
      assert.equal(await dialog.locator("#mpa-name-error").count(), 0);
      assert.ok((await invalidIds(dialog)).includes("ordinance-number"), "the others stay marked");
      assert.equal(await activeId(page), "mpa-name", "typing never moves focus");
      await submit.click();
      await guided(page, "ordinance-number");
      assert.equal(await dialog.locator("#mpa-name").inputValue(), "Guided Reef", "entered values are kept");
      assert.deepEqual(writes, [], "a blocked save sends nothing");
      await context.close();
    });
  });
}

test("MPA metadata: a blank name and an invalid area are marked, the first focused; correcting them saves", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, writes } = await open(browser, base, "/dashboard/map/edit", "Admin", "light");
    await page.getByText(MPA.name, { exact: true }).first().click({ timeout: 30_000 });
    await page.waitForTimeout(900);
    await page.getByRole("button", { name: "Edit MPA metadata" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit MPA metadata" });
    await dialog.waitFor();
    await page.waitForTimeout(500);
    await dialog.getByLabel("MPA name").fill("");
    await dialog.getByLabel("Declared Total MPA Area (hectares)").fill("-4");
    await dialog.getByLabel("Short name").fill("GR");
    // The shared record form marks a required field once it is left blank; the area is checked when a save is attempted.
    assert.deepEqual(await invalidIds(dialog), ["mpa-name"], "only the left-blank required field before a save is attempted");
    await dialog.getByRole("button", { name: "Save metadata" }).click();
    // POL-03: the metadata entry point is the shared record form (its ids and messages).
    await guided(page, "mpa-name");
    assert.deepEqual(await invalidIds(dialog), ["mpa-name", "declared-area"]);
    assert.equal(await errorText(dialog, "mpa-name"), "MPA Name / Complete Name is required.");
    assert.equal(await dialog.locator("#declared-area").getAttribute("aria-describedby"), "declared-area-hint declared-area-error", "the hint is kept with the error");
    assert.equal(await dialog.getByLabel("Short name").inputValue(), "GR");
    await shot(page, "mpa-metadata-light");
    assert.deepEqual(writes, []);
    await dialog.getByLabel("MPA name").fill("Renamed reef");
    assert.deepEqual(await invalidIds(dialog), ["declared-area"]);
    await dialog.getByLabel("Declared Total MPA Area (hectares)").fill("");
    assert.deepEqual(await invalidIds(dialog), [], "a blank optional area is accepted");
    await dialog.getByRole("button", { name: "Save metadata" }).click();
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), null, { timeout: 15_000 });
    assert.deepEqual(writes, ["PATCH /api/v1/mpas/mpa-1/"], "the valid save is sent once");
    await context.close();
  });
});

test("Field incident (Staff): submit marks every submission requirement in form order; a draft checks only the coordinate pair", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, writes } = await open(browser, base, "/dashboard/field-incident-log", "Staff");
    const form = page.locator("form").filter({ has: page.locator("#incident-type") });
    await form.waitFor({ timeout: 30_000 });
    await form.locator("#incident-type").fill("Illegal fishing");
    assert.deepEqual(await invalidIds(form), []);
    await page.getByRole("button", { name: "Submit for review" }).click();
    await guided(page, "incident-mpa");
    assert.deepEqual(await invalidIds(form), ["incident-mpa", "report-source", "severity", "priority", "narrative"], "location certainty 'unknown' needs no location");
    assert.equal(await errorText(form, "narrative"), "Incident narrative is required.");
    await shot(page, "field-incident-dark");

    // conditional requirements follow the location certainty
    await form.locator("#location-certainty").selectOption("approximate");
    assert.ok((await invalidIds(form)).includes("location-description"));
    await form.locator("#location-certainty").selectOption("exact");
    assert.ok((await invalidIds(form)).includes("latitude") && (await invalidIds(form)).includes("longitude"));
    assert.equal(await form.locator("#incident-type").inputValue(), "Illegal fishing", "values are kept");
    assert.deepEqual(writes, [], "a blocked submission saves and sends nothing");
    const summary = page.getByText("Complete the highlighted fields to submit this report for review.", { exact: true });
    assert.equal(await summary.count(), 1, "the general summary is shown");
    await form.locator("#location-certainty").selectOption("unknown");
    await form.locator("#incident-mpa").selectOption("mpa-1");
    for (const id of ["report-source", "severity", "priority"]) await form.locator(`#${id}`).selectOption({ index: 1 });
    await form.locator("#narrative").fill("Observed at dawn.");
    assert.deepEqual(await invalidIds(form), []);
    assert.equal(await summary.count(), 0, "the summary clears once its field errors are resolved");
    assert.deepEqual(writes, []);

    // Save draft stays permissive: only a half-entered coordinate pair blocks it
    await form.locator("#latitude").fill("9.75");
    await page.getByRole("button", { name: "Save draft" }).click();
    await guided(page, "longitude");
    assert.deepEqual(await invalidIds(form), ["longitude"]);
    assert.deepEqual(writes, []);
    await form.locator("#latitude").fill("");
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.waitForTimeout(800);
    assert.deepEqual(writes, ["POST /api/v1/incidents/"], "an incomplete draft is still saved");
    await context.close();
  });
});

for (const role of ["Admin", "Staff"] as const) {
  test(`Manual MPA entry (${role}): repeated clicks while a save is pending send one request; a failure releases the guard for a retry`, { timeout: 180_000 }, async () => {
    await withServer(async (browser, base) => {
      const { page, context, writes, release } = await open(browser, base, "/dashboard/map/edit", role, "dark", { holdCreates: true });
      await page.getByRole("button", { name: role === "Admin" ? "Add MPA Record" : "Propose MPA Record" }).first().click();
      const dialog = page.getByTestId("mpa-record-dialog");
      await dialog.getByText("Manual encoded entry", { exact: true }).waitFor();
      await dialog.locator("#mpa-name").fill("Guarded Reef");
      await dialog.locator("#ordinance-number").fill("777");
      await dialog.locator("#ordinance-title").fill("Guarded Reef Ordinance");
      await dialog.locator("#issuing-body").fill("City Council");
      const component = dialog.getByRole("article", { name: "Boundary component 1" });
      await component.getByRole("textbox", { name: "Component Name" }).fill("Main reserve");
      await component.getByLabel("Component Role / Zone Type").selectOption({ index: 1 });
      const label = role === "Admin" ? "Save MPA Record" : "Send to Admin";
      const expected = role === "Admin" ? "POST /api/v1/manual-mpa-entries/" : "POST /api/v1/approvals/";
      const clickThrice = () => page.evaluate((text) => {
        const button = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="mpa-record-dialog"] button')].find((item) => item.textContent?.includes(text));
        if (!button) throw new Error(`no ${text} button`);
        button.click(); button.click(); button.click(); // one tick: React has not re-rendered between the clicks
      }, label);

      await clickThrice();
      await page.waitForFunction(() => document.querySelector('[data-testid="mpa-record-dialog"] button[aria-busy="true"]') !== null, null, { timeout: 10_000 });
      await page.waitForTimeout(800);
      assert.deepEqual(writes, [expected], "three clicks in one tick while pending: one request");
      const busy = dialog.locator('button[aria-busy="true"]');
      assert.equal(await busy.isDisabled(), true, "the action is disabled with a loading state while pending");
      await busy.click({ force: true }).catch(() => undefined);
      await page.waitForTimeout(300);
      assert.equal(writes.length, 1, "a click on the busy action sends nothing");

      release();
      await page.waitForFunction(() => !document.querySelector('[data-testid="mpa-record-dialog"] button[aria-busy="true"]'), null, { timeout: 15_000 });
      assert.equal(await dialog.locator("#mpa-name").inputValue(), "Guarded Reef", "entered values survive the failure");
      await clickThrice();
      await page.waitForFunction((count) => document.querySelectorAll('[data-testid="mpa-record-dialog"] button[aria-busy="true"]').length > 0 || count > 0, writes.length, { timeout: 10_000 });
      await page.waitForTimeout(800);
      assert.deepEqual(writes, [expected, expected], "after the failure, a retry is sent once");
      release();
      await context.close();
    });
  });
}
