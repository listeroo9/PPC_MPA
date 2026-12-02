import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import AxeBuilder from "@axe-core/playwright";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Phase 2B B5: Admin review of every supported proposal type, with the API mocked. Covers changed-field comparisons, geometry
 * previews, the explicit public-visibility confirmation (sent only after the server's 409 and the Admin's confirmation), stale
 * proposals, rejection, boundary/lifecycle compatibility, accessibility, phone layout and both themes.
 */

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

const SQUARE = (x: number, y: number, size: number) => [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]];

const summary = (id: string, requestType: string, action: string, extra: Record<string, unknown> = {}) => ({
  approval_request_id: id, request_type: requestType, action, status: "pending", requester_id: "staff-1", requester_name: "Field Staff",
  reviewer_id: null, reviewer_name: null, target_mpa_id: null, target_mpa_name: null, target_spatial_component_id: null, target_component_name: null,
  target_boundary_version_id: null, target_boundary: null, target_ordinance_id: null, target_ordinance_number: null, proposal_label: null,
  result_mpa_id: null, result_spatial_component_id: null, result_boundary_version_id: null, result_ordinance_id: null,
  reason: "Field correction.", rejection_reason: null, decision_note: null, submitted_at: "2026-11-09T00:00:00Z", reviewed_at: null, ...extra,
});

