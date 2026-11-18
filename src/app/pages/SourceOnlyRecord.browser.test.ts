import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * The real shape of a persisted source-only boundary draft (Sabang Reef Fish Sanctuary): `geometry = NULL`, `coordinate_source` holding the
 * original metes-and-bounds text and survey notes. The MPA Record must show it in View, restore it as "Other / As Written in Source" in
 * Edit (not decimal degrees), and an unrelated metadata save must neither erase it nor write any boundary or component.
 */

const RAW = "Section 3 — Scope of the Ordinance\n\nReference monument: BLLM No. 1, CAD-800-D, Puerto Princesa Cadastre.\n\nBeginning at Point 1:\nN 81°23′ E, 201,904.32 m from BLLM No. 1.\n\n1. Point 1 to Point 2: S 30°18′ E, 544.06 m.";
const SOURCE = {
  coordinateSourceType: "textual-boundary", crsVerification: "unresolved", verification: "unresolved", points: [], rawCoordinateText: RAW,
  datum: "Not specified in the ordinance excerpt. Survey datum requires verification.",
  projection: "Metes and bounds using quadrant bearings and distances in meters.",
  gridZone: "BLLM No. 1, CAD-800-D, Puerto Princesa Cadastre. Grid zone not specified.",
};
const MPA = {
  id: "mpa-1", name: "Sabang Reef Fish Sanctuary", mpa_type: "core", sitio: "Sitio North", barangay: "Binduyan", status: "active", date_established: null,
  archived: false, archived_at: null, component_count: 1, location_description: "Honda Bay", public_description: null, public_history: null, archive_reason: null,
};
const COMPONENT = {
  component_id: "component-1", mpa_id: "mpa-1", name: "Sabang Reef Fish Sanctuary", component_type: "fish-sanctuary", parent_component_id: null, display_order: 0,
  status: "active", retired_at: null, retirement_reason: null, establishing_ordinance: null, zone_name: null, site_name: null, boundary_description: null,
  created_at: "2026-11-10T00:00:00Z", updated_at: "2026-11-10T00:00:00Z",
};
const VERSION = {
  boundary_version_id: "draft-1", spatial_component_id: "component-1", status: "draft", verification_status: null, effective_date: null, source_ordinance: null,
  declared_area_ha: "39.2434", coordinate_source: SOURCE, reviewer_id: null, reviewer_name: null, reviewed_at: null, verification_note: null, source_checked: null,
  created_by_id: "staff-owner", created_at: "2026-11-10T00:00:00Z", updated_at: "2026-11-10T00:00:00Z",
};

