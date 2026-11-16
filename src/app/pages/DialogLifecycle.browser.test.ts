import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Dialog lifecycle (Playwright, own Vite server, mocked API): an overlay keeps rendering exactly what it was showing while it animates
 * out (no smaller fallback dialog), read-only detail overlays carry only the conventional X, and the shared presence/hand-off helpers
 * never leave two dialogs active. Assertions read the DOM every animation frame, not screenshots.
 */

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

async function withBrowser(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    await fn({ browser, base });
  } finally {
    await browser?.close();
    await vite.close();
  }
}

const SHOTS = process.env.UI8_SHOTS;
const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }); } };

const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
const incident = {
  incident_id: "inc-1", mpa_id: null, mpa_name: "Reef MPA", reported_by_id: "u-2", reported_by_name: "Field Staff", violation_type: "Illegal fishing", severity: "High", priority: "HIGH",
  status: "Open", review_status: "approved", reviewed_by_id: null, reviewed_by_name: null, reviewed_at: null, review_feedback: null, suspects: null, evidence_description: "Nets observed.",
  location_description: "North reef", raw_location_text: null, latitude: null, longitude: null, notes: null, occurred_at: "2026-11-01T00:00:00Z", report_source: null, source_description: null,
  location_certainty: null, incident_narrative: "Narrative text for the report.", immediate_action: null, immediate_response_required: false, reported_at: "2026-11-02T00:00:00Z",
  created_at: "2026-11-02T00:00:00Z", updated_at: "2026-11-02T00:00:00Z", analysis: null,
};
const managedUser = (id: string, name: string, role: "admin" | "staff") => ({ userId: id, email: `${id}@example.test`, displayName: name, emailVerified: true, emailVerifiedAt: "2026-10-01T00:00:00Z", role, status: "active", lastLoginAt: null, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z" });
const auditEntry = { id: "log-1", timestamp: "2026-11-01T10:00:00Z", user: "admin@example.test", role: "admin", action: "Updated MPA record 1", target: "Reef MPA 1", mpaId: null, mpaName: null, details: "Changed the lifecycle status.", status: "success", ipAddress: "10.0.0.9", device: "Desktop", browser: "Chrome", severity: "info", module: "MPA System" };

async function screen(browser: Browser, base: string, path: string, options: { width?: number; height?: number; reducedMotion?: "reduce" } = {}) {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1366, height: options.height ?? 800 }, reducedMotion: options.reducedMotion });
  await seedAuthenticatedSession(context, "dialog-refresh");
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = { detail: "Not found." };
    if (url.pathname.endsWith("/auth/refresh/")) body = { access: "a", refresh: "dialog-refresh" };
    else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (url.pathname.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (url.pathname.endsWith("/approvals/") || url.pathname.endsWith("/mpas/")) body = list([]);
    else if (url.pathname.endsWith("/incidents/")) body = list([incident]);
    else if (url.pathname.endsWith("/audit-logs/")) body = list([auditEntry]);
    else if (url.pathname.endsWith("/auth/users/")) body = list([managedUser("user-1", "Test Admin", "admin"), managedUser("user-2", "Reef Staff", "staff")]);
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  await page.locator("main").waitFor();
  return { page, context };
}

interface Frame { found: boolean; state: string | null; width: number; height: number; title: string; text: string }

/** Samples the overlay content once per animation frame (layout size, not the transformed box) until stopped. */
const startFrames = (page: Page, selector: string) => page.evaluate((sel) => {
  const w = window as unknown as { __frames: Frame[]; __run: boolean };
  w.__frames = []; w.__run = true;
  const tick = () => {
    const element = document.querySelector(sel) as HTMLElement | null;
    w.__frames.push(element
      ? { found: true, state: element.getAttribute("data-state"), width: element.offsetWidth, height: element.offsetHeight, title: (element.querySelector("[data-slot=dialog-title], h2") as HTMLElement | null)?.textContent ?? "", text: element.innerText }
      : { found: false, state: null, width: 0, height: 0, title: "", text: "" });
    if (w.__run) requestAnimationFrame(tick);
  };
  tick();
}, selector);
const stopFrames = (page: Page) => page.evaluate(() => { const w = window as unknown as { __frames: Frame[]; __run: boolean }; w.__run = false; return w.__frames; });

/** While an overlay exits, every frame it is still on screen must show exactly what the open overlay showed. */
function assertStableExit(frames: Frame[], label: string) {
  const open = frames.filter((frame) => frame.found && frame.state === "open");
  const closing = frames.filter((frame) => frame.found && frame.state === "closed");
  assert.ok(open.length > 0, `${label}: the overlay was observed open`);
  assert.ok(closing.length > 0, `${label}: the exit was observed (${frames.length} frames)`);
  const reference = open[open.length - 1];
  for (const frame of closing) {
    assert.equal(frame.title, reference.title, `${label}: the title does not change during the exit`);
    assert.equal(frame.text, reference.text, `${label}: the body/footer content does not change during the exit`);
    assert.ok(Math.abs(frame.width - reference.width) <= 1 && Math.abs(frame.height - reference.height) <= 1, `${label}: the size does not change during the exit (${frame.width}x${frame.height} vs ${reference.width}x${reference.height})`);
  }
  assert.equal(frames[frames.length - 1].found, false, `${label}: the overlay is gone afterwards`);
}