const REQUESTS: Record<string, { summary: Record<string, unknown>; payload: unknown; previous: unknown }> = {
  "req-mpa-update": {
    summary: summary("req-mpa-update", "mpa", "update", { target_mpa_id: "mpa-1", target_mpa_name: "Reef MPA" }),
    payload: {
      name: "Reef MPA", declared_area_ha: "12.5000", location_description: "North cove",
      declared_area_source: { justification: "Survey revision", source_reference: "Field survey report 2026, p. 4" },
    },
    previous: { mpa_id: "mpa-1", name: "Reef MPA", declared_area_ha: "10.2500", location_description: "Old cove", status: "active" },
  },
  "req-component-create": {
    summary: summary("req-component-create", "mpa_component", "create", { target_mpa_id: "mpa-1", target_mpa_name: "Reef MPA", proposal_label: "Outer Buffer (new component)" }),
    payload: { name: "Outer Buffer", component_type: "buffer", display_order: 7 },
    previous: { mpa: { mpa_id: "mpa-1", status: "active" }, parent: null },
  },
  "req-component-update": {
    summary: summary("req-component-update", "mpa_component", "update", { target_mpa_id: "mpa-1", target_mpa_name: "Reef MPA", target_spatial_component_id: "comp-1", target_component_name: "Child Sanctuary" }),
    payload: { parent_component_id: "comp-2", zone_name: "Zone C2" },
    previous: { component: { spatial_component_id: "comp-1", name: "Child Sanctuary", parent_component_id: "comp-0", zone_name: "Zone C", status: "active" }, mpa: { status: "active" } },
  },
  "req-mpa-create": {
    summary: summary("req-mpa-create", "mpa", "create", { proposal_label: "Lacson Reef (new MPA)" }),
    payload: {
      mpa: { name: "Lacson Reef", mpa_type: "marine sanctuary", barangay: "Tanabag", municipality: "Puerto Princesa City", date_established: "2007-04-16" },
      ordinance: { ordinance_number: "345", title: "Lacson Reef Ordinance", issuing_body: "City Council" },
      components: [
        { client_key: "main", name: "Lacson Main", component_type: "sanctuary", display_order: 0, geometry: { type: "MultiPolygon", coordinates: [SQUARE(118, 9, 0.02)] } },
        { client_key: "reef", parent_client_key: "main", name: "Lacson Reef I", component_type: "reef", display_order: 1, geometry: { type: "MultiPolygon", coordinates: [SQUARE(118.005, 9.005, 0.005)] } },
      ],
      ecosystems: [{ ecosystem_type: "coral-reef", area_value: "120.0000", area_unit: "hectares" }],
      rules: [{ rule_type: "permitted", rule_label: "Subsistence fishing", description: "Allowed.", scope_type: "entire_mpa" }],
    },
    previous: { same_name_mpas: [], same_number_ordinances: [] },
  },
  "req-ordinance-create": {
    summary: summary("req-ordinance-create", "ordinance", "create", { proposal_label: "Ordinance 200 (new)" }),
    payload: {
      metadata: { ordinance_number: "200", title: "Reef Protection Act", issuing_body: "City Council" },
      mpa_associations: [{ mpa_id: "mpa-1", relationship_scope: "primary", is_primary: true }],
      sections: [{ client_key: "a", section_label: "Sec 1", sequence_number: 1, content: "Anchoring is regulated." }],
      rules: [{ rule_type: "prohibited", rule_label: "No anchoring", description: "Anchoring is prohibited.", scope_type: "entire_mpa", section_key: "a" }],
    },
    previous: { mpas: [], primary_links: [], components: [], same_number_ordinances: [] },
  },
  "req-ordinance-update": {
    summary: summary("req-ordinance-update", "ordinance", "update", { target_ordinance_id: "ord-1", target_ordinance_number: "100", reason: null }),
    payload: {
      correction_reason: "Title typo", source_document_id: "doc-1", metadata: { title: "Sanctuary Act (Corrected)" },
      rules: [{ rule_id: "rule-1", description: "Allowed 6am to 6pm." }],
    },
    previous: {
      ordinance: { ordinance_id: "ord-1", ordinance_number: "100", title: "Sanctuary Act" },
      rules: [{ rule_id: "rule-1", rule_label: "Snorkeling", description: "Allowed in daylight." }],
      sections: [], mpa_links: [{ mpa_id: "mpa-1", relationship_scope: "primary", is_primary: true }], relationships: [],
      source_documents: [{ source_document_id: "doc-1", file_name: "ordinance-100.pdf", verification_status: "verified" }],
    },
  },
  "req-boundary": {
    summary: summary("req-boundary", "mpa_boundary", "update", {
      target_mpa_id: "mpa-1", target_mpa_name: "Reef MPA", target_spatial_component_id: "comp-1", target_component_name: "Child Sanctuary", target_boundary_version_id: "bv-new",
      target_boundary: { status: "pending", verification_status: "unreviewed", effective_date: null, declared_area_ha: "4.0000" },
    }),
    payload: {},
    previous: { boundary_version_id: "bv-cur", status: "current" },
  },
  "req-archive": {
    summary: summary("req-archive", "mpa", "archive", { target_mpa_id: "mpa-2", target_mpa_name: "Bay MPA", reason: "Merged into Reef MPA." }),
    payload: {},
    previous: { mpa_id: "mpa-2", name: "Bay MPA", status: "active" },
  },
};

const currentBoundary = (componentId: string, coordinates: unknown) => ({
  boundary_version_id: `bv-${componentId}`, spatial_component_id: componentId, status: "current", verification_status: "verified", effective_date: null,
  source_ordinance: null, declared_area_ha: null, reviewer_id: null, reviewer_name: null, reviewed_at: null, verification_note: null, source_checked: null,
  created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", geometry: { type: "MultiPolygon", coordinates },
});

interface Decision { id: string; kind: "approve" | "reject"; body: Record<string, unknown> }

