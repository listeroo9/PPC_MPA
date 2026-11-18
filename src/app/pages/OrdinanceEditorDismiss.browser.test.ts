import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Staff "Propose Ordinance correction": every way of dismissing the dialog (X, Cancel, Escape), with and without unsaved edits.
 * After each dismissal the page must be interactive again: no leftover overlay, no `pointer-events: none` lock, no stuck focus trap.
 */

const MPA = {
  id: "map-mpa", name: "Dismiss MPA", short_name: null, municipality: null, province: null, mpa_type: "marine sanctuary", barangay: "Tagburos", declared_area_ha: "10.2500", status: "active",
  date_established: null, archived: false, archived_at: null, component_count: 0, location_description: null, public_description: null,
  public_history: null, archive_reason: null, primary_ordinance_status: "available", primary_ordinance: null,
};
const ordinanceSummary = { ordinance_id: "ord-100", ordinance_number: "100", title: "Dismiss Ordinance", issuing_body: "City Council", legal_status: "active", lifecycle_status: "active", date_enacted: null, effectivity_date: null };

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

async function openStaff(browser: Browser, base: string) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript(() => { try { localStorage.setItem("mpa-theme", "dark"); } catch { /* ignore */ } });
  await seedAuthenticatedSession(context, "dismiss-refresh");
  const page = await context.newPage();
  await page.route("https://*.tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let response: unknown = { detail: "Not found." };
    let status = 200;
    if (p.endsWith("/auth/refresh/")) response = { access: "a", refresh: "dismiss-refresh" };
    else if (p.endsWith("/auth/me/")) response = { id: "staff-1", email: "user@example.test", name: "Test Staff", role: "Staff", status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) response = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/approvals/") response = list([]);
    else if (p === "/api/v1/mpas/") response = list([MPA]);
    else if (p === "/api/v1/ordinances/") response = list([ordinanceSummary]);
    else if (p === "/api/v1/ordinances/ord-100/") {
      response = {
        ...ordinanceSummary, summary: "Summary.", source_reference: null, retired_at: null, retirement_reason: null, created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z", date_roles: [], linked_mpas: [{ mpa: { mpa_id: "map-mpa", name: "Dismiss MPA", status: "active", archived_at: null }, relationship_scope: "primary", is_primary: true }],
        relationship_summary: { incoming: 0, outgoing: 0 },
        legal_resolution: { "map-mpa": { state: "current", current_ordinance_id: "ord-100", latest_amendment_context: null, candidate_ordinance_ids: ["ord-100"] } },
      };
    } else if (p === "/api/v1/ordinances/ord-100/rules/") {
      response = list([{ rule_id: "rule-1", rule_type: "permitted", rule_label: "Snorkeling", description: "Allowed in daylight.", scope_type: "entire_mpa", scope: null, spatial_component_id: null, component: null, icon_key: null, penalty_amount: null, penalty_currency: null, section_reference: null }]);
    } else if (p === "/api/v1/ordinances/ord-100/relationships/") response = list([]);
    else if (p === "/api/v1/ordinances/ord-100/source-documents/") response = { results: [] };
    else if (p === "/api/v1/ecosystems/") response = list([]);
    else if (p === "/api/v1/mpas/map-mpa/" && route.request().method() === "GET") response = MPA;
    else if (p === "/api/v1/mpas/map-mpa/components/") response = list([]);
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(response) });
  });
  await page.goto(`${base}/dashboard/ordinances`);
  await page.locator("main").waitFor();
  await page.getByRole("heading", { name: "100", exact: true }).waitFor();
  return { page, context };
}

async function openCorrection(page: Page) {
  await page.getByRole("button", { name: "More actions for Ordinance 100" }).click();
  await page.getByRole("menuitem", { name: "Propose correction" }).click();
  const editor = page.getByRole("dialog", { name: "Propose Ordinance correction" });
  await editor.waitFor();
  return editor;
}

/** The page is usable again: nothing modal is left, the body is not locked, and a real click reaches the page. */
async function assertInteractive(page: Page, label: string) {
  const state = () => page.evaluate(() => ({
    dialogs: document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length,
    overlays: document.querySelectorAll('[data-slot="dialog-overlay"], [data-slot="alert-dialog-overlay"]').length,
    bodyPointerEvents: document.body.style.pointerEvents,
    ariaHiddenRoots: [...document.body.children].filter((el) => el.getAttribute("aria-hidden") === "true" && el.tagName !== "SCRIPT").length,
  }));
  // Exit animations may still be running for a moment; the state must settle to clean well within a second or two.
  const deadline = Date.now() + 5_000;
  let leftovers = await state();
  while (Date.now() < deadline && JSON.stringify(leftovers) !== JSON.stringify({ dialogs: 0, overlays: 0, bodyPointerEvents: "", ariaHiddenRoots: 0 })) {
    await page.waitForTimeout(100);
    leftovers = await state();
  }
  assert.deepEqual(leftovers, { dialogs: 0, overlays: 0, bodyPointerEvents: "", ariaHiddenRoots: 0 }, `${label}: no modal state left behind`);
  // A real, unforced click must reach the page (Playwright refuses to click an element that something else covers).
  await page.getByRole("button", { name: "More actions for Ordinance 100" }).click({ timeout: 5_000 });
  await page.getByRole("menuitem", { name: "Propose correction" }).waitFor();
  // Put the menu away again (the Radix menu occasionally ignores a very early Escape; toggling its trigger always closes it).
  await page.keyboard.press("Escape");
  const closed = await page.getByRole("menu").waitFor({ state: "detached", timeout: 2_000 }).then(() => true, () => false);
  if (!closed) {
    await page.getByRole("button", { name: "More actions for Ordinance 100" }).click();
    await page.getByRole("menu").waitFor({ state: "detached" });
  }
}


