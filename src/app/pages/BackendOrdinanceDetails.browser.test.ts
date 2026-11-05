import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";

test("mounted Ordinance page wires historical view and legal actions for 325 and 345", { timeout: 90_000 }, async () => {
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
      sessionStorage.setItem("mpa_auth_refresh", "ordinance-details-browser-test");
    });
    const page = await context.newPage();
    let failRuleReads = false;

    await page.route("**/api/v1/**", async (route) => {
      const { pathname } = new URL(route.request().url());
      let body: unknown = {};
      let status = 200;

      if (pathname.endsWith("/auth/refresh/")) {
        body = { access: "ordinance-details-test-access", refresh: "ordinance-details-browser-test" };
      } else if (pathname.endsWith("/auth/me/")) {
        body = {
          id: "ordinance-details-admin",
          email: "admin@example.test",
          name: "Test Admin",
          role: "Admin",
          status: "active",
          mustChangePassword: false,
        };
      } else if (pathname === "/api/v1/mpas/") {
        body = {
          count: 1,
          next: null,
          previous: null,
          results: [{
            id: "mpa-1",
            name: "Test MPA",
            mpa_type: "marine sanctuary",
            barangay: "Barangay A",
            status: "active",
            date_established: "2006-01-01",
            archived: false,
            archived_at: null,
            component_count: 1,
            location_description: "Coastal waters off Barangay A",
            public_description: null,
            public_history: null,
            archive_reason: null,
          }],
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
            establishing_ordinance: null,
          }],
        };
      } else if (pathname === "/api/v1/components/component-1/current-boundary/") {
        body = {
          boundary_version_id: "boundary-1",
          spatial_component_id: "component-1",
          status: "current",
          verification_status: "verified",
          effective_date: null,
          source_ordinance: null,
          declared_area_ha: "1.2",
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
      } else if (pathname === "/api/v1/ordinances/") {
        body = {
          count: 2,
          next: null,
          previous: null,
          results: ["325", "345"].map(ordinanceSummary),
        };
      } else if (pathname === "/api/v1/ordinances/ord-325/" || pathname === "/api/v1/ordinances/ord-345/") {
        const number = pathname.includes("ord-325") ? "325" : "345";
        body = {
          ...ordinanceSummary(number),
          summary: "Marine protection summary.",
          source_reference: null,
          retired_at: null,
          retirement_reason: null,
          created_at: "2025-01-01T00:00:00Z",
          updated_at: "2025-01-01T00:00:00Z",
          linked_mpas: [{
            mpa: { mpa_id: "mpa-1", name: "Test MPA", status: "active", archived_at: null },
            relationship_scope: "primary",
            is_primary: true,
          }],
          relationship_summary: { incoming: 0, outgoing: 0 },
          legal_resolution: {
            "mpa-1": {
              state: "current",
              current_ordinance_id: `ord-${number}`,
              latest_amendment_context: null,
              candidate_ordinance_ids: [],
            },
          },
        };
      } else if (pathname === "/api/v1/ordinances/ord-325/rules/" || pathname === "/api/v1/ordinances/ord-345/rules/") {
        if (failRuleReads) {
          await route.fulfill({
            status: 500,
            contentType: "text/html",
            body: "<html><body>Internal Server Error</body></html>",
          });
          return;
        }
        body = {
          count: 4,
          next: null,
          previous: null,
          results: [
            ordinanceRule("rule-1", "permitted", "Swimming is allowed.", "Section 5", null),
            ordinanceRule("rule-2", "prohibited", "Anchoring is prohibited.", "Section 6", "no_anchoring.png"),
            ordinanceRule("rule-3", "conditional", "Boats stay in channels.", "Section 7", null),
            ordinanceRule("rule-4", "penalty", "Violation carries a fine.", "Section 8", null),
          ],
        };
      } else if (pathname === "/api/v1/ordinances/ord-325/relationships/" || pathname === "/api/v1/ordinances/ord-345/relationships/") {
        body = { count: 0, next: null, previous: null, results: [] };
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
    await page.route("https://*.tile.openstreetmap.org/**", (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));

    await page.goto(`http://127.0.0.1:${address.port}/dashboard/ordinances`);
    await page.getByRole("heading", { name: "325", exact: true }).waitFor();

    await page.getByRole("button", { name: "Register Ordinance", exact: true }).click();
    const registerDialog = page.getByRole("dialog");
    await registerDialog.getByRole("heading", { name: "Register Ordinance", exact: true }).waitFor();
    await registerDialog.getByText("Encode an existing ordinance and its legal, geographic, and management information.", { exact: true }).waitFor();
    for (const heading of [
      "A. Ordinance Information",
      "B. Subject / Area Covered",
      "C. Permitted / Allowed Activities",
      "D. Prohibited Activities",
      "E. Restrictions / Conditions",
      "F. Penalties / Fines",
    ]) await registerDialog.getByRole("heading", { name: heading, exact: true }).waitFor();
    await registerDialog.getByText("Independent Ordinance registration. This does not amend, replace, or repeal another Ordinance.", { exact: true }).waitFor();
    await registerDialog.getByText("No related MPA selected. This ordinance can be registered first and linked to an MPA later.", { exact: true }).waitFor();
    await registerDialog.getByRole("combobox", { name: "Related MPA" }).click();
    await page.getByRole("option", { name: "Test MPA", exact: true }).click();
    const registrationArea = registerDialog.getByRole("heading", { name: "B. Subject / Area Covered", exact: true }).locator("..");
    await registrationArea.getByText("MPA / Area Name:", { exact: false }).waitFor();
    await registrationArea.getByText("Test MPA", { exact: true }).waitFor();
    await registrationArea.getByText("Barangay A", { exact: true }).waitFor();
    await registrationArea.getByText("Coastal waters off Barangay A", { exact: true }).waitFor();
    await registrationArea.getByText("Declared area — Main boundary:", { exact: false }).waitFor();
    await registrationArea.getByText("1.2 ha", { exact: true }).waitFor();
    await registerDialog.getByRole("combobox", { name: "Related MPA" }).click();
    await page.getByRole("option", { name: "None", exact: true }).click();
    await registerDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await registerDialog.waitFor({ state: "detached" });

    for (const [index, number] of ["325", "345"].entries()) {
      const card = page.getByTestId("ordinance-summary-card").nth(index);
      for (const action of ["View Details", "Edit", "Amend Ordinance", "Replace Ordinance", "Repeal Ordinance"]) {
        await card.getByRole("button", { name: action, exact: true }).waitFor();
      }
      assert.equal(await card.getByRole("button", { name: "Delete", exact: true }).count(), 0);
      await card.getByText("Marine protection summary.", { exact: true }).waitFor();
      await card.getByText(`Ordinance ${number} Title`, { exact: true }).waitFor();
      await card.getByText(`Enacted: ${number === "325" ? "2006" : "2007"}-01-01`, { exact: true }).waitFor();
      await card.getByRole("button", { name: "View Details", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await page.getByRole("heading", { name: "Ordinance details" }).waitFor();
      for (const heading of [
        "A. Ordinance Information",
        "B. Subject / Area Covered",
        "C. Permitted / Allowed Activities",
        "D. Prohibited Activities",
        "E. Restrictions / Conditions",
        "F. Penalties / Fines",
        "G. Linked MPA Boundary",
      ]) {
        await dialog.getByRole("heading", { name: heading, exact: true }).waitFor();
      }
      const subjectArea = dialog.getByRole("heading", { name: "B. Subject / Area Covered", exact: true }).locator("..");
      await dialog.getByText(`Ordinance ${number} Title`, { exact: true }).waitFor();
      await dialog.getByText("City Council", { exact: true }).waitFor();
      await dialog.getByText(`${number === "325" ? "2006" : "2007"}-01-01`, { exact: true }).waitFor();
      await subjectArea.getByText("Test MPA", { exact: true }).waitFor();
      await subjectArea.getByText("Barangay A", { exact: true }).waitFor();
      await subjectArea.getByText("Coastal waters off Barangay A", { exact: true }).waitFor();
      await subjectArea.getByText("1.2 ha", { exact: true }).waitFor();
      await dialog.getByText("Swimming is allowed.", { exact: true }).waitFor();
      await dialog.getByText("Anchoring is prohibited.", { exact: true }).waitFor();
      const text = await dialog.innerText();
      assert.doesNotMatch(text, /backend-authoritative|Admin ordinance commands|Manage legal data|Section 5|Section 6|Section 7|Section 8/);
      assert.doesNotMatch(text, /Legal Relationship|Ordinance History|Applies to:/);
      assert.match(await dialog.getAttribute("class") || "", /manual-mpa-modal manual-mpa-dark/);
      assert.match(await dialog.getAttribute("class") || "", /max-w-6xl/);
      const shellStyle = await dialog.evaluate((element) => ({
        backgroundColor: getComputedStyle(element).backgroundColor,
        width: element.getBoundingClientRect().width,
      }));
      assert.notEqual(shellStyle.backgroundColor, "rgb(255, 255, 255)");
      assert.ok(shellStyle.width > 900 && shellStyle.width <= 1100, `Unexpected historical shell width: ${shellStyle.width}`);
      assert.equal(await dialog.getByText("Summary / Purpose", { exact: true }).count(), 1);
      const sectionStyle = await dialog.getByRole("heading", { name: "A. Ordinance Information", exact: true }).evaluate((heading) => ({
        textTransform: getComputedStyle(heading).textTransform,
        backgroundColor: getComputedStyle(heading.parentElement!).backgroundColor,
      }));
      assert.equal(sectionStyle.textTransform, "uppercase");
      assert.notEqual(sectionStyle.backgroundColor, "rgb(255, 255, 255)");
      await dialog.locator(".leaflet-container").waitFor();
      await dialog.getByRole("button", { name: "Edit / Correct", exact: true }).click();
      await dialog.getByRole("heading", { name: "Correct Ordinance record", exact: true }).waitFor();
      for (const heading of [
        "A. Ordinance Information",
        "B. Subject / Area Covered",
        "C. Permitted / Allowed Activities",
        "D. Prohibited Activities",
        "E. Restrictions / Conditions",
        "F. Penalties / Fines",
      ]) await dialog.getByRole("heading", { name: heading, exact: true }).waitFor();
      const correctionArea = dialog.getByRole("heading", { name: "B. Subject / Area Covered", exact: true }).locator("..");
      await correctionArea.getByText("Test MPA", { exact: true }).waitFor();
      await correctionArea.getByText("Barangay A", { exact: true }).waitFor();
      await correctionArea.getByText("Coastal waters off Barangay A", { exact: true }).waitFor();
      await correctionArea.getByText("1.2 ha", { exact: true }).waitFor();
      await dialog.getByLabel("Reason for correction (required)").waitFor();
      assert.equal(await page.getByRole("dialog").count(), 1);
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog.getByRole("heading", { name: "Ordinance details", exact: true }).waitFor();
      await dialog.getByRole("button", { name: "Close", exact: true }).first().click();
      await dialog.waitFor({ state: "detached" });

      await card.getByRole("button", { name: "Edit", exact: true }).click();
      await page.getByRole("heading", { name: "Correct Ordinance record", exact: true }).waitFor();
      for (const heading of [
        "A. Ordinance Information",
        "B. Subject / Area Covered",
        "C. Permitted / Allowed Activities",
        "D. Prohibited Activities",
        "E. Restrictions / Conditions",
        "F. Penalties / Fines",
      ]) await page.getByRole("heading", { name: heading, exact: true }).waitFor();
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.getByRole("heading", { name: "Ordinance details", exact: true }).waitFor();
      assert.equal(await page.getByRole("dialog").count(), 1);
      await page.getByRole("button", { name: "Close", exact: true }).first().click();
      await page.getByRole("dialog").waitFor({ state: "detached" });

      for (const [action, title] of [
        ["Amend Ordinance", "Amend Ordinance"],
        ["Replace Ordinance", "Replace Ordinance"],
        ["Repeal Ordinance", "Repeal Ordinance"],
      ]) {
        await card.getByRole("button", { name: action, exact: true }).click();
        const operationDialog = page.getByRole("dialog");
        await operationDialog.getByRole("heading", { name: title, exact: true }).waitFor();
        for (const heading of [
          "A. Ordinance Information",
          "B. Subject / Area Covered",
          "C. Permitted / Allowed Activities",
          "D. Prohibited Activities",
          "E. Restrictions / Conditions",
          "F. Penalties / Fines",
        ]) await operationDialog.getByRole("heading", { name: heading, exact: true }).waitFor();
        const operationArea = operationDialog.getByRole("heading", { name: "B. Subject / Area Covered", exact: true }).locator("..");
        await operationArea.getByText("Test MPA", { exact: true }).waitFor();
        await operationArea.getByText("Barangay A", { exact: true }).waitFor();
        await operationArea.getByText("Coastal waters off Barangay A", { exact: true }).waitFor();
        await operationArea.getByText("1.2 ha", { exact: true }).waitFor();
        const actionVerb = title.startsWith("Amend") ? "Amending" : title.startsWith("Replace") ? "Replacing" : "Repealing";
        await operationDialog.getByText(`${actionVerb} Ordinance: ${number} — Ordinance ${number} Title. The legal target is locked.`, { exact: true }).waitFor();
        await operationDialog.getByText("The prior Ordinance’s primary MPA association is inherited and locked for this legal-layer operation.", { exact: true }).waitFor();
        await operationDialog.getByRole("button", { name: "Cancel", exact: true }).click();
        await operationDialog.waitFor({ state: "detached" });
      }
    }

    failRuleReads = true;
    await page.getByTestId("ordinance-summary-card").first().getByRole("button", { name: "View Details", exact: true }).click();
    await page.getByRole("alert").getByText(
      "Ordinance details could not be loaded: The server returned an error (HTTP 500). Please try again later.",
      { exact: true },
    ).waitFor();
  } finally {
    await browser?.close();
    await vite.close();
  }
});

function ordinanceSummary(number: string) {
  return {
    ordinance_id: `ord-${number}`,
    ordinance_number: number,
    title: `Ordinance ${number} Title`,
    issuing_body: "City Council",
    legal_status: "active",
    lifecycle_status: "active",
    date_enacted: number === "325" ? "2006-01-01" : "2007-01-01",
    effectivity_date: null,
  };
}

function ordinanceRule(
  ruleId: string,
  type: "permitted" | "prohibited" | "conditional" | "penalty",
  description: string,
  section: string,
  iconKey: string | null,
) {
  return {
    rule_id: ruleId,
    rule_type: type,
    rule_label: null,
    description,
    scope_type: "entire_mpa",
    scope: null,
    spatial_component_id: null,
    component: null,
    icon_key: iconKey,
    penalty_amount: null,
    penalty_currency: null,
    section_reference: { section_id: `${ruleId}-section`, section_label: section },
  };
}
