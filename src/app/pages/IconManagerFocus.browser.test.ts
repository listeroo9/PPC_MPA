import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { scanAccessibility } from "../test-utils/axe.ts";

/**
 * Phase 2F-C regressions, against mocked APIs:
 *  - UI-003: the Icon Library's nested dialogs hand focus back and Escape closes only the topmost layer (including the Library itself).
 *  - UI-004: the Add Icon dialog has no invalid ARIA (a <label> with aria-required) and still conveys "required".
 *  - UI-005: the Add Icon dialog is functional: it can be saved and no longer says that icon storage does not exist.
 *  - UI-007: Analytics & Reports renders without a React DOM-nesting warning.
 */

const ICON = { id: "00000000-0000-4000-8000-000000000001", icon_key: "custom:00000000-0000-4000-8000-000000000001", name: "Snorkeling", category: "allowed", is_active: true, width: 1, height: 1 };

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

async function openAdmin(browser: Browser, base: string, theme: "dark" | "light", path: string) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, theme);
  await seedAuthenticatedSession(context, "icon-focus-refresh");
  const page = await context.newPage();
  const consoleProblems: string[] = [];
  page.on("console", (message) => { if (message.type() === "error" || message.type() === "warning") consoleProblems.push(message.text()); });
  await page.route("https://*tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const list = { count: 0, next: null, previous: null, results: [] };
    let response: unknown = list;
    if (p.endsWith("/auth/refresh/")) response = { access: "a", refresh: "icon-focus-refresh" };
    else if (p.endsWith("/auth/me/")) response = { id: "admin-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (p.endsWith("/activity-icons/")) response = { results: [ICON] };
    else if (p.includes("/public/activity-icons/")) return route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pWQAAAAASUVORK5CYII=", "base64") });
    else if (p.includes("/activity-icons/")) response = { ...ICON, usage: { rules: 0, pending_proposals: 0 } };
    else if (p.endsWith("/notifications/")) response = { ...list, unread_count: 0, unreadCount: 0 };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(response) });
  });
  await page.goto(`${base}${path}`);
  return { page, context, consoleProblems };
}

