import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";

import { MEAT_ITEMS } from "../lib/meatAssessment.ts";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * MEAT assessment lifecycle (Active / Inactive) in Management Effectiveness, as an Admin: the server-side lifecycle filter (default Active),
 * the Inactive badge, workflow actions hidden on inactive records, the read-only inactive detail with its lifecycle notice and no results
 * summary, and the Deactivate / Reactivate confirmation with a mandatory reason. Both themes, desktop and phone width, axe on the dialogs.
 * The API is mocked; lifecycle writes are captured. MEAT_LIFECYCLE_SHOTS=<dir> writes screenshots for review.
 */

const SHOTS = process.env.MEAT_LIFECYCLE_SHOTS;

async function withBrowser(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    await fn(browser, `http://127.0.0.1:${address.port}`);
  } finally {
    await browser?.close();
    await vite.close();
  }
}

const catalogDto = MEAT_ITEMS.map((item, index) => ({
  meat_item_id: `item-${item.id}`, item_code: item.id, level_number: item.level, section_code: item.section, title: item.criterion,
  guide_question: item.guideQuestion, verification_guidance: item.verification, max_points: item.allowablePoints, is_threshold: item.threshold, sequence_number: index + 1,
}));
const mpaDto = {
  id: "mpa-1", name: "Reef Sanctuary MPA", mpa_type: "locally-managed", sitio: null, barangay: "Test Barangay", status: "active", date_established: "2012-05-04", archived: false, archived_at: null,
  component_count: 1, location_description: null, public_description: null, public_history: null, archive_reason: null,
};

type Dto = Record<string, unknown> & { assessment_id: string; status: string; lifecycle_status: string };

function assessmentDto(id: string, status: "draft" | "reviewed", lifecycle: "active" | "inactive"): Dto {
  const reviewed = status === "reviewed";
  return {
    assessment_id: id, mpa_id: "mpa-1", mpa_name: "Reef Sanctuary MPA", assessment_date: reviewed ? "2026-10-01" : "2026-11-01", submitted_by_id: "staff-1",
    submitted_by_name: "Field Staff", status, evaluator_name: reviewed ? "Annual Evaluator" : "Test Evaluator", evaluator_organization: "City Office", evaluator_role: "Staff",
    notes: null, admin_feedback: null, reviewed_by_id: reviewed ? "admin-1" : null, reviewed_by_name: reviewed ? "Test Admin" : null,
    reviewed_at: reviewed ? "2026-10-05T00:00:00Z" : null, returned_by_id: null, returned_by_name: null, returned_at: null,
    created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-05T00:00:00Z",
    lifecycle_status: lifecycle, lifecycle_changed_at: lifecycle === "inactive" ? "2026-12-01T08:30:00Z" : null,
    lifecycle_changed_by_id: lifecycle === "inactive" ? "admin-1" : null, lifecycle_changed_by_name: lifecycle === "inactive" ? "Test Admin" : null,
    lifecycle_reason: lifecycle === "inactive" ? "Created for system testing" : null,
    responses: MEAT_ITEMS.map((item, index) => ({ item_code: item.id, actual_points: reviewed || index < 5 ? item.allowablePoints : null, remarks: null })),
  };
}

interface Mock { rows: Dto[]; listQueries: string[]; writes: Array<{ path: string; body: Record<string, unknown> }> }

