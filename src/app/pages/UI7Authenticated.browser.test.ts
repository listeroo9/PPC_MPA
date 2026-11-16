import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";

import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * UI-7 authenticated sweep (Admin and Staff) on representative screens at every supported viewport: no horizontal page
 * overflow, no page actions clipped by the viewport, and zero serious/critical axe findings. The API is mocked: sign-in,
 * notifications and a dense approvals list carry data; every other read returns 404, which exercises each screen's real
 * error presentation. UI7_SHOTS=<dir> also writes screenshots.
 */

const SHOTS = process.env.UI7_SHOTS;

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

const approval = (index: number) => ({
  approval_request_id: `ap-${index}`, request_type: index % 2 ? "mpa" : "ordinance", action: "update", status: "pending", requester_id: "u-2", requester_name: "Field Staff Member",
  reviewer_id: null, reviewer_name: null, target_mpa_id: null, target_mpa_name: `Sample Marine Protected Area ${index + 1}`, target_spatial_component_id: null, target_component_name: null,
  target_boundary_version_id: null, target_boundary: null, target_ordinance_id: null, result_mpa_id: null, result_spatial_component_id: null, result_boundary_version_id: null,
  result_ordinance_id: null, reason: "Routine update", rejection_reason: null, decision_note: null, submitted_at: "2026-11-09T00:00:00Z", reviewed_at: null,
});

async function open(browser: Browser, base: string, path: string, role: "Admin" | "Staff", width: number, height: number, touch = false) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch });
  await seedAuthenticatedSession(context, "ui7-refresh");
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = { detail: "Not found." };
    if (url.pathname.endsWith("/auth/refresh/")) body = { access: "ui7-access", refresh: "ui7-refresh" };
    else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "ui7.user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false };
    else if (url.pathname.endsWith("/notifications/")) body = { count: 0, next: null, previous: null, results: [], unread_count: 3, unreadCount: 3 };
    else if (url.pathname.endsWith("/approvals/")) { const results = Array.from({ length: 14 }, (_, i) => approval(i)); body = { count: results.length, next: null, previous: null, results }; }
    else if (url.pathname.endsWith("/mpas/")) body = { count: 0, next: null, previous: null, results: [] };
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  await page.locator("header").first().waitFor();
  await page.locator("main").first().waitFor();
  await page.waitForTimeout(600);
  return { page, context };
}

const VIEWPORTS = [
  { name: "1440x900", width: 1440, height: 900 },
  { name: "1366x768", width: 1366, height: 768 },
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1024x768", width: 1024, height: 768 },
  { name: "834x1194", width: 834, height: 1194 },
  { name: "768x1024", width: 768, height: 1024 },
  { name: "844x390", width: 844, height: 390 },
  { name: "390x844", width: 390, height: 844 },
  { name: "360x740", width: 360, height: 740 },
];

const ADMIN_ROUTES = ["/dashboard", "/dashboard/admin-approvals", "/dashboard/user-management", "/dashboard/ecosystem", "/dashboard/effectiveness", "/dashboard/map", "/dashboard/ordinances", "/dashboard/reports", "/dashboard/field-incidents"];
const STAFF_ROUTES = ["/dashboard", "/dashboard/field-incident-log", "/dashboard/notifications", "/dashboard/map"];

/** Visible interactive controls whose box leaves the viewport horizontally, ignoring anything inside an intentional scroll container. */
async function clippedControls(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const clipped: string[] = [];
    const scrollable = (element: Element | null) => {
      for (let node = element; node && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowX) && node.scrollWidth > node.clientWidth) return true;
      }
      return false;
    };
    for (const element of Array.from(document.querySelectorAll("main button, main a[href], header button, header a[href]"))) {
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0 || getComputedStyle(element).visibility === "hidden") continue;
      if ((rect.right > window.innerWidth + 1 || rect.left < -1) && !scrollable(element.parentElement)) {
        clipped.push(`${element.tagName.toLowerCase()} "${(element.getAttribute("aria-label") || element.textContent || "").trim().slice(0, 40)}"`);
      }
    }
    return clipped;
  });
}

