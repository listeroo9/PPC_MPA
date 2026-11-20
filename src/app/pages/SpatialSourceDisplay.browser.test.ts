import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * A source-only boundary draft (metes and bounds, no coordinates) keeps its original text: the record shows it under "Unresolved Spatial
 * Source", labels the component "Fish Sanctuary", and the draft cannot be submitted or applied without a polygon.
 */

const RAW = "Beginning at Point 1:\nN 81°23′ E, 201,904.32 m from BLLM No. 1.\n1. Point 1 to Point 2: S 30°18′ E, 544.06 m.";
const SOURCE = {
  coordinateSourceType: "textual-boundary", crsVerification: "unresolved", verification: "unresolved", points: [], rawCoordinateText: RAW,
  datum: "Not specified in the ordinance excerpt.", projection: "Metes and bounds using quadrant bearings.", gridZone: "BLLM No. 1, CAD-800-D.",
};
const MPA = {
  id: "sabang-mpa", name: "Sabang Reef Fish Sanctuary", short_name: null, municipality: null, province: null, mpa_type: "marine sanctuary", barangay: "Binduyan",
  declared_area_ha: "39.2434", status: "active", date_established: null, archived: false, archived_at: null, component_count: 1, location_description: null,
  public_description: null, public_history: null, archive_reason: null, primary_ordinance_status: "available", primary_ordinance: null,
};
const COMPONENT = {
  component_id: "comp-sabang", mpa_id: "sabang-mpa", name: "Sabang Reef Fish Sanctuary", component_type: "fish-sanctuary", parent_component_id: null, display_order: 0,
  status: "active", retired_at: null, retirement_reason: null, establishing_ordinance: null, zone_name: null, site_name: null, boundary_description: null,
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
};
const VERSION = {
  boundary_version_id: "bv-source-only", spatial_component_id: "comp-sabang", status: "draft", verification_status: null, effective_date: null, source_ordinance: null,
  declared_area_ha: "39.2434", coordinate_source: SOURCE, reviewer_id: null, reviewer_name: null, reviewed_at: null, verification_note: null, source_checked: null,
  created_by_id: "staff-1", created_at: "2026-11-10T00:00:00Z", updated_at: "2026-11-10T00:00:00Z",
};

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

async function open(browser: Browser, base: string, role: "Staff" | "Admin") {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript(() => { try { localStorage.setItem("mpa-theme", "dark"); } catch { /* ignore */ } });
  await seedAuthenticatedSession(context, "spatial-source-refresh");
  const page = await context.newPage();
  const sent: string[] = [];
  await page.route("https://*tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (method !== "GET") sent.push(`${method} ${p}`);
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let response: unknown = { detail: "Not found." };
    let status = 200;
    if (p.endsWith("/auth/refresh/")) response = { access: "a", refresh: "spatial-source-refresh" };
    else if (p.endsWith("/auth/me/")) response = { id: role === "Admin" ? "admin-1" : "staff-1", email: "user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) response = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/approvals/") response = list([]);
    else if (p === "/api/v1/mpas/") response = list([MPA]);
    else if (p === "/api/v1/mpas/sabang-mpa/") response = MPA;
    else if (p === "/api/v1/mpas/sabang-mpa/components/") response = list([COMPONENT]);
    else if (p === "/api/v1/components/comp-sabang/") response = COMPONENT;
    else if (p === "/api/v1/components/comp-sabang/current-boundary/") { status = 404; response = { detail: "No current boundary." }; }
    else if (p === "/api/v1/components/comp-sabang/boundaries/") response = list([VERSION]);
    else if (p === "/api/v1/boundaries/bv-source-only/") response = { ...VERSION, geometry: null };
    else if (p === "/api/v1/ordinances/") response = list([]);
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(response) });
  });
  await page.goto(`${base}/dashboard/map/edit`);
  await page.locator("main").waitFor();
  // Select the MPA in the workspace list; its selection panel shows the spatial details and the management actions (Phase 2E-C).
  await page.getByRole("button", { name: /Sabang Reef Fish Sanctuary/ }).first().click();
  await page.getByRole("region", { name: "Manage components & lifecycle" }).waitFor();
  await componentButton(page).waitFor();
  return { page, context, sent };
}

