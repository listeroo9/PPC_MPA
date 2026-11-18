import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Phase 2B follow-up: Staff Request Details. A read-only view of the signed-in Staff member's OWN proposals, built from the same review
 * projections Admins use: pending / approved / rejected, new MPA with a source-only component, correction before/proposed from the saved
 * snapshot, legal lifecycle proposals, the Admin's decision, and safe handling of missing requests. No decision controls are ever offered.
 */

const RAW = "Beginning at BLLM No. 1, CAD-800-D;\nN 81°23′ E, 201,904.32 m.";
const base = (id: string, requestType: string, action: string, status: string, extra: Record<string, unknown> = {}) => ({
  approval_request_id: id, request_type: requestType, action, status, requester_id: "staff-1", requester_name: "Test Staff",
  reviewer_id: status === "pending" ? null : "admin-1", reviewer_name: status === "pending" ? null : "Test Admin", target_mpa_id: null, target_mpa_name: null,
  target_spatial_component_id: null, target_component_name: null, target_boundary_version_id: null, target_boundary: null, target_ordinance_id: null,
  target_ordinance_number: null, proposal_label: null, result_mpa_id: null, result_spatial_component_id: null, result_boundary_version_id: null,
  result_ordinance_id: null, reason: null, rejection_reason: null, decision_note: null, submitted_at: "2026-11-10T08:30:00Z",
  reviewed_at: status === "pending" ? null : "2026-11-11T09:00:00Z", ...extra,
});

interface Fixture { summary: Record<string, unknown>; payload: unknown; previous: unknown; approved?: unknown }
const FIXTURES: Record<string, Fixture> = {
  "r-mpa-pending": {
    summary: base("r-mpa-pending", "mpa", "create", "pending", { proposal_label: "Sabang Reef Fish Sanctuary (new MPA)", reason: "Real ordinance for the Sabang Reef sanctuary." }),
    payload: {
      mpa: { name: "Sabang Reef Fish Sanctuary", mpa_type: "marine sanctuary", barangay: "Binduyan", municipality: "Puerto Princesa City" },
      ordinance: { ordinance_number: "FS-1", title: "Sabang Reef Fish Sanctuary Ordinance", issuing_body: "City Council", source_reference: "Ordinance FS-1" },
      components: [{
        client_key: "sabang", name: "Sabang Reef", component_type: "fish-sanctuary", display_order: 0, declared_area_ha: "39.2434", geometry: null,
        coordinate_source: { coordinateSourceType: "textual-boundary", crsVerification: "unresolved", verification: "unresolved", points: [], rawCoordinateText: RAW, datum: "Not specified.", projection: "Quadrant bearings in meters.", gridZone: "CAD-800-D." },
      }],
      ecosystems: [], rules: [{ rule_type: "prohibited", rule_label: "No fishing", description: "Fishing is prohibited.", scope_type: "entire_mpa" }],
    },
    previous: { same_name_mpas: [], same_number_ordinances: [] },
  },
  "r-ord-approved": {
    summary: base("r-ord-approved", "ordinance", "update", "approved", { target_ordinance_id: "ord-1", target_ordinance_number: "100", decision_note: "Matches the scanned page." }),
    payload: { correction_reason: "Title typo", source_document_id: "doc-1", metadata: { title: "Sanctuary Act (Corrected)" } },
    previous: {
      ordinance: { ordinance_id: "ord-1", ordinance_number: "100", title: "Sanctuary Act" }, rules: [], sections: [], mpa_links: [], relationships: [],
      source_documents: [{ source_document_id: "doc-1", ordinance_id: "ord-1", file_name: "ordinance-100.pdf", document_type: "ordinance", page_count: 4, verification_status: "verified" }],
    },
    approved: { ordinance: { ordinance_id: "ord-1", title: "Sanctuary Act (Corrected)" } },
  },
  "r-amend-rejected": {
    summary: base("r-amend-rejected", "ordinance", "amend", "rejected", { target_ordinance_id: "ord-1", target_ordinance_number: "ORD-100", proposal_label: "Amendment of Ordinance ORD-100 by Ordinance ORD-400", reason: "Legal instrument enacted.", rejection_reason: "The citation page is not verified." }),
    payload: {
      metadata: { ordinance_number: "ORD-400", title: "Instrument ORD-400", issuing_body: "City Council", date_enacted: "2023-12-01", source_reference: "Ordinance No. 101, Series of 2023, Section 4" },
      mpa_associations: [{ mpa_id: "mpa-1", relationship_scope: "applicable", is_primary: false }], effective_date: "2024-02-01", relationship_note: "Proposed by Staff.",
      rules: [],
    },
    previous: { target: { ordinance: { ordinance_id: "ord-1", ordinance_number: "ORD-100", title: "Sanctuary Act", legal_status: "active", lifecycle_status: "active" } }, legal_graph: { relationships: [], ordinances: [] } },
  },
  "r-no-snapshot": {
    summary: base("r-no-snapshot", "ordinance", "update", "approved", { target_ordinance_id: "ord-2", target_ordinance_number: "200" }),
    payload: { correction_reason: "Older request", metadata: { title: "Older Title" } },
    previous: null,
  },
};
// Listed for the requester, but its detail is gone (removed, or no longer theirs): the backend answers 404.
const GONE_SUMMARY = base("r-gone", "mpa", "update", "approved", { target_mpa_name: "Removed Reef" });
const SUMMARIES = [...Object.values(FIXTURES).map((item) => item.summary), GONE_SUMMARY];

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