async function open(browser: Browser, base: string, options: { theme: "dark" | "light"; width?: number }) {
  const width = options.width ?? 1366;
  const context = await browser.newContext({ viewport: { width, height: width < 800 ? 844 : 800 }, hasTouch: width < 800 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme);
  await seedAuthenticatedSession(context, "meat-lifecycle-refresh");
  const page = await context.newPage();
  const mock: Mock = { rows: [assessmentDto("as-reviewed", "reviewed", "active"), assessmentDto("as-test-draft", "draft", "inactive")], listQueries: [], writes: [] };
  await page.route((url) => url.hostname !== "127.0.0.1", (route) => route.abort());
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let status = 200;
    let body: unknown = list([]);
    const lifecycleAction = url.pathname.match(/\/meat-assessments\/([^/]+)\/(deactivate|reactivate)\/$/);
    const detail = url.pathname.match(/\/meat-assessments\/([^/]+)\/$/);
    if (url.pathname.endsWith("/auth/refresh/")) body = { access: "a", refresh: "meat-lifecycle-refresh" };
    else if (url.pathname.endsWith("/auth/me/")) body = { id: "admin-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (url.pathname.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (url.pathname.endsWith("/mpas/")) body = list([mpaDto]);
    else if (url.pathname.endsWith("/meat-items/")) body = catalogDto;
    else if (url.pathname.endsWith("/meat-assessments/") && method === "GET") {
      mock.listQueries.push(url.search);
      const lifecycle = url.searchParams.get("lifecycle");
      body = list(mock.rows.filter((row) => !lifecycle || row.lifecycle_status === lifecycle));
    } else if (lifecycleAction && method === "POST") {
      const payload = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
      mock.writes.push({ path: url.pathname, body: payload });
      const row = mock.rows.find((item) => item.assessment_id === lifecycleAction[1]);
      if (!row) status = 404;
      else {
        const target = lifecycleAction[2] === "deactivate" ? "inactive" : "active";
        Object.assign(row, { lifecycle_status: target, lifecycle_changed_at: "2026-12-15T09:00:00Z", lifecycle_changed_by_id: "admin-1", lifecycle_changed_by_name: "Test Admin", lifecycle_reason: payload.reason });
        body = row;
      }
    } else if (detail && method === "GET") {
      const row = mock.rows.find((item) => item.assessment_id === detail[1]);
      if (row) body = row; else status = 404;
    } else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/dashboard/effectiveness`);
  await page.getByRole("heading", { name: "Management Effectiveness Tracking" }).waitFor();
  await page.getByRole("group", { name: "Filter assessments by lifecycle" }).waitFor();
  await page.waitForFunction(() => document.getAnimations().length === 0);
  return { page, context, mock };
}

const settle = (page: Page) => page.waitForFunction(() => document.getAnimations().length === 0);
const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await settle(page); await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }); } };
const filterButton = (page: Page, name: string) => page.getByRole("group", { name: "Filter assessments by lifecycle" }).getByRole("button", { name, exact: true });
const rowOf = (page: Page, lifecycle: string) => page.locator(`tr[data-lifecycle="${lifecycle}"]`);

for (const theme of ["dark", "light"] as const) {
  test(`MEAT lifecycle (${theme}): Active by default, inactive records read-only with their notice, deactivation needs a reason`, { timeout: 240_000 }, async () => {
    await withBrowser(async (browser, base) => {
      const { page, context, mock } = await open(browser, base, { theme });

      // Default filter: Active, applied by the backend.
      assert.equal(await filterButton(page, "Active").getAttribute("aria-pressed"), "true");
      await rowOf(page, "active").first().waitFor();
      assert.match(mock.listQueries.at(-1) ?? "", /lifecycle=active/);
      assert.equal(await rowOf(page, "inactive").count(), 0, "inactive records are not mixed with active ones by default");
      await shot(page, `list-active-${theme}`);

      // Inactive filter: the record is listed with its badge, without workflow actions, and with Reactivate for the Admin.
      await filterButton(page, "Inactive").click();
      const inactiveRow = rowOf(page, "inactive").first();
      await inactiveRow.waitFor();
      assert.match(mock.listQueries.at(-1) ?? "", /lifecycle=inactive/);
      assert.equal(await inactiveRow.getByText("Inactive", { exact: true }).count(), 1);
      for (const hidden of ["Continue", "Review", "Return", "Deactivate"]) {
        assert.equal(await inactiveRow.getByRole("button", { name: hidden, exact: true }).count(), 0, `${hidden} is hidden on an inactive record`);
      }
      assert.equal(await inactiveRow.getByRole("button", { name: "Reactivate", exact: true }).count(), 1);
      await shot(page, `list-inactive-${theme}`);

      // All: history and recognized records side by side, each labelled.
      await filterButton(page, "All").click();
      await page.waitForFunction(() => document.querySelectorAll("tr[data-lifecycle]").length === 2);
      assert.equal(mock.listQueries.at(-1)?.includes("lifecycle="), false, "All sends no lifecycle filter");
      await filterButton(page, "Inactive").click();
      await inactiveRow.waitFor();

      // Inactive detail: read-only, lifecycle notice (who / when / why), no results summary for an incomplete draft.
      await inactiveRow.getByRole("button", { name: "View" }).click();
      const detail = page.getByRole("dialog");
      await detail.getByText("MPA MEAT Assessment", { exact: true }).waitFor();
      await settle(page);
      const notice = detail.getByTestId("meat-lifecycle-notice");
      assert.match(await notice.innerText(), /Inactive: kept for history only/);
      assert.match(await notice.innerText(), /Deactivated by Test Admin/);
      assert.match(await notice.innerText(), /Reason: Created for system testing/);
      assert.equal(await detail.getByRole("tab", { name: "Results Summary" }).count(), 0, "no calculated summary for an inactive draft");
      assert.equal(await detail.getByRole("button", { name: "Reactivate Assessment" }).count(), 1);
      await shot(page, `detail-inactive-${theme}`);
      assert.deepEqual(await scanAccessibility(page, { include: "[role='dialog']" }), [], "inactive detail: no serious/critical axe findings");
      await page.keyboard.press("Escape");
      await detail.waitFor({ state: "detached" });

      // Deactivate the active reviewed assessment: the reason is mandatory (guided), then the request carries it.
      await filterButton(page, "Active").click();
      const activeRow = rowOf(page, "active").first();
      await activeRow.waitFor();
      await activeRow.getByRole("button", { name: "Deactivate", exact: true }).click();
      const confirm = page.getByTestId("meat-lifecycle-dialog");
      await confirm.waitFor();
      await settle(page);
      assert.match(await confirm.innerText(), /Deactivate MEAT assessment\?/);
      assert.match(await confirm.innerText(), /next active reviewed assessment becomes the recognized result/);
      await shot(page, `dialog-deactivate-${theme}`);
      assert.deepEqual(await scanAccessibility(page, { include: "[role='alertdialog']" }), [], "lifecycle dialog: no serious/critical axe findings");
      await confirm.getByRole("button", { name: "Deactivate Assessment" }).click();
      await confirm.getByText("Enter a reason before you deactivate this assessment.").waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.id), "meat-lifecycle-reason", "focus is guided to the reason");
      assert.equal(await confirm.getByLabel(/Reason for deactivation/).getAttribute("aria-invalid"), "true");
      assert.equal(mock.writes.length, 0, "nothing is sent without a reason");
      await shot(page, `dialog-reason-required-${theme}`);
      await confirm.getByLabel(/Reason for deactivation/).fill("  Duplicate of the October assessment  ");
      const listsBefore = mock.listQueries.length;
      await confirm.getByRole("button", { name: "Deactivate Assessment" }).click();
      await confirm.waitFor({ state: "detached" });
      assert.deepEqual(mock.writes, [{ path: "/api/v1/meat-assessments/as-reviewed/deactivate/", body: { reason: "Duplicate of the October assessment" } }]);
      await page.waitForFunction(() => document.querySelectorAll("tr[data-lifecycle='active']").length === 0);
      assert.ok(mock.listQueries.length > listsBefore, "the list is refetched after the action");
      await page.getByText("MEAT assessment deactivated. It is excluded from recognized results.").waitFor();

      // Reactivation dialog for the same record.
      await filterButton(page, "Inactive").click();
      await page.waitForFunction(() => document.querySelectorAll("tr[data-lifecycle='inactive']").length === 2);
      await page.locator("tr[data-lifecycle='inactive']").filter({ hasText: "Annual Evaluator" }).getByRole("button", { name: "Reactivate", exact: true }).click();
      const reactivate = page.getByTestId("meat-lifecycle-dialog");
      await reactivate.waitFor();
      await settle(page);
      assert.match(await reactivate.innerText(), /original workflow status/);
      await shot(page, `dialog-reactivate-${theme}`);
      await reactivate.getByLabel(/Reason for reactivation/).fill("Deactivated in error");
      await reactivate.getByRole("button", { name: "Reactivate Assessment" }).click();
      await reactivate.waitFor({ state: "detached" });
      assert.deepEqual(mock.writes.at(-1), { path: "/api/v1/meat-assessments/as-reviewed/reactivate/", body: { reason: "Deactivated in error" } });
      await context.close();
    });
  });
}

test("MEAT lifecycle at phone width: filter, badges and dialog fit without horizontal overflow", { timeout: 180_000 }, async () => {
  await withBrowser(async (browser, base) => {
    const { page, context } = await open(browser, base, { theme: "dark", width: 390 });
    await filterButton(page, "All").click();
    await page.waitForFunction(() => document.querySelectorAll("tr[data-lifecycle]").length === 2);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(await overflow() <= 0, "no page-level horizontal overflow (the table scrolls inside its own region)");
    await shot(page, "list-all-phone");
    await rowOf(page, "active").first().getByRole("button", { name: "Deactivate", exact: true }).click();
    const confirm = page.getByTestId("meat-lifecycle-dialog");
    await confirm.waitFor();
    await settle(page);
    const box = await confirm.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390, "the dialog fits the phone width");
    assert.ok(await overflow() <= 0);
    await shot(page, "dialog-deactivate-phone");
    await context.close();
  });
});
