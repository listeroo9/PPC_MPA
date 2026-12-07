import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { scanAccessibility } from "../test-utils/axe.ts";

/**
 * UI-012: the MPA metadata and spatial component metadata dialogs ask before discarding edits.
 * Cancel, Escape, the X and the backdrop close at once when nothing changed; otherwise "Discard unsaved changes?" appears above the form.
 * Mocked API; every write is recorded so Discard can be shown to submit nothing.
 */

async function withServer(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try {
    await fn(browser, `http://127.0.0.1:${address.port}`);
  } finally {
    await browser.close();
    await vite.close();
  }
}

const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
const MPA = {
  id: "mpa-1", name: "Reef Sanctuary of Santa Lourdes", short_name: null, municipality: "Puerto Princesa City", province: "Palawan", mpa_type: "locally-managed", sitio: null, barangay: "Santa Lourdes",
  declared_area_ha: "10.2500", status: "active", date_established: "2012-05-14", archived: false, archived_at: null, component_count: 2, location_description: "Off the eastern coast.",
  public_description: "A community-managed sanctuary.", public_history: null, archive_reason: null, primary_ordinance_status: "available", primary_ordinance: null,
};
const component = (n: number) => ({ component_id: `c${n}`, mpa_id: "mpa-1", name: `Component ${n}`, component_type: "core-zone", parent_component_id: null, display_order: n, status: "active", retired_at: null, retirement_reason: null, establishing_ordinance: null });

interface Harness { page: Page; writes: string[]; setPatch: (mode: "ok" | "fail" | "hold") => void; release: () => void; close: () => Promise<void> }

