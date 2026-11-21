import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

test("Add MPA Record opens the restored Manual Encoded Entry form", { timeout: 90_000 }, async () => {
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
        body = {
          mpa_id: "manual-mpa-page-test-mpa",
          ordinance_id: "manual-mpa-page-test-ordinance",
          component_ids: Object.fromEntries(components.map((component, index) => [
            component.client_key,
            `manual-mpa-page-test-component-${index + 1}`,
          ])),
        };
        status = 201;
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

    await page.goto(`http://127.0.0.1:${address.port}/dashboard/map/edit`);
    const addRecordButton = page.getByRole("button", { name: "Add MPA Record" });
    await addRecordButton.waitFor({ state: "visible" });
    await addRecordButton.click();

    await page.getByRole("heading", { name: "Marine Protected Area Record" }).waitFor();
    await page.getByText("Manual encoded entry", { exact: true }).waitFor();
    assert.ok(await page.getByText(
      "The MPA record will be saved immediately. For each boundary, choose whether to save it as a Draft or apply it directly as Current / Verified.",
      { exact: true },
    ).isVisible());
    for (const heading of [
      "A. MPA BASIC INFORMATION",
      "B. LEGAL BASIS",
      "C. SPATIAL COMPONENTS / BOUNDARIES",
      "D. MPA AREA AND ECOSYSTEM SUMMARY",
      "E. PERMITTED / ALLOWED ACTIVITIES",
      "F. PROHIBITED ACTIVITIES",
      "G. RESTRICTIONS / CONDITIONS",
      "H. PENALTIES / FINES",
    ]) {
      assert.equal(await page.getByRole("heading", { name: heading, exact: true }).count(), 1, heading);
    }
    assert.equal(await page.getByRole("textbox", { name: "Year / Date Established" }).count(), 0);
    assert.equal(await page.getByRole("textbox", { name: "Date / Year Approved" }).count(), 0);
    assert.equal(await page.getByRole("textbox", { name: "Adoption Date" }).count(), 1);
    assert.equal(await page.getByRole("textbox", { name: "Approval Date" }).count(), 1);
    assert.equal(await page.getByRole("note").count(), 0);
    assert.ok(await page.getByText("MPA Name / Complete Name is required.", { exact: true }).isVisible());
    assert.equal(await page.getByRole("textbox", { name: "Source ordinance ID (optional)" }).count(), 0);
    assert.equal(await page.getByText("MPA Type / Zone Type", { exact: true }).count(), 0);
    assert.ok(await page.getByText("MPA-wide Ecosystem Summary", { exact: true }).isVisible());
    const firstComponent = page.getByRole("article", { name: "Boundary component 1" });
    await firstComponent.getByRole("textbox", { name: "Component Name *" }).fill("Main reserve");
    const firstComponentRole = firstComponent.getByLabel("Component Role / Zone Type *");
    assert.deepEqual(await firstComponentRole.locator("option").allTextContents(), [
      "Select a role / zone type",
      "Reserve",
      "Marine Sanctuary",
      "Fish Sanctuary",
      "Zone",
      "Reef",
      "Island",
      "Buffer Zone",
    ]);
    await firstComponentRole.selectOption("reserve");
    const firstCoordinateFormat = firstComponent.getByRole("combobox", { name: "Coordinate format" });
    const pointOneLabels = () => firstComponent.locator('input[aria-label^="Point 1"]').evaluateAll((inputs) =>
      inputs.map((input) => input.getAttribute("aria-label")),
    );
    assert.deepEqual(await pointOneLabels(), ["Point 1 latitude", "Point 1 longitude"]);

    await firstCoordinateFormat.click();
    await page.getByRole("option", { name: "Degrees Decimal Minutes (DDM)" }).click();
    assert.deepEqual(await pointOneLabels(), [
      "Point 1 latitude degrees",
      "Point 1 latitude decimal minutes",
      "Point 1 longitude degrees",
      "Point 1 longitude decimal minutes",
    ]);
    assert.equal(await firstComponent.getByRole("textbox", { name: /seconds/i }).count(), 0);
    await firstComponent.getByRole("combobox", { name: "Point 1 latitude direction" }).click();
    assert.deepEqual(await page.getByRole("option").allTextContents(), ["N", "S"]);
    await page.keyboard.press("Escape");
    await firstComponent.getByRole("combobox", { name: "Point 1 longitude direction" }).click();
    assert.deepEqual(await page.getByRole("option").allTextContents(), ["E", "W"]);
    await page.keyboard.press("Escape");

    await firstCoordinateFormat.click();
    await page.getByRole("option", { name: "Degrees Minutes Seconds (DMS)" }).click();
    assert.deepEqual(await pointOneLabels(), [
      "Point 1 latitude degrees",
      "Point 1 latitude minutes",
      "Point 1 latitude seconds",
      "Point 1 longitude degrees",
      "Point 1 longitude minutes",
      "Point 1 longitude seconds",
    ]);
    await firstCoordinateFormat.click();
    await page.getByRole("option", { name: "Decimal Degrees (DD)" }).click();
    assert.deepEqual(await pointOneLabels(), ["Point 1 latitude", "Point 1 longitude"]);

    await page.getByRole("button", { name: "Add component" }).click();
    const secondComponent = page.getByRole("article", { name: "Boundary component 2" });
    await secondComponent.getByRole("textbox", { name: "Component Name *" }).fill("Sanctuary zone");
    await secondComponent.getByLabel("Component Role / Zone Type *").selectOption("zone");
    assert.equal(await page.getByRole("article", { name: /^Boundary component/ }).count(), 2);
    assert.ok(await secondComponent.getByLabel("Parent Boundary").isVisible());
    assert.ok(await secondComponent.getByLabel("Declared Component Area (ha)").isVisible());

    for (const label of [
      "Add row",
      "Add Activity",
      "Add Prohibited Activity",
      "Add Restriction",
      "Add Penalty",
      "Cancel",
      "Save MPA Record",
    ]) {
      const buttons = page.getByRole("button", { name: label });
      if (label === "Add row") {
        assert.equal(await buttons.count(), 2);
        assert.ok(await buttons.first().isVisible(), label);
      } else {
        assert.ok(await buttons.isVisible(), label);
      }
    }

    const mpaName = page.getByRole("textbox", { name: "MPA Name / Complete Name" });
    await mpaName.fill("Nested icon UI test MPA");
    await page.getByRole("button", { name: "Add Prohibited Activity" }).click();
    await page.getByRole("button", { name: /Select icon/ }).click();
    await page.getByRole("heading", { name: "Prohibited Icons" }).waitFor();
    assert.ok(await page.getByRole("button", { name: "Icon Library" }).isVisible());
    assert.ok(await page.getByRole("button", { name: /No Anchoring prohibited/ }).isVisible());
    assert.equal(await page.getByRole("heading", { name: "Create MPA record" }).count(), 0);

    await page.getByRole("button", { name: "Icon Library" }).click();
    await page.getByRole("heading", { name: "Icon Library" }).waitFor();
    const iconLibrary = page.getByRole("dialog", { name: "Icon Library" });
    assert.ok(await iconLibrary.getByText("Reusable icons for permitted and prohibited activities.").isVisible());
    assert.ok(await iconLibrary.getByRole("button", { name: "Add Icon" }).isVisible());
    assert.ok(await iconLibrary.getByText("Bundled", { exact: true }).first().isVisible());
    assert.ok(await iconLibrary.getByRole("button", { name: /^Edit icon / }).first().isVisible());
    assert.ok(await iconLibrary.getByRole("button", { name: /^Delete icon / }).first().isVisible());

    const search = iconLibrary.getByRole("textbox", { name: "Search icon library" });
    await search.fill("anchoring");
    assert.ok(await iconLibrary.getByText("No Anchoring", { exact: true }).isVisible());
    assert.equal(await iconLibrary.getByText("No Construction", { exact: true }).count(), 0);
    await search.fill("");
    await iconLibrary.getByRole("combobox", { name: "Filter icon library" }).click();
    await page.getByRole("option", { name: "Allowed", exact: true }).click();
    assert.ok(await iconLibrary.getByText("No icons match this filter.").isVisible());
    await iconLibrary.getByRole("combobox", { name: "Filter icon library" }).click();
    await page.getByRole("option", { name: "Prohibited", exact: true }).click();
    assert.ok(await iconLibrary.getByText("No Anchoring", { exact: true }).isVisible());

    await iconLibrary.getByRole("button", { name: /^Edit icon / }).first().click();
    await page.getByRole("heading", { name: "Edit Icon" }).waitFor();
    assert.ok(await page.getByRole("tab", { name: "Prohibited" }).isVisible());
    assert.ok(await page.getByRole("textbox", { name: "Icon Name" }).isVisible());
    assert.ok(await page.getByLabel("Icon Image").isVisible());
    assert.equal(await page.getByRole("button", { name: "Save Icon" }).count(), 0, "no Save: nothing can be persisted");
    assert.ok(await page.getByText(/Editing icons is not available yet/).isVisible());
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("heading", { name: "Icon Library" }).waitFor();

    await iconLibrary.getByRole("button", { name: /^Delete icon / }).first().click();
    await page.getByRole("heading", { name: "Delete icon?" }).waitFor();
    assert.ok(await page.getByText("Bundled system icons are protected and cannot be deleted.").isVisible());
    await page.getByRole("button", { name: "Cancel" }).click();

    await iconLibrary.getByRole("button", { name: "Add Icon" }).click();
    await page.getByRole("heading", { name: "Add Icon" }).waitFor();
    assert.ok(await page.getByText("Manage a reusable activity icon for ordinance entries.").isVisible());
    assert.ok(await page.getByText("PNG, JPEG, WebP, or GIF; maximum 5 MB.").isVisible());
    assert.ok(await page.getByRole("tab", { name: "Allowed" }).isVisible());
    await page.getByRole("textbox", { name: "Icon Name" }).fill("New local icon preview");
    const imageInput = page.getByLabel("Icon Image");
    await imageInput.setInputFiles({
      name: "unsupported.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("not an image"),
    });
    assert.ok(await page.getByRole("alert").getByText("Choose a PNG, JPEG, WebP, or GIF image.").isVisible());
    await imageInput.setInputFiles({
      name: "preview.png",
      mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pWQAAAAASUVORK5CYII=", "base64"),
    });
    assert.ok(await page.getByText("Selected file: preview.png").isVisible());
    assert.equal(await page.getByRole("button", { name: "Save Icon" }).count(), 0, "no Save: nothing can be persisted");
    assert.ok(await page.getByText(/Adding icons is not available yet/).isVisible());
    await page.getByRole("button", { name: "Cancel" }).click();
    await iconLibrary.waitFor({ state: "visible" });

    await iconLibrary.getByRole("button", { name: "Close" }).click();
    await page.getByRole("heading", { name: "Prohibited Icons" }).waitFor();
    await page.getByRole("button", { name: /No Anchoring prohibited/ }).click();
    assert.equal(await mpaName.inputValue(), "Nested icon UI test MPA");
    assert.ok(await page.getByRole("textbox", { name: "Prohibited activity 1 name" }).isVisible());
    assert.ok(await page.getByRole("button", { name: /No Anchoring/ }).isVisible());
    assert.equal(await page.getByRole("heading", { name: "Prohibited Icons" }).count(), 0);

    await page.getByRole("textbox", { name: "Ordinance Number" }).fill("345");
    await page.getByRole("textbox", { name: "Ordinance Title" }).fill("Lacson Reef Marine Sanctuary");
    await page.getByRole("textbox", { name: "Issuing Body" }).fill("City Council");
    await page.getByRole("checkbox", { name: "Mangrove" }).click();
    await page.getByRole("button", { name: "Add Penalty" }).click();
    const penaltyAmount = page.getByRole("spinbutton", { name: "Penalty 1 amount" });
    await penaltyAmount.fill("100");
    await page.getByText("Each entered ordinance rule needs both a label and a description.", { exact: true }).waitFor();
    assert.ok(await page.getByRole("button", { name: "Save MPA Record", exact: true }).isDisabled());
    await penaltyAmount.fill("");
    const saveButton = page.getByRole("button", { name: "Save MPA Record", exact: true });
    assert.ok(await saveButton.isEnabled(), "Required fields with optional fields blank should be saveable.");
    await firstCoordinateFormat.click();
    await page.getByRole("option", { name: "Degrees Decimal Minutes (DDM)" }).click();
    const pointInput = (point: number, axis: string, part: string) =>
      firstComponent.getByRole("textbox", { name: `Point ${point} ${axis} ${part}` });
    await pointInput(1, "latitude", "degrees").fill("9");
    await pointInput(1, "latitude", "decimal minutes").fill("59.15");
    await pointInput(1, "longitude", "degrees").fill("118");
    await pointInput(1, "longitude", "decimal minutes").fill("59.22");
    await pointInput(2, "latitude", "degrees").fill("10");
    await pointInput(2, "latitude", "decimal minutes").fill("0");
    await pointInput(2, "longitude", "degrees").fill("118");
    await pointInput(2, "longitude", "decimal minutes").fill("59.22");
    await firstComponent.getByRole("button", { name: "Add row" }).click();
    const minimumBoundaryMessage = "Component 1 requires at least 3 valid boundary points.";
    await page.getByText(minimumBoundaryMessage, { exact: true }).waitFor();
    assert.ok(await saveButton.isDisabled());

    await pointInput(3, "latitude", "degrees").fill("9");
    await pointInput(3, "latitude", "decimal minutes").fill("59.15");
    await pointInput(3, "longitude", "degrees").fill("119");
    await pointInput(3, "longitude", "decimal minutes").fill("0");
    await pointInput(4, "longitude", "degrees").fill("118");
    await page.getByText(/Component 1: Point 4: Complete degrees and decimal minutes for longitude\./).waitFor();
    assert.ok(await saveButton.isDisabled());
    await pointInput(4, "longitude", "degrees").fill("");
    assert.ok(await saveButton.isEnabled(), "A completely blank extra row must not invalidate the boundary.");

    const responsePromise = page.waitForResponse((response) =>
      response.url().includes("/api/v1/manual-mpa-entries/") && response.request().method() === "POST",
    );
    await saveButton.click();
    await responsePromise;
    assert.ok(manualEntryPayload);
    const mpaPayload = manualEntryPayload.mpa as Record<string, unknown>;
    const ordinancePayload = manualEntryPayload.ordinance as Record<string, unknown>;
    const componentsPayload = manualEntryPayload.components as Array<Record<string, unknown>>;
    assert.equal(mpaPayload.short_name, null);
    assert.equal(mpaPayload.sitio, null);
    assert.equal(mpaPayload.declared_area_ha, null);
    assert.equal(ordinancePayload.source_reference, null);
    assert.equal(manualEntryPayload.adoption_date, null);
    assert.equal(manualEntryPayload.approval_date, null);
    assert.deepEqual(manualEntryPayload.ecosystems, [{
      ecosystem_type: "mangrove",
      area_value: null,
      area_unit: "hectares",
    }]);
    assert.deepEqual(manualEntryPayload.rules, []);
    const coordinateSource = componentsPayload[0].coordinate_source as {
      points: Array<{ latitude: number; longitude: number; sourceLatitude: string; sourceLongitude: string }>;
    };
    assert.equal(coordinateSource.points[0].latitude, 9.985833333333);
    assert.equal(coordinateSource.points[0].longitude, 118.987);
    assert.equal(coordinateSource.points[0].sourceLatitude, "9° 59.15' N");
    assert.equal(coordinateSource.points[0].sourceLongitude, "118° 59.22' E");
    await page.getByText("Manual encoded entry · Read-only", { exact: true }).waitFor();
    await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
    await page.getByRole("heading", { name: "C. SPATIAL COMPONENTS / BOUNDARIES", exact: true }).waitFor();
    await page.getByText(/Current Authoritative Boundary:\s*Not yet established/).waitFor();
    // Admin authority: Apply Boundary (Current + Verified) is offered; there is no self-approval via "Submit for Approval"
    // (the Staff submit flow is covered by MapEditor.historical).
    await page.getByRole("button", { name: "Apply Boundary", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Submit Boundary for Approval", exact: true }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Boundary Management", exact: true }).count(), 0);
    assert.equal(boundarySubmissionRequest, false);
    assert.equal(await page.getByRole("button", { name: "Add MPA Record" }).count(), 0);
  } finally {
    await browser?.close();
    await vite.close();
  }
});
