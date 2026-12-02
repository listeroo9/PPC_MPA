import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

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
    await seedAuthenticatedSession(context, "ordinance-details-browser-test");
    await context.addInitScript(() => {
      Object.defineProperty(globalThis.crypto, "randomUUID", {
        configurable: true,
        value: undefined,
      });
    });
    const page = await context.newPage();
    let failRuleReads = false;
    let failMpaReads = false;
    let failDelete = false;
    let blockDelete = false;
    let delayOrdinanceDetails = false;
    let ordinanceListReads = 0;
    const deletedOrdinanceIds = new Set<string>();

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
        if (failMpaReads) {
          status = 503;
          body = { detail: "MPA list unavailable." };
        } else {
          body = {
            count: 4,
            next: null,
            previous: null,
            results: [{
              id: "mpa-1",
              name: "Test MPA",
              mpa_type: "marine sanctuary",
              barangay: "Barangay A",
              declared_area_ha: "25.0000",
              status: "active",
              date_established: "2006-01-01",
              archived: false,
              archived_at: null,
              component_count: 1,
              location_description: "Coastal waters off Barangay A",
              public_description: null,
              public_history: null,
              archive_reason: null,
              primary_ordinance_status: "available",
              primary_ordinance: null,
            }, {
              id: "mpa-2",
              name: "St. Paul Bay Marine Reserve",
              mpa_type: "marine reserve",
              barangay: "Cabayugan, Marufinas, New Panggangan",
              declared_area_ha: null,
              status: "active",
              date_established: "2008-01-01",
              archived: false,
              archived_at: null,
              component_count: 1,
              location_description: "St. Paul Bay, Puerto Princesa City; barangays of Cabayugan, Marufinas, and New Panggangan.",
              public_description: null,
              public_history: null,
              archive_reason: null,
              primary_ordinance_status: "linked",
              primary_ordinance: {
                id: "ordinance-325",
                number: "325",
                title: "Ordinance 325 Title",
              },
            }, {
              id: "mpa-lacson",
              name: "THE LACSON REEF MARINE SANCTUARY",
              mpa_type: "marine sanctuary",
              barangay: "HONDA BAY, TANABAG",
              municipality: "Puerto Princesa City",
              province: "Palawan",
              declared_area_ha: "70.0000",
              status: "active",
              date_established: "2007-01-01",
              archived: false,
              archived_at: null,
              component_count: 1,
              location_description: "Puerto Princesa City, Palawan",
              public_description: null,
              public_history: null,
              archive_reason: null,
              primary_ordinance_status: "available",
              primary_ordinance: null,
            }, {
              id: "mpa-archived",
              name: "Archived MPA",
              mpa_type: "marine reserve",
              barangay: null,
              declared_area_ha: null,
              status: "archived",
              date_established: null,
              archived: true,
              archived_at: "2025-01-01T00:00:00Z",
              component_count: 0,
              location_description: null,
              public_description: null,
              public_history: null,
              archive_reason: "Archived for testing",
              primary_ordinance_status: "available",
              primary_ordinance: null,
            }],
          };
        }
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
      } else if (pathname === "/api/v1/mpas/mpa-lacson/components/") {
        body = {
          count: 1,
          next: null,
          previous: null,
          results: [{
            component_id: "lacson-reef-component",
            mpa_id: "mpa-lacson",
            name: "LACSON REEF",
            component_type: "core",
            parent_component_id: null,
            display_order: 0,
            status: "active",
            retired_at: null,
            retirement_reason: null,
            establishing_ordinance: null,
          }],
        };
      } else if (pathname === "/api/v1/mpas/mpa-2/components/") {
        body = {
          count: 1,
          next: null,
          previous: null,
          results: [{
            component_id: "st-paul-component",
            mpa_id: "mpa-2",
            name: "Main Reserve Boundary",
            component_type: "reserve",
            parent_component_id: null,
            display_order: 0,
            status: "active",
            retired_at: null,
            retirement_reason: null,
            establishing_ordinance: null,
          }],
        };
      } else if (pathname === "/api/v1/components/st-paul-component/current-boundary/") {
        status = 404;
        body = { detail: "No current boundary is available." };
      } else if (pathname === "/api/v1/components/lacson-reef-component/current-boundary/") {
        status = 404;
        body = { detail: "No current boundary is available." };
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
        if (route.request().method() === "GET") ordinanceListReads += 1;
        const results = ["325", "345"]
          .map(ordinanceSummary)
          .filter((ordinance) => !deletedOrdinanceIds.has(ordinance.ordinance_id));
        body = {
          count: results.length,
          next: null,
          previous: null,
          results,
        };
      } else if (/\/api\/v1\/ordinances\/ord-(325|345)\/delete\/$/.test(pathname)
        && route.request().method() === "DELETE") {
        const ordinanceId = pathname.match(/\/(ord-(?:325|345))\/delete\/$/)?.[1];
        if (blockDelete) {
          status = 409;
          body = {
            code: "ordinance_command_conflict",
            detail: "This Ordinance cannot be deleted because it has MPA associations.",
          };
        } else if (failDelete) {
          status = 403;
          body = { detail: "The current Admin password is incorrect." };
        } else if (ordinanceId) {
          deletedOrdinanceIds.add(ordinanceId);
          await route.fulfill({ status: 204, body: "" });
          return;
        }
      } else if (pathname === "/api/v1/ordinances/ord-325/" || pathname === "/api/v1/ordinances/ord-345/") {
        if (delayOrdinanceDetails) await new Promise((resolve) => setTimeout(resolve, 200));
        const number = pathname.includes("ord-325") ? "325" : "345";
        body = {
          ...ordinanceSummary(number),
          effectivity_date: number === "345" ? "2007-06-01" : null,
          date_roles: number === "345"
            ? [
              { date_role: "adoption", date_value: "2007-04-16" },
              { date_role: "approval", date_value: "2007-05-21" },
            ]
            : [{ date_role: "adoption", date_value: "2006-11-09" }],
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
    await page.route("https://*tile.openstreetmap.org/**", (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));

    await page.goto(`http://127.0.0.1:${address.port}/dashboard/ordinances`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "325", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => typeof globalThis.crypto.randomUUID), "undefined");

    await page.getByRole("button", { name: "Register Ordinance", exact: true }).click();
    const registerDialog = page.getByRole("dialog");
    await registerDialog.getByRole("heading", { name: "Register Ordinance", exact: true }).waitFor();
    await registerDialog.getByLabel("Ordinance Number").waitFor();
    for (const label of [
      "Ordinance Title",
      "Issuing Body",
      "Adoption Date",
      "Approval Date",
      "Source / Legal Reference",
      "Summary / Purpose",
    ]) await registerDialog.getByLabel(label).waitFor();
    // UX-11B: registration offers all four legal dates, each optional and empty (none is inferred from another).
    for (const label of ["Enacted Date", "Effectivity Date"]) {
      assert.equal(await registerDialog.getByLabel(label, { exact: true }).isEnabled(), true, `${label} can be entered`);
      assert.equal(await registerDialog.getByLabel(label, { exact: true }).inputValue(), "");
    }
    assert.equal(await registerDialog.getByLabel("Date Enacted").count(), 0, "no combined Date Enacted / Approved field");
    assert.equal(await registerDialog.getByText("Legal Status", { exact: true }).count(), 0);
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
    const relatedMpa = registerDialog.getByRole("combobox", { name: "Related MPA" });
    await page.waitForFunction(() => {
      const selector = document.querySelector('[aria-label="Related MPA"]');
      return selector instanceof HTMLButtonElement && !selector.disabled;
    });
    await registerDialog.getByText("No related MPA selected. This ordinance can be registered first and linked to an MPA later.", { exact: true }).waitFor();
    const ordinanceInformation = registerDialog.getByRole("heading", { name: "A. Ordinance Information", exact: true }).locator("..");
    assert.equal(await ordinanceInformation.getByText("Related MPA", { exact: false }).count(), 0);
    await relatedMpa.click();
    const dropdownLayer = await page.getByRole("listbox").evaluate((listbox) => ({
      popup: Number(getComputedStyle(listbox.parentElement!).zIndex),
      dialog: Number(getComputedStyle(document.querySelector('[role="dialog"]')!).zIndex),
    }));
    assert.ok(dropdownLayer.popup > dropdownLayer.dialog, "Related MPA options render above the editor dialog");
    const stPaulOption = page.getByRole("option", { name: /St\. Paul Bay Marine Reserve.*Already linked to Ordinance 325/ });
    await stPaulOption.waitFor();
    assert.equal(await stPaulOption.isDisabled(), true);
    await page.getByRole("option", { name: "THE LACSON REEF MARINE SANCTUARY", exact: true }).waitFor();
    const lacsonOption = page.getByRole("option", { name: "THE LACSON REEF MARINE SANCTUARY", exact: true });
    assert.equal(await lacsonOption.isDisabled(), false);
    await page.keyboard.press("Escape");
    await registerDialog.getByText("Already linked to Ordinance 325. Use Amend, Replace, or Repeal for legal changes.", { exact: true }).waitFor();
    assert.equal(await page.getByRole("option", { name: "Archived MPA", exact: true }).count(), 0);
    await relatedMpa.click();
    await lacsonOption.click();
    const registrationArea = registerDialog.getByRole("heading", { name: "B. Subject / Area Covered", exact: true }).locator("..");
    await registrationArea.getByText("THE LACSON REEF MARINE SANCTUARY", { exact: true }).last().waitFor();
    await registrationArea.getByText("HONDA BAY, TANABAG", { exact: true }).waitFor();
    await registrationArea.getByText("70 ha", { exact: true }).waitFor();
    await relatedMpa.click();
    await page.getByRole("option", { name: "Test MPA", exact: true }).click();
    await registrationArea.getByText("MPA Name:", { exact: false }).waitFor();
    await registrationArea.getByText("Test MPA", { exact: true }).last().waitFor();
    await registrationArea.getByText("Barangay A", { exact: true }).waitFor();
    await registrationArea.getByText("Coastal waters off Barangay A", { exact: true }).waitFor();
    await registrationArea.getByText("Declared Total MPA Area:", { exact: false }).waitFor();
    await registrationArea.getByText("25 ha", { exact: true }).waitFor();
    await registrationArea.getByText("Declared area — Main boundary:", { exact: false }).waitFor();
    await registrationArea.getByText("1.2 ha", { exact: true }).waitFor();
    await relatedMpa.click();
    await page.getByRole("option", { name: "None", exact: true }).click();
    // UI-4B: invalid registration is blocked in place with a persistent footer alert (no request is made).
    await registerDialog.getByRole("button", { name: "Register Ordinance", exact: true }).click();
    const saveError = registerDialog.getByTestId("ordinance-save-error");
    await saveError.waitFor();
    assert.equal(await saveError.innerText(), "Ordinance number, title and issuing body are required.");
    // Guided validation: the footer alert stays, and focus moves to the first invalid field (marked, with its own inline message).
    await page.waitForFunction(() => document.activeElement?.id === "ordinance-editor-number", null, { timeout: 10_000 });
    assert.equal(await registerDialog.locator("#ordinance-editor-number").getAttribute("aria-describedby"), "ordinance-editor-number-error", "focus lands on the first invalid field, which reads its message")
    if (process.env.UI4B_SHOTS) await page.screenshot({ path: `${process.env.UI4B_SHOTS}/ordinance-editor-register-footer-error.png` });
    await registerDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await registerDialog.waitFor({ state: "detached" });

    for (const [index, number] of ["325", "345"].entries()) {
      const card = page.getByTestId("ordinance-summary-card").nth(index);
      // Cards load their summary when they scroll into view (IntersectionObserver), so bring the card into view
      // explicitly instead of relying on an earlier click happening to scroll the page.
      await card.scrollIntoViewIfNeeded();
      await card.evaluate((element) => element.setAttribute("data-card-identity-check", "retained"));
      // One primary action is visible; the secondary actions live in the row's overflow menu.
      await card.getByRole("button", { name: "View Details", exact: true }).waitFor();
      await card.getByRole("button", { name: /^More actions for/ }).click();
      for (const action of ["Edit", "Amend Ordinance", "Replace Ordinance", "Repeal Ordinance"]) {
        await page.getByRole("menuitem", { name: action, exact: true }).waitFor();
      }
      assert.equal(await page.getByRole("menuitem", { name: "Delete", exact: true }).count(), 0);
      assert.equal(await card.getByRole("button", { name: "Delete", exact: true }).count(), 0);
      await page.keyboard.press("Escape");
      await card.getByText("Marine protection summary.", { exact: true }).waitFor();
      await card.getByText(`Ordinance ${number} Title`, { exact: true }).waitFor();
      await card.getByText(`Enacted: ${number === "325" ? "2006" : "2007"}-01-01`, { exact: true }).waitFor();
      const listReadsBeforeView = ordinanceListReads;
      delayOrdinanceDetails = true;
      await card.getByRole("button", { name: "View Details", exact: true }).click();
      await card.getByText("Marine protection summary.", { exact: true }).waitFor();
      assert.equal(await card.getByText("Loading ordinance summary…", { exact: true }).count(), 0);
      assert.equal(await card.getAttribute("data-card-identity-check"), "retained");
      const dialog = page.getByRole("dialog");
      await page.getByRole("heading", { name: "Ordinance details" }).waitFor();
      delayOrdinanceDetails = false;
      assert.equal(ordinanceListReads, listReadsBeforeView, "opening details does not refetch the Ordinance registry");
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
      const information = dialog.getByRole("heading", { name: "A. Ordinance Information", exact: true }).locator("..");
      if (number === "345") {
        await information.getByText("2007-04-16", { exact: true }).waitFor();
        await information.getByText("2007-05-21", { exact: true }).waitFor();
      } else {
        await information.getByText("2006-11-09", { exact: true }).waitFor();
      }
      if (number === "345") await information.getByText("2007-06-01", { exact: true }).waitFor();
      // The selected-MPA block names the MPA; the UX-11 linked-MPA list (with its date established) names it once more.
      await subjectArea.locator("p", { hasText: "MPA Name:" }).getByText("Test MPA", { exact: true }).waitFor();
      assert.equal(await subjectArea.getByTestId("linked-mpa-row").filter({ hasText: "Test MPA" }).count(), 1);
      await subjectArea.getByText("Barangay A", { exact: true }).waitFor();
      await subjectArea.getByText("Coastal waters off Barangay A", { exact: true }).waitFor();
      await subjectArea.getByText("1.2 ha", { exact: true }).waitFor();
      await dialog.getByText("Swimming is allowed.", { exact: true }).waitFor();
      await dialog.getByText("Anchoring is prohibited.", { exact: true }).waitFor();
      const text = await dialog.innerText();
      assert.doesNotMatch(text, /backend-authoritative|Admin ordinance commands|Manage legal data|Section 5|Section 6|Section 7|Section 8/);
      assert.doesNotMatch(text, /Legal Relationship|Ordinance History|Applies to:/);
      assert.match(await dialog.getAttribute("class") || "", /manual-mpa-modal manual-mpa-dark/);
      assert.match(await dialog.getAttribute("class") || "", /sm:!max-w-\[1100px\]/);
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
      // View -> Correct is a hand-off: the details dialog finishes its exit, then the correction dialog opens (never two active dialogs)
      const viewDialogHandle = await dialog.elementHandle();
      await page.evaluate(() => { const w = window as unknown as { __maxDialogs: number; __watch: boolean }; w.__maxDialogs = 0; w.__watch = true; const tick = () => { w.__maxDialogs = Math.max(w.__maxDialogs, document.querySelectorAll('[role="dialog"]:not([data-state="closed"])').length); if (w.__watch) requestAnimationFrame(tick); }; tick(); });
      await dialog.getByRole("button", { name: "Edit / Correct", exact: true }).click();
      await dialog.getByRole("heading", { name: "Correct Ordinance record", exact: true }).waitFor();
      assert.equal(await page.evaluate(() => { (window as unknown as { __watch: boolean }).__watch = false; return (window as unknown as { __maxDialogs: number }).__maxDialogs; }), 1, "never two active dialogs during View -> Correct");
      assert.equal(await viewDialogHandle!.evaluate((element) => element.isConnected), false, "the details dialog fully closed before the correction dialog opened");
      assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest("[role=dialog]"))), true, "focus is inside the correction dialog");
      for (const heading of [
        "A. Ordinance Information",
        "B. Subject / Area Covered",
        "C. Permitted / Allowed Activities",
        "D. Prohibited Activities",
        "E. Restrictions / Conditions",
        "F. Penalties / Fines",
      ]) await dialog.getByRole("heading", { name: heading, exact: true }).waitFor();
      const correctionArea = dialog.getByRole("heading", { name: "B. Subject / Area Covered", exact: true }).locator("..");
      // UX-11B: a correction keeps adoption and approval read-only; enacted and effectivity are corrected under the server's legal-date safeguard.
      for (const label of ["Adoption Date", "Approval Date"]) assert.equal(await dialog.getByLabel(label, { exact: true }).isDisabled(), true, `${label} is not editable in a correction`);
      for (const label of ["Enacted Date", "Effectivity Date"]) assert.equal(await dialog.getByLabel(label, { exact: true }).isEnabled(), true, `${label} can be corrected`);
      await dialog.getByTestId("legal-dates-correction-note").waitFor();
      await correctionArea.getByText("Test MPA", { exact: true }).last().waitFor();
      await correctionArea.getByText("Barangay A", { exact: true }).waitFor();
      await correctionArea.getByText("Coastal waters off Barangay A", { exact: true }).waitFor();
      await correctionArea.getByText("1.2 ha", { exact: true }).waitFor();
      await dialog.getByLabel("Reason for correction").waitFor();
      assert.equal(await page.getByRole("dialog").count(), 1);
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog.getByRole("heading", { name: "Ordinance details", exact: true }).waitFor();
      assert.equal(await page.getByRole("dialog").count(), 1);
      await dialog.getByRole("button", { name: "Close", exact: true }).first().click();
      await dialog.waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "View Details", undefined, { timeout: 5_000 });

      const listReadsBeforeEdit = ordinanceListReads;
      delayOrdinanceDetails = true;
      await card.getByRole("button", { name: /^More actions for/ }).click();
      await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
      await card.getByText("Marine protection summary.", { exact: true }).waitFor();
      assert.equal(await card.getByText("Loading ordinance summary…", { exact: true }).count(), 0);
      assert.equal(await card.getAttribute("data-card-identity-check"), "retained");
      await page.getByRole("heading", { name: "Correct Ordinance record", exact: true }).waitFor();
      delayOrdinanceDetails = false;
      assert.equal(ordinanceListReads, listReadsBeforeEdit, "opening correction does not refetch the Ordinance registry");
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
        const listReadsBeforeAction = ordinanceListReads;
        delayOrdinanceDetails = true;
        await card.getByRole("button", { name: /^More actions for/ }).click();
        await page.getByRole("menuitem", { name: action, exact: true }).click();
        await card.getByText("Marine protection summary.", { exact: true }).waitFor();
        assert.equal(await card.getByText("Loading ordinance summary…", { exact: true }).count(), 0);
        assert.equal(await card.getAttribute("data-card-identity-check"), "retained");
        const operationDialog = page.getByRole("dialog");
        await operationDialog.getByRole("heading", { name: title, exact: true }).waitFor();
        delayOrdinanceDetails = false;
        assert.equal(ordinanceListReads, listReadsBeforeAction, `opening ${action} does not refetch the Ordinance registry`);
        for (const heading of [
          "A. Ordinance Information",
          "B. Subject / Area Covered",
          "C. Permitted / Allowed Activities",
          "D. Prohibited Activities",
          "E. Restrictions / Conditions",
          "F. Penalties / Fines",
        ]) await operationDialog.getByRole("heading", { name: heading, exact: true }).waitFor();
        for (const label of [
          "Ordinance Number",
          "Ordinance Title",
          "Issuing Body",
          "Adoption Date",
          "Approval Date",
          "Source / Legal Reference",
          "Summary / Purpose",
        ]) await operationDialog.getByLabel(label).waitFor();
        // UX-11B: the new instrument's own enacted and effectivity dates, separate from the relationship's effective date.
        for (const label of ["Enacted Date", "Effectivity Date"]) assert.equal(await operationDialog.getByLabel(label, { exact: true }).isEnabled(), true, `${label} can be entered`);
        await operationDialog.getByLabel(/Legal relationship effective date/).waitFor();
        assert.match(await operationDialog.getByTestId("legal-dates-note").innerText(), /takes precedence over this instrument's effectivity date/);
        const operationArea = operationDialog.getByRole("heading", { name: "B. Subject / Area Covered", exact: true }).locator("..");
        await operationArea.getByText("Test MPA", { exact: true }).last().waitFor();
        await operationArea.getByText("Barangay A", { exact: true }).waitFor();
        await operationArea.getByText("Coastal waters off Barangay A", { exact: true }).waitFor();
        await operationArea.getByText("1.2 ha", { exact: true }).waitFor();
        const actionVerb = title.startsWith("Amend") ? "Amending" : title.startsWith("Replace") ? "Replacing" : "Repealing";
        await operationDialog.getByText(`${actionVerb} Ordinance: ${number} — Ordinance ${number} Title. The legal target is locked.`, { exact: true }).waitFor();
        await operationDialog.getByText("The prior Ordinance’s primary MPA association is inherited and locked for this legal-layer operation.", { exact: true }).waitFor();
        if (title === "Amend Ordinance") {
          // UI-4B: repeated rows have unique names, the scope listbox opens above the dialog, Escape closes only the listbox,
          // Tab reaches the sticky footer, and removing a row hands focus back to a stable control.
          if (process.env.UI4B_SHOTS) await page.screenshot({ path: `${process.env.UI4B_SHOTS}/ordinance-editor-amend-locked-target.png` });
          await operationDialog.getByRole("button", { name: "Add restriction", exact: true }).click();
          await operationDialog.getByRole("group", { name: "Restriction 1", exact: true }).waitFor();
          const scope = operationDialog.getByRole("combobox", { name: "Restriction 1 scope", exact: true });
          await scope.click();
          const option = page.getByRole("option", { name: "Entire MPA", exact: true });
          await option.waitFor();
          const onTop = await option.evaluate((element) => { const box = element.getBoundingClientRect(); return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('[role="option"]') === element; });
          assert.equal(onTop, true, "the scope listbox is above the dialog and clickable");
          await page.keyboard.press("Escape");
          await option.waitFor({ state: "detached" });
          assert.equal(await operationDialog.isVisible(), true, "Escape closed only the listbox, not the dialog");
          await scope.focus();
          let reachedFooter = false;
          for (let step = 0; step < 60 && !reachedFooter; step += 1) {
            await page.keyboard.press("Tab");
            reachedFooter = await page.evaluate(() => Boolean(document.activeElement?.closest('[data-slot="dialog-footer"]')));
          }
          assert.equal(reachedFooter, true, "Tab reaches the sticky footer actions (nothing traps or hides them)");
          await operationDialog.getByRole("button", { name: "Remove restriction 1", exact: true }).click();
          await operationDialog.getByRole("group", { name: "Restriction 1", exact: true }).waitFor({ state: "detached" });
          // The editor hands focus over in the animation frame after the row is removed (the removed row held the focused button, so for that one frame focus is on
          // <body>): the correct "ready" event is that handoff, never the row's detachment. Measured: BODY immediately after the detach, the Add button 0-1 frames later.
          await page.waitForFunction(() => document.activeElement?.tagName === "BUTTON" && document.activeElement.getAttribute("aria-label") === "Add restriction", undefined, { timeout: 5000 });
          assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Add restriction", "focus lands on the Add button after the last row is removed");
        }
        await operationDialog.getByRole("button", { name: "Cancel", exact: true }).click();
        await operationDialog.waitFor({ state: "detached" });
      }
    }

    const listReadsBeforeRegister = ordinanceListReads;
    await page.getByRole("button", { name: "Register Ordinance", exact: true }).click();
    const registerModal = page.getByRole("dialog");
    await registerModal.getByRole("heading", { name: "Register Ordinance", exact: true }).waitFor();
    assert.equal(ordinanceListReads, listReadsBeforeRegister, "opening registration does not refetch the Ordinance registry");
    assert.equal(await page.getByTestId("ordinance-summary-card").first().getAttribute("data-card-identity-check"), "retained");
    await registerModal.getByRole("button", { name: "Cancel", exact: true }).click();
    await registerModal.waitFor({ state: "detached" });

    const listCards = page.getByTestId("ordinance-summary-card");
    const card325 = listCards.first();
    await card325.getByRole("button", { name: "View Details", exact: true }).click();
    const detailDialog = page.getByRole("dialog");
    await detailDialog.getByRole("heading", { name: "Ordinance details", exact: true }).waitFor();
    const deleteButton = detailDialog.getByRole("button", { name: "Delete Ordinance", exact: true });
    await deleteButton.click();
    let deleteDialog = page.getByRole("alertdialog");
    await deleteDialog.getByRole("heading", { name: "Delete Ordinance 325?", exact: true }).waitFor();
    const confirmationModal = page.getByTestId("ordinance-delete-confirmation");
    await confirmationModal.waitFor({ state: "visible" });
    const viewDetailsModal = page.getByTestId("ordinance-view-details");
    assert.equal(await viewDetailsModal.count(), 0, "the details overlay is unmounted while confirmation is open");
    assert.equal(await page.getByRole("dialog").count(), 0, "the details modal is closed while deletion confirmation is open");
    assert.equal(await page.getByRole("alertdialog").count(), 1, "only the delete confirmation is active");
    const confirmationStyle = await confirmationModal.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        display: style.display,
        visibility: style.visibility,
        opacity: Number(style.opacity),
        position: style.position,
        zIndex: style.zIndex,
        x: element.getBoundingClientRect().x,
        y: element.getBoundingClientRect().y,
        width: element.getBoundingClientRect().width,
        height: element.getBoundingClientRect().height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };
    });
    assert.notEqual(confirmationStyle.display, "none");
    assert.equal(confirmationStyle.visibility, "visible");
    assert.ok(confirmationStyle.opacity > 0);
    assert.equal(confirmationStyle.position, "fixed");
    assert.ok(confirmationStyle.width > 0 && confirmationStyle.height > 0);
    assert.ok(confirmationStyle.x >= 0 && confirmationStyle.y >= 0);
    assert.ok(confirmationStyle.x + confirmationStyle.width <= confirmationStyle.viewportWidth);
    assert.ok(confirmationStyle.y + confirmationStyle.height <= confirmationStyle.viewportHeight);
    await deleteDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await detailDialog.getByRole("heading", { name: "Ordinance details", exact: true }).waitFor();
    assert.equal(await detailDialog.getByText("Ordinance 325 Title", { exact: true }).count(), 1);
    assert.equal(await detailDialog.evaluate((dialog) => dialog.contains(document.activeElement)), true);

    await deleteButton.click();
    deleteDialog = page.getByRole("alertdialog");
    await deleteDialog.getByRole("button", { name: "Close delete confirmation", exact: true }).click();
    await detailDialog.getByRole("heading", { name: "Ordinance details", exact: true }).waitFor();
    assert.equal(await page.getByRole("dialog").count(), 1, "closing confirmation restores the details modal");
    assert.equal(await page.getByRole("alertdialog").count(), 0);
    assert.equal(await detailDialog.evaluate((dialog) => dialog.contains(document.activeElement)), true);

    blockDelete = true;
    await deleteButton.click();
    deleteDialog = page.getByRole("alertdialog");
    await deleteDialog.getByRole("combobox", { name: "Reason" }).click();
    await page.getByRole("option", { name: "Duplicate registration", exact: true }).click();
    await deleteDialog.getByLabel("Current Admin password").fill("first-password-for-test");
    await deleteDialog.getByRole("button", { name: "Delete Ordinance", exact: true }).click();

    let blockedDialog = page.getByTestId("ordinance-delete-blocked-confirmation");
    await blockedDialog.getByRole("heading", { name: "Deletion blocked", exact: true }).waitFor();
    assert.equal(await page.getByRole("alertdialog").count(), 1, "only the blocked dialog is active");
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.equal(await blockedDialog.getByLabel("Current Admin password").count(), 0);
    assert.equal(await blockedDialog.getByRole("combobox").count(), 0);
    assert.equal(await blockedDialog.getByRole("button", { name: "Delete Ordinance", exact: true }).count(), 0);
    assert.equal(await blockedDialog.getByRole("button", { name: "Force Delete Entire Record", exact: true }).count(), 0);
    assert.equal(await blockedDialog.getByText("Ordinance 325 Title", { exact: true }).count(), 0);

    await blockedDialog.getByRole("button", { name: "Back", exact: true }).click();
    deleteDialog = page.getByTestId("ordinance-delete-confirmation");
    await deleteDialog.waitFor({ state: "visible" });
    assert.equal(await page.getByRole("alertdialog").count(), 1, "Back restores only the normal delete confirmation");
    assert.equal(await deleteDialog.getByRole("combobox", { name: "Reason" }).innerText(), "Duplicate registration");
    assert.equal(await deleteDialog.getByLabel("Current Admin password").inputValue(), "", "the first password is not preserved");

    await deleteDialog.getByLabel("Current Admin password").fill("first-password-for-test");
    await deleteDialog.getByRole("button", { name: "Delete Ordinance", exact: true }).click();
    blockedDialog = page.getByTestId("ordinance-delete-blocked-confirmation");
    await blockedDialog.getByRole("heading", { name: "Deletion blocked", exact: true }).waitFor();
    await blockedDialog.getByRole("button", { name: "Continue to Force Delete", exact: true }).click();

    const forceDeleteDialog = page.getByTestId("ordinance-force-delete-confirmation");
    await forceDeleteDialog.getByRole("heading", { name: "Force Delete Ordinance 325?", exact: true }).waitFor();
    assert.equal(await page.getByRole("alertdialog").count(), 1, "only the force-delete confirmation is active");
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.equal(await forceDeleteDialog.getByLabel("Current Admin password").inputValue(), "", "force delete requires an independent second password");
    assert.equal(await forceDeleteDialog.getByRole("checkbox").isChecked(), false);
    await forceDeleteDialog.getByText(
      "The following dependencies may be removed or detached as part of this admin-only cleanup:",
      { exact: true },
    ).waitFor();
    await forceDeleteDialog.getByText("MPA associations", { exact: true }).waitFor();
    assert.equal(await forceDeleteDialog.getByRole("button", { name: "Force Delete Entire Record", exact: true }).isDisabled(), true);
    await forceDeleteDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await deleteDialog.waitFor({ state: "visible" });
    assert.equal(await page.getByRole("alertdialog").count(), 1, "closing force confirmation returns to normal delete confirmation");
    await deleteDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await detailDialog.getByRole("heading", { name: "Ordinance details", exact: true }).waitFor();
    await deleteButton.click();
    deleteDialog = page.getByTestId("ordinance-delete-confirmation");
    await deleteDialog.getByRole("combobox", { name: "Reason" }).click();
    await page.getByRole("option", { name: "Duplicate registration", exact: true }).click();
    await deleteDialog.getByLabel("Current Admin password").fill("first-password-for-test");
    await deleteDialog.getByRole("button", { name: "Delete Ordinance", exact: true }).click();
    blockedDialog = page.getByTestId("ordinance-delete-blocked-confirmation");
    await blockedDialog.getByRole("heading", { name: "Deletion blocked", exact: true }).waitFor();
    await blockedDialog.getByRole("button", { name: "Close deletion blocked dialog", exact: true }).click();
    await detailDialog.getByRole("heading", { name: "Ordinance details", exact: true }).waitFor();
    assert.equal(await page.getByRole("alertdialog").count(), 0, "X returns to the details view without stacking dialogs");
    blockDelete = false;

    failDelete = true;
    await deleteButton.click();
    deleteDialog = page.getByRole("alertdialog");
    await deleteDialog.getByRole("combobox", { name: "Reason" }).click();
    await page.getByRole("option", { name: "Duplicate registration", exact: true }).click();
    await deleteDialog.getByLabel("Current Admin password").fill("wrong-password-for-test");
    await deleteDialog.getByRole("button", { name: "Delete Ordinance", exact: true }).click();
    await deleteDialog.getByRole("alert").getByText("The current Admin password is incorrect.", { exact: true }).waitFor();
    assert.equal(await page.getByRole("alertdialog").count(), 1, "a rejected deletion leaves confirmation open");
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.equal(await deleteDialog.getByLabel("Current Admin password").inputValue(), "", "the existing password-clearing policy remains in effect");
    await deleteDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await detailDialog.getByRole("heading", { name: "Ordinance details", exact: true }).waitFor();
    assert.equal(await detailDialog.getByText("Ordinance 325 Title", { exact: true }).count(), 1);

    failDelete = false;
    await deleteButton.click();
    deleteDialog = page.getByRole("alertdialog");
    await deleteDialog.getByRole("combobox", { name: "Reason" }).click();
    await page.getByRole("option", { name: "Duplicate registration", exact: true }).click();
    await deleteDialog.getByLabel("Current Admin password").fill("valid-password-for-test");
    await deleteDialog.getByRole("button", { name: "Delete Ordinance", exact: true }).click();
    await deleteDialog.waitFor({ state: "detached" });
    await page.getByRole("heading", { name: "Legal Ordinances Repository", exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="ordinance-summary-card"]').length === 1);
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Legal Ordinances Repository");
    assert.equal(await page.getByRole("heading", { name: "Ordinance 325 Title", exact: true }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Ordinance 345 Title", exact: true }).count(), 1);
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.equal(await page.getByRole("alertdialog").count(), 0);

    failMpaReads = true;
    await page.reload();
    await page.getByRole("heading", { name: "Legal Ordinances Repository", exact: true }).waitFor();
    await page.getByRole("button", { name: "Register Ordinance", exact: true }).click();
    const failedMpaDialog = page.getByRole("dialog");
    await failedMpaDialog.getByRole("alert").getByText("Unable to load existing MPAs.", { exact: true }).waitFor();
    failMpaReads = false;
    await failedMpaDialog.getByRole("button", { name: "Retry loading MPAs", exact: true }).click();
    const retryMpaSelector = failedMpaDialog.getByRole("combobox", { name: "Related MPA" });
    await page.waitForFunction(() => {
      const selector = document.querySelector('[aria-label="Related MPA"]');
      return selector instanceof HTMLButtonElement && !selector.disabled;
    });
    await retryMpaSelector.click();
    await page.getByRole("option", { name: "Test MPA", exact: true }).waitFor();
    await page.getByRole("option", { name: "None", exact: true }).click();
    await failedMpaDialog.getByRole("button", { name: "Cancel", exact: true }).click();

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
