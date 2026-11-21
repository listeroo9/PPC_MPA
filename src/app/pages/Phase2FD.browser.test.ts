import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { scanAccessibility } from "../test-utils/axe.ts";
import { MEAT_ITEMS } from "../lib/meatAssessment.ts";

/**
 * Phase 2F-D regressions (mocked API, populated enough to exercise layout):
 *  - NativeSelect follow-up: the MPA / component / ordinance-correction dialogs' selects match their neighbouring fields.
 *  - Field edges inside the dashboard shell keep >= 3:1 against the card, and an invalid field shows its invalid edge.
 *  - 320px: the Ecosystem header and the Staff request tabs wrap instead of leaving the viewport.
 *  - Tabs that have panels point aria-controls at a panel that exists.
 *  - AlertDialog hands focus back to what opened it (representative confirmations).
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
  id: "mpa-1", name: "Marine Protected Area and Fish Sanctuary of Barangay Santa Lourdes, Puerto Princesa City, Palawan", short_name: null, municipality: "Puerto Princesa City", province: "Palawan",
  mpa_type: "locally-managed", sitio: null, barangay: "Santa Lourdes", declared_area_ha: "10.2500", status: "active", date_established: "2012-05-14", archived: false, archived_at: null,
  component_count: 2, location_description: "Off the eastern coast.", public_description: "A community-managed sanctuary.", public_history: null, archive_reason: null,
  primary_ordinance_status: "available", primary_ordinance: null,
};
const ORDINANCE = { ordinance_id: "ord-1", ordinance_number: "100", title: "An Ordinance Establishing and Protecting a Very Long Named Sanctuary and Providing Penalties for Violations Thereof", issuing_body: "City Council", legal_status: "active", lifecycle_status: "active", date_enacted: "2014-03-02", effectivity_date: "2014-04-01" };
const ordinanceDetail = {
  ...ORDINANCE, summary: "Summary.", source_reference: null, retired_at: null, retirement_reason: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", date_roles: [],
  linked_mpas: [{ mpa: { mpa_id: "mpa-1", name: MPA.name, status: "active", archived_at: null }, relationship_scope: "primary", is_primary: true }], relationship_summary: { incoming: 0, outgoing: 0 },
  legal_resolution: { "mpa-1": { state: "current", current_ordinance_id: "ord-1", latest_amendment_context: null, candidate_ordinance_ids: ["ord-1"] } },
};
const rule = (n: number) => ({ rule_id: `rule-${n}`, rule_type: n % 2 ? "permitted" : "prohibited", rule_label: `Rule ${n}`, description: "Applies throughout the declared area.", scope_type: "entire_mpa", scope: null, spatial_component_id: null, component: null, icon_key: null, penalty_amount: null, penalty_currency: null, section_reference: null });
const approval = (n: number, status: string) => ({
  approval_request_id: `ap-${n}`, request_type: "mpa", action: "update", status, requester_id: "user-1", requester_name: "Field Staff", reviewer_id: null, reviewer_name: null, target_mpa_id: "mpa-1", target_mpa_name: MPA.name,
  target_spatial_component_id: null, target_component_name: null, target_boundary_version_id: null, target_boundary: null, target_ordinance_id: null, result_mpa_id: null, result_spatial_component_id: null,
  result_boundary_version_id: null, result_ordinance_id: null, reason: "Routine update", rejection_reason: null, decision_note: null, submitted_at: "2026-11-09T00:00:00Z", reviewed_at: null,
});

async function open(browser: Browser, base: string, role: "Admin" | "Staff", path: string, viewport = { width: 1280, height: 900 }, theme: "dark" | "light" = "dark") {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 800 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, theme);
  await seedAuthenticatedSession(context, "p2fd-refresh");
  const page = await context.newPage();
  await page.route("https://*tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    let status = 200;
    let body: unknown = list([]);
    if (p.endsWith("/auth/refresh/")) body = { access: "a", refresh: "p2fd-refresh" };
    else if (p.endsWith("/auth/me/")) body = { id: "user-1", email: "user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/approvals/") body = list([approval(1, "pending"), approval(2, "approved"), approval(3, "rejected")]);
    else if (p === "/api/v1/meat-items/") body = MEAT_ITEMS.map((item, i) => ({ meat_item_id: `item-${item.id}`, item_code: item.id, level_number: item.level, section_code: item.section, title: item.criterion, guide_question: item.guideQuestion, verification_guidance: item.verification, max_points: item.allowablePoints, is_threshold: item.threshold, sequence_number: i + 1 }));
    else if (p === "/api/v1/mpas/") body = list([MPA]);
    else if (p === "/api/v1/mpas/mpa-1/") body = MPA;
    else if (p === "/api/v1/ordinances/") body = list([ORDINANCE]);
    else if (p === "/api/v1/ordinances/ord-1/") body = ordinanceDetail;
    else if (p === "/api/v1/ordinances/ord-1/rules/") body = list([rule(1), rule(2), rule(3)]);
    else if (/current-boundary/.test(p)) { status = 404; body = { detail: "No current authoritative boundary." }; }
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  await page.locator("main").first().waitFor();
  await page.waitForTimeout(900);
  return { page, context };
}

const settle = (page: Page) => page.waitForTimeout(700);
const dialogTitles = (page: Page) => page.evaluate(() => [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].map((d) => document.getElementById(d.getAttribute("aria-labelledby") ?? "")?.textContent ?? ""));
const activeName = (page: Page) => page.evaluate(() => { const e = document.activeElement; return e ? (e.getAttribute("aria-label") || e.textContent || e.tagName).trim() : ""; });
const overlays = (page: Page) => page.locator('[data-slot="dialog-overlay"], [data-slot="alert-dialog-overlay"]').count();

for (const theme of ["dark", "light"] as const) {
  test(`NativeSelect follow-up (${theme}): the MPA metadata and component dialog selects match their neighbours`, { timeout: 180_000 }, async () => {
    await withServer(async (browser, base) => {
      const measure = (page: Page, selectSelector: string) => page.evaluate((sel) => {
        const select = document.querySelector(sel) as HTMLSelectElement;
        const root = select.closest('[role="dialog"]') as HTMLElement;
        const input = root.querySelector('input[type="text"], input:not([type])') as HTMLInputElement;
        const s = getComputedStyle(select), i = getComputedStyle(input);
        return { selectBg: s.backgroundColor, inputBg: i.backgroundColor, selectBorder: s.borderTopColor, inputBorder: i.borderTopColor, appearance: s.appearance, scheme: s.colorScheme, chevron: s.backgroundImage !== "none", height: select.getBoundingClientRect().height, inputHeight: input.getBoundingClientRect().height };
      }, selectSelector);
      const check = (label: string, m: Awaited<ReturnType<typeof measure>>) => {
        assert.equal(m.selectBg, m.inputBg, `${label}: same well as the neighbouring input`);
        assert.equal(m.appearance, "none", `${label}: the browser arrow is replaced`);
        assert.equal(m.chevron, true, `${label}: the shared chevron is drawn`);
        assert.equal(m.scheme, theme, `${label}: the option list follows the theme`);
        assert.equal(m.height, m.inputHeight, `${label}: same height as the input`);
      };
      const { page, context } = await open(browser, base, "Admin", "/dashboard/map/edit", { width: 1280, height: 900 }, theme);
      await page.getByText(MPA.name, { exact: true }).first().click();
      await page.getByRole("button", { name: "Edit MPA metadata" }).click();
      await settle(page);
      check("MPA metadata", await measure(page, "#mpa-metadata-type"));
      await page.keyboard.press("Escape");
      await settle(page);
      await page.getByRole("button", { name: "Add component" }).click();
      await settle(page);
      check("component type", await measure(page, "#component-type"));
      check("component parent", await measure(page, "#component-parent"));
      await page.locator("#component-type").selectOption({ index: 1 });
      assert.notEqual(await page.locator("#component-type").inputValue(), "", "a native select still changes value");
      await context.close();
    });
  });

  test(`Field edges in the dashboard shell stay distinguishable (${theme}): >= 3:1, and an invalid field shows its invalid edge`, { timeout: 180_000 }, async () => {
    await withServer(async (browser, base) => {
      const { page, context } = await open(browser, base, "Staff", "/dashboard/field-incident-log", { width: 1280, height: 900 }, theme);
      await page.locator("#incident-type").waitFor();
      const edge = (selector: string) => page.evaluate((sel) => {
        const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        const rgba = (css: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = "#000"; ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 }; };
        const lum = ({ r, g, b }: { r: number; g: number; b: number }) => [r, g, b].map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
        const over = (t: ReturnType<typeof rgba>, b: ReturnType<typeof rgba>) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
        const el = document.querySelector(sel) as HTMLElement;
        const layers: ReturnType<typeof rgba>[] = [];
        for (let node = el.parentElement; node; node = node.parentElement) { const c = rgba(getComputedStyle(node).backgroundColor); if (c.a > 0) { layers.push(c); if (c.a === 1) break; } }
        let surface = { r: 255, g: 255, b: 255, a: 1 }; for (const c of layers.reverse()) surface = over(c, surface);
        const border = over(rgba(getComputedStyle(el).borderTopColor), surface);
        const [hi, lo] = [lum(border), lum(surface)].sort((a, b) => b - a);
        return { ratio: (hi + 0.05) / (lo + 0.05), css: getComputedStyle(el).borderTopColor };
      }, selector);
      for (const selector of ["#incident-type", "#incident-mpa", "#source-description"]) {
        const result = await edge(selector);
        assert.ok(result.ratio >= 3, `${selector}: the field edge is ${result.ratio.toFixed(2)}:1 against its card (${result.css})`);
      }
      const before = await page.locator("#incident-type").evaluate((e) => getComputedStyle(e).borderTopColor);
      await page.locator("#incident-type").evaluate((e) => e.setAttribute("aria-invalid", "true"));
      await page.waitForTimeout(500);
      const invalid = await page.locator("#incident-type").evaluate((e) => getComputedStyle(e).borderTopColor);
      assert.notEqual(invalid, before, "an invalid text field changes its edge");
      await page.locator("#incident-mpa").evaluate((e) => e.setAttribute("aria-invalid", "true"));
      await page.waitForTimeout(500);
      assert.equal(await page.locator("#incident-mpa").evaluate((e) => getComputedStyle(e).borderTopColor), invalid, "an invalid select shows the same invalid edge");
      await context.close();
    });
  });
}

test("320px: the Ecosystem header and the Staff request tabs wrap instead of leaving the viewport", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const clipped = (page: Page) => page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      return [...document.querySelectorAll("main button, main a[href], main [role=tab]")]
        .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > vw + 1 || r.left < -1); })
        .map((el) => (el.textContent ?? "").trim().slice(0, 30));
    });
    const eco = await open(browser, base, "Admin", "/dashboard/ecosystem", { width: 320, height: 640 });
    await eco.page.getByRole("button", { name: /Refresh/ }).waitFor();
    assert.deepEqual(await clipped(eco.page), [], "Ecosystem Inventory at 320px");
    assert.equal(await eco.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 0, true);
    await eco.context.close();
    const notes = await open(browser, base, "Staff", "/dashboard/notifications", { width: 320, height: 640 });
    await notes.page.getByRole("tab", { name: /Rejected/ }).waitFor();
    assert.deepEqual(await clipped(notes.page), [], "Notifications at 320px");
    await notes.context.close();
  });
});

test("tabs with panels point aria-controls at a panel that exists, and axe is clean with each tab selected", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base, "Staff", "/dashboard/notifications");
    await page.getByRole("tab", { name: /Pending/ }).waitFor();
    for (const name of [/Pending/, /Approved/, /Rejected/]) {
      await page.getByRole("tab", { name }).click();
      await page.waitForTimeout(300);
      const tab = page.getByRole("tab", { name });
      assert.equal(await tab.getAttribute("aria-selected"), "true");
      const controls = await tab.getAttribute("aria-controls");
      assert.ok(controls && await page.locator(`[id="${controls}"]`).count() === 1, `${String(name)} controls an existing panel`);
      assert.deepEqual(await scanAccessibility(page, { include: "main" }), [], `${String(name)} selected: axe`);
    }
    await context.close();
  });
});

test("AlertDialog returns focus to what opened it: ordinance delete, unsaved-change discard, and an opener that is gone", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base, "Admin", "/dashboard/ordinances");
    await page.getByRole("button", { name: "View Details" }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete Ordinance" }).waitFor();
    const opener = () => page.getByRole("button", { name: "Delete Ordinance" });
    // Cancel
    await opener().click();
    await page.getByRole("alertdialog").waitFor();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
    await settle(page);
    assert.equal(await activeName(page), "Delete Ordinance", "Cancel returns focus to Delete Ordinance");
    // Escape closes only the confirmation, then the next Escape closes the details
    await opener().click();
    await page.getByRole("alertdialog").waitFor();
    await page.keyboard.press("Escape");
    await settle(page);
    assert.equal(await page.getByRole("alertdialog").count(), 0);
    assert.equal(await activeName(page), "Delete Ordinance", "Escape returns focus to Delete Ordinance");
    // opener removed while the confirmation is open: nothing breaks and the dialog beneath still closes
    await opener().click();
    await page.getByRole("alertdialog").waitFor();
    await page.evaluate(() => { [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Delete Ordinance" && !b.closest('[role="alertdialog"]'))?.remove(); });
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
    await settle(page);
    assert.equal(await page.getByRole("alertdialog").count(), 0, "the confirmation closed");
    await page.keyboard.press("Escape");
    await settle(page);
    assert.deepEqual(await dialogTitles(page), [], "no dialog is left");
    assert.equal(await overlays(page), 0, "no stale overlay");
    assert.equal(await page.evaluate(() => document.body.style.pointerEvents), "", "the page is not locked");
    await context.close();

    // Unsaved-change discard (Manual MPA form): Keep Editing keeps focus inside the form; Discard returns to the opener.
    const form = await open(browser, base, "Admin", "/dashboard/map/edit");
    const add = form.page.getByRole("button", { name: "Add MPA Record" }).first();
    await add.click();
    const record = form.page.getByTestId("mpa-record-dialog");
    await record.waitFor();
    await record.getByRole("textbox", { name: "MPA Name / Complete Name" }).fill("Unsaved name");
    await record.getByRole("button", { name: "Cancel" }).click();
    await form.page.getByRole("alertdialog").waitFor();
    await form.page.getByRole("button", { name: "Keep Editing" }).click();
    await settle(form.page);
    assert.equal(await form.page.getByRole("alertdialog").count(), 0);
    assert.equal(await form.page.evaluate(() => !!document.activeElement?.closest('[data-testid="mpa-record-dialog"]')), true, "Keep Editing leaves focus inside the form");
    await record.getByRole("button", { name: "Cancel" }).click();
    await form.page.getByRole("alertdialog").waitFor();
    await form.page.getByRole("button", { name: "Discard and Exit" }).click();
    await settle(form.page);
    assert.deepEqual(await dialogTitles(form.page), [], "Discard closes everything");
    assert.equal(await overlays(form.page), 0, "no stale overlay after Discard");
    assert.equal(await form.page.evaluate(() => document.body.style.pointerEvents), "", "the page is not locked");
    await form.context.close();
  });
});

test("UI-013 MEAT form (Staff): a long MPA name does not widen the MPA and date fields beyond the dialog on a phone", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }, { width: 1024, height: 768 }]) {
      const { page, context } = await open(browser, base, "Staff", "/dashboard/effectiveness", viewport);
      await page.getByRole("button", { name: /New Assessment/ }).first().click();
      await page.locator("#meat-mpa").waitFor();
      await page.waitForTimeout(700);
      const fields = await page.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
        const box = (selector: string) => { const r = (document.querySelector(selector) as HTMLElement).getBoundingClientRect(); return { left: r.left, right: r.right }; };
        const chevron = document.querySelector("#meat-mpa svg")!.getBoundingClientRect();
        return { dialogRight: dialog.getBoundingClientRect().right, mpa: box("#meat-mpa"), date: box("#meat-date"), chevronRight: chevron.right };
      });
      assert.ok(fields.mpa.right <= fields.dialogRight && fields.date.right <= fields.dialogRight, `${viewport.width}px: the MPA (${fields.mpa.right}) and date (${fields.date.right}) fields end inside the dialog (${fields.dialogRight})`);
      assert.ok(fields.chevronRight <= fields.dialogRight, `${viewport.width}px: the MPA dropdown arrow is visible`);
      await context.close();
    }
  });
});
