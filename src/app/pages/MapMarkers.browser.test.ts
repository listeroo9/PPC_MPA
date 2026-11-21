import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * UI-5 correction: component letters (A/B/C…) are visual disambiguation aids. They appear only for the SELECTED MPA and only when
 * it has two or more component boundaries. Mocked data: mpa-a has 2 components, mpa-b has 3, mpa-c has 1.
 */

const MPAS = [
  { id: "mpa-a", name: "Alpha Reserve", components: 2, lon: 118.7 },
  { id: "mpa-b", name: "Bravo Sanctuary", components: 3, lon: 118.8 },
  { id: "mpa-c", name: "Charlie Single Zone", components: 1, lon: 118.9 },
];

const mpaDto = (mpa: (typeof MPAS)[number]) => ({
  id: mpa.id, name: mpa.name, mpa_type: "locally-managed", sitio: null, barangay: "Barangay 1", status: "active", date_established: "2001-02-03",
  archived: false, archived_at: null, component_count: mpa.components, location_description: "North coast", public_description: null, public_history: null, archive_reason: null,
});
const componentId = (mpaId: string, index: number) => `${mpaId}-comp-${index + 1}`;
const componentsOf = (mpaId: string) => {
  const mpa = MPAS.find((item) => item.id === mpaId)!;
  return Array.from({ length: mpa.components }, (_, index) => ({
    component_id: componentId(mpaId, index), mpa_id: mpaId, name: `${mpa.name} zone ${index + 1}`, component_type: "reserve", parent_component_id: null,
    display_order: index, status: "active", retired_at: null, retirement_reason: null, establishing_ordinance: null,
  }));
};
const boundaryFor = (id: string) => {
  const [mpaId, , n] = id.split("-comp-").length === 2 ? [id.split("-comp-")[0], "", id.split("-comp-")[1]] : [id, "", "1"];
  const mpa = MPAS.find((item) => item.id === mpaId)!;
  const west = mpa.lon + (Number(n) - 1) * 0.02;
  return {
    boundary_version_id: `boundary-${id}`, spatial_component_id: id, status: "current", verification_status: "verified", effective_date: null, source_ordinance: null,
    declared_area_ha: "1.0000", reviewer_id: null, reviewer_name: null, reviewed_at: null, verification_note: null, source_checked: true,
    created_at: "2025-01-01T00:00:00Z", updated_at: "2025-01-01T00:00:00Z",
    geometry: { type: "Polygon", coordinates: [[[west, 9.7], [west + 0.015, 9.7], [west + 0.015, 9.715], [west, 9.715], [west, 9.7]]] },
  };
};