/**
 * `toBeVisible` and Playwright's hit test both ignore a layer that is visually covered but `pointer-events: none` (Radix sets that on the
 * dialog underneath), so a confirmation hidden behind another dialog would still "pass". This reveals the real paint order: it makes every
 * element hit-testable and asks the browser what is on top at the centre of the confirmation.
 */
async function assertVisuallyOnTop(page: Page, role: "alertdialog" | "dialog", label: string) {
  const result = await page.evaluate((r) => {
    const style = document.createElement("style");
    style.textContent = "* { pointer-events: auto !important; }";
    document.head.append(style);
    try {
      const target = document.querySelector(`[role="${r}"][data-state="open"]`) as HTMLElement | null;
      if (!target) return { found: false, onTop: false, z: "", rect: null };
      const box = target.getBoundingClientRect();
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return { found: true, onTop: Boolean(top && target.contains(top)), z: getComputedStyle(target).zIndex, rect: [box.x, box.y, box.width, box.height] };
    } finally {
      style.remove();
    }
  }, role);
  assert.equal(result.found, true, `${label}: the ${role} is open`);
  assert.equal(result.onTop, true, `${label}: the ${role} is painted above every other layer (z-index ${result.z})`);
}

async function editTitle(editor: ReturnType<Page["getByRole"]>) {
  await editor.getByLabel(/Ordinance Title/).fill("Dismiss Ordinance (edited)");
}

test("untouched Propose Ordinance correction closes with X, Cancel and Escape and leaves the page usable", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await openStaff(browser, base);
    for (const how of ["x", "cancel", "escape"] as const) {
      const editor = await openCorrection(page);
      if (how === "x") await editor.getByRole("button", { name: "Close" }).first().click();
      else if (how === "cancel") await editor.getByRole("button", { name: "Cancel" }).click();
      else await page.keyboard.press("Escape");
      // Untouched correction returns to the read-only view of the same ordinance, which then closes with its own Close.
      const view = page.getByRole("dialog", { name: "Ordinance details" });
      await view.waitFor();
      await view.getByRole("button", { name: "Close" }).first().click();
      await assertInteractive(page, `untouched ${how}`);
    }
    await context.close();
  });
});

test("edited Propose Ordinance correction asks before discarding, and every path leaves the page usable", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await openStaff(browser, base);
    for (const how of ["x", "cancel", "escape"] as const) {
      const editor = await openCorrection(page);
      await editTitle(editor);
      const dismiss = async () => {
        if (how === "x") await editor.getByRole("button", { name: "Close" }).first().click();
        else if (how === "cancel") await editor.getByRole("button", { name: "Cancel" }).click();
        else await page.keyboard.press("Escape");
      };
      await dismiss();
      const confirm = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
      await confirm.waitFor();
      await assertVisuallyOnTop(page, "alertdialog", `edited ${how}`);
      // Keep editing: the edit and the form are still there and still interactive.
      await confirm.getByRole("button", { name: "Keep Editing" }).click();
      await confirm.waitFor({ state: "detached" });
      assert.equal(await editor.getByLabel(/Ordinance Title/).inputValue(), "Dismiss Ordinance (edited)", `${how}: edit kept`);
      await editor.getByLabel(/Ordinance Title/).fill("Dismiss Ordinance (edited again)");
      await dismiss();
      await confirm.waitFor();
      await confirm.getByRole("button", { name: "Discard and Return to View" }).click();
      const view = page.getByRole("dialog", { name: "Ordinance details" });
      await view.waitFor();
      assert.equal(await page.getByRole("alertdialog").count(), 0, `${how}: confirmation closed`);
      await view.getByRole("button", { name: "Close" }).first().click();
      await assertInteractive(page, `edited ${how}`);
      // Reopening shows the stored values again, not the discarded edit.
      const reopened = await openCorrection(page);
      assert.equal(await reopened.getByLabel(/Ordinance Title/).inputValue(), "Dismiss Ordinance", `${how}: discarded edit not restored`);
      await reopened.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("dialog", { name: "Ordinance details" }).getByRole("button", { name: "Close" }).first().click();
      await assertInteractive(page, `reopened after ${how}`);
    }
    await context.close();
  });
});