const dialogTitles = (page: Page) => page.evaluate(() => [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')]
  .map((dialog) => document.getElementById(dialog.getAttribute("aria-labelledby") ?? "")?.textContent ?? ""));
const activeName = (page: Page) => page.evaluate(() => {
  const element = document.activeElement;
  return element ? (element.getAttribute("aria-label") || element.textContent || element.tagName).trim() : "";
});

async function settle(page: Page, expected: string[]) {
  const deadline = Date.now() + 5_000;
  let titles = await dialogTitles(page);
  while (Date.now() < deadline && JSON.stringify(titles) !== JSON.stringify(expected)) {
    await page.waitForTimeout(100);
    titles = await dialogTitles(page);
  }
  assert.deepEqual(titles, expected);
  await page.waitForTimeout(150); // let the focus handback after the exit finish
}

async function openIconLibrary(page: Page) {
  await page.getByRole("button", { name: "Add MPA Record" }).first().click({ timeout: 30_000 });
  const record = page.getByTestId("mpa-record-dialog");
  await record.waitFor();
  await record.locator("#add-permitted-activity").scrollIntoViewIfNeeded();
  await record.locator("#add-permitted-activity").click();
  await record.getByRole("button", { name: /Icon.*for Permitted/i }).first().click();
  await page.getByRole("button", { name: "Icon Library" }).click();
  await page.getByRole("dialog", { name: "Icon Library" }).waitFor();
  await settle(page, ["Marine Protected Area Record", "Icon Library"]);
}

for (const theme of ["dark", "light"] as const) {
  test(`UI-003/004/005 Icon Library (${theme}): nested dialogs restore focus, Escape closes one layer at a time, Add Icon has valid ARIA and can be saved`, { timeout: 240_000 }, async () => {
    await withServer(async (browser, base) => {
      const { page, context } = await openAdmin(browser, base, theme, "/dashboard/map/edit");
      await openIconLibrary(page);
      const RECORD = "Marine Protected Area Record";

      // Escape on the Library alone closes it (it used to count itself as a "nested layer" and never closed) and the picker it came from is back with focus on its button.
      await page.keyboard.press("Escape");
      await settle(page, [RECORD, "Allowed Icons"]);
      assert.equal(await activeName(page), "Icon Library", "the picker's Icon Library button has focus again");
      await page.getByRole("button", { name: "Icon Library" }).click();
      await settle(page, [RECORD, "Icon Library"]);

      // Delete confirmation: Cancel returns focus to the Delete control that opened it; the Library stays open and still answers Escape.
      const deleteButton = () => page.getByRole("button", { name: /^Delete icon / }).first();
      const deleteName = (await deleteButton().getAttribute("aria-label")) as string;
      await deleteButton().click();
      await settle(page, [RECORD, "Icon Library", "Delete icon?"]);
      await page.getByRole("button", { name: "Cancel" }).click();
      await settle(page, [RECORD, "Icon Library"]);
      assert.equal(await activeName(page), deleteName, "focus returns to the Delete control after Cancel");

      // Escape closes only the confirmation, focus returns, and the next Escape closes the Library.
      await deleteButton().click();
      await settle(page, [RECORD, "Icon Library", "Delete icon?"]);
      await page.keyboard.press("Escape");
      await settle(page, [RECORD, "Icon Library"]);
      assert.equal(await activeName(page), deleteName, "focus returns to the Delete control after Escape");
      await page.keyboard.press("Escape");
      await settle(page, [RECORD, "Allowed Icons"]);
      await page.getByRole("button", { name: "Icon Library" }).click();
      await settle(page, [RECORD, "Icon Library"]);

      // If the control that opened the confirmation is gone, nothing breaks: the Library stays open and still closes with Escape.
      await deleteButton().click();
      await settle(page, [RECORD, "Icon Library", "Delete icon?"]);
      await page.evaluate(() => { document.querySelector('[aria-label^="Delete icon "]')?.remove(); });
      await page.getByRole("button", { name: "Cancel" }).click();
      await settle(page, [RECORD, "Icon Library"]);
      await page.keyboard.press("Escape");
      await settle(page, [RECORD, "Allowed Icons"]);
      await page.getByRole("button", { name: "Icon Library" }).click();
      await settle(page, [RECORD, "Icon Library"]);

      // Add Icon: functional, valid ARIA, requirement still conveyed.
      await page.getByRole("button", { name: "Add Icon" }).click();
      await settle(page, [RECORD, "Icon Library", "Add Icon"]);
      const editor = page.getByRole("dialog", { name: "Add Icon" });
      assert.equal(await editor.getByText(/not available yet|has not been set up/).count(), 0);
      assert.ok(await editor.getByRole("button", { name: "Save Icon" }).isEnabled());
      assert.equal(await editor.locator("label[aria-required]").count(), 0, "a label cannot carry aria-required");
      assert.ok(await editor.getByRole("tablist", { name: /Icon Category.*required/ }).isVisible(), "the category group is named, and named as required");
      assert.equal(await editor.locator("#ordinance-icon-name").evaluate((input) => (input as HTMLInputElement).required), true, "the name input keeps its native required state");
      // Hovering the inactive "Allowed" tab used to paint its label in the on-brand colour over a plain surface (about 1:1, unreadable).
      await editor.getByRole("tab", { name: "Allowed" }).hover();
      await page.waitForTimeout(400);
      const hovered = await editor.getByRole("tab", { name: "Allowed" }).evaluate((tab) => {
        const channels = (value: string) => (value.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
        const luminance = ([r, g, b]: number[]) => [r, g, b].map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
        const style = getComputedStyle(tab);
        const [hi, lo] = [luminance(channels(style.color)), luminance(channels(style.backgroundColor))].sort((x, y) => y - x);
        return { color: style.color, background: style.backgroundColor, ratio: (hi + 0.05) / (lo + 0.05) };
      });
      assert.ok(hovered.ratio >= 4.5, `the hovered Allowed tab stays readable (${hovered.color} on ${hovered.background} = ${hovered.ratio.toFixed(2)}:1)`);
      await page.mouse.move(0, 0);
      await page.waitForTimeout(700); // the dialog's open animation (axe measures the settled colours)
      const findings = await scanAccessibility(page, { include: '[role="dialog"]:has(#ordinance-icon-name)' });
      assert.deepEqual(findings, [], "no serious/critical axe findings in the Add Icon dialog");
      // Choosing a category (the pointer stays over it) used to add aria-controls to a missing panel and, in Light, lighten the selected tab under its white label.
      await editor.getByRole("tab", { name: "Allowed" }).click();
      await page.waitForTimeout(700);
      assert.equal(await editor.getByRole("tab", { name: "Allowed" }).getAttribute("aria-controls"), null, "panel-less tabs do not point at a panel");
      assert.deepEqual(await scanAccessibility(page, { include: '[role="dialog"]:has(#ordinance-icon-name)' }), [], "no serious/critical axe findings once a category is chosen and hovered");
      await page.keyboard.press("Escape");
      await settle(page, [RECORD, "Icon Library"]);
      assert.equal(await activeName(page), "Add Icon", "focus returns to the Add Icon button");

      // Close the stack: Library, then the picker. The record dialog under them is still the only one left, with no stray overlay.
      await page.keyboard.press("Escape");
      await settle(page, [RECORD, "Allowed Icons"]);
      await page.keyboard.press("Escape");
      await settle(page, [RECORD]);
      assert.equal(await page.locator('[data-slot="dialog-overlay"], [data-slot="alert-dialog-overlay"]').count(), 1, "only the record dialog's overlay remains");
      await context.close();
    });
  });
}

test("UI-007 Analytics & Reports renders without a React DOM-nesting warning", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, consoleProblems } = await openAdmin(browser, base, "dark", "/dashboard/reports");
    await page.getByRole("heading", { name: "Analytics & Reports", level: 1 }).waitFor();
    await page.getByRole("heading", { name: "MPA monitoring" }).waitFor();
    await page.waitForTimeout(500);
    assert.deepEqual(consoleProblems.filter((message) => /validateDOMNesting|cannot appear as a child|hydrat/i.test(message)), []);
    await context.close();
  });
});