async function openTracking(browser: Browser, serverBase: string, options: { width?: number; theme?: "dark" | "light"; notification?: string } = {}) {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1280, height: 900 }, hasTouch: (options.width ?? 1280) < 1024 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "details-refresh");
  const page = await context.newPage();
  const fetched: string[] = [];
  const writes: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (method !== "GET" && !p.includes("/auth/") && !p.includes("/notifications/")) writes.push(`${method} ${p}`);
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let status = 200;
    let body: unknown = { detail: "Not found." };
    const detailId = /^\/api\/v1\/approvals\/([^/]+)\/$/.exec(p)?.[1];
    if (p.endsWith("/auth/refresh/")) body = { access: "a", refresh: "details-refresh" };
    else if (p.endsWith("/auth/me/")) body = { id: "staff-1", email: "user@example.test", name: "Test Staff", role: "Staff", status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/unread-count/")) body = { unreadCount: 1 };
    else if (p.endsWith("/notifications/")) {
      body = { ...list(options.notification ? [{
        id: "n-1", userId: "staff-1", type: "approval_rejected", title: "Ordinance request rejected", message: "Your request was rejected.", rejectionReason: null, read: false,
        createdAt: "2026-11-11T10:00:00Z", readAt: null, requestId: options.notification, mpaId: null, mpaName: null, ordinanceId: null, ordinanceNumber: null,
        spatialComponentId: null, boundaryVersionId: null, entityId: null,
      }] : []), unreadCount: 1 };
    } else if (/\/notifications\/[^/]+\/read\/$/.test(p)) body = { notification: { id: "n-1", userId: "staff-1", type: "approval_rejected", title: "Ordinance request rejected", message: "Your request was rejected.", rejectionReason: null, read: true, createdAt: "2026-11-11T10:00:00Z", readAt: "2026-11-11T11:00:00Z", requestId: options.notification ?? null, mpaId: null, mpaName: null, ordinanceId: null, ordinanceNumber: null, spatialComponentId: null, boundaryVersionId: null, entityId: null }, unreadCount: 0 };
    else if (p === "/api/v1/approvals/") body = list(SUMMARIES);
    else if (detailId) {
      fetched.push(detailId);
      const fixture = FIXTURES[detailId];
      if (fixture) body = { ...fixture.summary, proposed_payload: fixture.payload, previous_snapshot: fixture.previous, approved_snapshot: fixture.approved ?? null };
      else status = 404;
    } else if (p === "/api/v1/mpas/") body = list([]);
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${serverBase}/dashboard/notifications`);
  await page.getByRole("heading", { name: "Request tracking" }).waitFor();
  return { page, context, fetched, writes };
}

async function viewDetails(page: Page, tab: string, subject: RegExp) {
  await page.getByRole("tab", { name: new RegExp(tab) }).click();
  await page.getByRole("button", { name: subject }).click();
  const dialog = page.getByRole("dialog", { name: "Request details" });
  await dialog.waitFor();
  await dialog.getByRole("region", { name: "Request details" }).waitFor();
  return dialog;
}

test("a pending new-MPA proposal shows the proposed record, the source-only component and its original source text, with no decision controls", { timeout: 180_000 }, async () => {
  await withServer(async (browser, serverBase) => {
    const { page, context, writes } = await openTracking(browser, serverBase);
    const dialog = await viewDetails(page, "Pending", /View details of Sabang Reef Fish Sanctuary/);
    const text = await dialog.innerText();
    assert.match(text, /New MPA/);
    assert.match(text, /Originally submitted/);
    assert.match(text, /Your justification[\s\S]*Real ordinance for the Sabang Reef sanctuary\./);
    assert.match(text, /Awaiting Administrator review/);
    assert.match(text, /Fish Sanctuary/, "the component type is labelled, not shown as a storage value");
    assert.doesNotMatch(text, /fish-sanctuary/);
    assert.match(text, /No geometry/);
    assert.equal(await dialog.getByRole("region", { name: "Unresolved Spatial Source" }).getByTestId("raw-spatial-description").innerText(), RAW);
    assert.match(text, /No fishing/);
    // Read-only: no approve / reject controls, no request or internal ids.
    for (const name of [/Approve/, /Reject/, /Confirm approval/, /Apply/]) assert.equal(await dialog.getByRole("button", { name }).count(), 0, `${name} is not offered`);
    assert.doesNotMatch(text, /Request ID/);
    assert.deepEqual(writes, []);
    await context.close();
  });
});

test("an approved correction shows Current at submission versus Proposed from the saved snapshot, the decision and its note", { timeout: 180_000 }, async () => {
  await withServer(async (browser, serverBase) => {
    const { page, context } = await openTracking(browser, serverBase);
    const dialog = await viewDetails(page, "Approved", /View details of .*100/);
    const text = await dialog.innerText();
    assert.match(text, /Your justification[\s\S]*Title typo/);
    assert.match(text, /Entered as the correction reason on your proposal/);
    assert.match(text, /as it was when you submitted this request[\s\S]*not the live record/);
    assert.match(text, /Sanctuary Act \(Corrected\)/);
    assert.ok(await dialog.getByText("ordinance-100.pdf").isVisible());
    assert.equal(await dialog.locator("[data-changed='true']").count() > 0, true);
    assert.match(text, /Decided by: Test Admin/);
    assert.match(text, /Decision note: Matches the scanned page\./);
    assert.doesNotMatch(text, /storage_key|checksum|uploaded_by/);
    await context.close();
  });
});

test("a rejected legal lifecycle proposal shows the target, new instrument, MPAs, citation, effective date and the rejection reason", { timeout: 180_000 }, async () => {
  await withServer(async (browser, serverBase) => {
    const { page, context } = await openTracking(browser, serverBase);
    const dialog = await viewDetails(page, "Rejected", /View details of Amendment of Ordinance ORD-100/);
    const text = await dialog.innerText();
    assert.match(text, /ORD-100/);
    assert.match(text, /ORD-400/);
    assert.match(text, /Ordinance No\. 101, Series of 2023, Section 4/);
    assert.match(text, /2024-02-01/);
    assert.match(text, /Rejection reason[\s\S]*The citation page is not verified\./);
    assert.match(text, /Decided by: Test Admin/);
    assert.match(text, /Legal instrument enacted\./);
    await context.close();
  });
});

test("without a saved snapshot no before-and-after comparison is invented", { timeout: 180_000 }, async () => {
  await withServer(async (browser, serverBase) => {
    const { page, context } = await openTracking(browser, serverBase);
    const dialog = await viewDetails(page, "Approved", /View details of .*200/);
    const text = await dialog.innerText();
    assert.match(text, /No saved snapshot of the record at submission is available/);
    assert.match(text, /Proposed values as submitted/);
    assert.equal(await dialog.locator("[data-changed]").count(), 0);
    await context.close();
  });
});

test("opening a decision notification opens that request's details over the Notification Center", { timeout: 180_000 }, async () => {
  await withServer(async (browser, serverBase) => {
    const found = await openTracking(browser, serverBase, { notification: "r-amend-rejected" });
    await found.page.getByRole("button", { name: "Open" }).click();
    const dialog = found.page.getByRole("dialog", { name: "Request details" });
    await dialog.waitFor();
    await dialog.getByText("The citation page is not verified.").first().waitFor();
    assert.deepEqual(found.fetched, ["r-amend-rejected"]);
    await dialog.getByRole("button", { name: "Close" }).first().click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(await found.page.locator("[data-opened-from-notification]").count(), 0, "the page is not moved to or marked at Request tracking");
    await found.context.close();
  });
});

test("a request the backend refuses to return shows one safe message and nothing else", { timeout: 180_000 }, async () => {
  await withServer(async (browser, serverBase) => {
    const { page, context } = await openTracking(browser, serverBase);
    try {
      await page.getByRole("tab", { name: /Approved/ }).click();
      await page.getByRole("button", { name: /View details of .*Removed Reef/ }).click();
      const dialog = page.getByRole("dialog", { name: "Request details" });
      const alert = dialog.getByRole("alert");
      await alert.waitFor();
      assert.match(await alert.innerText(), /no longer available, or it does not belong to your account/);
      assert.equal(await dialog.getByText("Originally submitted").count(), 0);
    } finally {
      await context.close();
    }
  });
});

for (const theme of ["dark", "light"] as const) {
  test(`Staff request details fit phone width and pass axe (${theme})`, { timeout: 240_000 }, async () => {
    await withServer(async (browser, serverBase) => {
      const { page, context } = await openTracking(browser, serverBase, { width: 390, theme });
      const dialog = await viewDetails(page, "Pending", /View details of Sabang Reef Fish Sanctuary/);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 1, `no horizontal page overflow (${overflow}px)`);
      const box = await dialog.boundingBox();
      assert.ok(box && box.width <= 391, "the dialog fits the phone width");
      const found = await scanAccessibility(page, { include: "[role='dialog']" });
      assert.deepEqual(found.map((finding) => `${finding.id}: ${finding.help}`), [], `${theme}: accessibility`);
      await context.close();
    });
  });
}
