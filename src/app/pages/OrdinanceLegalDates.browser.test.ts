import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * UX-11B, with a mocked API: the four ordinance legal dates (Adoption, Approval, Enacted, Effectivity) are shown separately in the
 * details (historical role names and differing recorded dates included, never merged), can be entered when registering an ordinance or a
 * new legal instrument (Admin and Staff), are sent as entered (blank as null, none copied from another), stay separate from the legal
 * relationship's effective date, and are not changed by a correction. Write requests are refused by the mock after being recorded, so
 * the tests check exactly what each workflow sends.
 */

interface Sent { method: string; path: string; body: Record<string, unknown> }

const MPA = {
  id: "mpa-one", name: "Reef One Sanctuary", short_name: null, municipality: "Puerto Princesa City", province: "Palawan", mpa_type: "marine sanctuary", sitio: null,
  barangay: "Tagburos", declared_area_ha: "10.2500", status: "active", date_established: "2004-06-15", archived: false, archived_at: null, component_count: 0,
  location_description: null, public_description: null, public_history: null, archive_reason: null, primary_ordinance_status: "available", primary_ordinance: null,
};
const SUMMARY = { ordinance_id: "ord-100", ordinance_number: "100", title: "Dated Reefs Ordinance", issuing_body: "City Council", legal_status: "active", lifecycle_status: "active", date_enacted: "2007-01-10", effectivity_date: "2007-06-01" };
const DETAIL = {
  ...SUMMARY, summary: "Legal dates under test.", source_reference: "Ordinance 100", retired_at: null, retirement_reason: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
  // a historical role name for adoption, and two DIFFERENT recorded approval dates (one under a historical role name)
  date_roles: [
    { date_role: "adopted", date_value: "2007-01-05" },
    { date_role: "approval", date_value: "2007-01-20" },
    { date_role: "mayor_approved", date_value: "2007-01-22" },
  ],
  linked_mpas: [{ mpa: { mpa_id: "mpa-one", name: "Reef One Sanctuary", status: "active", archived_at: null }, relationship_scope: "primary", is_primary: true }],
  relationship_summary: { incoming: 0, outgoing: 0 },
  legal_resolution: { "mpa-one": { state: "current", current_ordinance_id: "ord-100", latest_amendment_context: null, candidate_ordinance_ids: ["ord-100"] } },
};

async function withServer(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn(browser, `http://127.0.0.1:${address.port}`); } finally { await browser.close(); await vite.close(); }
}

/** A pending Staff correction of Ordinance 100's effectivity date (Admin approval tests). */
const DATES_REQUEST = {
  approval_request_id: "req-dates", request_type: "ordinance", action: "update", status: "pending", requester_id: "staff-1", requester_name: "Field Staff",
  reviewer_id: null, reviewer_name: null, target_mpa_id: null, target_mpa_name: null, target_spatial_component_id: null, target_component_name: null,
  target_boundary_version_id: null, target_boundary: null, target_ordinance_id: "ord-100", target_ordinance_number: "100", proposal_label: null,
  result_mpa_id: null, result_spatial_component_id: null, result_boundary_version_id: null, result_ordinance_id: null,
  reason: "The gazette shows a later effectivity.", rejection_reason: null, decision_note: null, submitted_at: "2026-12-01T00:00:00Z", reviewed_at: null,
};
const DATES_PAYLOAD = { correction_reason: "Gazette shows a later effectivity.", source_reference: "City Gazette 2026, p. 9", metadata: { effectivity_date: "2027-01-01" }, legal_impact_confirmation: "staff-ack" };
const DATES_PREVIOUS = {
  ordinance: { ordinance_id: "ord-100", ordinance_number: "100", title: "Dated Reefs Ordinance", effectivity_date: "2007-06-01" },
  rules: [], sections: [], mpa_links: [{ mpa_id: "mpa-one", relationship_scope: "primary", is_primary: true }], relationships: [], source_documents: [],
};