async function open(browser: Browser, base: string, role: "Admin" | "Staff", theme: "dark" | "light", viewport = { width: 1280, height: 900 }): Promise<Harness> {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 800 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, theme);
  await seedAuthenticatedSession(context, "unsaved-refresh");
  const page = await context.newPage();
  const writes: string[] = [];
  let patchMode: "ok" | "fail" | "hold" = "ok";
  let held: (() => void) | null = null;
  await page.route("https://*tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const p = new URL(request.url()).pathname;
    const method = request.method();
    let status = 200;
    let body: unknown = list([]);
    if (method !== "GET" && !p.endsWith("/auth/refresh/")) writes.push(`${method} ${p}`);
    if (p.endsWith("/auth/refresh/")) body = { access: "a", refresh: "unsaved-refresh" };
    else if (p.endsWith("/auth/me/")) body = { id: "user-1", email: "user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (method === "PATCH" && (p === "/api/v1/mpas/mpa-1/" || /\/components\/c\d\/$/.test(p))) {
      if (patchMode === "hold") await new Promise<void>((resolveHold) => { held = resolveHold; });
      if (patchMode === "fail") { status = 500; body = { detail: "The server could not save this change (simulated)." }; }
      else body = p === "/api/v1/mpas/mpa-1/" ? { ...MPA, ...(request.postDataJSON() as object) } : { ...component(1), ...(request.postDataJSON() as object) };
    } else if (p === "/api/v1/approvals/") body = list([]);
    else if (p === "/api/v1/mpas/") body = list([MPA]);
    else if (p === "/api/v1/mpas/mpa-1/") body = MPA;
    else if (p === "/api/v1/mpas/mpa-1/components/") body = list([component(1), component(2)]);
    else if (/\/components\/c\d\/$/.test(p)) body = { ...component(Number(p.match(/c(\d)\/$/)![1])), zone_name: "Zone A", site_name: null, boundary_description: "Reef flat.", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
    else if (/current-boundary/.test(p)) { status = 404; body = { detail: "No current authoritative boundary." }; }
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/dashboard/map/edit`);
  // Below desktop the MPA list is a peek bar over the map: open it first (desktop has no such bar).
  if (viewport.width < 1100) {
    const peek = page.getByRole("button", { name: /All MPAs \(1\)/ });
    await peek.waitFor({ timeout: 30_000 });
    if ((await peek.getAttribute("aria-expanded")) === "false") await peek.click();
  }
  await page.getByText(MPA.name, { exact: true }).first().click({ timeout: 30_000 });
  await page.waitForTimeout(900);
  // Selecting collapses the sheet to a bar with a Details button; the record actions live in the details sheet.
  if (viewport.width < 1100) { await page.getByRole("button", { name: "Details" }).click(); await page.waitForTimeout(700); }
  return { page, writes, setPatch: (mode) => { patchMode = mode; }, release: () => { held?.(); held = null; }, close: () => context.close() };
}

const titles = (page: Page) => page.evaluate(() => [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].map((d) => document.getElementById(d.getAttribute("aria-labelledby") ?? "")?.textContent ?? ""));
const active = (page: Page) => page.evaluate(() => { const e = document.activeElement; return e ? (e.getAttribute("aria-label") || e.id || e.textContent || e.tagName).trim() : ""; });
async function settle(page: Page, expected: string[]) {
  const deadline = Date.now() + 5_000;
  let found = await titles(page);
  while (Date.now() < deadline && JSON.stringify(found) !== JSON.stringify(expected)) { await page.waitForTimeout(100); found = await titles(page); }
  assert.deepEqual(found, expected);
  await page.waitForTimeout(250);
}
const clean = async (page: Page) => {
  assert.equal(await page.locator('[data-slot="dialog-overlay"], [data-slot="alert-dialog-overlay"]').count(), 0, "no stale overlay");
  assert.equal(await page.evaluate(() => document.body.style.pointerEvents), "", "the page is not locked");
};

const META = "Edit MPA metadata";
const DISCARD = "Discard unsaved changes?";

for (const theme of ["dark", "light"] as const) {
  test(`UI-012 MPA metadata (${theme}): clean closes at once; edited asks; Keep Editing keeps values; Discard submits nothing`, { timeout: 240_000 }, async () => {
    await withServer(async (browser, base) => {
      const h = await open(browser, base, "Admin", theme);
      const { page } = h;
      const opener = page.getByRole("button", { name: META });
      const dialog = page.getByRole("dialog", { name: META });
      const openIt = async () => { await opener.click(); await dialog.waitFor(); await page.waitForTimeout(500); };

      // Nothing changed (even after focusing and clicking around): Cancel, Escape and the X close without a prompt.
      await openIt();
      await dialog.getByLabel("MPA name").click();
      await dialog.getByLabel("Province").focus();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await settle(page, []);
      assert.equal(await active(page), META, "focus returns to the opener");
      await openIt();
      await page.keyboard.press("Escape");
      await settle(page, []);
      await openIt();
      await dialog.getByRole("button", { name: "Close" }).click();
      await settle(page, []);
      await clean(page);

      // Edited: Cancel asks. Keep Editing keeps every value and the form.
      await openIt();
      await dialog.getByLabel("MPA name").fill("Renamed reef");
      await dialog.getByLabel("Short name").fill("RR");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await settle(page, [META, DISCARD]);
      assert.equal(await page.getByRole("alertdialog").count(), 1, "exactly one confirmation");
      await page.waitForTimeout(500);
      assert.deepEqual(await scanAccessibility(page, { include: '[role="alertdialog"]' }), [], "axe: the confirmation");
      await page.getByRole("button", { name: "Keep Editing" }).click();
      await settle(page, [META]);
      assert.equal(await dialog.getByLabel("MPA name").inputValue(), "Renamed reef");
      assert.equal(await dialog.getByLabel("Short name").inputValue(), "RR");
      assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), true, "focus stays inside the form");

      // Escape asks; Escape again closes only the confirmation.
      await page.keyboard.press("Escape");
      await settle(page, [META, DISCARD]);
      await page.keyboard.press("Escape");
      await settle(page, [META]);
      assert.equal(await dialog.getByLabel("MPA name").inputValue(), "Renamed reef", "values survive Escape on the confirmation");

      // The X asks too; then Discard closes the form and submits nothing.
      await dialog.getByRole("button", { name: "Close" }).click();
      await settle(page, [META, DISCARD]);
      await page.getByRole("button", { name: "Discard and Exit" }).click();
      await settle(page, []);
      assert.equal(await active(page), META, "focus returns to the form's opener after Discard");
      await clean(page);
      assert.deepEqual(h.writes, [], "Discard submitted nothing");

      // Reopening shows the saved values, not the discarded ones.
      await openIt();
      assert.equal(await dialog.getByLabel("MPA name").inputValue(), MPA.name);
      assert.equal(await dialog.getByLabel("Short name").inputValue(), "");

      // Clearing a field is a change; putting a value back is not; a numerically identical area is not.
      await dialog.getByLabel("Province").fill("");
      await page.keyboard.press("Escape");
      await settle(page, [META, DISCARD]);
      await page.getByRole("button", { name: "Keep Editing" }).click();
      await settle(page, [META]);
      await dialog.getByLabel("Province").fill("Palawan");
      await dialog.getByLabel("Declared Total MPA Area (hectares)").fill("10.25");
      await page.keyboard.press("Escape");
      await settle(page, []);
      await clean(page);
      assert.deepEqual(h.writes, []);
      await h.close();
    });
  });
}

test("UI-012 MPA metadata: a failed save keeps the form and values, a save in flight is not interrupted, a successful save closes once", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const h = await open(browser, base, "Admin", "dark");
    const { page } = h;
    const dialog = page.getByRole("dialog", { name: META });
    await page.getByRole("button", { name: META }).click();
    await dialog.waitFor();
    await page.waitForTimeout(500);
    await dialog.getByLabel("MPA name").fill("Renamed reef");

    // failure: the dialog stays, the message shows, the edit is kept, and leaving still asks
    h.setPatch("fail");
    await dialog.getByRole("button", { name: "Save metadata" }).click();
    await dialog.getByRole("alert").waitFor();
    assert.equal(await dialog.getByLabel("MPA name").inputValue(), "Renamed reef");
    await page.keyboard.press("Escape");
    await settle(page, [META, DISCARD]);
    await page.getByRole("button", { name: "Keep Editing" }).click();
    await settle(page, [META]);

    // in flight: Escape and Cancel do nothing, inputs are locked, and only one request is sent
    h.setPatch("hold");
    const before = h.writes.length;
    await dialog.getByRole("button", { name: "Save metadata" }).click();
    await dialog.getByRole("button", { name: "Saving…" }).waitFor();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    assert.deepEqual(await titles(page), [META], "Escape neither closes the form nor opens the confirmation while saving");
    assert.equal(await dialog.getByRole("button", { name: "Cancel" }).isDisabled(), true);
    assert.equal(h.writes.length, before + 1, "exactly one request while saving");
    h.release();

    // success: the existing workflow closes the form
    await settle(page, []);
    assert.equal(h.writes.filter((line) => line.startsWith("PATCH /api/v1/mpas/mpa-1/")).length, 2, "one failed and one completed save, no duplicates");
    await clean(page);
    await h.close();
  });
});

test("UI-012 component metadata: Add and Edit are guarded, and an untouched Edit closes at once", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const h = await open(browser, base, "Admin", "dark");
    const { page } = h;
    // Add (create mode): clean closes, typed asks
    const add = page.getByRole("button", { name: "Add component" });
    const addDialog = page.getByRole("dialog", { name: "Add spatial component" });
    await add.click();
    await addDialog.waitFor();
    await page.waitForTimeout(500);
    await page.keyboard.press("Escape");
    await settle(page, []);
    await add.click();
    await addDialog.waitFor();
    await addDialog.getByLabel("Component name").fill("New zone");
    await addDialog.getByRole("button", { name: "Cancel" }).click();
    await settle(page, ["Add spatial component", DISCARD]);
    await page.getByRole("button", { name: "Keep Editing" }).click();
    await settle(page, ["Add spatial component"]);
    assert.equal(await addDialog.getByLabel("Component name").inputValue(), "New zone");
    await addDialog.getByRole("button", { name: "Close" }).click();
    await settle(page, ["Add spatial component", DISCARD]);
    await page.getByRole("button", { name: "Discard Changes" }).click();
    await settle(page, []);
    await clean(page);

    // Edit (existing component)
    await page.getByRole("button", { name: /^Component 2/ }).first().click();
    await page.getByRole("button", { name: "Edit component" }).click();
    const editDialog = page.getByRole("dialog", { name: "Edit component metadata" });
    await editDialog.waitFor();
    await page.waitForTimeout(600);
    await editDialog.getByLabel("Display order").focus();
    await page.keyboard.press("Escape");
    await settle(page, []);
    await page.getByRole("button", { name: "Edit component" }).click();
    await editDialog.waitFor();
    await page.waitForTimeout(600);
    await editDialog.getByLabel("Component name").fill("Component 2 renamed");
    await page.keyboard.press("Escape");
    await settle(page, ["Edit component metadata", DISCARD]);
    await page.getByRole("button", { name: "Discard Changes" }).click();
    await settle(page, []);
    await clean(page);
    assert.deepEqual(h.writes, [], "nothing was submitted");
    await h.close();
  });
});

test("UI-012 Staff proposal wording and the phone sheet: the confirmation fits at 390px and 320px", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) {
      const h = await open(browser, base, "Staff", "dark", viewport);
      const { page } = h;
      await page.getByRole("button", { name: "Propose metadata change" }).click();
      const dialog = page.getByRole("dialog", { name: "Propose MPA metadata change" });
      await dialog.waitFor();
      await page.waitForTimeout(600);
      await dialog.getByLabel("MPA name").fill("Proposed rename");
      await page.keyboard.press("Escape");
      await settle(page, ["Propose MPA metadata change", DISCARD]);
      const geometry = await page.getByRole("alertdialog").evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: document.documentElement.clientWidth, vh: window.innerHeight, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
      assert.ok(geometry.left >= 0 && geometry.right <= geometry.vw + 1 && geometry.top >= 0 && geometry.bottom <= geometry.vh + 1, `the confirmation fits the ${viewport.width}px screen`);
      assert.ok(geometry.overflow <= 0, "no horizontal overflow");
      assert.ok(await page.getByText("Your proposed changes have not been submitted.").isVisible(), "Staff proposal wording");
      assert.ok(await page.getByRole("button", { name: "Discard and Exit" }).isVisible());
      await page.getByRole("button", { name: "Keep Editing" }).click();
      await settle(page, ["Propose MPA metadata change"]);
      assert.equal(await dialog.getByLabel("MPA name").inputValue(), "Proposed rename");
      await page.keyboard.press("Escape");
      await settle(page, ["Propose MPA metadata change", DISCARD]);
      await page.getByRole("button", { name: "Discard and Exit" }).click();
      await settle(page, []);
      await clean(page);
      assert.deepEqual(h.writes, [], "a discarded proposal submits nothing");
      await h.close();
    }
  });
});