test("Field Incident details: closing keeps the same content and size for the whole exit", { timeout: 180_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await screen(browser, base, "/dashboard/field-incidents");
    await page.getByRole("button", { name: /View incident/ }).first().click();
    const dialog = page.getByRole("dialog", { name: "Field incident report" });
    await dialog.waitFor();
    await page.waitForTimeout(450);
    await startFrames(page, "[data-slot=dialog-content]");
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
    await dialog.waitFor({ state: "detached" });
    await page.waitForTimeout(100);
    assertStableExit(await stopFrames(page), "field incident (Close button)");

    // Escape uses the same lifecycle, and focus returns to the opener
    await page.getByRole("button", { name: /View incident/ }).first().click();
    await dialog.waitFor();
    await page.waitForTimeout(450);
    await startFrames(page, "[data-slot=dialog-content]");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.waitForTimeout(100);
    assertStableExit(await stopFrames(page), "field incident (Escape)");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.includes("View")), true, "focus returns to the control that opened the dialog");
    await context.close();
  });
});

test("Edit account: cancel and Escape keep the same dialog until it is gone, and an abandoned edit does not leak into the next open", { timeout: 180_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await screen(browser, base, "/dashboard/user-management");
    const openEdit = async () => {
      await page.getByRole("button", { name: "More actions for Reef Staff" }).click();
      await page.getByRole("menuitem", { name: /Edit/ }).click();
      const dialog = page.getByRole("dialog", { name: "Edit account" });
      await dialog.waitFor();
      await page.waitForTimeout(450);
      return dialog;
    };
    let dialog = await openEdit();
    assert.equal(await dialog.getByLabel(/Display name/).inputValue(), "Reef Staff");
    await startFrames(page, "[data-slot=dialog-content]");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "detached" });
    await page.waitForTimeout(100);
    assertStableExit(await stopFrames(page), "edit account (Cancel)");

    dialog = await openEdit();
    await dialog.getByLabel(/Display name/).fill("Changed but not saved");
    await startFrames(page, "[data-slot=dialog-content]");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.waitForTimeout(100);
    const frames = await stopFrames(page);
    assert.ok(frames.some((frame) => frame.state === "closed"), "the exit was observed");
    assert.equal(frames.filter((frame) => frame.state === "closed").every((frame) => frame.title === "Edit account"), true, "the dialog never turns into a fallback while closing");
    dialog = await openEdit();
    assert.equal(await dialog.getByLabel(/Display name/).inputValue(), "Reef Staff", "an abandoned edit does not leak into the next open");
    await context.close();
  });
});

test("Audit Log event details: only the top-right X, Escape and the X both close, no Delete, content stays during the exit", { timeout: 180_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    for (const [width, height] of [[1366, 800], [390, 844]] as const) {
      const { page, context } = await screen(browser, base, "/dashboard/audit-logs", { width, height });
      await page.locator("text=Updated MPA record 1 >> visible=true").first().click();
      const sheet = page.getByRole("dialog");
      await sheet.waitFor();
      await page.waitForTimeout(450);
      await shot(page, `dialog-audit-sheet-${width}`);
      assert.equal(await sheet.getByRole("button", { name: "Close", exact: true }).count(), 1, `${width}: exactly one Close control (the X)`);
      assert.equal(await sheet.getByRole("button", { name: /delete/i }).count(), 0, "no Delete action");
      const box = (await sheet.boundingBox())!;
      const close = (await sheet.getByRole("button", { name: "Close", exact: true }).boundingBox())!;
      assert.ok(close.y < box.y + 80 && close.x > box.x + box.width - 80, `${width}: the X sits top-right`);
      assert.equal(await sheet.locator("button:visible").count(), 1, `${width}: no other button sits in the sheet (no leftover footer action area)`);
      // the last detail block keeps comfortable room below it (no footer, nothing clipped)
      const scroller = sheet.locator(".overflow-y-auto").first();
      await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      const bottomGap = await scroller.evaluate((element) => { const last = element.lastElementChild as HTMLElement; return element.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom; });
      assert.ok(bottomGap >= 16, `${width}: at least 16px below the last block (${bottomGap}px)`);
      await startFrames(page, "[data-slot=sheet-content]");
      await sheet.getByRole("button", { name: "Close", exact: true }).click();
      await sheet.waitFor({ state: "detached" });
      await page.waitForTimeout(100);
      assertStableExit(await stopFrames(page), `audit sheet ${width}`);
      await page.locator("text=Updated MPA record 1 >> visible=true").first().click();
      await sheet.waitFor();
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
      await context.close();
    }
  });
});

test("an ordinary dialog (Terms on Login) still opens, exits with its content intact and restores focus", { timeout: 180_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(`${base}/login`);
    const opener = page.getByRole("button", { name: /Terms and Conditions/ }).first();
    await opener.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await page.waitForTimeout(450);
    await startFrames(page, "[data-slot=dialog-content]");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.waitForTimeout(100);
    assertStableExit(await stopFrames(page), "terms dialog");
    await page.waitForFunction(() => document.activeElement?.textContent?.includes("Terms and Conditions"));
    await context.close();
  });
});

test("reduced motion: a closing dialog is gone at once and nothing is left mounted", { timeout: 180_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await screen(browser, base, "/dashboard/field-incidents", { reducedMotion: "reduce" });
    await page.getByRole("button", { name: /View incident/ }).first().click();
    const dialog = page.getByRole("dialog", { name: "Field incident report" });
    await dialog.waitFor();
    const started = Date.now();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(Date.now() - started < 400, "no artificial wait when motion is reduced");
    assert.equal(await page.locator("[data-slot=dialog-overlay]").count(), 0, "the overlay is unmounted too");
    await context.close();
  });
});
