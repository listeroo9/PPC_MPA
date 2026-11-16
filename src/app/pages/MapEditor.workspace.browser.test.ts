import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { scanAccessibility } from "../test-utils/axe.ts";
import { createServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Review screenshots only: wait until the visible Leaflet layer has finished (no zoom animation, every tile of the visible
 * layer decoded and no tile still loading), the same readiness rule the public-map screenshot uses. If the imagery host
 * cannot be reached the capture is still taken, and the result is reported so the artifact is not mistaken for a settled map.
 */
async function shoot(page: Page, name: string): Promise<void> {
  const dir = process.env.UI5_SHOTS;
  if (!dir) return;
  let settled = true;
  try {
    await page.waitForFunction(() => {
      const container = document.querySelector(".leaflet-container");
      if (!container || container.querySelector(".leaflet-zoom-anim")) return false;
      const layers = [...container.querySelectorAll<HTMLElement>(".leaflet-tile-pane .leaflet-layer")].filter((layer) => Number(getComputedStyle(layer).opacity) > 0.99);
      if (layers.length === 0) return false;
      const tiles = layers.flatMap((layer) => [...layer.querySelectorAll<HTMLImageElement>("img.leaflet-tile")]);
      return tiles.length > 0 && tiles.every((tile) => tile.complete && tile.naturalWidth > 0 && !tile.classList.contains("leaflet-tile-loading")) && !container.querySelector(".leaflet-tile-loading");
    }, undefined, { timeout: 30_000 });
  } catch {
    settled = false;
  }
  await page.screenshot({ path: `${dir}/${name}.png` });
  console.log(`TILE-READINESS ${name}: ${settled ? "settled" : "NOT settled (imagery host unreachable or map has no tile layer)"}`);
}

test("UI-5 Map Editor workspace: responsive layout, empty state, and a failed Manual MPA save stays inline", { timeout: 180_000 }, async () => {
  const vite = await createServer({
    configFile: resolve(process.cwd(), "vite.config.ts"),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let manualEntryPayload: Record<string, unknown> | undefined;
  let boundarySubmissionRequest = false;

  try {
    await vite.listen();
    const address = vite.httpServer?.address();
    assert.ok(address && typeof address !== "string", "Vite did not expose a TCP address");

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    await seedAuthenticatedSession(context, "manual-mpa-page-test-refresh");
    const page = await context.newPage();

    await page.route("**/api/v1/**", async (route) => {
      const { pathname } = new URL(route.request().url());
      const method = route.request().method();
      let body: unknown = {};
      let status = 200;

      if (pathname.endsWith("/manual-mpa-entries/") && method === "POST") {
        manualEntryPayload = route.request().postDataJSON() as Record<string, unknown>;
        const components = manualEntryPayload.components as Array<{ client_key: string }>;
        body = { detail: "The server rejected the MPA record (simulated for this test)." };
        status = 400;
      } else if (
        pathname === "/api/v1/boundaries/manual-mpa-page-test-draft/submit/"
        && method === "POST"
      ) {
        boundarySubmissionRequest = true;
        body = {
          approval_request_id: "manual-mpa-page-test-approval",
          request_type: "mpa_boundary",
          action: "update",
          status: "pending",
          target_boundary_version_id: "manual-mpa-page-test-draft",
        };
      } else if (pathname === "/api/v1/approvals/") {
        body = { count: 0, next: null, previous: null, results: [] };
      } else if (pathname.endsWith("/auth/refresh/")) {
        body = { access: "manual-mpa-page-test-access", refresh: "manual-mpa-page-test-refresh" };
      } else if (pathname.endsWith("/auth/me/")) {
        body = {
          id: "manual-mpa-page-test-admin",
          email: "admin@example.test",
          name: "Test Admin",
          role: "Admin",
          status: "active",
          mustChangePassword: false,
        };
      } else if (pathname.endsWith("/mpas/")) {
        body = manualEntryPayload
          ? {
            count: 1,
            next: null,
            previous: null,
            results: [{
              id: "manual-mpa-page-test-mpa",
              name: "Nested icon UI test MPA",
              mpa_type: "locally-managed",
              sitio: null,
              barangay: null,
              status: "active",
              date_established: null,
              archived: false,
              archived_at: null,
              component_count: 1,
              location_description: null,
              public_description: null,
              public_history: null,
              archive_reason: null,
            }],
          }
          : { count: 0, next: null, previous: null, results: [] };
      } else if (pathname === "/api/v1/ordinances/") {
        body = { count: 0, next: null, previous: null, results: [] };
      } else if (pathname === "/api/v1/ecosystems/") {
        body = { count: 0, next: null, previous: null, results: [] };
      } else if (pathname.endsWith("/mpas/manual-mpa-page-test-mpa/components/")) {
        body = {
          count: 1,
          next: null,
          previous: null,
          results: [{
            component_id: "manual-mpa-page-test-component-1",
            mpa_id: "manual-mpa-page-test-mpa",
            name: "Main reserve",
            component_type: "reserve",
            parent_component_id: null,
            display_order: 0,
            status: "active",
            retired_at: null,
            retirement_reason: null,
            establishing_ordinance: null,
          }],
        };
      } else if (pathname.endsWith("/components/manual-mpa-page-test-component-1/boundaries/")) {
        body = {
          count: 1,
          next: null,
          previous: null,
          results: [{
            boundary_version_id: "manual-mpa-page-test-draft",
            spatial_component_id: "manual-mpa-page-test-component-1",
            status: "draft",
            verification_status: "unreviewed",
            effective_date: null,
            source_ordinance: null,
            declared_area_ha: null,
            reviewer_id: null,
            reviewer_name: null,
            reviewed_at: null,
            verification_note: null,
            source_checked: false,
            created_at: "2025-02-01T00:00:00Z",
            updated_at: "2025-02-01T00:00:00Z",
          }],
        };
      } else if (pathname.endsWith("/components/manual-mpa-page-test-component-1/current-boundary/")) {
        status = 404;
        body = { detail: "No current authoritative boundary." };
      } else if (pathname === "/api/v1/boundaries/manual-mpa-page-test-draft/") {
        body = {
          boundary_version_id: "manual-mpa-page-test-draft",
          spatial_component_id: "manual-mpa-page-test-component-1",
          status: "draft",
          verification_status: "unreviewed",
          effective_date: null,
          source_ordinance: null,
          declared_area_ha: null,
          reviewer_id: null,
          reviewer_name: null,
          reviewed_at: null,
          verification_note: null,
          source_checked: false,
          created_at: "2025-02-01T00:00:00Z",
          updated_at: "2025-02-01T00:00:00Z",
          coordinate_source: {
            coordinateSourceType: "geographic-ddm",
            crsVerification: "verified",
            verification: "reviewed",
            points: [
              { sourceLatitude: "9° 59.15' N", sourceLongitude: "118° 59.22' E" },
              { sourceLatitude: "10° 0' N", sourceLongitude: "118° 59.22' E" },
              { sourceLatitude: "9° 59.15' N", sourceLongitude: "119° 0' E" },
            ],
          },
          geometry: {
            type: "Polygon",
            coordinates: [[
              [118.987, 9.985833333333],
              [118.987, 10],
              [119, 9.985833333333],
              [118.987, 9.985833333333],
            ]],
          },
        };
      } else if (pathname.endsWith("/notifications/")) {
        body = {
          count: 0,
          next: null,
          previous: null,
          results: [],
          unreadCount: 0,
        };
      } else {
        status = 404;
        body = { detail: "Not found." };
      }

      await route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    });

    const base = `http://127.0.0.1:${address.port}/dashboard/map/edit`;
    const workspace = page.getByRole("region", { name: "Map workspace" });
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    const mapBox = async () => (await page.locator(".leaflet-container").first().boundingBox())!;

    // ---- desktop: map dominant, side panel beside it, controls over the map ----
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(base);
    await workspace.waitFor();
    await page.locator(".leaflet-container").first().waitFor({ state: "visible" });
    assert.equal(await page.getByRole("complementary", { name: "MPA list and selection details" }).isVisible(), true, "side panel at 1366");
    const desktopMap = await mapBox();
    const workspaceBox = (await workspace.boundingBox())!;
    assert.ok(desktopMap.width / workspaceBox.width >= 0.64, `the map is the dominant region (${Math.round((desktopMap.width / workspaceBox.width) * 100)}% of the workspace)`);
    assert.equal(await page.getByRole("group", { name: "Basemap" }).isVisible(), true);
    assert.equal(await page.getByRole("button", { name: "Street" }).getAttribute("aria-pressed"), "true");
    await page.getByRole("button", { name: "Satellite" }).click();
    assert.equal(await page.getByRole("button", { name: "Satellite" }).getAttribute("aria-pressed"), "true", "basemap toggle state is announced");
    assert.equal(await page.getByRole("link", { name: "OpenStreetMap" }).count() + await page.getByText("Tiles © Esri").count() > 0, true, "attribution stays visible");
    assert.equal(await page.getByRole("button", { name: "Legend" }).getAttribute("aria-expanded"), "false");
    await page.getByRole("button", { name: "Legend" }).click();
    assert.equal(await page.getByText("Current boundary").first().isVisible(), true);
    assert.equal(await page.getByText("Draft boundary").first().isVisible(), true, "Admin sees the recorded-boundary legend entries");
    assert.ok((await overflow()) <= 0, "no page overflow at 1366");
    const frame = await page.locator(".spatial-workspace > div:not([data-page-chrome])").nth(0).boundingBox().catch(() => null);
    assert.ok(frame === null || frame.height >= 420, "the workspace keeps a usable height");
    assert.deepEqual((await scanAccessibility(page, { include: '[aria-label="Map workspace"]' })).map((f) => f.id), [], "desktop workspace accessibility");
    await shoot(page, "mocked-workspace-empty-1366");

    // ---- 1024: too narrow for a permanent side panel next to the shell, so the map gets the full width ----
    await page.setViewportSize({ width: 1024, height: 768 });
    assert.equal(await page.getByRole("complementary", { name: "MPA list and selection details" }).isVisible(), false, "1024: panel becomes a peek bar");
    { const w = (await mapBox()).width; const ws = (await workspace.boundingBox())!.width; assert.ok(w >= ws - 2, `the map spans the full workspace at 1024 (${Math.round(w)} of ${Math.round(ws)})`); assert.ok(w > 640, `and is wide enough to use (${Math.round(w)}px)`); }
    assert.ok((await overflow()) <= 0, "no page overflow at 1024");
    assert.equal(await page.getByRole("button", { name: /All MPAs \(0\)/ }).isVisible(), true);

    // ---- tablet and phone: no permanent side panel; non-modal peek bar over the map ----
    for (const [width, height, name] of [[1024, 768, "tablet-landscape"], [768, 1024, "tablet"], [390, 844, "phone"], [844, 390, "landscape"]] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(200);
      assert.equal(await page.getByRole("complementary", { name: "MPA list and selection details" }).isVisible(), false, `${name}: no permanent side panel`);
      const peek = page.getByRole("button", { name: /All MPAs \(0\)/ });
      await peek.waitFor();
      assert.equal(await peek.getAttribute("aria-expanded"), "false");
      const box = await mapBox();
      assert.ok(box.height >= (name === "landscape" ? 200 : 380), `${name}: the map stays large enough to use (${Math.round(box.height)}px)`);
      assert.ok(box.width >= (await workspace.boundingBox())!.width - 2, `${name}: the map spans the whole workspace`);
      const peekBox = (await peek.boundingBox())!;
      assert.ok(peekBox.height >= 44, `${name}: peek bar target >= 44px`);
      await peek.click();
      assert.equal(await peek.getAttribute("aria-expanded"), "true");
      assert.equal(await page.getByRole("dialog").count(), 0, `${name}: the list is non-modal`);
      await peek.click();
      assert.ok((await overflow()) <= 0, `${name}: no page overflow`);
      if (name === "phone") {
        assert.deepEqual((await scanAccessibility(page, { include: '[aria-label="Map workspace"]' })).map((f) => f.id), [], "phone workspace accessibility");
        const attribution = await page.locator(".leaflet-control-attribution").boundingBox();
        const peekNow = (await peek.boundingBox())!;
        assert.ok(attribution && attribution.y + attribution.height <= peekNow.y + 1, "attribution sits above the peek bar and is not covered");
        await shoot(page, "mocked-workspace-empty-390");
      }
    }

    // ---- Manual MPA: a server/API failure stays inline and keeps the discard guard ----
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole("button", { name: "Add MPA Record" }).first().click();
    const dialog = page.getByTestId("mpa-record-dialog");
    await dialog.waitFor();
    await dialog.getByRole("textbox", { name: "MPA Name / Complete Name" }).fill("Inline error test MPA");
    await dialog.getByRole("textbox", { name: "Ordinance Number" }).fill("900");
    await dialog.getByRole("textbox", { name: "Ordinance Title" }).fill("Test ordinance");
    await dialog.getByRole("textbox", { name: "Issuing Body" }).fill("City Council");
    const component = dialog.getByRole("article", { name: "Boundary component 1" });
    await component.getByRole("textbox", { name: "Component Name *" }).fill("Main reserve");
    await component.getByLabel("Component Role / Zone Type *").selectOption("reserve");
    const points: Array<[string, string]> = [["9.7", "118.7"], ["9.7", "118.72"], ["9.71", "118.71"]];
    for (const [index, [lat, lng]] of points.entries()) {
      await component.getByRole("textbox", { name: `Point ${index + 1} latitude` }).fill(lat);
      await component.getByRole("textbox", { name: `Point ${index + 1} longitude` }).fill(lng);
    }
    const save = dialog.getByRole("button", { name: "Save MPA Record", exact: true });
    assert.equal(await save.isEnabled(), true, "client-side validation is satisfied");
    const posted = page.waitForResponse((response) => response.url().includes("/api/v1/manual-mpa-entries/") && response.request().method() === "POST");
    await save.click();
    assert.equal((await posted).status(), 400);
    const inline = dialog.getByTestId("mpa-submit-error");
    await inline.waitFor();
    assert.match(await inline.innerText(), /Unable to save the MPA record: /);
    assert.equal(await inline.getAttribute("role"), "alert");
    assert.equal(await page.evaluate(() => Boolean(document.activeElement?.contains(document.querySelector('[data-testid="mpa-submit-error"]')))), true, "focus moves to the error");
    assert.doesNotMatch(await inline.innerText(), /Traceback|\.py|Exception/, "no backend internals");
    await shoot(page, "mocked-manual-mpa-api-error-1366");
    assert.deepEqual((await scanAccessibility(page, { include: '[data-testid="mpa-record-dialog"]' })).map((f) => f.id), [], "error state accessibility");
    // the entries are still protected: closing asks to discard (a failed save must not look like a saved one)
    await page.keyboard.press("Escape");
    await page.getByText("Discard unsaved changes?").waitFor();
    await page.getByRole("button", { name: "Keep Editing" }).click();
    // retrying clears the old error until the next result
    await save.click();
    await posted.catch(() => undefined);
    await inline.waitFor();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Discard and Exit" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(await page.getByTestId("mpa-submit-error").count(), 0, "closing the dialog clears the error");
  } finally {
    await browser?.close();
    await vite.close();
  }
});