async function openApprovals(browser: Browser, base: string, size: { width: number; height: number }, theme: "dark" | "light" = "dark") {
  const context = await browser.newContext({ viewport: size, hasTouch: size.width < 1024 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, theme);
  await seedAuthenticatedSession(context, "admin-approvals-refresh");
  const page = await context.newPage();
  const decisions: Decision[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let status = 200;
    let body: unknown;
    const detailMatch = path.match(/\/approvals\/([^/]+)\/$/);
    const decisionMatch = path.match(/\/approvals\/([^/]+)\/(approve|reject)\/$/);
    if (path.endsWith("/auth/refresh/")) body = { access: "a", refresh: "admin-approvals-refresh" };
    else if (path.endsWith("/auth/me/")) body = { id: "admin-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (path.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (path.endsWith("/approvals/")) body = list(Object.values(REQUESTS).map((item) => item.summary));
    else if (decisionMatch) {
      const [, id, kind] = decisionMatch;
      const sent = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
      decisions.push({ id, kind: kind as Decision["kind"], body: sent });
      const conflict = (code: string, context: Record<string, unknown>, httpStatus = 409) => {
        status = httpStatus;
        body = { code: "approval_request_conflict", detail: `${code} detail`, issues: [{ code, detail: `${code} detail`, context }] };
      };
      if (kind === "approve" && id === "req-component-create") {
        const ack = sent.public_visibility_acknowledgement as { mpa_id?: string } | undefined;
        if (ack?.mpa_id !== "mpa-1") {
          conflict("unacknowledged_public_visibility_conflict", { mpa_id: "mpa-1", mpa_name: "Reef MPA" });
        } else body = { ...REQUESTS[id].summary, status: "approved", reviewer_id: "admin-1", reviewer_name: "Test Admin", reviewed_at: "2026-11-10T00:00:00Z" };
      } else if (kind === "approve" && id === "req-ordinance-update") {
        conflict("stale_proposal", { changed_fields: ["rules"] });
      } else {
        body = { ...REQUESTS[id].summary, status: kind === "approve" ? "approved" : "rejected", reviewer_id: "admin-1", reviewer_name: "Test Admin", reviewed_at: "2026-11-10T00:00:00Z", rejection_reason: kind === "reject" ? sent.reason : null };
      }
    } else if (detailMatch && REQUESTS[detailMatch[1]]) {
      const item = REQUESTS[detailMatch[1]];
      const boundary = item.summary.target_boundary as Record<string, unknown> | null;
      body = {
        ...item.summary,
        target_boundary: boundary ? { ...boundary, geometry: { type: "MultiPolygon", coordinates: [SQUARE(121.1, 9.1, 0.2)] }, coordinate_source: null, calculated_area_ha: 4 } : null,
        proposed_payload: item.payload, previous_snapshot: item.previous, approved_snapshot: null,
      };
    } else if (path.endsWith("/components/comp-1/current-boundary/")) body = currentBoundary("comp-1", [SQUARE(121, 9, 0.5)]);
    else if (path.endsWith("/components/comp-2/current-boundary/")) body = currentBoundary("comp-2", [SQUARE(120.9, 8.9, 0.8)]);
    else if (path.endsWith("/mpas/")) body = list([]);
    else { status = 404; body = { detail: "Not found." }; }
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/dashboard/admin-approvals`);
  await page.locator("main").waitFor();
  await page.locator("text=Reef MPA >> visible=true").first().waitFor();
  return { page, context, decisions };
}

async function withServer(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    await fn({ browser, base });
  } finally {
    await browser?.close();
    await vite.close();
  }
}

function row(page: Page, title: string) {
  return page.locator("main li").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
}

async function openDetail(page: Page, title: string) {
  await row(page, title).getByRole("button", { name: "Review details" }).click();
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

async function noAxeFindings(page: Page, label: string) {
  const found = await scanAccessibility(page, { include: "[role='dialog']" });
  if (found.length > 0) {
    // Name the offending elements so a failure is actionable.
    const { violations } = await new AxeBuilder({ page }).include("[role='dialog']").withRules(found.map((finding) => finding.id)).analyze();
    const targets = violations.flatMap((violation) => violation.nodes.map((node) => `${violation.id} -> ${node.target.join(" ")} :: ${(node.failureSummary ?? "").replace(/\s+/g, " ").slice(0, 160)}`));
    assert.fail(`${label}: accessibility\n${targets.join("\n")}`);
  }
}

test("every supported proposal type is labelled and only lifecycle requests offer row-level quick decisions", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context } = await openApprovals(browser, base, { width: 1280, height: 900 });
    const main = page.locator("main");
    for (const label of ["New MPA", "MPA details update", "New component", "Component update", "New ordinance", "Ordinance correction", "Boundary revision", "MPA archive"]) {
      assert.ok(await main.getByText(label, { exact: true }).first().isVisible(), `${label} badge is shown`);
    }
    assert.equal(await main.getByText("Unsupported action").count(), 0, "no supported request is marked unsupported");
    assert.equal(await main.getByText("Review the proposed changes before deciding").count(), 6);
    for (const stat of ["MPA records", "Components", "Ordinances"]) assert.ok(await main.getByText(stat, { exact: true }).first().isVisible());
    await context.close();
  });
});

test("MPA update shows changed fields and the unverified declared-area source, and approval sends no acknowledgement", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context, decisions } = await openApprovals(browser, base, { width: 1280, height: 900 });
    const dialog = await openDetail(page, "Reef MPA");
    const changes = dialog.getByRole("list", { name: "Proposed field changes" }).locator("li");
    assert.equal(await changes.count(), 3);
    assert.equal(await dialog.locator("[data-changed='true']").count(), 2, "declared area and location changed; name did not");
    assert.ok(await dialog.getByText("Field survey report 2026, p. 4").isVisible());
    assert.ok(await dialog.getByText("Unverified", { exact: true }).isVisible());
    await noAxeFindings(page, "mpa update detail");
    const decision = await startApproval(page);
    await decision.getByRole("button", { name: "Confirm approval" }).click();
    await page.getByText("Approval recorded by the backend.").waitFor();
    assert.equal(decisions.length, 1);
    assert.deepEqual(decisions[0], { id: "req-mpa-update", kind: "approve", body: {} });
    await context.close();
  });
});

test("a new-MPA proposal shows its proposed establishment date to the reviewing Admin", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context, decisions } = await openApprovals(browser, base, { width: 1280, height: 900 });
    const dialog = await openDetail(page, "Lacson Reef (new MPA)");
    await dialog.getByRole("heading", { name: "Proposed MPA" }).waitFor();
    const proposed = dialog.getByRole("heading", { name: "Proposed MPA" }).locator("xpath=ancestor::section[1]");
    assert.match(await proposed.innerText(), /Date established\s*2007-04-16/);
    assert.equal(decisions.length, 0, "reviewing sends nothing");
    await context.close();
  });
});

test("public-visibility acknowledgement is sent only after the server's conflict and an explicit confirmation of the named MPA", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context, decisions } = await openApprovals(browser, base, { width: 1280, height: 900 });
    const dialog = await openDetail(page, "Outer Buffer (new component)");
    assert.ok(await dialog.getByText(/may remove Reef MPA from the public map/).isVisible(), "advisory preview is shown");
    const decision = await startApproval(page);
    await decision.getByRole("button", { name: "Confirm approval" }).click();
    await decision.getByText("Public map impact: Reef MPA").waitFor();
    assert.equal(decisions.length, 1);
    assert.equal("public_visibility_acknowledgement" in decisions[0].body, false, "the first attempt never acknowledges");
    const confirm = decision.getByRole("button", { name: "Confirm approval and public map change" });
    assert.equal(await confirm.isDisabled(), true, "approval waits for the explicit confirmation");
    await noAxeFindings(page, "visibility confirmation");
    await decision.getByLabel(/I understand that approving removes Reef MPA from the public map/).check();
    await confirm.click();
    await page.getByText("Approval recorded by the backend.").waitFor();
    assert.equal(decisions.length, 2);
    assert.deepEqual(decisions[1].body, { public_visibility_acknowledgement: { mpa_id: "mpa-1" } });

    // A different request never inherits the confirmation, and unaffected requests are never acknowledged.
    await openDetail(page, "Lacson Reef (new MPA)");
    const second = await startApproval(page);
    await second.getByRole("button", { name: "Confirm approval" }).click();
    await page.getByText("Approval recorded by the backend.").nth(0).waitFor();
    assert.deepEqual(decisions[2], { id: "req-mpa-create", kind: "approve", body: {} });
    await context.close();
  });
});

test("a stale correction cannot be approved and can be rejected as outdated with a stored reason", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context, decisions } = await openApprovals(browser, base, { width: 1280, height: 900 });
    const dialog = await openDetail(page, "Ordinance 100");
    assert.ok(await dialog.getByText("ordinance-100.pdf").isVisible());
    assert.ok(await dialog.getByText("Snorkeling").isVisible());
    assert.equal(await dialog.locator("[data-changed='true']").count(), 2, "title and rule description changed");
    const decision = await startApproval(page);
    await decision.getByRole("button", { name: "Confirm approval" }).click();
    await decision.getByText("This proposal is outdated").waitFor();
    assert.ok(await decision.getByText("Changed since submission: rules.").isVisible());
    assert.equal(await decision.getByRole("button", { name: "Confirm approval" }).isDisabled(), true, "an outdated proposal cannot be approved");
    // The detail dialog stays open underneath (aria-hidden only while the decision dialog is on top).
    assert.equal(await page.locator("[role='dialog']").filter({ hasText: "Backend approval request" }).count(), 1, "the request stays open for review");
    await decision.getByRole("button", { name: "Reject as outdated" }).click();
    const reject = page.getByRole("dialog", { name: "Reject request" });
    await reject.waitFor();
    assert.match(await reject.getByLabel("Rejection reason").inputValue(), /changed after this proposal was submitted/);
    await reject.getByRole("button", { name: "Confirm rejection" }).click();
    await page.getByText("Rejection recorded by the backend.").waitFor();
    assert.deepEqual(decisions.map((item) => item.kind), ["approve", "reject"]);
    assert.match(String(decisions[1].body.reason), /changed after this proposal was submitted/);
    await context.close();
  });
});

test("a Staff correction reason is shown as the request reason, never as 'No reason was provided', and request-level reasons are untouched", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context } = await openApprovals(browser, base, { width: 1280, height: 900 });
    const correction = await openDetail(page, "Ordinance 100");
    const reasonBlock = correction.getByText("Request reason", { exact: true }).locator("..");
    assert.match(await reasonBlock.innerText(), /Title typo/);
    assert.match(await reasonBlock.innerText(), /Supplied by Staff as the correction reason/);
    assert.equal(await correction.getByText("No reason was provided.").count(), 0);
    // The proposal's own justification section still shows it too.
    assert.ok(await correction.getByText("Correction reason").first().isVisible());
    await correction.getByRole("button", { name: "Close" }).first().click();
    await correction.waitFor({ state: "detached" });

    // A request-level reason is shown as before, with no correction note.
    const archive = await openDetail(page, "Bay MPA");
    const archiveBlock = archive.getByText("Request reason", { exact: true }).locator("..");
    assert.match(await archiveBlock.innerText(), /Merged into Reef MPA\./);
    assert.doesNotMatch(await archiveBlock.innerText(), /Supplied by Staff/);
    await context.close();
  });
});

test("rejection requires a reason", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context, decisions } = await openApprovals(browser, base, { width: 1280, height: 900 });
    await openDetail(page, "Ordinance 200 (new)");
    await page.getByRole("dialog", { name: "Backend approval request" }).getByRole("button", { name: "Reject" }).click();
    const reject = page.getByRole("dialog", { name: "Reject request" });
    await reject.waitFor();
    assert.equal(await reject.getByRole("button", { name: "Confirm rejection" }).isDisabled(), true);
    await reject.getByLabel("Rejection reason").fill("Section 1 is incomplete.");
    await reject.getByRole("button", { name: "Confirm rejection" }).click();
    await page.getByText("Rejection recorded by the backend.").waitFor();
    assert.deepEqual(decisions, [{ id: "req-ordinance-create", kind: "reject", body: { reason: "Section 1 is incomplete." } }]);
    await context.close();
  });
});

test("geometry previews: proposed drafts, current versus submitted boundary, and parent-change context", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context, decisions } = await openApprovals(browser, base, { width: 1280, height: 900 });
    let dialog = await openDetail(page, "Lacson Reef (new MPA)");
    assert.ok(await dialog.getByText("Ordinance: create new record").isVisible());
    assert.equal(await dialog.getByText("Draft geometry").count(), 2);
    assert.ok(await dialog.getByText("coral-reef · 120.0000 hectares").isVisible());
    const createMap = dialog.getByTestId("boundary-comparison-map");
    await createMap.locator("path.leaflet-interactive").first().waitFor();
    assert.equal(await createMap.locator("path.leaflet-interactive").count(), 2);
    assert.ok(await dialog.getByText(/Unpublished: approval saves these as drafts/).isVisible());
    await page.keyboard.press("Escape");

    dialog = await openDetail(page, "Child Sanctuary boundary update");
    const boundaryMap = dialog.getByTestId("boundary-comparison-map");
    await boundaryMap.locator("path.leaflet-interactive").nth(1).waitFor();
    assert.ok(await dialog.getByText("Current published boundary").isVisible());
    assert.ok(await dialog.getByText(/Submitted boundary \(pending, unpublished\)/).isVisible());
    const decision = await startApproval(page);
    await decision.getByRole("button", { name: "Confirm boundary approval" }).click();
    await page.getByText("Approval recorded by the backend.").waitFor();
    assert.deepEqual(decisions[0], { id: "req-boundary", kind: "approve", body: { source_checked: true } }, "boundary approval is unchanged");

    dialog = await openDetail(page, "Child Sanctuary");
    await dialog.getByText("Parent change: spatial context").waitFor();
    await dialog.getByTestId("boundary-comparison-map").locator("path.leaflet-interactive").nth(1).waitFor();
    assert.ok(await dialog.getByText("New parent's current boundary").isVisible());
    await context.close();
  });
});

test("lifecycle requests keep their row-level decision menu", { timeout: 120_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const { page, context, decisions } = await openApprovals(browser, base, { width: 1280, height: 900 });
    const archive = row(page, "Bay MPA");
    await archive.getByRole("button", { name: /More actions|Actions/ }).click();
    await page.getByRole("menuitem", { name: "Approve" }).click();
    const decision = page.getByRole("dialog", { name: "Approve request" });
    await decision.waitFor();
    await decision.getByRole("button", { name: "Confirm approval" }).click();
    await page.getByText("Approval recorded by the backend.").waitFor();
    assert.deepEqual(decisions, [{ id: "req-archive", kind: "approve", body: {} }]);
    await context.close();
  });
});

test("review dialogs fit phone width without horizontal overflow and pass axe in light and dark themes", { timeout: 240_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["dark", "light"] as const) {
      for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
        const { page, context } = await openApprovals(browser, base, size, theme);
        for (const title of ["Reef MPA", "Lacson Reef (new MPA)", "Ordinance 100", "Child Sanctuary"]) {
          const dialog = await openDetail(page, title);
          await page.waitForTimeout(200);
          const overflow = await dialog.evaluate((element) => element.scrollWidth - element.clientWidth);
          assert.ok(overflow <= 0, `${title} @ ${size.width} ${theme}: dialog overflows by ${overflow}px`);
          const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          assert.ok(pageOverflow <= 0, `${title} @ ${size.width} ${theme}: page overflows by ${pageOverflow}px`);
          await noAxeFindings(page, `${title} @ ${size.width} ${theme}`);
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
        }
        await context.close();
      }
    }
  });
});