async function open(browser: Browser, base: string, role: "Admin" | "Staff", options: { width?: number; theme?: "dark" | "light"; approvals?: boolean } = {}) {
  const width = options.width ?? 1440;
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 1024 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "legal-dates-refresh");
  const page = await context.newPage();
  const sent: Sent[] = [];
  let approvals = 0;
  await page.route("https://*tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let status = 200;
    let response: unknown = { detail: "Not found." };
    if (method !== "GET" && !p.includes("/auth/")) {
      const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
      sent.push({ method, path: p, body });
      const issue = (status: number, code: string, detail: string, issueContext: Record<string, unknown>) =>
        route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ code: "legal_validation_error", detail, issues: [{ code, detail, context: issueContext }] }) });
      if (p === "/api/v1/ordinances/ord-100/corrections/") {
        // As the server's legal-date safeguard answers: an invalid date is refused; a valid date change needs a confirmation.
        const metadata = (body.metadata ?? {}) as Record<string, unknown>;
        if (metadata.effectivity_date === "2006-01-01") {
          return issue(400, "legal_date_correction_conflict", "This correction would make the recorded legal history inconsistent, so it cannot be saved: the amendment by Ordinance 101 would take effect before this ordinance's own date.", { violations: [] });
        }
        if (("date_enacted" in metadata || "effectivity_date" in metadata) && !body.legal_impact_confirmation) {
          return issue(400, "legal_impact_confirmation_required", "This correction changes calculated legal standing.", {
            confirmation: "impact-1", reassessed: false,
            impacts: [{ kind: "legal_standing", summary: "MPA Reef One Sanctuary as of 2026-12-02: current (Ordinance 100) → amended (Ordinance 100)." }],
          });
        }
      }
      if (p === "/api/v1/approvals/" && method === "POST") {
        const proposed = (body.proposed_payload ?? {}) as Record<string, unknown>;
        const metadata = (proposed.metadata ?? {}) as Record<string, unknown>;
        if (body.action === "update" && "effectivity_date" in metadata && !proposed.legal_impact_confirmation) {
          return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ code: "approval_request_conflict", detail: "Impact.", issues: [{ code: "legal_impact_confirmation_required", detail: "This correction changes calculated legal standing.", context: { confirmation: "staff-fp", reassessed: false, impacts: [{ summary: "Ordinance 100 becomes not yet effective; public ordinance information for its MPAs may change." }] } }] }) });
        }
      }
      if (p === "/api/v1/approvals/req-dates/approve/") {
        approvals += 1;
        if (approvals === 1) return issue(400, "legal_impact_confirmation_required", "Approving changes legal standing.", { confirmation: "tok-A", reassessed: false, impacts: [{ summary: "MPA Reef One Sanctuary as of 2026-12-02: current (Ordinance 100) → none." }] });
        if (approvals === 2) return issue(400, "legal_impact_confirmation_required", "The impact changed.", { confirmation: "tok-B", reassessed: true, impacts: [{ summary: "MPA Reef One Sanctuary as of 2026-12-02: current (Ordinance 100) → none." }, { summary: "Ordinance 100 becomes not yet effective; public ordinance information for its MPAs may change." }] });
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...DATES_REQUEST, status: "approved", reviewer_id: "admin-1", reviewer_name: "Test Admin", reviewed_at: "2026-12-02T00:00:00Z" }) });
      }
      // Recorded, then refused: the form stays open and nothing changes.
      return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ detail: "Recorded by the test." }) });
    }
    if (p.endsWith("/auth/refresh/")) response = { access: "a", refresh: "legal-dates-refresh" };
    else if (p.endsWith("/auth/me/")) response = { id: role === "Admin" ? "admin-1" : "staff-1", email: "user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) response = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/approvals/") response = list(options.approvals ? [DATES_REQUEST] : []);
    else if (p === "/api/v1/approvals/req-dates/") response = { ...DATES_REQUEST, proposed_payload: DATES_PAYLOAD, previous_snapshot: DATES_PREVIOUS, approved_snapshot: null };
    else if (p === "/api/v1/mpas/") response = list([MPA]);
    else if (p === "/api/v1/mpas/mpa-one/") response = MPA;
    else if (p === "/api/v1/ordinances/") response = list([SUMMARY]);
    else if (p === "/api/v1/ordinances/ord-100/") response = DETAIL;
    else if (p === "/api/v1/ordinances/ord-100/rules/" || p === "/api/v1/ordinances/ord-100/relationships/" || p.endsWith("/components/") || p === "/api/v1/ecosystems/") response = list([]);
    else if (p === "/api/v1/ordinances/ord-100/source-documents/") response = { results: [] };
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(response) });
  });
  await page.goto(`${base}${options.approvals ? "/dashboard/admin-approvals" : "/dashboard/ordinances"}`);
  await page.locator("main").waitFor();
  if (!options.approvals) await page.getByRole("heading", { name: "100", exact: true }).waitFor();
  return { page, context, sent };
}

