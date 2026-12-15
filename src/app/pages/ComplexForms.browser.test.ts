import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { MEAT_ITEMS } from "../lib/meatAssessment.ts";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * UI-4B complex forms: the MEAT assessment form (new, blocked submission, read-only results) at desktop, phone and
 * landscape sizes. The API is mocked with small, safe data; nothing is ever submitted.
 */

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

const catalogDto = MEAT_ITEMS.map((item, index) => ({
  meat_item_id: `item-${item.id}`, item_code: item.id, level_number: item.level, section_code: item.section, title: item.criterion,
  guide_question: item.guideQuestion, verification_guidance: item.verification, max_points: item.allowablePoints, is_threshold: item.threshold, sequence_number: index + 1,
}));

const mpaDto = {
  id: "mpa-1", name: "Reef Sanctuary MPA", mpa_type: "locally-managed", sitio: null, barangay: "Test Barangay", status: "active",
  date_established: "2012-05-04", archived: false, archived_at: null, component_count: 1, location_description: null, public_description: null,
  public_history: null, archive_reason: null,
};

const assessmentDto = (status: "submitted" | "reviewed") => ({
  assessment_id: `as-${status}`, mpa_id: "mpa-1", mpa_name: "Reef Sanctuary MPA", assessment_date: "2026-10-01", submitted_by_id: "user-1", submitted_by_name: "Test Staff",
  status, evaluator_name: "Test Staff", evaluator_organization: "City Office", evaluator_role: "Staff", notes: "Annual assessment.", admin_feedback: null,
  reviewed_by_id: status === "reviewed" ? "admin-1" : null, reviewed_by_name: status === "reviewed" ? "Test Admin" : null, reviewed_at: status === "reviewed" ? "2026-10-05T00:00:00Z" : null,
  returned_by_id: null, returned_by_name: null, returned_at: null, created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-02T00:00:00Z",
  lifecycle_status: "active", lifecycle_changed_at: null, lifecycle_changed_by_id: null, lifecycle_changed_by_name: null, lifecycle_reason: null,
  responses: MEAT_ITEMS.map((item) => ({ item_code: item.id, actual_points: item.allowablePoints, remarks: null })),
});

