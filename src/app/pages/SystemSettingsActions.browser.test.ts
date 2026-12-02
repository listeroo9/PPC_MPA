import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * System Settings, with a mocked API: the status, Cancel and Save Changes sit together at the end of the page (after System Maintenance);
 * Save and Restore defaults run one request at a time, show their progress, and a failure keeps the form as it was and says so next to the
 * control that was used. Restore defaults stays a separate maintenance action.
 */

async function withServer(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn(browser, `http://127.0.0.1:${address.port}`); } finally { await browser.close(); await vite.close(); }
}

type Plan = Array<"fail" | "ok">;
async function open(browser: Browser, base: string, plan: Plan, options: { width?: number; theme?: "dark" | "light" } = {}) {
  const width = options.width ?? 1366;
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 1000 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "settings-refresh");
  const page = await context.newPage();
  const patches: Array<Record<string, unknown>> = [];
  let release: (() => void) | null = null;
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const list = { count: 0, next: null, previous: null, results: [] };
    if (url.pathname.endsWith("/auth/refresh/")) return route.fulfill({ json: { access: "a", refresh: "settings-refresh" } });
    if (url.pathname.endsWith("/auth/me/")) return route.fulfill({ json: { id: "u", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false } });
    if (url.pathname === "/api/v1/system-settings/" && method === "PATCH") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      patches.push(body);
      // hold the response until the test lets it go, so the in-progress state and a second press can be observed
      await new Promise<void>((resolveHold) => { release = resolveHold; });
      const outcome = plan.shift() ?? "ok";
      if (outcome === "fail") return route.fulfill({ status: 500, json: { detail: "internal failure: database timeout at node-7" } });
      return route.fulfill({ json: { ...body, systemInformation: { ...(body.systemInformation as object), version: "1.0" } } });
    }
    if (url.pathname.includes("system-settings")) return route.fulfill({ json: {} });
    if (url.pathname.endsWith("/notifications/")) return route.fulfill({ json: { ...list, unread_count: 0, unreadCount: 0 } });
    return route.fulfill({ json: list });
  });
  await page.goto(`${base}/dashboard/system-settings`);
  await page.getByRole("heading", { level: 1, name: "System Settings" }).waitFor();
  await page.waitForTimeout(800);
  return { page, context, patches, release: () => { const done = release; release = null; done?.(); } };
}

const bar = (page: Page) => page.getByRole("region", { name: "Save settings" });
/** Whether representative settings of each kind (text field, textarea, select, switch) are locked. */
const fieldsLocked = (page: Page) => page.evaluate(() => {
  const controls = [
    document.querySelector<HTMLInputElement>("#app-main input:not([readonly])"),
    document.querySelector<HTMLTextAreaElement>("#app-main textarea"),
    document.querySelector<HTMLButtonElement>('#app-main [role="combobox"]'),
    document.querySelector<HTMLButtonElement>('#app-main [role="switch"]'),
  ];
  return controls.map((control) => (control ? control.matches(":disabled") : null));
});
const status = (page: Page) => bar(page).getByRole("status").innerText();

test("the actions sit at the end of the page, after System Maintenance; the header has none", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [width, theme] of [[1366, "dark"], [390, "light"]] as const) {
      const { page, context } = await open(browser, base, [], { width, theme });
      assert.equal(await page.locator("[data-glass-depth]").getByRole("button").count(), 0, `${width}: no actions in the header`);
      const order = await page.evaluate(() => {
        const top = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().top;
        return { maintenance: top("#system-maintenance-heading"), bar: top('section[aria-label="Save settings"]') };
      });
      assert.ok(order.bar > order.maintenance, `${width}: the action bar comes after System Maintenance`);
      assert.equal(await status(page), "All changes saved");
      assert.equal(await bar(page).getByRole("button", { name: "Save Changes" }).isDisabled(), true);
      assert.equal(await bar(page).getByRole("button", { name: "Cancel" }).isDisabled(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0, `${width}: no horizontal overflow`);
      await bar(page).scrollIntoViewIfNeeded();
      assert.deepEqual((await scanAccessibility(page, { include: "main" })).map((finding) => finding.id), [], `${width} ${theme}: axe`);
      await context.close();
    }
  });
});