const sectionA = (dialog: Locator) => dialog.getByRole("heading", { name: "A. Ordinance Information", exact: true }).locator("..");
/** A read-only date's text in Section A. */
const shownDate = (dialog: Locator, label: string) => sectionA(dialog).getByText(label, { exact: true }).locator("xpath=following-sibling::p[1]").innerText();

async function fillIdentity(dialog: Locator, number: string) {
  await dialog.getByLabel(/Ordinance Number/).fill(number);
  await dialog.getByLabel(/Ordinance Title/).fill(`Instrument ${number}`);
  await dialog.getByLabel("Issuing Body").fill("City Council");
}

test("details show all four legal dates; historical role names and differing recorded dates are named, never merged", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin");
    await page.getByText("Enacted: 2007-01-10", { exact: true }).waitFor();
    await page.getByRole("button", { name: "View Details" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Ordinance details" });
    await dialog.waitFor();
    assert.equal(await shownDate(dialog, "Adoption Date"), "2007-01-05 (recorded as “adopted”)");
    assert.equal(await shownDate(dialog, "Approval Date"), "2007-01-20; 2007-01-22 (recorded as “mayor_approved”) — the recorded dates differ");
    assert.equal(await shownDate(dialog, "Enacted Date"), "2007-01-10", "the same enacted date as the repository card");
    assert.equal(await shownDate(dialog, "Effectivity Date"), "2007-06-01");
    assert.deepEqual(sent, []);
    await context.close();
  });
});

test("Admin registration sends the entered dates as entered: blank is null and no date stands in for another", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin");
    await page.getByRole("button", { name: "Register Ordinance", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Register Ordinance" });
    await dialog.waitFor();
    await fillIdentity(dialog, "200");
    await dialog.getByLabel("Adoption Date", { exact: true }).fill("2020-03-02");
    await dialog.getByLabel("Enacted Date", { exact: true }).fill("2020-03-05");
    assert.match(await dialog.getByTestId("legal-dates-note").innerText(), /separate legal fact; leave a date blank/);
    await dialog.getByRole("button", { name: "Register Ordinance", exact: true }).click();
    await dialog.getByText(/Recorded by the test/).first().waitFor();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].path, "/api/v1/ordinances/");
    const metadata = sent[0].body.metadata as Record<string, unknown>;
    assert.equal(metadata.date_enacted, "2020-03-05");
    assert.equal(metadata.effectivity_date, null, "a blank effectivity date is null, not another date");
    assert.deepEqual(sent[0].body.date_roles, [{ date_role: "adoption", date_value: "2020-03-02" }], "approval left blank is not sent");
    await context.close();
  });
});