/** The component row in the selected MPA's spatial details (the MPA list entry has the same name). */
const componentButton = (page: Page) =>
  page.getByRole("region", { name: "Backend spatial data" }).getByRole("button", { name: /Sabang Reef Fish Sanctuary/ }).first();

for (const role of ["Staff", "Admin"] as const) {
  test(`${role}: the preserved raw spatial description, datum, projection and grid notes are shown for a source-only draft`, { timeout: 180_000 }, async () => {
    await withServer(async (browser, base) => {
      const { page, context } = await open(browser, base, role);
      // Visible straight from the record, before any component is selected.
      const unselected = page.getByRole("region", { name: "Unresolved Spatial Source" });
      await unselected.first().waitFor();
      assert.equal(await unselected.count(), 1);
      assert.equal(await unselected.first().getByTestId("raw-spatial-description").innerText(), RAW);
      await componentButton(page).click();
      assert.ok(await page.getByText("Fish Sanctuary", { exact: true }).first().isVisible(), "component type label");
      const source = page.getByRole("region", { name: "Unresolved Spatial Source" }).first();
      await source.waitFor();
      assert.match(await source.getByTestId("raw-spatial-description").innerText(), /BLLM No\. 1/);
      assert.equal(await source.getByTestId("raw-spatial-description").innerText(), RAW, "the text is shown exactly as stored, line breaks included");
      const text = await source.innerText();
      assert.match(text, /Datum: Not specified in the ordinance excerpt\./);
      assert.match(text, /Projection \/ bearing reference: Metes and bounds using quadrant bearings\./);
      assert.match(text, /Grid \/ zone: BLLM No\. 1, CAD-800-D\./);
      assert.match(text, /not been converted to geographic coordinates/);
      assert.ok(await page.getByText("No current authoritative boundary yet. A recorded draft is listed below.").isVisible());
      // The version detail shows the same preserved source and no geometry.
      await page.getByRole("button", { name: "View version details" }).click();
      await page.getByText("Geometry: No geometry recorded").waitFor();
      assert.equal(await page.getByRole("region", { name: "Unresolved Spatial Source" }).count(), 2);
      await context.close();
    });
  });
}

test("a source-only draft cannot be submitted (Staff) or applied (Admin) without a polygon, and its source stays visible and unchanged", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const role of ["Staff", "Admin"] as const) {
      const { page, context, sent } = await open(browser, base, role);
      await componentButton(page).click();
      // The draft is continued from the selected component's actions (the history row is read-only since Phase 2E-C).
      await page.getByRole("region", { name: "Manage components & lifecycle" }).getByRole("button", { name: "Continue boundary draft" }).click();
      const dialog = page.getByRole("dialog", { name: /boundary/i });
      await dialog.waitFor();
      const source = dialog.getByRole("region", { name: "Unresolved Spatial Source" });
      assert.equal(await source.getByTestId("raw-spatial-description").innerText(), RAW);
      assert.match(await dialog.getByRole("note").innerText(), /This draft has no polygon/);
      assert.equal(await dialog.getByLabel("GeoJSON Polygon or MultiPolygon").inputValue(), "");
      assert.equal(await dialog.getByRole("button", { name: "Save Draft" }).isDisabled(), true);
      if (role === "Staff") assert.equal(await dialog.getByRole("button", { name: "Submit for Approval" }).isDisabled(), true);
      else assert.equal(await dialog.getByRole("button", { name: "Apply Boundary" }).isDisabled(), true);
      assert.deepEqual(sent.filter((item) => !item.includes("/auth/")), [], "nothing was written");
      await context.close();
    }
  });
});
