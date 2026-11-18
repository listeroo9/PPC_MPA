import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * B8c Admin review of Staff-proposed ordinance legal lifecycle operations (amend, replace, repeal), API mocked. Covers what the
 * reviewer sees (operation, target, unverified citation, current legal standing, expected result by MPA, scheduled events, warnings),
 * that approval sends no verification, and stale / refused / rejected decisions, in both themes and at phone width.
 */

const summary = (id: string, action: string, label: string, extra: Record<string, unknown> = {}) => ({
  approval_request_id: id, request_type: "ordinance", action, status: "pending", requester_id: "staff-1", requester_name: "Field Staff",
  reviewer_id: null, reviewer_name: null, target_mpa_id: null, target_mpa_name: null, target_spatial_component_id: null, target_component_name: null,
  target_boundary_version_id: null, target_boundary: null, target_ordinance_id: "ord-100", target_ordinance_number: "ORD-100", proposal_label: label,
  result_mpa_id: null, result_spatial_component_id: null, result_boundary_version_id: null, result_ordinance_id: null,
  reason: "Legal instrument enacted.", rejection_reason: null, decision_note: null, submitted_at: "2026-11-09T00:00:00Z", reviewed_at: null, ...extra,
});

const payload = (number: string, effective: string) => ({
  metadata: { ordinance_number: number, title: `Instrument ${number}`, issuing_body: "City Council", date_enacted: "2023-12-01", source_reference: "Ordinance No. 101, Series of 2023, Section 4" },
  mpa_associations: [{ mpa_id: "mpa-1", relationship_scope: "applicable", is_primary: false }],
  effective_date: effective, relationship_note: "Proposed by Staff.",
  rules: [{ rule_type: "prohibited", rule_label: "No anchoring", description: "Anchoring is prohibited.", scope_type: "entire_mpa" }],
});

const snapshot = {
  target: { ordinance: { ordinance_id: "ord-100", ordinance_number: "ORD-100", title: "Sanctuary Act", issuing_body: "City Council", date_enacted: "2020-01-01", effectivity_date: "2020-02-01", legal_status: "active", lifecycle_status: "active" } },
  legal_graph: { relationships: [], ordinances: [] },
};

const REQUESTS: Record<string, { summary: Record<string, unknown>; payload: unknown }> = {
  "req-replace": { summary: summary("req-replace", "replace", "Replacement of Ordinance ORD-100 by Ordinance ORD-200"), payload: payload("ORD-200", "2024-01-01") },
  "req-repeal": { summary: summary("req-repeal", "repeal", "Repeal of Ordinance ORD-100 by Ordinance ORD-300"), payload: payload("ORD-300", "2099-05-01") },
  "req-amend": { summary: summary("req-amend", "amend", "Amendment of Ordinance ORD-100 by Ordinance ORD-400"), payload: payload("ORD-400", "2024-02-01") },
};

const LIVE = {
  ordinance_id: "ord-100", ordinance_number: "ORD-100", title: "Sanctuary Act", issuing_body: "City Council", legal_status: "active", lifecycle_status: "active",
  date_enacted: "2020-01-01", effectivity_date: "2020-02-01", summary: null, source_reference: null, retired_at: null, retirement_reason: null,
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", relationship_summary: { incoming: 0, outgoing: 0 },
  linked_mpas: [
    { mpa: { mpa_id: "mpa-1", name: "MPA One", status: "active", archived_at: null }, relationship_scope: "primary", is_primary: true },
    { mpa: { mpa_id: "mpa-2", name: "MPA Two", status: "active", archived_at: null }, relationship_scope: "primary", is_primary: false },
  ],
  legal_resolution: {
    "mpa-1": { state: "current", current_ordinance_id: "ord-100", latest_amendment_context: null, candidate_ordinance_ids: ["ord-100"] },
    "mpa-2": { state: "current", current_ordinance_id: "ord-100", latest_amendment_context: null, candidate_ordinance_ids: ["ord-100"] },
  },
  legal_effect: {
    state: "no_effect", as_of: "2026-06-01", ambiguity_reason: null, scheduled_incoming_count: 1, next_transition_date: "2099-01-01",
    recorded_status: "active", recorded_status_consistent: true, mpa_scope: null, linked_mpa_count: null,
    effects: [{ relationship_id: "r1", relationship_type: "amends", direction: "incoming", status: "scheduled", effective_date: "2099-01-01", other_ordinance: { ordinance_id: "o9", ordinance_number: "ORD-9", title: "Later" } }],
  },
  mpa_legal_standing: [
    { mpa_id: "mpa-1", mpa_name: "MPA One", relationship_scope: "primary", is_primary: true, state: "current", is_current_ordinance: true, current_ordinance: { ordinance_id: "ord-100", ordinance_number: "ORD-100", title: "Sanctuary Act" }, ambiguity_reason: null, scheduled_count: 1 },
    { mpa_id: "mpa-2", mpa_name: "MPA Two", relationship_scope: "primary", is_primary: false, state: "current", is_current_ordinance: true, current_ordinance: { ordinance_id: "ord-100", ordinance_number: "ORD-100", title: "Sanctuary Act" }, ambiguity_reason: null, scheduled_count: 0 },
  ],
};