test("Staff new-ordinance proposals carry the enacted and effectivity dates for Admin approval", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff");
    await page.getByRole("button", { name: "Propose Ordinance" }).click();
    const dialog = page.getByRole("dialog", { name: "Propose new Ordinance" });
    await dialog.waitFor();
    await fillIdentity(dialog, "201");
    await dialog.getByLabel("Enacted Date", { exact: true }).fill("2021-07-01");
    await dialog.getByLabel("Effectivity Date", { exact: true }).fill("2021-08-01");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await page.waitForFunction(() => document.body.innerText.includes("Recorded by the test"));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].path, "/api/v1/approvals/");
    assert.equal(sent[0].body.request_type, "ordinance");
    const metadata = (sent[0].body.proposed_payload as Record<string, unknown>).metadata as Record<string, unknown>;
    assert.deepEqual([metadata.date_enacted, metadata.effectivity_date], ["2021-07-01", "2021-08-01"]);
    await context.close();
  });
});

test("an amendment sends the new instrument's own dates separately from the legal relationship's effective date", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin");
    await page.getByRole("button", { name: "More actions for Ordinance 100" }).click();
    await page.getByRole("menuitem", { name: "Amend Ordinance" }).click();
    const dialog = page.getByRole("dialog", { name: "Amend Ordinance" });
    await dialog.waitFor();
    for (const label of ["Enacted Date", "Effectivity Date"]) assert.equal(await dialog.getByLabel(label, { exact: true }).inputValue(), "", `${label} starts empty (nothing copied from the target)`);
    await fillIdentity(dialog, "300");
    await dialog.getByLabel("Enacted Date", { exact: true }).fill("2024-01-15");
    await dialog.getByLabel("Effectivity Date", { exact: true }).fill("2024-02-01");
    await dialog.getByLabel(/Legal relationship effective date/).fill("2024-03-01");
    await dialog.getByRole("button", { name: "Amend Ordinance", exact: true }).click();
    await dialog.getByText(/Recorded by the test/).first().waitFor();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].path, "/api/v1/ordinances/ord-100/amendments/");
    const metadata = sent[0].body.metadata as Record<string, unknown>;
    assert.deepEqual([metadata.date_enacted, metadata.effectivity_date], ["2024-01-15", "2024-02-01"]);
    assert.equal(sent[0].body.effective_date, "2024-03-01", "the relationship's effective date is its own field");
    await context.close();
  });
});