test("source-only draft: visible in View, hydrated as 'As Written in Source' in Edit, and an unrelated save leaves it untouched", { timeout: 240_000 }, async () => {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await vite.listen();
    const address = vite.httpServer?.address();
    assert.ok(address && typeof address !== "string");
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await seedAuthenticatedSession(context, "source-only-refresh");
    const page = await context.newPage();
    type Write = { method: string; path: string; body: Record<string, unknown> };
    const writes: Write[] = [];
    await page.route("https://*.tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
    await page.route("**/api/v1/**", async (route) => {
      const p = new URL(route.request().url()).pathname;
      const method = route.request().method();
      if (method !== "GET" && !p.includes("/auth/")) writes.push({ method, path: p, body: (route.request().postDataJSON() ?? {}) as Record<string, unknown> });
      const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
      let status = 200;
      let body: unknown = { detail: "Not found." };
      if (p.endsWith("/auth/refresh/")) body = { access: "a", refresh: "source-only-refresh" };
      else if (p.endsWith("/auth/me/")) body = { id: "admin-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
      else if (p === "/api/v1/mpas/mpa-1/" && method === "PATCH") body = { ...MPA, barangay: (route.request().postDataJSON() as Record<string, unknown>).barangay ?? MPA.barangay };
      else if (p === "/api/v1/mpas/mpa-1/") body = MPA;
      else if (p === "/api/v1/mpas/") body = list([MPA]);
      else if (p === "/api/v1/mpas/mpa-1/components/") body = list([COMPONENT]);
      else if (p === "/api/v1/components/component-1/boundaries/") body = list([VERSION]);
      else if (p === "/api/v1/components/component-1/current-boundary/") { status = 404; body = { detail: "No current boundary." }; }
      else if (p === "/api/v1/components/component-1/") body = COMPONENT;
      else if (p === "/api/v1/boundaries/draft-1/") body = { ...VERSION, geometry: null };
      else if (p === "/api/v1/ecosystems/") body = list([]);
      else if (p === "/api/v1/ordinances/") body = list([]);
      else if (p === "/api/v1/approvals/" || p.endsWith("/notifications/")) body = { ...list([]), unreadCount: 0 };
      else status = 404;
      await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    });

    await page.goto(`http://127.0.0.1:${address.port}/dashboard/map/edit`);
    await page.getByRole("heading", { name: "All MPAs (1)" }).waitFor();
    await page.getByRole("list", { name: "Marine protected areas" }).getByRole("button", { name: /Sabang Reef Fish Sanctuary/ }).click();
    await page.getByRole("button", { name: "Open MPA record" }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record" }).waitFor();

    // --- View mode: the preserved source is shown under its own heading, exactly as stored.
    const view = page.getByTestId("mpa-record-dialog");
    const source = view.getByRole("region", { name: "Unresolved Spatial Source" });
    await source.waitFor();
    assert.equal(await source.getByTestId("raw-spatial-description").innerText(), RAW);
    const text = await source.innerText();
    assert.match(text, /Datum: Not specified in the ordinance excerpt\./);
    assert.match(text, /Projection \/ bearing reference: Metes and bounds using quadrant bearings/);
    assert.match(text, /Grid \/ zone: BLLM No\. 1, CAD-800-D/);
    assert.match(text, /not been converted to geographic coordinates/);
    assert.ok(await view.getByText("Fish Sanctuary", { exact: true }).first().isVisible());
    assert.match(await view.innerText(), /Declared Component Area: 39\.2\d* ha/);

    // --- Edit mode: restored as written, not decimal degrees, with no reconstruction warning.
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    const component = page.getByRole("article", { name: "Boundary component 1" });
    await component.waitFor();
    assert.match(await component.getByRole("combobox", { name: "Coordinate format" }).innerText(), /Other \/ As Written in Source/);
    assert.equal(await component.locator('textarea[id$="-source-text"]').inputValue(), RAW);
    assert.equal(await component.getByLabel("datum source notes").inputValue(), SOURCE.datum);
    assert.equal(await component.getByLabel("projection source notes").inputValue(), SOURCE.projection);
    assert.equal(await component.getByLabel("gridZone source notes").inputValue(), SOURCE.gridZone);
    assert.equal(await page.getByText("reconstructed from stored geometry in decimal degrees").count(), 0);
    assert.equal(await component.getByRole("textbox", { name: "Point 1 longitude" }).count(), 0, "no empty decimal-degree rows");
    assert.equal(await page.getByText(/requires at least 3 valid boundary points/).count(), 0);

    // --- Opening the form wrote nothing; saving an unrelated field writes only the MPA record.
    assert.equal(writes.length, 0, "opening View and Edit created nothing");
    await page.getByRole("textbox", { name: "Location / Area Covered" }).fill("Honda Bay, Binduyan");
    await page.getByRole("button", { name: "Save Changes", exact: true }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
    assert.deepEqual(writes.map((item) => `${item.method} ${item.path}`), ["PATCH /api/v1/mpas/mpa-1/"], "only the MPA metadata was written");
    assert.equal(writes[0].body.barangay, "Honda Bay, Binduyan");
    assert.equal("geometry" in writes[0].body || "coordinate_source" in writes[0].body, false);
    // The record still shows the same preserved source after the save and refresh.
    const afterSave = page.getByTestId("mpa-record-dialog").getByRole("region", { name: "Unresolved Spatial Source" });
    await afterSave.waitFor();
    assert.equal(await afterSave.getByTestId("raw-spatial-description").innerText(), RAW);
    await context.close();
  } finally {
    await browser?.close();
    await vite.close();
  }
});
