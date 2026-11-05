import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";

test("map page selects backend MPA details and opens the prefilled structured editor", { timeout: 90_000 }, async () => {
  const vite = await createServer({
    configFile: resolve(process.cwd(), "vite.config.ts"),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

  try {
    await vite.listen();
    const address = vite.httpServer?.address();
    assert.ok(address && typeof address !== "string", "Vite did not expose a TCP address");

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    await context.addInitScript(() => {
      sessionStorage.setItem("mpa_auth_refresh", "map-editor-page-test-refresh");
    });
    const page = await context.newPage();
    const mpaPatchPayloads: Record<string, unknown>[] = [];
    let userRole: "Admin" | "Staff" = "Admin";

    await page.route("**/api/v1/**", async (route) => {
      const { pathname } = new URL(route.request().url());
      let body: unknown = {};
      let status = 200;

      if (pathname.endsWith("/auth/refresh/")) {
        body = { access: "map-editor-page-test-access", refresh: "map-editor-page-test-refresh" };
      } else if (pathname.endsWith("/auth/me/")) {
        body = {
          id: "map-editor-page-test-admin",
          email: "admin@example.test",
          name: "Test Admin",
          role: userRole,
          status: "active",
          mustChangePassword: false,
        };
      } else if (pathname === "/api/v1/mpas/mpa-1/" && route.request().method() === "PATCH") {
        mpaPatchPayloads.push(await route.request().postDataJSON() as Record<string, unknown>);
        body = {
          id: "mpa-1",
          name: "Test Marine Sanctuary",
          mpa_type: "core",
          barangay: "Barangay 1",
          status: "active",
          date_established: "2001-02-03",
          archived: false,
          archived_at: null,
          component_count: 1,
          location_description: "North coast",
          public_description: null,
          public_history: null,
          archive_reason: null,
        };
      } else if (pathname === "/api/v1/mpas/") {
        body = {
          count: 2,
          next: null,
          previous: null,
          results: [
            {
              id: "mpa-1",
              name: "Test Marine Sanctuary",
              mpa_type: "core",
              barangay: "Barangay 1",
              status: "active",
              date_established: "2001-02-03",
              archived: false,
              archived_at: null,
              component_count: 1,
              location_description: "North coast",
              public_description: null,
              public_history: null,
              archive_reason: null,
            },
            {
              id: "mpa-2",
              name: "Second Coastal Sanctuary",
              mpa_type: "buffer",
              barangay: "Barangay 2",
              status: "active",
              date_established: null,
              archived: false,
              archived_at: null,
              component_count: 0,
              location_description: "South coast",
              public_description: null,
              public_history: null,
              archive_reason: null,
            },
          ],
        };
      } else if (pathname === "/api/v1/mpas/mpa-1/components/") {
        body = {
          count: 1,
          next: null,
          previous: null,
          results: [{
            component_id: "component-1",
            mpa_id: "mpa-1",
            name: "Main boundary",
            component_type: "core",
            parent_component_id: null,
            display_order: 0,
            status: "active",
            retired_at: null,
            retirement_reason: null,
            establishing_ordinance: {
              ordinance_id: "ord-1",
              ordinance_number: "Ordinance 7",
              title: "Marine Sanctuary Ordinance",
            },
          }],
        };
      } else if (pathname === "/api/v1/mpas/mpa-2/components/") {
        body = { count: 0, next: null, previous: null, results: [] };
      } else if (pathname === "/api/v1/components/component-1/current-boundary/") {
        body = {
          boundary_version_id: "boundary-1",
          spatial_component_id: "component-1",
          status: "current",
          verification_status: "verified",
          effective_date: null,
          source_ordinance: {
            ordinance_id: "ord-1",
            ordinance_number: "Ordinance 7",
            title: "Marine Sanctuary Ordinance",
          },
          declared_area_ha: "1.2000",
          reviewer_id: null,
          reviewer_name: null,
          reviewed_at: null,
          verification_note: null,
          source_checked: true,
          created_at: "2025-01-01T00:00:00Z",
          updated_at: "2025-01-01T00:00:00Z",
          geometry: {
            type: "Polygon",
            coordinates: [[
              [118.7, 9.7],
              [118.71, 9.7],
              [118.71, 9.71],
              [118.7, 9.71],
              [118.7, 9.7],
            ]],
          },
        };
      } else if (pathname === "/api/v1/ecosystems/") {
        body = {
          count: 1,
          next: null,
          previous: null,
          results: [{
            ecosystem_record_id: "ecosystem-1",
            mpa_id: "mpa-1",
            mpa_name: "Test Marine Sanctuary",
            ecosystem_type: "mangrove",
            area_value: "12.3000",
            area_unit: "hectares",
            record_kind: "baseline",
            observation_date: null,
            status: null,
            source_reference: null,
            source_document_id: null,
            recorded_by_id: null,
            notes: null,
            created_at: "2025-01-01T00:00:00Z",
            updated_at: "2025-01-01T00:00:00Z",
          }],
        };
      } else if (pathname === "/api/v1/ordinances/" || pathname === "/api/v1/ordinances/ord-1/") {
        body = pathname.endsWith("/ord-1/")
          ? {
            ordinance_id: "ord-1",
            ordinance_number: "Ordinance 7",
            title: "Marine Sanctuary Ordinance",
            issuing_body: "City Council",
            legal_status: "active",
            lifecycle_status: "active",
            date_enacted: "2001-02-03",
            effectivity_date: null,
            summary: null,
            source_reference: null,
            retired_at: null,
            retirement_reason: null,
            created_at: "2025-01-01T00:00:00Z",
            updated_at: "2025-01-01T00:00:00Z",
            linked_mpas: [],
            relationship_summary: { incoming: 0, outgoing: 0 },
            legal_resolution: {},
          }
          : { count: 0, next: null, previous: null, results: [] };
      } else if (pathname === "/api/v1/ordinances/ord-1/rules/") {
        body = {
          count: 5,
          next: null,
          previous: null,
          results: [
            {
              rule_id: "rule-permitted",
              rule_type: "permitted",
              rule_label: null,
              description: "Swimming is permitted.",
              scope_type: "entire_mpa",
              scope: null,
              spatial_component_id: null,
              component: null,
              icon_key: null,
              penalty_amount: null,
              penalty_currency: null,
              section_reference: { section_id: "section-permitted", section_label: "Section 4" },
            },
            {
              rule_id: "rule-1",
              rule_type: "prohibited",
              rule_label: null,
              description: "Anchoring is prohibited.",
              scope_type: "entire_mpa",
              scope: null,
              spatial_component_id: null,
              component: null,
              icon_key: "no_anchoring.png",
              penalty_amount: null,
              penalty_currency: null,
              section_reference: { section_id: "section-1", section_label: "Section 5" },
            },
            {
              rule_id: "rule-2",
              rule_type: "prohibited",
              rule_label: null,
              description: "Fishing within fish sanctuaries is prohibited.",
              scope_type: "entire_mpa",
              scope: null,
              spatial_component_id: null,
              component: null,
              icon_key: null,
              penalty_amount: null,
              penalty_currency: null,
              section_reference: { section_id: "section-2", section_label: "Section 6" },
            },
            {
              rule_id: "rule-conditional",
              rule_type: "conditional",
              rule_label: null,
              description: "Boats must keep within marked channels.",
              scope_type: "entire_mpa",
              scope: null,
              spatial_component_id: null,
              component: null,
              icon_key: null,
              penalty_amount: null,
              penalty_currency: null,
              section_reference: { section_id: "section-conditional", section_label: "Sec. 6" },
            },
            {
              rule_id: "rule-penalty",
              rule_type: "penalty",
              rule_label: null,
              description: "Violations are subject to the applicable fine.",
              scope_type: "entire_mpa",
              scope: null,
              spatial_component_id: null,
              component: null,
              icon_key: null,
              penalty_amount: null,
              penalty_currency: null,
              section_reference: { section_id: "section-penalty", section_label: "Section 8" },
            },
          ],
        };
      } else if (pathname.endsWith("/notifications/")) {
        body = { count: 0, next: null, previous: null, results: [], unreadCount: 0 };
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
    await page.getByRole("heading", { name: "All MPAs (2)" }).waitFor();
    await page.locator(".leaflet-container").waitFor({ state: "visible" });
    const mpaListItem = page.getByRole("button", { name: /Test Marine Sanctuary/ });
    const unselectedMpaListItem = page.getByRole("button", { name: /Second Coastal Sanctuary/ });
    await unselectedMpaListItem.waitFor();
    assert.match(await unselectedMpaListItem.getAttribute("class") || "", /bg-slate-900/);
    await page.evaluate(() => {
      document.documentElement.dataset.mpaRecordDialogMounts = "0";
      const dialogSelector = '[data-testid="mpa-record-dialog"]';
      const observer = new MutationObserver((mutations) => {
        let mountCount = Number(document.documentElement.dataset.mpaRecordDialogMounts || "0");
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (!(node instanceof Element)) continue;
            if (node.matches(dialogSelector)) mountCount += 1;
            mountCount += node.querySelectorAll(dialogSelector).length;
          }
        }
        document.documentElement.dataset.mpaRecordDialogMounts = String(mountCount);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    await mpaListItem.click();

    const recordDialog = page.getByTestId("mpa-record-dialog");
    await recordDialog.waitFor();
    assert.equal(await recordDialog.count(), 1);
    const recordDialogHandle = await recordDialog.elementHandle();
    assert.ok(recordDialogHandle);
    await page.getByRole("heading", { name: "Marine Protected Area Record" }).waitFor();
    for (const section of [
      "A. MPA BASIC INFORMATION",
      "B. LEGAL BASIS",
      "C. BOUNDARY COORDINATES",
      "D. AREA AND CLASSIFICATION",
      "E. PERMITTED / ALLOWED ACTIVITIES",
      "F. PROHIBITED ACTIVITIES",
      "G. RESTRICTIONS / CONDITIONS",
      "H. PENALTIES / FINES",
    ]) {
      assert.equal(await page.getByRole("heading", { name: section, exact: true }).count(), 1);
    }
    await page.getByText("Ordinance 7", { exact: true }).first().waitFor();
    await page.getByText("12.300 ha", { exact: true }).waitFor();
    await page.getByText("Swimming is permitted.", { exact: true }).waitFor();
    await page.getByText("Anchoring is prohibited.", { exact: true }).waitFor();
    await page.getByText("Fishing within fish sanctuaries is prohibited.", { exact: true }).waitFor();
    await page.getByText("Boats must keep within marked channels.", { exact: true }).waitFor();
    await page.getByText("Violations are subject to the applicable fine.", { exact: true }).waitFor();
    assert.equal(await recordDialog.count(), 1);
    assert.equal(await page.evaluate(() => Number(document.documentElement.dataset.mpaRecordDialogMounts)), 1);
    assert.equal(await recordDialogHandle.evaluate((element) => element.isConnected), true);
    const recordText = await page.getByRole("dialog").innerText();
    assert.doesNotMatch(recordText, /Section 4|Section 5|Section 6|Sec\. 6|Section 8/);
    const coordinateFormat = page.getByRole("combobox", { name: "Display As" });
    await coordinateFormat.click();
    for (const format of ["DD", "DMS", "DDM"]) {
      assert.equal(await page.getByRole("option", { name: format, exact: true }).count(), 1);
    }
    assert.equal(await page.getByRole("option", { name: "UTM / Projected", exact: true }).count(), 0);
    await page.getByRole("option", { name: "DMS", exact: true }).click();
    assert.ok(await page.getByText(/1\. 9° 42' 0\.000" N/).first().isVisible());
    await coordinateFormat.click();
    await page.getByRole("option", { name: "DDM", exact: true }).click();
    assert.ok(await page.getByText(/1\. 9° 42\.0000' N/).first().isVisible());
    await coordinateFormat.click();
    await page.getByRole("option", { name: "DD", exact: true }).click();
    await page.getByText(/1\. 9\.700000, 118\.700000/).waitFor();
    assert.equal(await page.getByRole("textbox").count(), 0);
    assert.match(await page.locator("button[aria-pressed='true']").filter({ hasText: "Test Marine Sanctuary" }).getAttribute("class") || "", /bg-blue-700/);
    assert.equal(await page.getByRole("button", { name: "Edit Shape" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Edit", exact: true }).count(), 1);
    assert.equal(await page.getByText("Edit Shape", { exact: true }).count(), 0);
    const editButtonBounds = await page.getByRole("button", { name: "Edit", exact: true }).boundingBox();
    const closeButtonBounds = await page.getByRole("button", { name: "Close" }).boundingBox();
    assert.ok(editButtonBounds && closeButtonBounds);
    assert.ok(closeButtonBounds.x - (editButtonBounds.x + editButtonBounds.width) >= 24, "Edit and Close should have a visible gap");

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    assert.equal(await recordDialog.count(), 1);
    assert.equal(await recordDialogHandle.evaluate((element) => element.isConnected), true);
    assert.equal(await page.getByRole("textbox", { name: "MPA Name / Complete Name" }).inputValue(), "Test Marine Sanctuary");
    assert.equal(await page.getByRole("textbox", { name: "Related Legal Reference" }).inputValue(), "Ordinance 7");
    assert.equal(await page.getByRole("textbox", { name: "Ordinance Number" }).inputValue(), "Ordinance 7");
    assert.equal(await page.getByRole("textbox", { name: "Point 1 longitude" }).inputValue(), "118.7");
    assert.equal(await page.getByRole("textbox", { name: "Point 1 latitude" }).inputValue(), "9.7");
    assert.equal(await page.getByRole("spinbutton", { name: "Mangrove hectares" }).inputValue(), "12.3");
    assert.equal(await page.getByRole("textbox", { name: "Prohibited activity 1 name" }).inputValue(), "");
    assert.equal(await page.getByRole("textbox", { name: "Prohibited activity 1 description" }).inputValue(), "Anchoring is prohibited.");
    assert.equal(await page.getByRole("textbox", { name: "Prohibited activity 2 name" }).inputValue(), "");
    assert.equal(await page.getByRole("textbox", { name: "Prohibited activity 2 description" }).inputValue(), "Fishing within fish sanctuaries is prohibited.");
    assert.equal(await page.getByRole("textbox", { name: "Permitted activity 1 name" }).inputValue(), "");
    assert.equal(await page.getByRole("textbox", { name: "Permitted activity 1 description" }).inputValue(), "Swimming is permitted.");
    assert.equal(await page.getByRole("textbox", { name: "Restriction 1", exact: true }).inputValue(), "");
    assert.equal(await page.getByRole("textbox", { name: "Restriction 1 description" }).inputValue(), "Boats must keep within marked channels.");
    assert.equal(await page.getByRole("textbox", { name: "Penalty 1 offense" }).inputValue(), "");
    assert.equal(await page.getByRole("textbox", { name: "Penalty 1 description" }).inputValue(), "Violations are subject to the applicable fine.");
    assert.ok(await page.getByRole("button", { name: /No Anchoring/ }).isVisible());

    await page.getByRole("button", { name: "Save Changes" }).click();
    await page.getByRole("heading", { name: "All MPAs (2)" }).waitFor();
    assert.equal(mpaPatchPayloads.length, 1);
    assert.deepEqual(Object.keys(mpaPatchPayloads[0]).sort(), [
      "barangay",
      "date_established",
      "location_description",
      "mpa_type",
      "name",
    ]);

    await page.getByRole("button", { name: /Test Marine Sanctuary/ }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record" }).waitFor();
    const secondRecordDialogHandle = await recordDialog.elementHandle();
    assert.ok(secondRecordDialogHandle);
    assert.equal(await recordDialog.count(), 1);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    assert.equal(await secondRecordDialogHandle.evaluate((element) => element.isConnected), true);
    await page.getByRole("textbox", { name: "Prohibited activity 1 description" }).fill("Changed only in the unsupported editor.");
    await page.getByRole("button", { name: "Save Changes" }).click();
    await page.getByText("No changes were saved. Legal rules, ecosystem records, and boundary edits must use their supported backend workflows.", { exact: true }).waitFor();
    assert.equal(mpaPatchPayloads.length, 1);

    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
    assert.equal(await page.getByRole("textbox").count(), 0);
    await page.getByText("Anchoring is prohibited.", { exact: true }).waitFor();
    assert.equal(await recordDialog.count(), 1);
    assert.equal(await secondRecordDialogHandle.evaluate((element) => element.isConnected), true);
    await page.getByRole("button", { name: "Close" }).click();
    await recordDialog.waitFor({ state: "detached" });
    assert.equal(await secondRecordDialogHandle.evaluate((element) => element.isConnected), false);
    await page.getByRole("heading", { name: "All MPAs (2)" }).waitFor();

    await page.getByRole("button", { name: "Add MPA Record" }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record" }).waitFor();
    await page.getByText("Manual encoded entry", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Save MPA", exact: true }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Edit", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("heading", { name: "All MPAs (2)" }).waitFor();

    await page.evaluate(() => { document.documentElement.dataset.mpaRecordDialogMounts = "0"; });
    const selections = [
      "Test Marine Sanctuary",
      "Test Marine Sanctuary",
      "Second Coastal Sanctuary",
      "Test Marine Sanctuary",
      "Second Coastal Sanctuary",
    ];
    for (const [index, name] of selections.entries()) {
      await page.getByRole("button", { name: new RegExp(name) }).click();
      const dialog = page.getByTestId("mpa-record-dialog");
      await dialog.waitFor();
      assert.equal(await dialog.count(), 1);
      const dialogHandle = await dialog.elementHandle();
      assert.ok(dialogHandle);
      await page.getByRole("heading", { name: "Marine Protected Area Record" }).waitFor();
      await page.waitForTimeout(100);
      assert.equal(await dialog.count(), 1);
      assert.equal(await dialogHandle.evaluate((element) => element.isConnected), true);
      assert.equal(
        await page.evaluate(() => Number(document.documentElement.dataset.mpaRecordDialogMounts)),
        index + 1,
      );
      await page.getByRole("button", { name: "Close" }).click();
      await dialog.waitFor({ state: "detached" });
    }

    userRole = "Staff";
    await page.reload();
    await page.getByRole("heading", { name: "All MPAs (2)" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Add MPA Record" }).count(), 0);
    await page.getByRole("button", { name: /Second Coastal Sanctuary/ }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record" }).waitFor();
    await page.getByText("No current boundary coordinates.", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Edit", exact: true }).count(), 0);
  } finally {
    await browser?.close();
    await vite.close();
  }
});