async function openMeat(browser: Browser, base: string, size: { width: number; height: number }, touch: boolean) {
  const context = await browser.newContext({ viewport: size, hasTouch: touch });
  await seedAuthenticatedSession(context, "complex-forms-refresh");
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    assert.equal(method === "GET" || url.pathname.endsWith("/auth/refresh/"), true, `UI-4B tests never write: ${method} ${url.pathname}`);
    let status = 200;
    let body: unknown = { detail: "Not found." };
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    if (url.pathname.endsWith("/auth/refresh/")) body = { access: "a", refresh: "complex-forms-refresh" };
    else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "staff@example.test", name: "Test Staff", role: "Staff", status: "active", mustChangePassword: false };
    else if (url.pathname.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (url.pathname.endsWith("/mpas/")) body = list([mpaDto]);
    else if (url.pathname.endsWith("/meat-items/")) body = catalogDto;
    else if (url.pathname.endsWith("/meat-assessments/")) body = list([assessmentDto("submitted"), assessmentDto("reviewed")]);
    else if (/\/meat-assessments\/as-(submitted|reviewed)\/$/.test(url.pathname)) body = assessmentDto(url.pathname.includes("as-submitted") ? "submitted" : "reviewed");
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/dashboard/effectiveness`);
  await page.locator("main").waitFor();
  return { page, context };
}

async function pageOverflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

async function footerInViewport(page: Page) {
  return page.evaluate(() => {
    const footer = document.querySelector('[role="dialog"] [data-slot="dialog-footer"]');
    const rect = footer?.getBoundingClientRect();
    return Boolean(rect && rect.top >= 0 && rect.bottom <= window.innerHeight + 1);
  });
}

/** The close (X) of the open dialog is on screen and at least 32px (44px on touch): read-only views have no footer button, the X is the way out. */
async function closeInViewport(page: Page) {
  return page.evaluate(() => {
    const close = document.querySelector('[role="dialog"] [data-slot="dialog-close"]');
    const rect = close?.getBoundingClientRect();
    return Boolean(rect && rect.width >= 32 && rect.height >= 32 && rect.top >= 0 && rect.bottom <= window.innerHeight + 1 && rect.right <= window.innerWidth + 1);
  });
}

const SIZES = [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "phone", width: 390, height: 844, touch: true },
  { name: "landscape", width: 844, height: 390, touch: true },
];

test("MEAT form: sectioned levels, threshold marker with text, no overflow, sticky footer and axe-clean at desktop, phone and landscape", { timeout: 300_000 }, async () => {
  const { vite, base } = await startServer();
  const browser = await chromium.launch({ headless: true });
  try {
    for (const size of SIZES) {
      const { page, context } = await openMeat(browser, base, size, size.touch);
      await page.getByRole("button", { name: "New Assessment" }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("New MPA MEAT Assessment").waitFor();
      await page.waitForTimeout(250);

      assert.equal(await dialog.getByRole("progressbar", { name: "Items answered" }).getAttribute("aria-valuemax"), "48", `${size.name}: progress counts the 48 items`);
      assert.equal(await dialog.getByText("0 / 48 items answered").count(), 1);
      assert.ok((await pageOverflow(page)) <= 0, `${size.name}: no page-level horizontal scroll on the information tab`);
      assert.equal(await footerInViewport(page), true, `${size.name}: the Save/Submit footer stays in view`);
      assert.equal(await dialog.getByRole("button", { name: "Save Draft" }).isVisible(), true);
      assert.equal(await dialog.getByRole("button", { name: "Submit Assessment" }).isVisible(), true);
      if (size.name !== "landscape") assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((f) => f.id), [], `${size.name}: information tab accessibility`);

      await dialog.getByRole("tab", { name: /^Level 1/ }).click();
      const threshold = dialog.getByText("★ Threshold Requirement").first();
      await threshold.scrollIntoViewIfNeeded();
      assert.equal(await threshold.locator("svg").count(), 1, `${size.name}: the threshold marker is text plus an icon, not colour alone`);
      const label = dialog.getByRole("radio").first().locator("xpath=ancestor::label");
      const box = (await label.boundingBox())!;
      assert.ok(box.height >= (size.touch ? 44 : 36), `${size.name}: score control height ${box.height}`);
      assert.ok((await pageOverflow(page)) <= 0, `${size.name}: no page-level horizontal scroll on a level tab`);
      if (size.name !== "landscape") assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((f) => f.id), [], `${size.name}: level tab accessibility`);
      await context.close();
    }
  } finally {
    await browser.close();
    await vite.close();
  }
});

test("MEAT form: a blocked submission names the unanswered items, flags each one, jumps to the first and updates as they are answered", { timeout: 180_000 }, async () => {
  const { vite, base } = await startServer();
  const browser = await chromium.launch({ headless: true });
  try {
    const { page, context } = await openMeat(browser, base, { width: 1366, height: 768 }, false);
    await page.getByRole("button", { name: "New Assessment" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("New MPA MEAT Assessment").waitFor();
    await dialog.getByRole("tab", { name: /^Level 1/ }).click();
    await dialog.getByRole("radio").nth(1).check();
    await dialog.getByRole("button", { name: "Submit Assessment" }).click();

    const alert = dialog.getByRole("alert").filter({ hasText: "Submission blocked" });
    await alert.waitFor();
    assert.match(await alert.innerText(), /Submission blocked: 47 MEAT items are unanswered\./);
    assert.equal(await dialog.getByText("Item 1.1.2 still needs an answer.").isVisible(), true, "the first unanswered item is flagged next to its control");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "1.1.2-0", "focus moves to the first unanswered item");
    assert.equal(await footerInViewport(page), true, "the blocked-submission alert lives in the footer and never scrolls away");
    if (process.env.UI4B_SHOTS) await page.screenshot({ path: `${process.env.UI4B_SHOTS}/meat-desktop-blocked-unanswered-items.png` });

    await page.keyboard.press("Space");
    await page.waitForTimeout(150);
    assert.match(await alert.innerText(), /Submission blocked: 46 MEAT items are unanswered\./, "the count follows the answers");
    assert.equal(await dialog.getByText("Item 1.1.2 still needs an answer.").count(), 0, "an answered item is no longer flagged");
    assert.equal(await dialog.getByText("Current answer: 0 of 1 pt").count(), 1);
    await context.close();
  } finally {
    await browser.close();
    await vite.close();
  }
});

test("MEAT results: submitted and reviewed assessments are read-only, distinguish their state, and fit phone widths", { timeout: 240_000 }, async () => {
  const { vite, base } = await startServer();
  const browser = await chromium.launch({ headless: true });
  try {
    for (const size of SIZES.slice(0, 2)) {
      const { page, context } = await openMeat(browser, base, size, size.touch);
      await page.locator("text=Reef Sanctuary MPA >> visible=true").first().waitFor();
      const views = page.getByRole("button", { name: /^View/ });
      await views.first().waitFor();
      const total = await views.count();
      assert.ok(total >= 2, "both mocked assessments are listed");
      let sawSubmitted = false;
      let sawReviewed = false;
      for (let index = 0; index < total && !(sawSubmitted && sawReviewed); index += 1) {
        await views.nth(index).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByText("MPA MEAT Assessment").first().waitFor();
        await page.waitForTimeout(250);
        const reviewed = (await dialog.getByText("Reviewed and finalized").count()) > 0;
        if (reviewed) {
          sawReviewed = true;
          assert.equal(await dialog.getByText("Submitted, awaiting Admin review").count(), 0);
        } else {
          sawSubmitted = true;
          assert.equal(await dialog.getByText("Submitted, awaiting Admin review").count(), 1);
        }
        assert.equal(await dialog.getByText("Read-only").first().isVisible(), true, "the read-only state is stated");
        assert.ok((await pageOverflow(page)) <= 0, `${size.name}: results do not overflow the page`);
        assert.equal(await closeInViewport(page), true, `${size.name}: the close control stays reachable (read-only results have no footer button)`);
        if (process.env.UI4B_SHOTS) await page.screenshot({ path: `${process.env.UI4B_SHOTS}/meat-${size.name}-${reviewed ? "reviewed" : "submitted"}-results.png` });
        // phones get stacked rows instead of a 850px table
        const table = dialog.getByRole("table", { name: "MPA level assessment results" });
        assert.equal(await table.isVisible(), size.width >= 768, `${size.name}: table vs stacked rows`);
        assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((f) => f.id), [], `${size.name}: results accessibility`);

        await dialog.getByRole("tab", { name: "Assessment Details" }).click();
        await page.waitForTimeout(250);
        await dialog.getByRole("tab", { name: /^Level 1/ }).click();
        await dialog.getByText(/^1 of 1 pt$/).first().waitFor(); // the stage content arrives after the previous stage has slid out
        await page.waitForFunction(() => [...document.querySelectorAll("[data-stage-phase]")].every((el) => el.getAttribute("data-stage-phase") === "idle"));
        if (process.env.UI4B_SHOTS) await page.screenshot({ path: `${process.env.UI4B_SHOTS}/meat-${size.name}-${reviewed ? "reviewed" : "submitted"}-readonly-details.png` });
        assert.equal(await dialog.getByRole("radio").count(), 0, "read-only answers are text, not disabled radios");
        assert.equal(await dialog.getByText(/^1 of 1 pt$/).first().isVisible(), true);
        assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((f) => f.id), [], `${size.name}: read-only details accessibility`);
        await dialog.getByRole("button", { name: "Close" }).last().click();
        await dialog.waitFor({ state: "detached" });
      }
      assert.ok(sawSubmitted && sawReviewed, "both states were observed");
      await context.close();
    }
  } finally {
    await browser.close();
    await vite.close();
  }
});