test("a correction edits the enacted and effectivity dates (changed only, clearing as null); adoption and approval stay read-only", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin");
    await page.getByRole("button", { name: "More actions for Ordinance 100" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    const dialog = page.getByRole("dialog", { name: "Correct Ordinance record" });
    await dialog.waitFor();
    for (const label of ["Adoption Date", "Approval Date"]) assert.equal(await dialog.getByLabel(label, { exact: true }).isDisabled(), true, `${label} stays read-only`);
    for (const label of ["Enacted Date", "Effectivity Date"]) assert.equal(await dialog.getByLabel(label, { exact: true }).isEnabled(), true, `${label} can be corrected`);
    assert.equal(await dialog.getByLabel("Enacted Date", { exact: true }).inputValue(), "2007-01-10", "the recorded enacted date is loaded");
    assert.equal(await dialog.getByLabel("Effectivity Date", { exact: true }).inputValue(), "2007-06-01");
    // differing recorded approval dates: no single value is put in the field; the recorded dates are stated beside it
    assert.equal(await dialog.getByLabel("Approval Date", { exact: true }).inputValue(), "");
    assert.match(await dialog.locator("#ordinance-editor-approval-date-recorded").innerText(), /^Recorded: 2007-01-20; 2007-01-22 .*differ/);
    assert.match(await dialog.getByTestId("legal-dates-correction-note").innerText(), /can change legal ordering, scheduled legal changes and public ordinance information[\s\S]*must be confirmed/);
    const save = dialog.getByRole("button", { name: "Save Correction" });
    await dialog.getByLabel("Reason for correction").fill("Checked against the city gazette.");

    // 1. An unrelated correction sends no date.
    await dialog.getByLabel(/Ordinance Title/).fill("Dated Reefs Ordinance (corrected title)");
    await save.click();
    await page.waitForFunction(() => document.body.innerText.includes("Recorded by the test"));
    assert.deepEqual(sent.at(-1)!.body.metadata, { title: "Dated Reefs Ordinance (corrected title)" });

    // 2. Clearing the enacted date: the server asks for a confirmation; cancelling it saves nothing and keeps the entry.
    await dialog.getByLabel("Enacted Date", { exact: true }).fill("");
    await save.click();
    const prompt = page.getByRole("dialog", { name: "Confirm the change in legal standing" });
    await prompt.waitFor();
    assert.match(await prompt.getByRole("list", { name: "Changes to review" }).innerText(), /MPA Reef One Sanctuary as of 2026-12-02: current \(Ordinance 100\) → amended/);
    assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], "confirmation dialog: axe");
    const attempts = sent.length;
    await prompt.getByRole("button", { name: "Cancel" }).click();
    await dialog.getByText("Cancelled before anything was saved.").first().waitFor();
    assert.equal(sent.length, attempts, "cancelling the confirmation sends nothing more");
    assert.equal(await dialog.getByLabel("Enacted Date", { exact: true }).inputValue(), "", "the entry is kept");

    // 3. Confirming resends the same correction with the server's confirmation; clearing is sent as null, the unchanged effectivity date is omitted.
    await save.click();
    await prompt.waitFor();
    await prompt.getByRole("button", { name: "Confirm and save the correction" }).click();
    await dialog.getByText(/Recorded by the test/).first().waitFor();
    const confirmed = sent.at(-1)!;
    assert.equal(confirmed.body.legal_impact_confirmation, "impact-1");
    assert.equal((confirmed.body.metadata as Record<string, unknown>).date_enacted, null);
    assert.equal("effectivity_date" in (confirmed.body.metadata as Record<string, unknown>), false, "an unchanged date is omitted");

    // 4. An invalid date is refused with the server's reason; no confirmation is offered and the entry is kept.
    await dialog.getByLabel("Enacted Date", { exact: true }).fill("2007-01-10");
    await dialog.getByLabel("Effectivity Date", { exact: true }).fill("2006-01-01");
    await save.click();
    await dialog.getByText(/would make the recorded legal history inconsistent/).first().waitFor();
    assert.equal(await page.getByRole("dialog", { name: "Confirm the change in legal standing" }).count(), 0, "an invalid correction cannot be confirmed");
    assert.equal(await dialog.getByLabel("Effectivity Date", { exact: true }).inputValue(), "2006-01-01");
    assert.equal(sent.at(-1)!.body.legal_impact_confirmation, undefined);
    await context.close();
  });
});

test("a Staff correction proposal acknowledges the reported impact before it is submitted for Admin review", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff");
    await page.getByRole("button", { name: "More actions for Ordinance 100" }).click();
    await page.getByRole("menuitem", { name: "Propose correction" }).click();
    const dialog = page.getByRole("dialog", { name: "Propose Ordinance correction" });
    await dialog.waitFor();
    for (const label of ["Adoption Date", "Approval Date"]) assert.equal(await dialog.getByLabel(label, { exact: true }).isDisabled(), true);
    await dialog.getByLabel("Effectivity Date", { exact: true }).fill("2027-01-01");
    await dialog.getByLabel("Reason for correction").fill("The gazette shows a later effectivity.");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    const prompt = page.getByRole("dialog", { name: "Confirm the change in legal standing" });
    await prompt.waitFor();
    await prompt.getByRole("button", { name: "Confirm and save the correction" }).click();
    await page.waitForFunction(() => document.body.innerText.includes("Recorded by the test"));
    const proposals = sent.filter((item) => item.path === "/api/v1/approvals/");
    assert.equal(proposals.length, 2);
    const first = proposals[0].body.proposed_payload as Record<string, unknown>;
    const second = proposals[1].body.proposed_payload as Record<string, unknown>;
    assert.deepEqual(first.metadata, { effectivity_date: "2027-01-01" }, "only the changed date is proposed");
    assert.equal(second.legal_impact_confirmation, "staff-fp", "the Staff acknowledgement travels with the proposal");
    assert.equal(sent.filter((item) => item.path.includes("/corrections/")).length, 0, "Staff never correct directly");
    await context.close();
  });
});

