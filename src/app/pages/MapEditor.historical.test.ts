import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

test("MPA record opens read-only, edits in place, and preserves boundary approval permissions", { timeout: 90_000 }, async () => {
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
    await seedAuthenticatedSession(context, "map-editor-page-test-refresh");
    const page = await context.newPage();
    const mpaPatchPayloads: Record<string, unknown>[] = [];
    let componentCreatePayload: Record<string, unknown> | undefined;
    let userRole: "Admin" | "Staff" = "Admin";
    let boundaryDraftSaveRequest = false;
    let boundarySubmissionRequest = false;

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
          sitio: "Sitio North",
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
              sitio: "Sitio North",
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
      } else if (
        pathname === "/api/v1/mpas/mpa-1/components/"
        && route.request().method() === "POST"
      ) {
        componentCreatePayload = await route.request().postDataJSON() as Record<string, unknown>;
        status = 201;
        body = {
          component_id: "component-3",
          mpa_id: "mpa-1",
          name: componentCreatePayload.name,
          component_type: componentCreatePayload.component_type,
          parent_component_id: null,
          display_order: componentCreatePayload.display_order,
          status: "active",
          retired_at: null,
          retirement_reason: null,
          establishing_ordinance: null,
          zone_name: null,
          site_name: null,
          boundary_description: null,
          created_at: "2025-02-02T00:00:00Z",
          updated_at: "2025-02-02T00:00:00Z",
        };
      } else if (pathname === "/api/v1/mpas/mpa-1/components/") {
        body = {
          count: componentCreatePayload ? 2 : 1,
          next: null,
          previous: null,
          results: [
            {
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
            },
            ...(componentCreatePayload ? [{
              component_id: "component-3",
              mpa_id: "mpa-1",
              name: String(componentCreatePayload.name),
              component_type: String(componentCreatePayload.component_type),
              parent_component_id: null,
              display_order: 1,
              status: "active",
              retired_at: null,
              retirement_reason: null,
              establishing_ordinance: null,
            }] : []),
          ],
        };
      } else if (pathname === "/api/v1/mpas/mpa-2/components/") {
        body = {
          count: 1,
          next: null,
          previous: null,
          results: [{
            component_id: "component-2",
            mpa_id: "mpa-2",
            name: "Recorded draft sanctuary",
            component_type: "sanctuary",
            parent_component_id: null,
            display_order: 0,
            status: "active",
            retired_at: null,
            retirement_reason: null,
            establishing_ordinance: null,
          }],
        };
      } else if (pathname === "/api/v1/components/component-1/" && route.request().method() === "PATCH") {
        const input = await route.request().postDataJSON() as Record<string, unknown>;
        body = {
          component_id: "component-1",
          mpa_id: "mpa-1",
          name: input.name,
          component_type: input.component_type,
          parent_component_id: input.parent_component_id ?? null,
          display_order: input.display_order,
          status: "active",
          retired_at: null,
          retirement_reason: null,
          establishing_ordinance: null,
          zone_name: null,
          site_name: null,
          boundary_description: null,
          created_at: "2025-02-01T00:00:00Z",
          updated_at: "2025-02-02T00:00:00Z",
        };
      } else if (pathname === "/api/v1/components/component-1/boundaries/") {
        body = {
          count: 1,
          next: null,
          previous: null,
          results: [{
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
          }],
        };
      } else if (pathname === "/api/v1/components/component-2/boundaries/") {
        body = {
          count: 1,
          next: null,
          previous: null,
          results: [{
            boundary_version_id: "draft-boundary-2",
            spatial_component_id: "component-2",
            status: boundarySubmissionRequest ? "pending" : "draft",
            verification_status: null,
            effective_date: null,
            source_ordinance: null,
            declared_area_ha: null,
            reviewer_id: null,
            reviewer_name: null,
            reviewed_at: null,
            verification_note: null,
            source_checked: null,
            created_by_id: "map-editor-page-test-admin",
            created_at: "2025-02-01T00:00:00Z",
            updated_at: "2025-02-01T00:00:00Z",
          }],
        };
      } else if (pathname === "/api/v1/components/component-3/boundaries/") {
        body = { count: 0, next: null, previous: null, results: [] };
      } else if (
        pathname === "/api/v1/boundaries/draft-boundary-2/submit/"
        && route.request().method() === "POST"
      ) {
        boundarySubmissionRequest = true;
        body = {
          approval_request_id: "staff-boundary-request",
          request_type: "mpa_boundary",
          action: "update",
          status: "pending",
          target_boundary_version_id: "draft-boundary-2",
        };
      } else if (pathname === "/api/v1/approvals/") {
        body = { count: 0, next: null, previous: null, results: [] };
      } else if (pathname === "/api/v1/boundaries/boundary-1/") {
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
      } else if (
        pathname === "/api/v1/boundaries/draft-boundary-2/"
        && route.request().method() === "PATCH"
      ) {
        boundaryDraftSaveRequest = true;
        body = {
          boundary_version_id: "draft-boundary-2",
          spatial_component_id: "component-2",
          status: "draft",
          verification_status: null,
          effective_date: null,
          source_ordinance: null,
          declared_area_ha: null,
          reviewer_id: null,
          reviewer_name: null,
          reviewed_at: null,
          verification_note: null,
          source_checked: null,
          created_by_id: "map-editor-page-test-admin",
          created_at: "2025-02-01T00:00:00Z",
          updated_at: "2025-02-01T00:00:00Z",
          geometry: {
            type: "Polygon",
            coordinates: [[
              [118.7, 9.7],
              [118.72, 9.7],
              [118.71, 9.71],
              [118.7, 9.7],
            ]],
          },
        };
      } else if (pathname === "/api/v1/boundaries/draft-boundary-2/") {
        body = {
          boundary_version_id: "draft-boundary-2",
          spatial_component_id: "component-2",
          status: "draft",
          verification_status: null,
          effective_date: null,
          source_ordinance: null,
          declared_area_ha: null,
          reviewer_id: null,
          reviewer_name: null,
          reviewed_at: null,
          verification_note: null,
          source_checked: null,
          created_by_id: "map-editor-page-test-admin",
          created_at: "2025-02-01T00:00:00Z",
          updated_at: "2025-02-01T00:00:00Z",
          coordinate_source: {
            coordinateSourceType: "geographic-ddm",
            crsVerification: "verified",
            verification: "reviewed",
            points: [
              { sourceLatitude: "9° 59.15' N", sourceLongitude: "118° 59.22' E" },
              { sourceLatitude: "9° 59.20' N", sourceLongitude: "118° 59.25' E" },
              { sourceLatitude: "9° 59.25' N", sourceLongitude: "118° 59.30' E" },
              { sourceLatitude: "9° 59.30' N", sourceLongitude: "118° 59.25' E" },
              { sourceLatitude: "9° 59.20' N", sourceLongitude: "118° 59.20' E" },
            ],
          },
          geometry: {
            type: "Polygon",
            coordinates: [[
              [118.7, 9.7],
              [118.71, 9.7],
              [118.71, 9.71],
              [118.705, 9.72],
              [118.695, 9.715],
              [118.7, 9.7],
            ]],
          },
        };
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
            verification_status: "unreviewed",
            verified_at: null,
            verified_by_id: null,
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
    // UI-5: the list SELECTS an MPA (side panel); "Open MPA record" opens the record modal.
    const mpaList = page.getByRole("list", { name: "Marine protected areas" });
    const mpaListItem = mpaList.getByRole("button", { name: /Test Marine Sanctuary/ });
    const unselectedMpaListItem = mpaList.getByRole("button", { name: /Second Coastal Sanctuary/ });
    await unselectedMpaListItem.waitFor();
    assert.equal(await unselectedMpaListItem.getAttribute("aria-pressed"), "false");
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
    await unselectedMpaListItem.click();
    assert.equal(await unselectedMpaListItem.getAttribute("aria-pressed"), "true", "selecting does not open the record");
    assert.equal(await page.getByTestId("mpa-record-dialog").count(), 0);
    await mpaListItem.click();
    await page.getByRole("button", { name: "Open MPA record" }).click();

    const recordDialog = page.getByTestId("mpa-record-dialog");
    await recordDialog.waitFor();
    assert.equal(await recordDialog.count(), 1);
    const recordDialogHandle = await recordDialog.elementHandle();
    assert.ok(recordDialogHandle);
    await page.getByRole("heading", { name: "Marine Protected Area Record" }).waitFor();
    for (const section of [
      "A. MPA BASIC INFORMATION",
      "B. LEGAL BASIS",
      "C. SPATIAL COMPONENTS / BOUNDARIES",
      "D. MPA AREA AND ECOSYSTEM SUMMARY",
      "E. PERMITTED / ALLOWED ACTIVITIES",
      "F. PROHIBITED ACTIVITIES",
      "G. RESTRICTIONS / CONDITIONS",
      "H. PENALTIES / FINES",
    ]) {
      assert.equal(await page.getByRole("heading", { name: section, exact: true }).count(), 1);
    }
    await page.getByText("Ordinance 7", { exact: true }).first().waitFor();
    await page.getByText("Sitio", { exact: true }).waitFor();
    await page.getByText("Location / Area Covered", { exact: true }).waitFor();
    assert.equal(await page.getByText("Barangay", { exact: true }).count(), 0);
    await page.getByText("Current Authoritative Boundary: Current / Verified", { exact: true }).waitFor();
    await page.getByText("Calculated Recorded Boundary Area:", { exact: false }).first().waitFor();
    await page.getByText("12.300 ha", { exact: true }).waitFor();
    await page.getByText("Swimming is permitted.", { exact: true }).waitFor();
    await page.getByText("Anchoring is prohibited.", { exact: true }).waitFor();
    await page.getByText("Fishing within fish sanctuaries is prohibited.", { exact: true }).waitFor();
    await page.getByText("Boats must keep within marked channels.", { exact: true }).waitFor();
    await page.getByText("Violations are subject to the applicable fine.", { exact: true }).waitFor();
    assert.equal(await recordDialog.count(), 1);
    assert.equal(await page.evaluate(() => Number(document.documentElement.dataset.mpaRecordDialogMounts)), 1);
    assert.equal(await recordDialogHandle.evaluate((element) => element.isConnected), true);
    // Phase 2E-D (owner-approved change): each rule now shows its original ordinance section reference, inside its own read-only rule
    // card and labelled as such (this replaces the earlier assertion that no section text appeared in the record).
    for (const section of ["Section 4", "Section 5", "Section 6", "Sec. 6", "Section 8"]) {
      const card = page.getByTestId("record-rule").filter({ hasText: `Ordinance section: ${section}` });
      assert.equal(await card.count(), 1, `${section} is shown once, as a rule's section reference`);
    }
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
    assert.equal(await page.locator("[aria-label='Marine protected areas'] button[aria-pressed='true']").filter({ hasText: "Test Marine Sanctuary" }).getAttribute("data-selected"), "true");
    assert.equal(await page.getByRole("button", { name: "Edit Shape" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Edit", exact: true }).count(), 1);
    assert.equal(await page.getByText("Edit Shape", { exact: true }).count(), 0);
    const editButtonBounds = await page.getByRole("button", { name: "Edit", exact: true }).boundingBox();
    const closeButtonBounds = await page.getByRole("button", { name: "Close", exact: true }).boundingBox();
    assert.ok(editButtonBounds && closeButtonBounds);
    assert.ok(closeButtonBounds.x - (editButtonBounds.x + editButtonBounds.width) >= 24, "Edit and Close should have a visible gap");

    // View -> Edit is a hand-off: the read-only dialog finishes its exit, then the Edit dialog opens; two dialogs are never active together
    await page.evaluate(() => { const w = window as unknown as { __maxDialogs: number; __watch: boolean }; w.__maxDialogs = 0; w.__watch = true; const tick = () => { w.__maxDialogs = Math.max(w.__maxDialogs, document.querySelectorAll('[role="dialog"]:not([data-state="closed"])').length); if (w.__watch) requestAnimationFrame(tick); }; tick(); });
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    assert.equal(await page.evaluate(() => { (window as unknown as { __watch: boolean }).__watch = false; return (window as unknown as { __maxDialogs: number }).__maxDialogs; }), 1, "never two active dialogs during View -> Edit");
    assert.equal(await recordDialog.count(), 1);
    assert.equal(await recordDialogHandle.evaluate((element) => element.isConnected), false, "the read-only dialog fully closed before Edit opened");
    const editDialogHandle = await recordDialog.elementHandle();
    assert.ok(editDialogHandle);
    assert.equal(await page.getByRole("textbox", { name: "MPA Name / Complete Name" }).inputValue(), "Test Marine Sanctuary");
    assert.equal(await page.getByRole("textbox", { name: "Sitio" }).inputValue(), "Sitio North");
    assert.equal(await page.getByRole("textbox", { name: "Location / Area Covered" }).inputValue(), "Barangay 1");
    // Section B is linked Ordinance data: shown in Edit, but never an editable control (the record save cannot change it).
    assert.equal(await page.getByRole("textbox", { name: /Source \/ Legal Reference/ }).count(), 0);
    assert.equal(await page.getByRole("textbox", { name: "Ordinance Number" }).count(), 0);
    assert.equal(await page.getByRole("combobox", { name: /Legal Status/ }).count(), 0);
    assert.match(await page.getByTestId("legal-basis-note").innerText(), /Ordinances module/);
    await page.getByText("Ordinance 7", { exact: true }).first().waitFor();
    assert.equal(await page.getByRole("textbox", { name: "Point 1 longitude" }).inputValue(), "118.7");
    assert.equal(await page.getByRole("textbox", { name: "Point 1 latitude" }).inputValue(), "9.7");
    // Ecosystem coverage and the ordinance rules are recorded data the record save cannot persist: shown, never editable, with a pointer.
    assert.equal(await page.getByRole("spinbutton", { name: /^(Mangrove|Seagrass|Coral reef) hectares$/ }).count(), 0);
    assert.ok(await page.getByRole("spinbutton", { name: /Declared Total MPA Area/ }).isEditable(), "the declared area is persisted by the record save and stays editable");
    assert.equal(await page.getByRole("checkbox", { name: "Mangrove" }).count(), 0);
    await page.getByTestId("recorded-ecosystem-note").waitFor();
    assert.match(await page.getByTestId("recorded-ecosystem-note").innerText(), /Ecosystem Inventory/);
    assert.equal(await page.getByTestId("recorded-rules-note").count(), 4);
    assert.match(await page.getByTestId("recorded-rules-note").first().innerText(), /Ordinances module/);
    for (const name of [/Prohibited activity \d/, /Permitted activity \d/, /Restriction \d/, /Penalty \d/]) {
      assert.equal(await page.getByRole("textbox", { name }).count(), 0, `${name} is not editable in Edit`);
    }
    for (const id of ["add-permitted-activity", "add-prohibited-activity", "add-restriction", "add-penalty"]) {
      assert.equal(await page.locator(`#${id}`).count(), 0, `${id} is not offered in Edit`);
    }
    for (const text of ["Anchoring is prohibited.", "Fishing within fish sanctuaries is prohibited.", "Swimming is permitted.", "Boats must keep within marked channels.", "Violations are subject to the applicable fine."]) {
      await page.getByText(text, { exact: true }).first().waitFor();
    }
    await page.getByText("Mangrove", { exact: true }).first().waitFor();
    await page.getByText("12.300 ha", { exact: true }).first().waitFor();

    await page.getByRole("textbox", { name: "Location / Area Covered" }).fill("Honda Bay, Barangay 1");
    await page.getByRole("button", { name: "Save Changes", exact: true }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
    assert.equal(await page.getByRole("dialog").count(), 1);
    assert.equal(await editDialogHandle.evaluate((element) => element.isConnected), true, "saving refreshes the open dialog in place");
    assert.equal(mpaPatchPayloads.at(-1)?.barangay, "Honda Bay, Barangay 1");
    await page.getByText("Honda Bay, Barangay 1", { exact: true }).waitFor();

    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("heading", { name: "All MPAs (2)" }).waitFor();

    await page.getByRole("button", { name: "Open MPA record" }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record" }).waitFor();
    const secondRecordDialogHandle = await recordDialog.elementHandle();
    assert.ok(secondRecordDialogHandle);
    assert.equal(await recordDialog.count(), 1);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    assert.equal(await secondRecordDialogHandle.evaluate((element) => element.isConnected), false, "View -> Edit replaced the dialog");
    const secondEditHandle = await recordDialog.elementHandle();
    assert.ok(secondEditHandle);
    assert.equal(await page.getByRole("dialog").count(), 1);
    assert.ok(await page.getByRole("button", { name: "Add component", exact: true }).isVisible());
    await page.getByRole("button", { name: "Add component", exact: true }).click();
    assert.ok(await page.getByRole("article", { name: "Boundary component 2" }).isVisible());
    await page.getByRole("textbox", { name: "Component Name *" }).last().fill("New reserve");
    await page.getByLabel("Component Role / Zone Type *").last().selectOption("reserve");
    const componentCreateResponse = page.waitForResponse((response) =>
      response.url().includes("/api/v1/mpas/mpa-1/components/")
      && response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Save Changes", exact: true }).click();
    await componentCreateResponse;
    await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
    await page.getByText("MPA record and spatial components saved.", { exact: true }).last().waitFor();
    assert.equal(componentCreatePayload?.name, "New reserve");
    assert.equal(componentCreatePayload?.component_type, "reserve");
    assert.equal(await secondEditHandle.evaluate((element) => element.isConnected), true);
    await page.getByRole("heading", { name: "New reserve", exact: true }).waitFor();

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    // Rules and ecosystem coverage are no longer editable here, so the "unsupported edit" save failure cannot be provoked from the form.
    assert.equal(await page.getByRole("textbox", { name: /^(Prohibited|Permitted) activity \d|^Restriction \d|^Penalty \d/ }).count(), 0);
    assert.equal(await page.getByTestId("recorded-rules-note").count(), 4);
    assert.equal(await page.getByTestId("mpa-submit-error").count(), 0);

    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
    assert.equal(await page.getByRole("textbox").count(), 0);
    await page.getByText("Anchoring is prohibited.", { exact: true }).waitFor();
    assert.equal(await recordDialog.count(), 1);
    assert.equal(await secondEditHandle.evaluate((element) => element.isConnected), false, "Cancel hands back to a fresh read-only dialog");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await recordDialog.waitFor({ state: "detached" });
    assert.equal(await secondRecordDialogHandle.evaluate((element) => element.isConnected), false);
    await page.getByRole("heading", { name: "All MPAs (2)" }).waitFor();

    await page.getByRole("button", { name: "Add MPA Record" }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record" }).waitFor();
    await page.getByText("Manual encoded entry", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Save MPA Record", exact: true }).count(), 1);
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
      await page.getByRole("list", { name: "Marine protected areas" }).getByRole("button", { name: new RegExp(name) }).click();
      await page.getByRole("button", { name: "Open MPA record" }).click();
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
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
    }

    userRole = "Staff";
    await page.reload();
    await page.getByRole("heading", { name: "All MPAs (2)" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Add MPA Record" }).count(), 0);
    await page.getByRole("list", { name: "Marine protected areas" }).getByRole("button", { name: /Second Coastal Sanctuary/ }).click();
    await page.getByRole("button", { name: "Open MPA record" }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record" }).waitFor();
    await page.getByText("Draft / Verification status not recorded", { exact: false }).waitFor();
    await page.getByText("5 recorded boundary points", { exact: true }).waitFor();
    await page.getByText("Current Authoritative Boundary: Not yet established", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Edit", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Edit Draft Boundary", exact: true }).click();
    await page.getByRole("heading", { name: "Edit boundary draft", exact: true }).waitFor();
    const geometryEditor = page.getByRole("textbox", { name: "GeoJSON Polygon or MultiPolygon" });
    await geometryEditor.fill(JSON.stringify({
      type: "Polygon",
      coordinates: [[
        [118.7, 9.7],
        [118.72, 9.7],
        [118.71, 9.71],
        [118.7, 9.7],
      ]],
    }));
    await page.getByRole("button", { name: "Save Draft", exact: true }).click();
    assert.equal(boundaryDraftSaveRequest, true);
    await page.waitForFunction(() => [...document.querySelectorAll("button")]
      .some((button) => button.textContent?.trim() === "Save Draft" && !button.disabled));
    await page.getByRole("dialog", { name: "Edit boundary draft" })
      .getByRole("button", { name: "Close", exact: true })
      .first()
      .click();
    await page.getByRole("button", { name: "Submit Boundary for Approval", exact: true }).click();
    await page.getByText("Boundary submitted for approval.", { exact: true }).waitFor();
    assert.equal(boundarySubmissionRequest, true);
    await page.getByText(/Calculated Recorded Boundary Area: [\d,.]+ ha/).waitFor();
    await page.getByText(/Not available — no current authoritative boundary/).waitFor();
    const draftCoordinateFormat = page.getByRole("combobox", { name: "Display As" });
    await draftCoordinateFormat.click();
    await page.getByRole("option", { name: "Original", exact: true }).click();
    await page.getByText("1. 9° 59.15' N, 118° 59.22' E", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Boundary Management", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Add MPA Record" }).count(), 0);

    // UI-5 correction: from the phone Details sheet, "Open MPA record" must CLOSE the sheet first so only one modal is active and
    // the record dialog's close controls work. Root cause was a second role="dialog" (the sheet) left open behind it: the record
    // form treats any extra dialog as a nested one and ignored its own close.
    userRole = "Admin";
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    assert.equal(await page.getByRole("link", { name: "View Map", exact: true }).getAttribute("href"), "/dashboard/map", "Map Editor offers an explicit way back to View Map");
    await page.getByRole("button", { name: /All MPAs \(2\)/ }).click();
    await page.getByRole("list", { name: "Marine protected areas" }).getByRole("button", { name: /Test Marine Sanctuary/ }).click();
    await page.getByRole("button", { name: "Details" }).click();
    assert.equal(await page.getByRole("dialog").count(), 1, "the Details sheet is the only modal");
    await page.getByRole("button", { name: "Open MPA record" }).click();
    await page.getByTestId("mpa-record-dialog").waitFor();
    await page.waitForTimeout(400);
    assert.equal(await page.getByRole("dialog").count(), 1, "only the record dialog remains: the Details sheet was dismissed first");
    const topElement = await page.evaluate(() => {
      const close = document.querySelector('[data-testid="mpa-record-dialog"] [data-slot="dialog-close"]') as HTMLElement | null;
      if (!close) return "no close button";
      const box = close.getBoundingClientRect();
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('[data-slot="dialog-close"]') === close ? "close is topmost" : "covered";
    });
    assert.equal(topElement, "close is topmost");
    await page.getByTestId("mpa-record-dialog").getByRole("button", { name: "Close", exact: true }).first().click();
    await page.getByTestId("mpa-record-dialog").waitFor({ state: "detached" });
    assert.equal(await page.getByRole("dialog").count(), 0, "no modal is left behind");
    await page.getByRole("button", { name: /Test Marine Sanctuary/ }).first().waitFor();
    assert.equal(await page.getByRole("button", { name: "Details" }).isVisible(), true, "the MPA is still selected after closing the record");
    // the same X path through Escape (no unsaved changes, so it closes)
    await page.getByRole("button", { name: "Details" }).click();
    await page.getByRole("button", { name: "Open MPA record" }).click();
    await page.getByTestId("mpa-record-dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.getByTestId("mpa-record-dialog").waitFor({ state: "detached" });
  } finally {
    await browser?.close();
    await vite.close();
  }
});