async function sweep(role: "Admin" | "Staff", routes: string[]) {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    for (const viewport of VIEWPORTS) {
      for (const route of routes) {
        const { page, context } = await open(browser, base, route, role, viewport.width, viewport.height, viewport.width < 900);
        const label = `${role} ${viewport.name} ${route}`;
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(overflow <= 0, `${label}: horizontal overflow of ${overflow}px`);
        assert.deepEqual(await clippedControls(page), [], `${label}: controls clipped by the viewport`);
        const found = await scanAccessibility(page, { exclude: [".leaflet-container"] });
        assert.deepEqual(found, [], `${label}: ${JSON.stringify(found)}`);
        if (SHOTS && route === "/dashboard") { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: resolve(SHOTS, `${role.toLowerCase()}-dashboard-${viewport.name}.png`) }); }
        await context.close();
      }
    }
  } finally {
    await browser?.close();
    await vite.close();
  }
}

test("Admin screens: no overflow, no clipped actions, axe clean at every viewport", { timeout: 1_800_000 }, async () => {
  await sweep("Admin", ADMIN_ROUTES);
});

test("Staff screens: no overflow, no clipped actions, axe clean at every viewport", { timeout: 1_200_000 }, async () => {
  await sweep("Staff", STAFF_ROUTES);
});

test("screenshots: dense table, loading skeleton, drawer, account menu and tablet layouts (only when UI7_SHOTS is set)", { timeout: 600_000, skip: !SHOTS }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    mkdirSync(SHOTS!, { recursive: true });
    browser = await chromium.launch({ headless: true });
    // dense approvals list at desktop and tablet
    for (const [name, width, height] of [["1440", 1440, 900], ["834", 834, 1194], ["768", 768, 1024], ["390", 390, 844]] as const) {
      const { page, context } = await open(browser, base, "/dashboard/admin-approvals", "Admin", width, height, width < 900);
      await page.screenshot({ path: resolve(SHOTS!, `dense-list-approvals-${name}.png`) });
      await context.close();
    }
    // loading skeleton: the ecosystem read never answers while we capture
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await seedAuthenticatedSession(context, "ui7-refresh");
      const page = await context.newPage();
      await page.route("**/api/v1/**", async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith("/ecosystems/")) return; // held open: the loading state stays on screen
        let body: unknown = { detail: "Not found." };
        let status = 200;
        if (url.pathname.endsWith("/auth/refresh/")) body = { access: "a", refresh: "ui7-refresh" };
        else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "ui7@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
        else if (url.pathname.endsWith("/notifications/")) body = { count: 0, next: null, previous: null, results: [], unread_count: 0 };
        else status = 404;
        await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
      });
      await page.goto(`${base}/dashboard/ecosystem`);
      await page.getByRole("status", { name: /Loading ecosystem records/ }).first().waitFor();
      await page.screenshot({ path: resolve(SHOTS!, "loading-skeleton-ecosystem-1280.png") });
      await context.close();
    }
    // mobile drawer and account menu
    {
      const { page, context } = await open(browser, base, "/dashboard", "Admin", 390, 844, true);
      await page.getByRole("button", { name: "Open navigation menu" }).click();
      await page.waitForTimeout(500);
      await page.screenshot({ path: resolve(SHOTS!, "mobile-drawer-390.png") });
      await context.close();
    }
    {
      const { page, context } = await open(browser, base, "/dashboard", "Admin", 1366, 768);
      await page.getByRole("button", { name: /Test Admin|Account/ }).first().click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: resolve(SHOTS!, "account-menu-1366.png") });
      await context.close();
    }
    for (const [name, width, height] of [["staff-834", 834, 1194], ["staff-768", 768, 1024]] as const) {
      const { page, context } = await open(browser, base, "/dashboard/field-incident-log", "Staff", width, height, true);
      await page.screenshot({ path: resolve(SHOTS!, `incident-form-${name}.png`), fullPage: false });
      await context.close();
    }
  } finally {
    await browser?.close();
    await vite.close();
  }
});