test("Admin approval of a Staff date correction needs the reviewer's own confirmation of the current impact", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin", { approvals: true });
    const row = page.locator("main li").filter({ has: page.getByRole("heading", { name: "Ordinance 100", exact: true }) });
    await row.getByRole("button", { name: "Review details" }).click();
    const details = page.getByRole("dialog", { name: "Backend approval request" });
    await details.waitFor();
    await details.getByRole("button", { name: /^Approve/ }).click();
    const decision = page.getByRole("dialog", { name: /^Approve/ });
    await decision.waitFor();
    await decision.getByRole("button", { name: "Confirm approval" }).click();
    const impact = decision.getByTestId("legal-impact-confirmation");
    await impact.waitFor();
    assert.match(await impact.innerText(), /MPA Reef One Sanctuary as of 2026-12-02: current \(Ordinance 100\) → none/);
    assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], "approval impact: axe");
    const confirmButton = decision.getByRole("button", { name: "Confirm approval and legal-standing change" });
    assert.equal(await confirmButton.isDisabled(), true, "the reviewer must confirm first");
    assert.equal("legal_impact_confirmation" in sent[0].body, false, "the Staff acknowledgement is never sent as the reviewer's confirmation");
    await decision.getByLabel("I have reviewed this change in legal standing and confirm the correction.").check();
    await confirmButton.click();
    // the impact changed meanwhile: the server reassessed it, nothing was approved, and the current impact must be confirmed again
    await impact.getByText(/changed since it was assessed/).waitFor();
    assert.match(await impact.innerText(), /becomes not yet effective/);
    assert.equal(await decision.getByLabel("I have reviewed this change in legal standing and confirm the correction.").isChecked(), false);
    assert.equal(sent[1].body.legal_impact_confirmation, "tok-A");
    await decision.getByLabel("I have reviewed this change in legal standing and confirm the correction.").check();
    await confirmButton.click();
    await page.getByText("Approval recorded by the backend.").waitFor();
    assert.equal(sent.length, 3);
    assert.equal(sent[2].body.legal_impact_confirmation, "tok-B", "only the confirmation of the current impact is accepted");
    await context.close();
  });
});

test("phone and desktop, Dark and Light: the legal dates fit, stay labelled and pass axe in details and registration", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [width, theme] of [[390, "dark"], [390, "light"], [1440, "dark"], [1440, "light"]] as const) {
      const { page, context } = await open(browser, base, "Admin", { width, theme });
      const label = `${width}px ${theme}`;
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await page.getByRole("button", { name: "View Details" }).first().click();
      const details = page.getByRole("dialog", { name: "Ordinance details" });
      await details.waitFor();
      await sectionA(details).scrollIntoViewIfNeeded();
      assert.ok(await overflow() <= 0, `${label} details: no horizontal overflow`);
      assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], `${label} details: axe`);
      await page.keyboard.press("Escape");
      await details.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Register Ordinance", exact: true }).click();
      const register = page.getByRole("dialog", { name: "Register Ordinance" });
      await register.waitFor();
      await register.getByLabel("Effectivity Date", { exact: true }).scrollIntoViewIfNeeded();
      assert.ok(await overflow() <= 0, `${label} register: no horizontal overflow`);
      assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], `${label} register: axe`);
      await context.close();
    }
  });
});