async function mockApi(page: Page, role: "Admin" | "Staff") {
  await page.route("**/api/v1/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let body: unknown = { detail: "Not found." };
    let status = 200;
    const componentMatch = pathname.match(/^\/api\/v1\/mpas\/([^/]+)\/components\/$/);
    const currentMatch = pathname.match(/^\/api\/v1\/components\/([^/]+)\/current-boundary\/$/);
    const historyMatch = pathname.match(/^\/api\/v1\/components\/([^/]+)\/boundaries\/$/);
    const mpaMatch = pathname.match(/^\/api\/v1\/mpas\/([^/]+)\/$/);
    if (pathname.endsWith("/auth/refresh/")) body = { access: "markers-access", refresh: "markers-refresh" };
    else if (pathname.endsWith("/auth/me/")) body = { id: "markers-user", email: "user@example.test", name: "Marker Tester", role, status: "active", mustChangePassword: false };
    else if (pathname === "/api/v1/mpas/") body = list(MPAS.map(mpaDto));
    else if (componentMatch) body = list(componentsOf(componentMatch[1]));
    else if (currentMatch) body = boundaryFor(currentMatch[1]);
    else if (historyMatch) body = list([{ ...boundaryFor(historyMatch[1]), geometry: undefined }]);
    else if (mpaMatch && MPAS.some((item) => item.id === mpaMatch[1])) body = mpaDto(MPAS.find((item) => item.id === mpaMatch[1])!);
    else if (pathname.endsWith("/notifications/")) body = { ...list([]), unreadCount: 0 };
    else if (pathname === "/api/v1/ecosystems/" || pathname === "/api/v1/ordinances/" || pathname === "/api/v1/approvals/") body = list([]);
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
}

const labels = (page: Page) => page.locator(".spatial-component-map-label");
/**
 * Phase 2F-H: where the map draws real names (View Map), a selected MPA's component is identified by its NAME label, and only a component whose
 * name had no room keeps its letter chip. So every component is identified once, by name or by letter. The Map Editor keeps its letters.
 */
const identified = async (page: Page) => (await labels(page).count()) + (await page.locator(".spatial-name-label--component").count());
async function labelTexts(page: Page) {
  return (await labels(page).allInnerTexts()).map((text) => text.trim()).sort();
}

test("component letters: none without a selection, none for a single-component MPA, only the selected MPA's letters otherwise (Map Editor and View Map)", { timeout: 240_000 }, async () => {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try {
    for (const route of ["/dashboard/map/edit", "/dashboard/map"]) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await seedAuthenticatedSession(context, "markers-refresh");
      const page = await context.newPage();
      await mockApi(page, "Admin");
      await page.goto(`http://127.0.0.1:${address.port}${route}`);
      await page.getByRole("region", { name: "Map workspace" }).waitFor();
      const list = page.getByRole("list", { name: "Marine protected areas" });
      await list.getByRole("button", { name: /Alpha Reserve/ }).waitFor();
      await page.waitForTimeout(800);
      await page.getByRole("button", { name: "Fit all MPAs" }).click();
      await page.waitForTimeout(1200);
      assert.ok((await page.locator("path.leaflet-interactive").count()) >= 6, `${route}: all boundaries are drawn`);

      assert.equal(await list.locator("button[aria-pressed='true']").count(), 0, `${route}: nothing is selected at first`);
      assert.equal(await labels(page).count(), 0, `${route}: no selection means no letter markers`);

      await list.getByRole("button", { name: /Alpha Reserve/ }).click();
      await page.waitForTimeout(1500);
      const editor = route.endsWith("/edit");
      if (editor) assert.deepEqual(await labelTexts(page), ["A", "B"], `${route}: the two-component MPA shows its own letters`);
      else assert.equal(await identified(page), 2, `${route}: both components of the selected MPA are identified, by name or by letter`);

      await list.getByRole("button", { name: /Bravo Sanctuary/ }).click();
      await page.waitForTimeout(1500);
      if (editor) assert.deepEqual(await labelTexts(page), ["A", "B", "C"], `${route}: selection change swaps to the new MPA's letters only (no leftovers from the first)`);
      else assert.equal(await identified(page), 3, `${route}: selection change swaps to the new MPA's components only (no leftovers from the first)`);

      await list.getByRole("button", { name: /Charlie Single Zone/ }).click();
      await page.waitForTimeout(1500);
      assert.equal(await identified(page), 0, `${route}: a single-component MPA has nothing to disambiguate`);
      assert.equal(await page.locator("path.leaflet-interactive").count() >= 6, true, `${route}: boundaries stay visible`);

      await list.getByRole("button", { name: /Alpha Reserve/ }).click();
      await page.waitForTimeout(1500);
      if (editor) assert.deepEqual(await labelTexts(page), ["A", "B"]);
      else assert.equal(await identified(page), 2);
      if (process.env.UI5_SHOTS) await page.screenshot({ path: `${process.env.UI5_SHOTS}/mocked-markers-multi-${route.endsWith("edit") ? "editor" : "viewmap"}.png` });
      await context.close();
    }
  } finally {
    await browser.close();
    await vite.close();
  }
});