test("Save: one request at a time, progress shown, a failure keeps the edit and says so, a retry saves it", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, patches, release } = await open(browser, base, ["fail", "ok"]);
    await page.getByLabel("System name").fill("Edited Name");
    assert.equal(await status(page), "Unsaved changes");
    const save = bar(page).getByRole("button", { name: "Save Changes" });
    await save.click();
    await page.waitForFunction(() => document.querySelector('section[aria-label="Save settings"] [role=status]')?.textContent === "Saving changes…");
    assert.equal(await save.isDisabled(), true, "Save is locked while saving");
    assert.equal(await bar(page).getByRole("button", { name: "Cancel" }).isDisabled(), true, "Cancel is locked while saving");
    assert.equal(await page.getByRole("button", { name: "Restore default settings" }).isDisabled(), true, "Restore is locked while saving");
    assert.deepEqual(await fieldsLocked(page), [true, true, true, true], "every kind of setting is locked while saving");
    await page.getByLabel("System name").fill("Typed during the save", { force: true, timeout: 1000 }).catch(() => undefined);
    assert.equal(await page.getByLabel("System name").inputValue(), "Edited Name", "nothing can be typed while saving");
    await save.click({ force: true }); // a second press while saving sends nothing
    await page.waitForTimeout(200);
    assert.equal(patches.length, 1, "one request");
    release();
    const alert = bar(page).getByRole("alert");
    await alert.waitFor();
    assert.match(await alert.innerText(), /could not be saved.*still shown above/);
    assert.equal(/database|node-7|500/.test(await alert.innerText()), false, "no server detail is shown");
    assert.equal(await status(page), "Unsaved changes", "a failed save is not shown as saved");
    assert.equal(await page.getByLabel("System name").inputValue(), "Edited Name", "the edit is kept");
    assert.equal(await save.isEnabled(), true, "Save is usable again");
    assert.deepEqual(await fieldsLocked(page), [false, false, false, false], "the settings are editable again after a failure");
    await save.click();
    release();
    await page.waitForFunction(() => document.querySelector('section[aria-label="Save settings"] [role=status]')?.textContent === "All changes saved");
    assert.equal(await bar(page).getByRole("alert").count(), 0, "the failure message is cleared");
    assert.deepEqual(await fieldsLocked(page), [false, false, false, false], "and after a success");
    assert.equal(patches.length, 2);
    assert.equal((patches[1]!.systemInformation as { name: string }).name, "Edited Name");
    await context.close();
  });
});

test("Cancel still discards the edit; Restore defaults stays a separate action with its own failure message", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, patches, release } = await open(browser, base, ["fail"]);
    await page.getByLabel("System name").fill("Discard me");
    await bar(page).getByRole("button", { name: "Cancel" }).click();
    assert.notEqual(await page.getByLabel("System name").inputValue(), "Discard me");
    assert.equal(await status(page), "All changes saved");
    const restore = page.getByRole("button", { name: "Restore default settings" });
    await restore.click();
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((button) => button.textContent?.includes("Restore default settings") && button.disabled));
    assert.equal(await bar(page).getByRole("button", { name: "Save Changes" }).isDisabled(), true);
    assert.deepEqual(await fieldsLocked(page), [true, true, true, true], "every kind of setting is locked while restoring");
    release();
    const alert = page.locator("#system-maintenance-heading").locator("xpath=ancestor::section[1]").getByRole("alert");
    await alert.waitFor();
    assert.match(await alert.innerText(), /could not be restored\. Nothing was changed/);
    assert.equal(await bar(page).getByRole("alert").count(), 0, "the save area shows nothing for a restore failure");
    assert.equal(await restore.isEnabled(), true);
    assert.deepEqual(await fieldsLocked(page), [false, false, false, false], "the settings are editable again after a failed restore");
    assert.equal(patches.length, 1);
    await context.close();
  });
});