// Guided validation (lib/guidedValidation): a blocked save marks every invalid field, focuses the first and sends nothing.
const invalidIds = (scope: Locator) => scope.evaluate((root) => [...root.querySelectorAll('[aria-invalid="true"]')].map((element) => element.id));
async function guidedTo(page: Page, id: string) {
  await page.waitForFunction((expected) => document.activeElement?.id === expected, id, { timeout: 10_000 });
  await page.waitForTimeout(700);
  const inView = await page.evaluate(() => {
    const rect = (document.activeElement as HTMLElement).getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= window.innerHeight;
  });
  assert.equal(inView, true, `${id} is scrolled into view`);
}

test("guided validation: registration marks number, title and issuing body; the first is focused; blank dates stay optional", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin", { theme: "light" });
    await page.getByRole("button", { name: "Register Ordinance", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Register Ordinance" });
    await dialog.waitFor();
    await page.waitForTimeout(500);
    assert.deepEqual(await invalidIds(dialog), [], "an untouched form shows no field errors");
    await dialog.getByRole("button", { name: "Register Ordinance", exact: true }).click();
    await guidedTo(page, "ordinance-editor-number");
    assert.deepEqual(await invalidIds(dialog), ["ordinance-editor-number", "ordinance-editor-title", "ordinance-editor-issuing-body"]);
    assert.equal(await dialog.locator("#ordinance-editor-title-error").innerText(), "Ordinance Title is required.");
    assert.equal(await dialog.getByTestId("ordinance-save-error").innerText(), "Ordinance number, title and issuing body are required.", "the general message stays");
    assert.deepEqual(await scanAccessibility(page, { include: '[role="dialog"]' }), [], "axe (Light) with errors shown");
    await dialog.getByLabel(/Ordinance Number/).fill("501");
    assert.deepEqual(await invalidIds(dialog), ["ordinance-editor-title", "ordinance-editor-issuing-body"], "the corrected field clears");
    assert.equal(sent.length, 0, "a blocked registration sends nothing");
    await fillIdentity(dialog, "501");
    assert.deepEqual(await invalidIds(dialog), []);
    await dialog.getByRole("button", { name: "Register Ordinance", exact: true }).click();
    await dialog.getByText(/Recorded by the test/).first().waitFor();
    assert.equal(sent.length, 1, "the valid registration (dates left blank) is sent");
    assert.equal(sent[0].path, "/api/v1/ordinances/");
    await context.close();
  });
});

test("guided validation: a correction without a title, reason or source marks each and focuses the first in form order", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin");
    await page.getByRole("button", { name: "More actions for Ordinance 100" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    const dialog = page.getByRole("dialog", { name: "Correct Ordinance record" });
    await dialog.waitFor();
    await page.waitForTimeout(500);
    await dialog.getByLabel(/Ordinance Title/).fill("");
    await dialog.getByLabel("Source / Legal Reference").fill("");
    await dialog.getByRole("button", { name: "Save Correction" }).click();
    await guidedTo(page, "ordinance-editor-title");
    assert.deepEqual(await invalidIds(dialog), ["ordinance-editor-title", "ordinance-related-legal-reference", "ordinance-correction-reason"]);
    assert.equal(await dialog.locator("#ordinance-correction-reason-error").innerText(), "Enter the reason for this correction.");
    await dialog.getByLabel(/Ordinance Title/).fill("Corrected title");
    await dialog.getByLabel("Source / Legal Reference").fill("City Gazette 2026, p. 9");
    assert.deepEqual(await invalidIds(dialog), ["ordinance-correction-reason"]);
    await dialog.getByRole("button", { name: "Save Correction" }).click();
    await guidedTo(page, "ordinance-correction-reason");
    assert.equal(await dialog.getByLabel(/Ordinance Title/).inputValue(), "Corrected title", "values are kept");
    assert.equal(sent.length, 0, "a blocked correction sends nothing");
    await context.close();
  });
});