test("adding and removing a rule entry in a new-ordinance proposal counts as an edit and dismisses cleanly", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await openStaff(browser, base);
    await page.getByRole("button", { name: "Propose Ordinance" }).click();
    const editor = page.getByRole("dialog", { name: "Propose new Ordinance" });
    await editor.waitFor();
    // Untouched: X closes without a confirmation.
    await editor.getByRole("button", { name: "Close" }).first().click();
    await editor.waitFor({ state: "detached" });
    assert.equal(await page.getByRole("alertdialog").count(), 0);
    await assertInteractive(page, "untouched new proposal");

    await page.getByRole("button", { name: "Propose Ordinance" }).click();
    await editor.waitFor();
    await editor.getByRole("button", { name: "Add permitted activity" }).click();
    await editor.getByRole("button", { name: "Close" }).first().click();
    const confirm = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
    await confirm.waitFor();
    await confirm.getByRole("button", { name: "Keep Editing" }).click();
    await confirm.waitFor({ state: "detached" });
    await editor.getByRole("button", { name: "Remove permitted activity 1" }).click();
    // Back to the original content: not dirty, so Cancel closes without a confirmation.
    await editor.getByRole("button", { name: "Cancel" }).click();
    await editor.waitFor({ state: "detached" });
    assert.equal(await page.getByRole("alertdialog").count(), 0);
    await assertInteractive(page, "rule add then remove");

    await page.getByRole("button", { name: "Propose Ordinance" }).click();
    await editor.waitFor();
    await editor.getByRole("button", { name: "Add permitted activity" }).click();
    await page.keyboard.press("Escape");
    await confirm.waitFor();
    await confirm.getByRole("button", { name: "Discard and Exit" }).click();
    await editor.waitFor({ state: "detached" });
    await assertInteractive(page, "rule added then discarded");
    await context.close();
  });
});

test("editing an existing rule and the correction reason, then X, asks first and Keep Editing / Discard both leave the page usable", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await openStaff(browser, base);
    const editor = await openCorrection(page);
    await editor.getByLabel("Reason for correction (required)").fill("testing");
    const description = editor.getByLabel(/^Description \/ condition/).first();
    await description.fill("Allowed in daylight, edited.");
    await editor.getByRole("button", { name: "Close" }).first().click();
    const confirm = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
    await confirm.waitFor();
    await confirm.getByRole("button", { name: "Keep Editing" }).click();
    await confirm.waitFor({ state: "detached" });
    assert.equal(await editor.getByLabel("Reason for correction (required)").inputValue(), "testing");
    assert.equal(await description.inputValue(), "Allowed in daylight, edited.");
    // The form is still fully interactive after Keep Editing.
    await editor.getByLabel("Reason for correction (required)").fill("testing again");
    await editor.getByRole("button", { name: "Close" }).first().click();
    await confirm.waitFor();
    await confirm.getByRole("button", { name: "Discard and Return to View" }).click();
    const view = page.getByRole("dialog", { name: "Ordinance details" });
    await view.waitFor();
    await view.getByRole("button", { name: "Close" }).first().click();
    await assertInteractive(page, "edited rule and reason");
    await context.close();
  });
});

test("real hierarchy: View Details, Propose correction, edit, then X shows the confirmation on top; Keep Editing and Discard both work, repeatedly", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await openStaff(browser, base);
    for (const edit of ["title", "rule"] as const) {
      for (let round = 1; round <= 2; round += 1) {
        const label = `${edit} round ${round}`;
        await page.getByRole("button", { name: "View Details" }).click();
        const view = page.getByRole("dialog", { name: "Ordinance details" });
        await view.waitFor();
        await view.getByRole("button", { name: /Propose correction/ }).click();
        const editor = page.getByRole("dialog", { name: "Propose Ordinance correction" });
        await editor.waitFor();
        const field = edit === "title" ? editor.getByLabel(/Ordinance Title/) : editor.getByLabel(/^Description \/ condition/).first();
        const edited = `Edited ${label}`;
        await field.fill(edited);
        await editor.getByRole("button", { name: "Close" }).first().click();
        const confirm = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
        await confirm.waitFor();
        await assertVisuallyOnTop(page, "alertdialog", label);
        assert.equal(await confirm.getByRole("button", { name: "Keep Editing" }).isVisible(), true);
        // Keep Editing: back in the form, value kept, focus inside the form (not lost to the page behind).
        await confirm.getByRole("button", { name: "Keep Editing" }).click();
        await confirm.waitFor({ state: "detached" });
        assert.equal(await field.inputValue(), edited, `${label}: value kept`);
        assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="ordinance-view-details"]'))), true, `${label}: focus returned inside the form`);
        await assertVisuallyOnTop(page, "dialog", `${label} after Keep Editing`);
        await field.fill(`${edited} again`);
        await editor.getByRole("button", { name: "Close" }).first().click();
        await confirm.waitFor();
        await assertVisuallyOnTop(page, "alertdialog", `${label} second X`);
        await confirm.getByRole("button", { name: "Discard and Return to View" }).click();
        const backToView = page.getByRole("dialog", { name: "Ordinance details" });
        await backToView.waitFor();
        await assertVisuallyOnTop(page, "dialog", `${label} view after discard`);
        await backToView.getByRole("button", { name: "Close" }).first().click();
        await assertInteractive(page, label);
      }
    }
    await context.close();
  });
});