interface Decision { id: string; kind: "approve" | "reject"; body: Record<string, unknown> }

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

async function openApprovals(browser: Browser, base: string, options: { width?: number; theme?: "dark" | "light"; liveFails?: boolean } = {}) {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1280, height: 900 }, hasTouch: (options.width ?? 1280) < 1024 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "admin-legal-refresh");
  const page = await context.newPage();
  const decisions: Decision[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let status = 200;
    let body: unknown;
    const detailMatch = path.match(/\/approvals\/([^/]+)\/$/);
    const decisionMatch = path.match(/\/approvals\/([^/]+)\/(approve|reject)\/$/);
    if (path.endsWith("/auth/refresh/")) body = { access: "a", refresh: "admin-legal-refresh" };
    else if (path.endsWith("/auth/me/")) body = { id: "admin-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (path.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (path.endsWith("/approvals/")) body = list(Object.values(REQUESTS).map((item) => item.summary));
    else if (decisionMatch) {
      const [, id, kind] = decisionMatch;
      const sent = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
      decisions.push({ id, kind: kind as Decision["kind"], body: sent });
      const refuse = (httpStatus: number, code: string, detail: string, context: Record<string, unknown> = {}) => {
        status = httpStatus;
        body = { code: "approval_request_conflict", detail, issues: [{ code, detail, context }] };
      };
      if (kind === "approve" && id === "req-repeal") {
        refuse(400, "legal_outcome_ambiguous", "This repeal would leave the legal outcome ambiguous for an affected MPA or for the target ordinance, so it cannot be proposed or approved. Resolve the conflicting legal relationships first.");
      } else if (kind === "approve" && id === "req-amend") {
        refuse(409, "stale_proposal", "The record changed after this proposal was submitted.", { changed_fields: ["target", "legal_graph"] });
      } else {
        body = { ...REQUESTS[id].summary, status: kind === "approve" ? "approved" : "rejected", reviewer_id: "admin-1", reviewer_name: "Test Admin", reviewed_at: "2026-11-10T00:00:00Z", result_ordinance_id: kind === "approve" ? "ord-new" : null, rejection_reason: kind === "reject" ? String(sent.reason ?? "") : null };
      }
    } else if (detailMatch && REQUESTS[detailMatch[1]]) {
      const item = REQUESTS[detailMatch[1]];
      body = { ...item.summary, proposed_payload: item.payload, previous_snapshot: snapshot, approved_snapshot: null };
    } else if (path === "/api/v1/ordinances/ord-100/") {
      if (options.liveFails) { status = 500; body = { detail: "boom" }; } else body = LIVE;
    } else if (path.endsWith("/mpas/")) body = list([]);
    else { status = 404; body = { detail: "Not found." }; }
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/dashboard/admin-approvals`);
  await page.locator("main").waitFor();
  await page.getByRole("heading", { name: "Replacement of Ordinance ORD-100 by Ordinance ORD-200", exact: true }).waitFor();
  return { page, context, decisions };
}

async function openDetail(page: Page, title: string) {
  await page.locator("main li").filter({ has: page.getByRole("heading", { name: title, exact: true }) }).getByRole("button", { name: "Review details" }).click();
  const dialog = page.getByRole("dialog", { name: "Backend approval request" });
  await dialog.waitFor();
  await dialog.getByRole("heading", { name: title, exact: true }).waitFor();
  return dialog;
}

async function startApproval(page: Page) {
  await page.getByRole("dialog", { name: "Backend approval request" }).getByRole("button", { name: /^Approve/ }).click();
  const decision = page.getByRole("dialog", { name: /^Approve/ });
  await decision.waitFor();
  return decision;
}

const noAxe = async (page: Page, label: string) => {
  const found = await scanAccessibility(page, { include: "[role='dialog']" });
  assert.deepEqual(found.map((finding) => `${finding.id}: ${finding.help}`), [], `${label}: accessibility`);
};

test("legal lifecycle requests are labelled, decidable, and offer no quick decision", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await openApprovals(browser, base);
    const main = page.locator("main");
    for (const label of ["Ordinance amendment", "Ordinance replacement", "Ordinance repeal"]) assert.equal(await main.getByText(label, { exact: true }).count(), 1, label);
    assert.equal(await main.getByText("Unsupported action").count(), 0, "supported operations are not marked unsupported");
    assert.equal(await main.getByText("Review the proposed changes before deciding").count(), 3);
    const row = main.locator("li").filter({ has: page.getByRole("heading", { name: "Replacement of Ordinance ORD-100 by Ordinance ORD-200", exact: true }) });
    assert.ok(await row.getByRole("button", { name: "Review details" }).isVisible());
    await context.close();
  });
});

test("review shows the operation, target, unverified citation, current standing and the expected result by MPA; approval verifies nothing", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, decisions } = await openApprovals(browser, base);
    const dialog = await openDetail(page, "Replacement of Ordinance ORD-100 by Ordinance ORD-200");

    const operation = dialog.getByTestId("legal-operation");
    assert.match(await operation.innerText(), /Replacement[\s\S]*Ordinance ORD-100 would be replaced by the new instrument ORD-200/);
    assert.ok(await dialog.getByText("2024-01-01", { exact: true }).first().isVisible(), "the effective date is shown");
    assert.equal(await dialog.getByTestId("legal-scheduled").count(), 0, "a past date is not scheduled");

    // Evidence: a written citation, marked unverified, with an explicit statement that approval does not verify it.
    const evidence = dialog.getByTestId("legal-evidence");
    assert.match(await evidence.innerText(), /Written legal citation[\s\S]*Unverified/);
    assert.ok(await evidence.getByText("Ordinance No. 101, Series of 2023, Section 4").isVisible());
    assert.match(await dialog.getByTestId("legal-no-verification-note").innerText(), /does not verify the citation, any supporting document, or the legal relationship/);

    // Target as submitted, and its live standing.
    assert.ok(await dialog.getByText("Sanctuary Act", { exact: true }).first().isVisible());
    const standing = dialog.getByTestId("legal-current-standing");
    await standing.waitFor();
    assert.match(await standing.innerText(), /MPA One[\s\S]*Current[\s\S]*MPA Two[\s\S]*Current/);
    assert.match(await standing.innerText(), /Scheduled amendment by Ordinance ORD-9, taking effect 2099-01-01/);

    // Proposed instrument and its MPA associations.
    assert.ok(await dialog.getByText("Instrument ORD-200", { exact: true }).isVisible());
    assert.match(await dialog.getByTestId("legal-proposed-mpas").innerText(), /mpa-1 \(applicable\)/);

    // Expected result, MPA by MPA: only the MPA the new instrument is linked to changes.
    assert.match(await dialog.getByTestId("legal-expected-summary").innerText(), /Ordinance ORD-100 would be replaced by Ordinance ORD-200 effective 2024-01-01/);
    assert.match(await dialog.getByTestId("legal-scope-summary").innerText(), /Affected MPAs: MPA One\.[\s\S]*their legal standing does not change\): MPA Two\./);
    const expected = dialog.getByTestId("legal-expected-mpas").locator("li");
    assert.equal(await expected.count(), 2);
    assert.equal(await expected.nth(0).getAttribute("data-applies"), "true");
    assert.match(await expected.nth(0).innerText(), /MPA One[\s\S]*Ordinance ORD-200 becomes the current ordinance/);
    assert.equal(await expected.nth(1).getAttribute("data-applies"), "false");
    assert.match(await expected.nth(1).innerText(), /MPA Two[\s\S]*No change: the new instrument is not linked to this MPA/);
    assert.match(await dialog.getByTestId("legal-warnings").innerText(), /already has 1 scheduled legal event \(next 2099-01-01\)/);
    assert.match(await dialog.getByTestId("legal-approval-effect").innerText(), /does not change the recorded legal status of any ordinance and does not verify the citation or any document/);
    await noAxe(page, "replacement review");

    const decision = await startApproval(page);
    assert.match(await decision.innerText(), /does not change any recorded legal status and does not verify the written citation, any document, or the relationship/);
    await decision.getByRole("button", { name: "Confirm approval" }).click();
    await page.getByText("Approval recorded by the backend.").waitFor();
    assert.deepEqual(decisions, [{ id: "req-replace", kind: "approve", body: {} }], "no verification note or source_checked is ever sent");
    await context.close();
  });
});

test("a future-dated repeal is shown as scheduled with no change today", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await openApprovals(browser, base);
    const dialog = await openDetail(page, "Repeal of Ordinance ORD-100 by Ordinance ORD-300");
    assert.match(await dialog.getByTestId("legal-scheduled").innerText(), /Scheduled[\s\S]*Takes effect on 2099-05-01/);
    assert.match(await dialog.getByTestId("legal-expected-summary").innerText(), /from 2099-05-01 \(scheduled, not yet in effect\)/);
    const expected = dialog.getByTestId("legal-expected-mpas").locator("li").nth(0);
    assert.match(await expected.innerText(), /No change today\. From 2099-05-01: Ordinance ORD-100 is repealed/);
    await context.close();
  });
});

test("a backend refusal (ambiguous outcome) and a stale proposal are explained, never applied, and stale can be rejected as outdated", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, decisions } = await openApprovals(browser, base);
    // Refused: the backend's own reason is shown and the request stays reviewable.
    await openDetail(page, "Repeal of Ordinance ORD-100 by Ordinance ORD-300");
    let decision = await startApproval(page);
    await decision.getByRole("button", { name: "Confirm approval" }).click();
    await decision.getByText("Approval was not applied").waitFor();
    assert.match(await decision.getByRole("alert").innerText(), /would leave the legal outcome ambiguous/);
    await decision.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("dialog", { name: "Backend approval request" }).getByRole("button", { name: "Close" }).first().click();

    // Stale: cannot be approved; the reviewer may reject it as outdated with a stored reason.
    await openDetail(page, "Amendment of Ordinance ORD-100 by Ordinance ORD-400");
    decision = await startApproval(page);
    await decision.getByRole("button", { name: "Confirm approval" }).click();
    await decision.getByText("This proposal is outdated").waitFor();
    assert.ok(await decision.getByText("Changed since submission: target, legal graph.").isVisible());
    assert.equal(await decision.getByRole("button", { name: "Confirm approval" }).isDisabled(), true);
    await decision.getByRole("button", { name: "Reject as outdated" }).click();
    const reject = page.getByRole("dialog", { name: "Reject request" });
    await reject.waitFor();
    await reject.getByRole("button", { name: "Confirm rejection" }).click();
    await page.getByText("Rejection recorded by the backend.").waitFor();
    assert.deepEqual(decisions.map((item) => [item.id, item.kind]), [["req-repeal", "approve"], ["req-amend", "approve"], ["req-amend", "reject"]]);
    assert.match(String(decisions[2].body.reason), /changed after this proposal was submitted/);
    await context.close();
  });
});

test("rejection requires a reason and sends it", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, decisions } = await openApprovals(browser, base);
    await openDetail(page, "Replacement of Ordinance ORD-100 by Ordinance ORD-200");
    await page.getByRole("dialog", { name: "Backend approval request" }).getByRole("button", { name: "Reject" }).click();
    const reject = page.getByRole("dialog", { name: "Reject request" });
    await reject.waitFor();
    assert.equal(await reject.getByRole("button", { name: "Confirm rejection" }).isDisabled(), true);
    await reject.getByLabel("Rejection reason").fill("The citation does not match the enacted text.");
    await reject.getByRole("button", { name: "Confirm rejection" }).click();
    await page.getByText("Rejection recorded by the backend.").waitFor();
    assert.deepEqual(decisions, [{ id: "req-replace", kind: "reject", body: { reason: "The citation does not match the enacted text." } }]);
    await context.close();
  });
});

test("when the current record cannot be loaded the review says so, still shows the proposal, and does not invent an expected result", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await openApprovals(browser, base, { liveFails: true });
    const dialog = await openDetail(page, "Replacement of Ordinance ORD-100 by Ordinance ORD-200");
    await dialog.getByText(/The current legal standing could not be loaded/).waitFor();
    assert.ok(await dialog.getByTestId("legal-evidence").isVisible());
    assert.equal(await dialog.getByTestId("legal-expected-summary").count(), 0);
    assert.ok(await dialog.getByRole("button", { name: /^Approve/ }).isEnabled(), "the backend still re-checks at approval, so deciding is not blocked");
    await context.close();
  });
});

for (const theme of ["dark", "light"] as const) {
  test(`legal lifecycle review fits phone width and passes axe (${theme})`, { timeout: 240_000 }, async () => {
    await withServer(async (browser, base) => {
      const { page, context } = await openApprovals(browser, base, { width: 390, theme });
      const dialog = await openDetail(page, "Replacement of Ordinance ORD-100 by Ordinance ORD-200");
      await dialog.getByTestId("legal-expected-summary").waitFor();
      await noAxe(page, `${theme} review`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${theme}: no horizontal page overflow`);
      assert.ok(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), `${theme}: no horizontal overflow inside the dialog`);
      await context.close();
    });
  });
}
