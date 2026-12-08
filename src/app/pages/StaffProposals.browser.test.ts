import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { manilaTodayIso } from "../lib/establishmentDate.ts";

/**
 * Phase 2B B6 with a mocked API: Staff proposal entry points in the Map Editor and the Ordinances page, draft ownership, lifecycle
 * requests, Staff request tracking, and the Admin direct-edit safeguards (public-map acknowledgement, declared-area source). Every request
 * is recorded so the test can prove what was, and was not, sent.
 */

interface Sent { method: string; path: string; body: Record<string, unknown> }

const MPA = {
  id: "map-mpa", name: "B6 Map MPA", short_name: null, municipality: null, province: null, mpa_type: "marine sanctuary", barangay: "Tagburos", declared_area_ha: "10.2500", status: "active",
  date_established: null, archived: false, archived_at: null, component_count: 2, location_description: "Old cove", public_description: null,
  public_history: null, archive_reason: null, primary_ordinance_status: "available", primary_ordinance: null,
};
const component = (id: string, name: string, parent: string | null, order: number) => ({
  component_id: id, mpa_id: "map-mpa", name, component_type: parent ? "zone" : "reserve", parent_component_id: parent, display_order: order,
  status: "active", retired_at: null, retirement_reason: null, establishing_ordinance: null,
  zone_name: null, site_name: null, boundary_description: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
});
const version = (id: string, componentId: string, status: string, createdBy: string | null) => ({
  boundary_version_id: id, spatial_component_id: componentId, status, verification_status: status === "current" ? "verified" : "unreviewed",
  effective_date: null, source_ordinance: null, declared_area_ha: null, reviewer_id: null, reviewer_name: null, reviewed_at: null,
  verification_note: null, source_checked: null, created_by_id: createdBy, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
});
const SQUARE = { type: "MultiPolygon", coordinates: [[[[121, 9], [122, 9], [122, 10], [121, 10], [121, 9]]]] };
const ordinanceSummary = { ordinance_id: "ord-100", ordinance_number: "100", title: "B6 Map Ordinance", issuing_body: "City Council", legal_status: "active", lifecycle_status: "active", date_enacted: null, effectivity_date: null };
const approval = (id: string, requestType: string, action: string, status: string, extra: Record<string, unknown> = {}) => ({
  approval_request_id: id, request_type: requestType, action, status, requester_id: "staff-1", requester_name: "Field Staff", reviewer_id: status === "pending" ? null : "admin-1",
  reviewer_name: status === "pending" ? null : "Test Admin", target_mpa_id: null, target_mpa_name: null, target_spatial_component_id: null, target_component_name: null,
  target_boundary_version_id: null, target_boundary: null, target_ordinance_id: null, target_ordinance_number: null, proposal_label: null, result_mpa_id: null,
  result_spatial_component_id: null, result_boundary_version_id: null, result_ordinance_id: null, reason: null, rejection_reason: null, decision_note: null,
  submitted_at: "2026-11-10T00:00:00Z", reviewed_at: status === "pending" ? null : "2026-11-11T00:00:00Z", ...extra,
});
const issue = (code: string, detail: string, context: Record<string, unknown> = {}) => ({ code: "approval_request_conflict", detail, issues: [{ code, detail, context }] });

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

async function open(browser: Browser, base: string, role: "Staff" | "Admin", path: string, options: { width?: number; theme?: "dark" | "light"; approvals?: unknown[]; serverMpa?: () => Record<string, unknown> } = {}) {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1280, height: 900 }, hasTouch: (options.width ?? 1280) < 1024 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "staff-proposals-refresh");
  const page = await context.newPage();
  const sent: Sent[] = [];
  await page.route("https://*tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const body = (method === "GET" ? {} : route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    if (method !== "GET") sent.push({ method, path: p, body });
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let status = 200;
    let response: unknown = { detail: "Not found." };
    if (p.endsWith("/auth/refresh/")) response = { access: "a", refresh: "staff-proposals-refresh" };
    else if (p.endsWith("/auth/me/")) response = { id: role === "Admin" ? "admin-1" : "staff-1", email: "user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) response = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/approvals/" && method === "POST") {
      const payload = (body.proposed_payload ?? {}) as Record<string, unknown>;
      const proposedMpa = (payload.mpa ?? {}) as Record<string, unknown>;
      if (body.request_type === "mpa" && body.action === "create" && proposedMpa.name === "Rejected Sanctuary") {
        status = 400; response = issue("approval_payload_invalid", "The proposed payload is invalid.", { errors: { ordinance: { title: ["The ordinance title is not acceptable."] } } });
      } else if (body.request_type === "mpa" && body.action === "create" && proposedMpa.name === "Existing Sanctuary" && !payload.confirm_distinct_mpa) {
        status = 400; response = issue("mpa_identity_confirmation_required", "An MPA with this name exists and its location does not rule out a match.", { mpa_ids: ["existing-mpa"] });
      } else if (body.request_type === "mpa" && body.action === "update" && payload.municipality === "Invalid City") {
        status = 400; response = issue("approval_payload_invalid", "The proposed payload is invalid.", { errors: { municipality: ["Enter a municipality that exists in Palawan."] } });
      } else if (body.request_type === "mpa_component" && body.action === "update" && payload.name === "Rejected Name") {
        status = 400; response = issue("approval_payload_invalid", "The proposed payload is invalid.", { errors: { name: ["A component with this name already exists."] } });
      } else if (body.request_type === "mpa" && body.action === "update" && "declared_area_ha" in payload && !payload.declared_area_source) {
        status = 400; response = issue("declared_area_source_required", "Changing the declared legal area requires a justification and a supporting source.");
      } else if (body.request_type === "ordinance" && ["amend", "replace", "repeal"].includes(String(body.action))
        && (payload.metadata as Record<string, unknown> | undefined)?.ordinance_number === "REFUSED-1") {
        status = 400; response = issue("legal_outcome_ambiguous", "This amend would leave the legal outcome ambiguous for an affected MPA or for the target ordinance, so it cannot be proposed or approved. Resolve the conflicting legal relationships first.");
      } else if (body.request_type === "ordinance" && body.action === "create" && !payload.confirm_distinct_instrument) {
        status = 400; response = issue("ordinance_number_confirmation_required", "An active Ordinance already uses this number.");
      } else {
        status = 201; response = approval("new-request", String(body.request_type), String(body.action), "pending");
      }
    } else if (p === "/api/v1/approvals/") response = list(options.approvals ?? []);
    else if (p === "/api/v1/mpas/") response = list([options.serverMpa?.() ?? MPA]);
    // The single-record read (used for the POL-03 conflict check) can differ from the list the dialog was filled from.
    else if (p === "/api/v1/mpas/map-mpa/" && method === "GET") response = options.serverMpa?.() ?? MPA;
    else if (p === "/api/v1/mpas/map-mpa/" && method === "PATCH") {
      if (body.declared_area_ha !== undefined && Number(body.declared_area_ha) !== 10.25 && !body.declared_area_source) {
        status = 400; response = issue("declared_area_source_required", "Changing the declared legal area requires a justification and a supporting source.");
      } else response = { ...MPA, declared_area_ha: String(body.declared_area_ha ?? MPA.declared_area_ha) };
    } else if (p === "/api/v1/manual-mpa-entries/" && method === "POST") {
      if (!body.confirm_distinct_mpa) {
        status = 400; response = issue("mpa_identity_confirmation_required", "An MPA with this name exists and its location does not rule out a match.", { mpa_ids: ["existing-mpa"] });
      } else {
        // Even a confirmed entry is refused when the identity fully matches (the confirmation never overrides a duplicate).
        status = 409; response = issue("mpa_duplicate_conflict", "An MPA with this name and location already exists. Update or reactivate that record instead of creating a new one.", { mpa_ids: ["existing-mpa"] });
      }
    } else if (p === "/api/v1/components/comp-parent/" && method === "GET") {
      response = component("comp-parent", "B6 Parent Reserve", null, 0);
    } else if (p === "/api/v1/mpas/map-mpa/components/" && method === "POST") {
      const ack = body.public_visibility_acknowledgement as { mpa_id?: string } | undefined;
      if (!body.parent_component_id && ack?.mpa_id !== "map-mpa") {
        status = 409; response = issue("unacknowledged_public_visibility_conflict", "Approving this request removes B6 Map MPA from the public map.", { mpa_id: "map-mpa", mpa_name: "B6 Map MPA" });
      } else { status = 201; response = component("comp-new", String(body.name), null, 9); }
    } else if (p === "/api/v1/mpas/map-mpa/components/") response = list([component("comp-parent", "B6 Parent Reserve", null, 0), component("comp-draft", "B6 Draft Zone", "comp-parent", 1)]);
    else if (p === "/api/v1/components/comp-parent/current-boundary/") response = { ...version("bv-cur", "comp-parent", "current", "admin-1"), geometry: SQUARE };
    else if (p.endsWith("/current-boundary/")) { status = 404; response = { detail: "No current boundary." }; }
    else if (p === "/api/v1/components/comp-parent/boundaries/") response = list([version("bv-cur", "comp-parent", "current", "admin-1")]);
    else if (p === "/api/v1/components/comp-draft/boundaries/") response = list([version("bv-other", "comp-draft", "draft", "other-staff")]);
    else if (p === "/api/v1/ordinances/") response = list([ordinanceSummary]);
    else if (p === "/api/v1/ordinances/ord-100/") {
      response = {
        ...ordinanceSummary, summary: "Summary.", source_reference: null, retired_at: null, retirement_reason: null, created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z", date_roles: [], linked_mpas: [{ mpa: { mpa_id: "map-mpa", name: "B6 Map MPA", status: "active", archived_at: null }, relationship_scope: "primary", is_primary: true }],
        relationship_summary: { incoming: 0, outgoing: 0 },
        legal_resolution: { "map-mpa": { state: "current", current_ordinance_id: "ord-100", latest_amendment_context: null, candidate_ordinance_ids: ["ord-100"] } },
      };
    } else if (p === "/api/v1/ordinances/ord-100/rules/") {
      response = list([{ rule_id: "rule-1", rule_type: "permitted", rule_label: "Snorkeling", description: "Allowed in daylight.", scope_type: "entire_mpa", scope: null, spatial_component_id: null, component: null, icon_key: null, penalty_amount: null, penalty_currency: null, section_reference: null }]);
    } else if (p === "/api/v1/ordinances/ord-100/relationships/") response = list([]);
    else if (p === "/api/v1/ordinances/ord-100/source-documents/") {
      response = { results: [
        { source_document_id: "doc-verified", file_name: "ordinance-100.pdf", document_type: "ordinance", verification_status: "verified", page_count: 4, uploaded_at: null },
        { source_document_id: "doc-draft", file_name: "ordinance-100-draft.pdf", document_type: null, verification_status: "unreviewed", page_count: null, uploaded_at: null },
      ] };
    } else if (p === "/api/v1/ecosystems/") response = list([]);
    else if (p === "/api/v1/boundaries/bv-cur/") response = { ...version("bv-cur", "comp-parent", "current", "admin-1"), geometry: SQUARE };
    else if (p === "/api/v1/boundaries/bv-other/") response = { ...version("bv-other", "comp-draft", "draft", "other-staff"), geometry: SQUARE };
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(response) });
  });
  await page.goto(`${base}${path}`);
  await page.locator("main").waitFor();
  return { page, context, sent };
}

const proposals = (sent: Sent[]) => sent.filter((item) => item.path === "/api/v1/approvals/" && item.method === "POST");

async function openManagement(page: Page) {
  // Choose the MPA in the workspace list: its selection panel carries the management actions (Phase 2E-C; Boundary Management is gone).
  await page.getByRole("button", { name: /B6 Map MPA/ }).first().click();
  await page.getByRole("region", { name: "Manage components & lifecycle" }).waitFor();
  await page.getByRole("button", { name: /B6 Draft Zone/ }).first().waitFor();
}

async function noAxeFindings(page: Page, label: string) {
  const found = await scanAccessibility(page, { include: "main" });
  assert.deepEqual(found.map((finding) => `${finding.id}: ${finding.help}`), [], `${label}: accessibility`);
}

test("Staff reach the management actions only by selecting an MPA; the old Boundary Management entry is gone", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base, "Staff", "/dashboard/map/edit");
    await page.getByRole("button", { name: "Propose MPA Record" }).waitFor();
    // Nothing selected: no management actions.
    assert.equal(await page.getByRole("region", { name: "Manage components & lifecycle" }).count(), 0);
    await openManagement(page);
    // The removed view and its entry point never appear (Phase 2E-C).
    assert.equal(await page.getByRole("button", { name: "Records & components" }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Boundary Management" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Return to map editor" }).count(), 0);
    // The workspace stays in place: the map, its list and the page actions are still there.
    await page.getByRole("button", { name: "Propose MPA Record" }).waitFor();
    await page.getByRole("button", { name: "Open MPA record" }).waitFor();
    await context.close();
  });
});

test("Staff map workspace proposes metadata (with legal-area source), components and lifecycle requests, never writing directly", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff", "/dashboard/map/edit");
    await page.getByRole("button", { name: "Propose MPA Record" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Add MPA Record" }).count(), 0);
    await openManagement(page);
    assert.ok(await page.getByText(/submitted for Admin review/).first().isVisible());

    // Metadata proposal: only changed fields, plus the declared-area source the server asks for.
    await page.getByRole("button", { name: "Propose metadata change" }).click();
    const metadata = page.getByRole("dialog", { name: "Propose MPA metadata change" });
    await metadata.getByLabel("Declared Total MPA Area (hectares)").fill("12.5");
    await metadata.getByLabel("Additional location description").fill("North cove");
    await metadata.getByRole("button", { name: "Submit proposal" }).click();
    const source = page.getByRole("dialog", { name: "Declared legal area source" });
    await source.waitFor();
    await source.getByRole("button", { name: "Continue" }).click();
    await source.getByText("Explain why the declared legal area changes.").waitFor();
    await source.getByLabel("Justification").fill("Survey revision");
    await source.getByLabel("Written source reference").fill("Field survey report 2026, p. 4");
    await source.getByRole("button", { name: "Continue" }).click();
    await page.getByText("MPA metadata change proposed.").waitFor();
    const [first, second] = proposals(sent);
    assert.deepEqual(Object.keys(first.body.proposed_payload as object).sort(), ["declared_area_ha", "location_description"]);
    assert.deepEqual((second.body.proposed_payload as Record<string, unknown>).declared_area_source, { justification: "Survey revision", source_reference: "Field survey report 2026, p. 4" });
    assert.equal(second.body.target_mpa_id, "map-mpa");

    // New component proposal goes to the approval queue, not the component endpoint.
    await page.getByRole("button", { name: "Propose new component" }).click();
    const componentDialog = page.getByRole("dialog", { name: "Propose new component" });
    await componentDialog.getByLabel("Component name").fill("B6 Outer Buffer");
    await componentDialog.getByLabel("Component type").selectOption("buffer");
    await componentDialog.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("New component proposed.").waitFor();
    const componentProposal = proposals(sent).at(-1)!;
    assert.equal(componentProposal.body.request_type, "mpa_component");
    assert.equal(componentProposal.body.action, "create");
    assert.equal((componentProposal.body.proposed_payload as Record<string, unknown>).name, "B6 Outer Buffer");

    // Draft ownership: another user's draft is visible but not editable or submittable.
    await page.getByRole("button", { name: /B6 Draft Zone/ }).first().click();
    await page.getByText(/Another user owns the open boundary draft/).waitFor();
    assert.equal(await page.getByRole("button", { name: /boundary draft|boundary revision|Create initial/i }).first().isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "Submit Boundary for Approval" }).count(), 0);

    // Lifecycle request through the existing workflow; a retirement needs a reason.
    await page.getByRole("button", { name: "Request retirement" }).click();
    const lifecycle = page.getByRole("dialog", { name: "Request component retirement" });
    await lifecycle.getByRole("button", { name: "Submit request" }).click();
    await lifecycle.getByText("A reason is required for this request.").waitFor();
    await lifecycle.getByLabel(/Reason/).fill("Merged into the parent reserve.");
    await lifecycle.getByRole("button", { name: "Submit request" }).click();
    await page.getByText("Lifecycle request submitted.").waitFor();
    assert.deepEqual(
      { type: proposals(sent).at(-1)!.body.request_type, action: proposals(sent).at(-1)!.body.action, target: proposals(sent).at(-1)!.body.target_spatial_component_id },
      { type: "mpa_component", action: "retire", target: "comp-draft" },
    );

    const direct = sent.filter((item) => item.path !== "/api/v1/approvals/" && !item.path.includes("/auth/"));
    assert.deepEqual(direct.map((item) => `${item.method} ${item.path}`), [], "Staff never call direct-write endpoints");
    await noAxeFindings(page, "staff management view");
    await context.close();
  });
});

test("Staff new-MPA entry offers only Send to Admin (no local drafts)", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base, "Staff", "/dashboard/map/edit");
    await page.getByRole("button", { name: "Propose MPA Record" }).click();
    await page.getByRole("button", { name: "Send to Admin" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Save Draft" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Save MPA Record" }).count(), 0);
    await context.close();
  });
});

test("Admin direct component and legal-area edits ask for the server's safeguards and retry with them", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin", "/dashboard/map/edit");
    await openManagement(page);
    await page.getByRole("button", { name: "Add component" }).click();
    const dialog = page.getByRole("dialog", { name: "Add spatial component" });
    await dialog.getByLabel("Component name").fill("B6 Outer Buffer");
    await dialog.getByLabel("Component type").selectOption("buffer");
    await dialog.getByRole("button", { name: "Create component" }).click();
    const impact = page.getByRole("dialog", { name: "Public map impact: B6 Map MPA" });
    await impact.waitFor();
    const save = impact.getByRole("button", { name: "Save and remove from public map" });
    assert.equal(await save.isDisabled(), true, "nothing is acknowledged without the explicit confirmation");
    await impact.getByLabel(/I understand that saving removes B6 Map MPA/).check();
    await save.click();
    await page.getByText("Spatial component created.").waitFor();
    const creates = sent.filter((item) => item.path === "/api/v1/mpas/map-mpa/components/");
    assert.equal(creates.length, 2);
    assert.equal("public_visibility_acknowledgement" in creates[0].body, false);
    assert.deepEqual(creates[1].body.public_visibility_acknowledgement, { mpa_id: "map-mpa" });

    await page.getByRole("button", { name: "Edit MPA metadata" }).click();
    const metadata = page.getByRole("dialog", { name: "Edit MPA metadata" });
    await metadata.getByLabel("Declared Total MPA Area (hectares)").fill("11");
    await metadata.getByRole("button", { name: "Save metadata" }).click();
    const source = page.getByRole("dialog", { name: "Declared legal area source" });
    await source.getByLabel("Justification").fill("Gazette correction");
    await source.getByLabel("Linked source ordinance").selectOption("ord-100");
    await source.getByRole("button", { name: "Continue" }).click();
    await page.getByText("MPA metadata updated.").waitFor();
    const patches = sent.filter((item) => item.path === "/api/v1/mpas/map-mpa/" && item.method === "PATCH");
    assert.equal(patches.length, 2);
    assert.deepEqual(patches[1].body.declared_area_source, { justification: "Gazette correction", source_ordinance_id: "ord-100" });
    assert.equal(proposals(sent).length, 0, "Admin edits stay direct");
    await context.close();
  });
});

test("Staff ordinance proposals: correction with a verified source document, and a new ordinance with the distinct-instrument confirmation", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff", "/dashboard/ordinances");
    await page.getByRole("heading", { name: "100", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Register Ordinance" }).count(), 0);
    await page.getByRole("button", { name: "More actions for Ordinance 100" }).click();
    const items = await page.getByRole("menuitem").allInnerTexts();
    assert.deepEqual(items.map((text) => text.trim()), ["Propose correction", "Propose amendment", "Propose replacement", "Propose repeal"]);
    await page.getByRole("menuitem", { name: "Propose correction" }).click();
    const editor = page.getByRole("dialog", { name: "Propose Ordinance correction" });
    await editor.waitFor();
    const documentSelect = editor.getByLabel("Verified source document");
    assert.deepEqual(await documentSelect.locator("option").allInnerTexts(), ["No source document", "ordinance-100.pdf (ordinance)"]);
    await documentSelect.selectOption("doc-verified");
    await editor.getByLabel(/Ordinance Title/).fill("B6 Map Ordinance (Corrected)");
    await editor.getByLabel("Reason for correction").fill("Title typo.");
    await editor.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("Ordinance correction proposed.").waitFor();
    const correction = proposals(sent).at(-1)!;
    assert.equal(correction.body.target_ordinance_id, "ord-100");
    const payload = correction.body.proposed_payload as Record<string, unknown>;
    assert.equal(payload.source_document_id, "doc-verified");
    assert.equal(payload.correction_reason, "Title typo.");
    assert.deepEqual(payload.metadata, { title: "B6 Map Ordinance (Corrected)" });

    await page.getByRole("button", { name: "Propose Ordinance" }).click();
    const create = page.getByRole("dialog", { name: "Propose new Ordinance" });
    await create.getByLabel(/Ordinance Number/).fill("100");
    await create.getByLabel(/Ordinance Title/).fill("A Different Instrument");
    await create.getByLabel("Issuing Body").fill("Provincial Board");
    await create.getByRole("button", { name: "Submit proposal" }).click();
    const confirm = page.getByRole("dialog", { name: "Ordinance number already in use" });
    await confirm.getByRole("button", { name: "This is a legally distinct instrument" }).click();
    await page.getByText("New Ordinance proposed.").waitFor();
    const creates = proposals(sent).filter((item) => item.body.action === "create");
    assert.equal(creates.length, 2);
    assert.equal((creates[0].body.proposed_payload as Record<string, unknown>).confirm_distinct_instrument, undefined);
    assert.equal((creates[1].body.proposed_payload as Record<string, unknown>).confirm_distinct_instrument, true);
    assert.deepEqual(sent.filter((item) => item.path !== "/api/v1/approvals/" && !item.path.includes("/auth/")).map((item) => `${item.method} ${item.path}`), []);
    await context.close();
  });
});

test("Staff request tracking labels every proposal type and shows rejection reasons", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const approvals = [
      approval("r1", "mpa", "create", "pending", { proposal_label: "B6 New Sanctuary (new MPA)" }),
      approval("r2", "ordinance", "update", "rejected", { target_ordinance_number: "100", rejection_reason: "Source does not support the change." }),
      approval("r3", "mpa_component", "create", "approved", { proposal_label: "B6 Outer Buffer (new component)", target_mpa_name: "B6 Map MPA" }),
    ];
    const { page, context } = await open(browser, base, "Staff", "/dashboard/notifications", { approvals });
    await page.getByText("B6 New Sanctuary (new MPA)").waitFor();
    assert.ok(await page.getByText("New MPA", { exact: true }).first().isVisible());
    assert.ok(await page.getByText(/not official until approved/).isVisible());
    await page.getByRole("tab", { name: /Rejected/ }).click();
    await page.getByText("Ordinance 100").waitFor();
    assert.ok(await page.getByText("Ordinance correction", { exact: true }).isVisible());
    assert.ok(await page.getByText(/Source does not support the change\./).isVisible());
    await page.getByRole("tab", { name: /Approved/ }).click();
    assert.ok(await page.getByText("B6 Outer Buffer (new component)").isVisible());
    await context.close();
  });
});

test("Staff proposal surfaces fit phone width and pass axe in light and dark themes", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const theme of ["dark", "light"] as const) {
      // Navigate at desktop width (the phone list/sheet flow is covered by MapEditor.workspace), then review at phone width.
      const { page, context } = await open(browser, base, "Staff", "/dashboard/map/edit", { theme });
      await openManagement(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(250);
      // At phone width the selection (and its actions) live in the details sheet.
      await page.getByRole("button", { name: "Details" }).click();
      const sheet = page.getByRole("dialog", { name: "Selected MPA" });
      await sheet.getByRole("region", { name: "Manage components & lifecycle" }).waitFor();
      const managementOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(managementOverflow <= 0, `${theme}: workspace overflows by ${managementOverflow}px`);
      await sheet.getByRole("button", { name: "Propose metadata change" }).click();
      const dialog = page.getByRole("dialog", { name: "Propose MPA metadata change" });
      await dialog.waitFor();
      await page.waitForTimeout(250);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `${theme}: page overflows by ${overflow}px`);
      const found = await scanAccessibility(page, { include: "[role='dialog']" });
      assert.deepEqual(found.map((finding) => `${finding.id}: ${finding.help}`), [], `${theme}: metadata proposal dialog accessibility`);
      await page.keyboard.press("Escape");
      await context.close();
    }
  });
});


async function fillNewMpaForm(page: Page, name: string, ordinanceNumber = "B6-900") {
  const dialog = page.getByTestId("mpa-record-dialog");
  await dialog.waitFor();
  await dialog.getByRole("textbox", { name: "MPA Name / Complete Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "Short Name" }).fill("B6 Short");
  await dialog.getByRole("textbox", { name: "Municipality / City" }).fill("Puerto Princesa City");
  await dialog.getByRole("textbox", { name: "Province" }).fill("Palawan");
  await dialog.getByRole("textbox", { name: "Ordinance Number" }).fill(ordinanceNumber);
  await dialog.getByRole("textbox", { name: "Ordinance Title" }).fill("B6 Sanctuary Ordinance");
  await dialog.getByRole("textbox", { name: "Issuing Body" }).fill("City Council");
  const component = dialog.getByRole("article", { name: "Boundary component 1" });
  await component.getByRole("textbox", { name: "Component Name" }).fill("B6 Main Reserve");
  await component.getByLabel("Component Role / Zone Type").selectOption("reserve");
  const points: Array<[string, string]> = [["9.7", "118.7"], ["9.7", "118.72"], ["9.71", "118.71"]];
  for (const [index, [lat, lng]] of points.entries()) {
    await component.getByRole("textbox", { name: `Point ${index + 1} latitude` }).fill(lat);
    await component.getByRole("textbox", { name: `Point ${index + 1} longitude` }).fill(lng);
  }
  return dialog;
}

test("Staff completes the new-MPA form: failures keep every entry, a possible duplicate asks for confirmation, and the proposal is submitted", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff", "/dashboard/map/edit");
    await page.getByRole("button", { name: "Propose MPA Record" }).click();

    // A refused submission keeps the user's input and shows the server's reason inline.
    const dialog = await fillNewMpaForm(page, "Rejected Sanctuary");
    await dialog.getByRole("button", { name: "Send to Admin" }).click();
    const inline = dialog.getByTestId("mpa-submit-error");
    await inline.waitFor();
    assert.match(await inline.innerText(), /The ordinance title is not acceptable/);
    assert.equal(await dialog.getByRole("textbox", { name: "MPA Name / Complete Name" }).inputValue(), "Rejected Sanctuary");
    assert.equal(await dialog.getByRole("textbox", { name: "Short Name" }).inputValue(), "B6 Short");
    assert.equal(await dialog.getByRole("textbox", { name: "Ordinance Title" }).inputValue(), "B6 Sanctuary Ordinance");
    assert.equal(await dialog.getByRole("article", { name: "Boundary component 1" }).getByRole("textbox", { name: "Point 2 longitude" }).inputValue(), "118.72");

    // A possible duplicate: the server names the issue, the user confirms explicitly, and only then is the flag sent.
    await dialog.getByRole("textbox", { name: "MPA Name / Complete Name" }).fill("Existing Sanctuary");
    await dialog.getByRole("button", { name: "Send to Admin" }).click();
    const confirm = page.getByRole("dialog", { name: "Possible duplicate MPA" });
    await confirm.waitFor();
    await confirm.getByRole("button", { name: "This is a distinct MPA" }).click();
    await page.getByText('New MPA "Existing Sanctuary" proposed.').waitFor();
    await dialog.waitFor({ state: "hidden" });

    const creates = proposals(sent).filter((item) => item.body.request_type === "mpa" && item.body.action === "create");
    assert.equal(creates.length, 3);
    const final = creates[2].body.proposed_payload as Record<string, unknown>;
    assert.equal(final.confirm_distinct_mpa, true);
    assert.equal((creates[0].body.proposed_payload as Record<string, unknown>).confirm_distinct_mpa, undefined);
    assert.equal((final.mpa as Record<string, unknown>).short_name, "B6 Short");
    assert.equal((final.mpa as Record<string, unknown>).province, "Palawan");
    for (const component of final.components as Array<Record<string, unknown>>) assert.equal(component.apply_immediately, false, "a proposal never publishes geometry");
    assert.deepEqual(sent.filter((item) => item.path !== "/api/v1/approvals/" && !item.path.includes("/auth/")), [], "no direct write");
    await context.close();
  });
});

test("Date established is part of the new-MPA entry: Staff proposals and the Admin direct entry send it, or null when blank", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    // Staff: the proposal carries the entered date.
    let { page, context, sent } = await open(browser, base, "Staff", "/dashboard/map/edit");
    await page.getByRole("button", { name: "Propose MPA Record" }).click();
    let dialog = await fillNewMpaForm(page, "Dated Sanctuary");
    const date = dialog.getByLabel("Date established");
    assert.equal(await date.getAttribute("type"), "date");
    assert.equal(await date.inputValue(), "", "blank by default: no date is assumed");
    assert.equal(await date.getAttribute("required"), null, "optional");
    assert.match(await page.locator(`#${await date.getAttribute("aria-describedby")}`).innerText(), /^Used to determine MPA age eligibility for MEAT assessments\. Leave blank if not documented; age eligibility cannot be determined until a date is recorded\.$/);
    // POL-05: the picker stops at today, and a typed future date is refused with field feedback; nothing is sent.
    // "Today" is the Manila calendar date, as on the backend.
    const today = manilaTodayIso();
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    assert.equal(await date.getAttribute("max"), today);
    await date.fill(tomorrow);
    assert.equal(await date.getAttribute("aria-invalid"), "true");
    assert.match(await dialog.locator("#date-established-error").innerText(), /cannot be in the future/);
    await dialog.getByRole("button", { name: "Send to Admin" }).click();
    assert.equal(proposals(sent).length, 0, "a future date is not sent");
    // A partly typed date is invalid, not a blank (missing) date.
    await date.fill("");
    await date.click();
    await page.keyboard.type("12");
    await date.blur();
    assert.equal(await date.evaluate((node) => (node as HTMLInputElement).validity.badInput), true);
    assert.match(await dialog.locator("#date-established-error").innerText(), /valid date established/);
    await dialog.getByRole("button", { name: "Send to Admin" }).click();
    assert.equal(proposals(sent).length, 0, "an incomplete date is not sent");
    await date.fill(today);
    assert.equal(await date.getAttribute("aria-invalid"), null, "today is accepted");
    await date.fill("2010-03-01");
    await dialog.getByRole("button", { name: "Send to Admin" }).click();
    await page.getByText('New MPA "Dated Sanctuary" proposed.').waitFor();
    const create = proposals(sent).find((item) => item.body.request_type === "mpa" && item.body.action === "create")!;
    assert.equal(((create.body.proposed_payload as Record<string, unknown>).mpa as Record<string, unknown>).date_established, "2010-03-01");
    await context.close();

    // Admin direct entry: blank is sent as null, an entered date as entered (the mock refuses both as possible duplicates).
    ({ page, context, sent } = await open(browser, base, "Admin", "/dashboard/map/edit"));
    await page.getByRole("button", { name: "Add MPA Record" }).click();
    dialog = await fillNewMpaForm(page, "Existing Sanctuary");
    const attempt = async () => {
      await dialog.getByRole("button", { name: "Save MPA Record", exact: true }).click();
      const confirm = page.getByRole("dialog", { name: "Possible duplicate MPA" });
      await confirm.waitFor();
      await confirm.getByRole("button", { name: "Cancel" }).click();
      await confirm.waitFor({ state: "hidden" });
    };
    await attempt();
    await dialog.getByLabel("Date established").fill("2004-06-15");
    await attempt();
    const entries = sent.filter((item) => item.path === "/api/v1/manual-mpa-entries/");
    assert.equal(entries.length, 2);
    assert.equal("date_established" in (entries[0].body.mpa as object), true);
    assert.equal((entries[0].body.mpa as Record<string, unknown>).date_established, null);
    assert.equal((entries[1].body.mpa as Record<string, unknown>).date_established, "2004-06-15");
    assert.equal(proposals(sent).length, 0, "the Admin entry is direct");
    await context.close();
  });
});

test("UX-11B: the new-MPA Legal Basis sends the ordinance's enacted and effectivity dates (blank as null) for Staff and Admin", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    let { page, context, sent } = await open(browser, base, "Staff", "/dashboard/map/edit");
    await page.getByRole("button", { name: "Propose MPA Record" }).click();
    let dialog = await fillNewMpaForm(page, "Legal Dates Sanctuary");
    const legalBasis = dialog.getByRole("heading", { name: "B. LEGAL BASIS" }).locator("xpath=ancestor::section[1]");
    for (const label of ["Adoption Date", "Approval Date", "Enacted Date", "Effectivity Date"]) await legalBasis.getByLabel(label, { exact: true }).waitFor();
    assert.equal(await dialog.getByRole("heading", { name: "A. MPA BASIC INFORMATION" }).locator("xpath=ancestor::section[1]").getByLabel("Enacted Date").count(), 0, "ordinance dates are not MPA information");
    assert.match(await legalBasis.getByTestId("legal-dates-help").innerText(), /separate legal facts[\s\S]*a different date is refused/);
    await legalBasis.getByLabel("Enacted Date", { exact: true }).fill("2009-02-02");
    await legalBasis.getByLabel("Effectivity Date", { exact: true }).fill("2009-03-01");
    await dialog.getByRole("button", { name: "Send to Admin" }).click();
    await page.getByText('New MPA "Legal Dates Sanctuary" proposed.').waitFor();
    const proposal = proposals(sent).find((item) => item.body.request_type === "mpa" && item.body.action === "create")!;
    const ordinance = (proposal.body.proposed_payload as Record<string, unknown>).ordinance as Record<string, unknown>;
    assert.deepEqual([ordinance.date_enacted, ordinance.effectivity_date], ["2009-02-02", "2009-03-01"]);
    await context.close();

    ({ page, context, sent } = await open(browser, base, "Admin", "/dashboard/map/edit"));
    await page.getByRole("button", { name: "Add MPA Record" }).click();
    dialog = await fillNewMpaForm(page, "Existing Sanctuary");
    await dialog.getByRole("button", { name: "Save MPA Record", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Possible duplicate MPA" });
    await confirm.waitFor();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    const entry = sent.find((item) => item.path === "/api/v1/manual-mpa-entries/")!;
    const entryOrdinance = entry.body.ordinance as Record<string, unknown>;
    assert.deepEqual([entryOrdinance.date_enacted, entryOrdinance.effectivity_date], [null, null], "blank dates are sent as null, never inferred");
    assert.equal(entry.body.adoption_date, null, "adoption stays its own field");
    await context.close();
  });
});

test("Staff metadata proposals include short name, municipality and province, and a refusal keeps the dialog and its values", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff", "/dashboard/map/edit");
    await openManagement(page);
    await page.getByRole("button", { name: "Propose metadata change" }).click();
    const dialog = page.getByRole("dialog", { name: "Propose MPA metadata change" });
    for (const label of ["Short name", "Municipality / City", "Province"]) assert.ok(await dialog.getByLabel(label).isVisible(), `${label} field is available`);

    await dialog.getByLabel("Short name").fill("B6 Map");
    await dialog.getByLabel("Municipality / City").fill("Invalid City");
    await dialog.getByLabel("Province").fill("Palawan");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    const alert = dialog.getByRole("alert");
    await alert.waitFor();
    assert.match(await alert.innerText(), /Enter a municipality that exists in Palawan/);
    assert.equal(await dialog.getByLabel("Short name").inputValue(), "B6 Map");
    assert.equal(await dialog.getByLabel("Municipality / City").inputValue(), "Invalid City");
    assert.equal(await dialog.getByLabel("Province").inputValue(), "Palawan");

    await dialog.getByLabel("Municipality / City").fill("Puerto Princesa City");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("MPA metadata change proposed.").waitFor();
    const updates = proposals(sent).filter((item) => item.body.request_type === "mpa" && item.body.action === "update");
    assert.equal(updates.length, 2);
    assert.deepEqual(updates[1].body.proposed_payload, { short_name: "B6 Map", municipality: "Puerto Princesa City", province: "Palawan" });
    assert.equal(updates[1].body.target_mpa_id, "map-mpa");
    assert.deepEqual(sent.filter((item) => item.path !== "/api/v1/approvals/" && !item.path.includes("/auth/")), []);
    await context.close();
  });
});

test("POL-03: the refined Staff metadata proposal sends only intended changes with an optional reason, and refuses same-field conflicts", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    // What a fresh single-record read returns; the workspace list (and so the dialog) keeps showing `MPA`.
    let server: Record<string, unknown> = { ...MPA };
    const { page, context, sent } = await open(browser, base, "Staff", "/dashboard/map/edit", { serverMpa: () => server });
    await openManagement(page);
    const openDialog = async () => {
      await page.getByRole("button", { name: "Propose metadata change" }).click();
      const dialog = page.getByRole("dialog", { name: "Propose MPA metadata change" });
      await dialog.waitFor();
      return dialog;
    };
    const updates = () => proposals(sent).filter((item) => item.body.request_type === "mpa" && item.body.action === "update");
    const expectValue = async (field: Locator, value: string) => {
      for (let attempt = 0; attempt < 50 && await field.inputValue() !== value; attempt += 1) await page.waitForTimeout(100);
      assert.equal(await field.inputValue(), value);
    };

    let dialog = await openDialog();
    // POL-03 unified: the shared record form in its metadata scope: the record's own sections, fields and order (the separate dialog is
    // retired); the stored classification is pre-selected under its readable label.
    for (const heading of ["A. MPA BASIC INFORMATION", "Public information", "D. DECLARED LEGAL AREA", "PROPOSAL INFORMATION"]) {
      assert.ok(await dialog.getByRole("heading", { name: heading }).isVisible(), `${heading} section`);
    }
    for (const absent of ["B. LEGAL BASIS", "C. SPATIAL COMPONENTS / BOUNDARIES"]) {
      assert.equal(await dialog.getByRole("heading", { name: absent }).count(), 0, `${absent} is not part of the metadata scope`);
    }
    const ids = await dialog.locator("input, select, textarea, button[role=combobox]").evaluateAll((nodes) => nodes.map((node) => node.id));
    assert.deepEqual(ids, ["management-type", "mpa-name", "short-name", "sitio", "barangay", "municipality", "province", "date-established",
      "location-description", "public-description", "public-history", "declared-area", "proposal-reason"]);
    const classification = dialog.getByRole("combobox", { name: "MPA Classification" });
    // POL-01: the earlier value stays selected and kept, clearly marked as not offered for new assignments
    assert.equal(await classification.innerText(), "Marine Sanctuary (recorded value, kept; not offered for new assignments)");
    assert.equal(await dialog.getByLabel("MPA Name / Complete Name").inputValue(), "B6 Map MPA");
    assert.equal(await dialog.getByLabel("Location / Area Covered").inputValue(), "Tagburos");
    assert.equal(await dialog.getByLabel("Sitio").evaluate((node) => `${node.tagName}:${(node as HTMLInputElement).maxLength}`), "INPUT:255");
    assert.match(await dialog.getByText(/age eligibility for MEAT assessments/).innerText(), /Leave blank if not documented/);
    assert.match(await dialog.getByTestId("mpa-proposal-note").innerText(), /until an Admin approves them/);

    // 1. Another user renames the MPA after the dialog opened; the Staff member edits only the short name. The name is not proposed back.
    server = { ...MPA, name: "Renamed by Admin" };
    await dialog.getByLabel("Short Name").fill("B6 Map");
    await dialog.getByLabel(/Reason for change/).fill("Matches the 2026 survey sheet.");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("MPA metadata change proposed.").waitFor();
    assert.deepEqual(updates()[0].body.proposed_payload, { short_name: "B6 Map" }, "only the intended field");
    assert.equal(updates()[0].body.reason, "Matches the 2026 survey sheet.", "the optional reason travels with the request");

    // 2. Same-field conflict: the short name was ALSO changed on the server since the dialog opened. Nothing is sent; values are kept.
    server = { ...MPA, short_name: "Changed elsewhere" };
    dialog = await openDialog();
    await dialog.getByLabel("Short Name").fill("B6 Map 2");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    const conflict = dialog.getByTestId("mpa-submit-error");
    await conflict.waitFor();
    assert.match(await conflict.innerText(), /Short Name was changed by someone else[\s\S]*close this form and open it again/);
    assert.doesNotMatch(await conflict.innerText(), /Refresh the MPA record and try again/, "one instruction, not two");
    assert.equal(await dialog.getByLabel("Short Name").inputValue(), "B6 Map 2");
    assert.equal(updates().length, 1, "a conflicting change is not proposed");
    // The conflict reloads the list, so closing and opening the form again shows the current value (no repeated conflict loop).
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("alertdialog", { name: "Discard unsaved changes?" }).getByRole("button", { name: /Discard/ }).click();
    await dialog.waitFor({ state: "detached" });
    dialog = await openDialog();
    await expectValue(dialog.getByLabel("Short Name"), "Changed elsewhere");

    // 3. A reason alone is not a change; a clearing is. 4. The reason never satisfies the declared-area safeguard.
    await dialog.getByLabel(/Reason for change/).fill("Only a reason");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await dialog.getByTestId("mpa-submit-error").getByText("No metadata changes to propose.").waitFor();
    assert.equal(updates().length, 1);
    await dialog.getByLabel("Location / Area Covered").fill("");
    await dialog.getByLabel("Declared Total MPA Area (hectares)").fill("12.5");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    const source = page.getByRole("dialog", { name: "Declared legal area source" });
    await source.waitFor();
    assert.equal(await source.getByLabel("Justification").inputValue(), "", "the reason is not copied into the justification");
    await source.getByRole("button", { name: "Continue" }).click();
    await source.getByText("Explain why the declared legal area changes.").waitFor();
    await source.getByLabel("Justification").fill("Gazette correction");
    await source.getByLabel("Written source reference").fill("City Gazette 2026, p. 2");
    await source.getByRole("button", { name: "Continue" }).click();
    // A successful proposal closes the dialog (the earlier proposal's toast may still be showing).
    await dialog.waitFor({ state: "detached" });
    const last = updates().at(-1)!;
    assert.deepEqual(last.body.proposed_payload, {
      barangay: null, declared_area_ha: 12.5, declared_area_source: { justification: "Gazette correction", source_reference: "City Gazette 2026, p. 2" },
    });
    assert.equal(last.body.reason, "Only a reason");
    // Nothing but approval requests was written.
    assert.deepEqual(sent.filter((item) => item.path !== "/api/v1/approvals/" && !item.path.includes("/auth/")), []);
    await context.close();
  });
});

test("POL-03: the metadata-scope record form is accessible, shows a theme-matched date picker and fits a phone in both themes", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const theme of ["dark", "light"] as const) {
      const { page, context } = await open(browser, base, "Staff", "/dashboard/map/edit", { theme });
      await openManagement(page);
      await page.getByRole("button", { name: "Propose metadata change" }).click();
      const dialog = page.getByRole("dialog", { name: "Propose MPA metadata change" });
      await dialog.waitFor();
      // Keyboard: the classification is the first field and Tab moves on to the name.
      await dialog.getByRole("combobox", { name: "MPA Classification" }).focus();
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement?.id), "mpa-name");
      const date = dialog.getByLabel("Date established");
      assert.equal(await date.evaluate((node) => getComputedStyle(node).colorScheme), theme, `${theme}: the date picker follows the theme`);
      // The dialog itself adapts: desktop, then a phone viewport.
      for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(viewport);
        await page.waitForTimeout(400);
        const overflow = await dialog.evaluate((node) => node.scrollWidth - node.clientWidth);
        assert.ok(overflow <= 1, `${theme} ${viewport.width}px: no horizontal overflow (${overflow}px)`);
        const box = await dialog.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= viewport.width + 1, `${theme} ${viewport.width}px: the dialog fits the viewport`);
        // The body scrolls; the footer actions stay visible without scrolling the page.
        for (const name of ["Submit proposal", "Cancel"]) assert.ok(await dialog.getByRole("button", { name }).isVisible(), `${theme} ${viewport.width}px: ${name} visible`);
        const found = await scanAccessibility(page, { include: '[role="dialog"]' });
        assert.deepEqual(found.map((finding) => `${finding.id}: ${finding.help}`), [], `${theme} ${viewport.width}px: accessibility`);
      }
      // Unsaved-change protection is unchanged: an untouched form closes at once.
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await context.close();
    }
  });
});

async function openRecord(page: Page) {
  // Select the MPA in the workspace list, then open its full record from the selection panel.
  await page.getByRole("button", { name: /B6 Map MPA/ }).first().click();
  await page.getByRole("button", { name: "Open MPA record" }).click();
  const record = page.getByRole("dialog", { name: /Marine Protected Area Record/ });
  await record.waitFor();
  return record;
}

test("Staff Propose change from the MPA record opens the shared record edit form, keeps values on refusal and never writes directly", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff", "/dashboard/map/edit");
    const record = await openRecord(page);
    // The official record stays read-only for Staff; the only action is a proposal.
    await record.getByText("Manual encoded entry · Read-only", { exact: true }).waitFor();
    assert.equal(await record.getByRole("button", { name: "Edit", exact: true }).count(), 0);
    assert.match(await record.getByTestId("staff-proposal-hint").innerText(), /nothing changes until they are approved/);
    assert.match(await record.getByTestId("legal-basis-note").innerText(), /Ordinances module/);
    await record.getByText("B6 Map Ordinance").first().waitFor(); // the linked Ordinance is shown, as read-only text
    // The recorded status is labelled as such; this MPA's derived standing is shown beside it.
    await record.getByText("Recorded Legal Status", { exact: true }).waitFor();
    assert.match(await record.getByTestId("legal-standing-note").innerText(), /recorded status is the value stored on the ordinance[\s\S]*Current\./);
    assert.equal(await record.getByRole("textbox").count(), 0, "no editable text control in the read-only record");
    // POL-03 (D2): a Marine Sanctuary is shown as such, not collapsed to "Locally Managed MPA".
    const classificationRow = record.getByText("MPA Classification", { exact: true }).locator("..");
    assert.match(await classificationRow.innerText(), /Marine Sanctuary/);
    assert.doesNotMatch(await classificationRow.innerText(), /Locally/);

    const found = await scanAccessibility(page, { include: '[role="dialog"]' });
    assert.deepEqual(found.map((finding) => `${finding.id}: ${finding.help}`), [], "read-only record with the Staff proposal action: accessibility");
    await record.getByRole("button", { name: "Propose change" }).click();
    // POL-03 unified: the SAME record edit form an Admin uses (View -> Edit hand-off), not a separate metadata dialog.
    const dialog = page.getByRole("dialog", { name: "Marine Protected Area Record — Propose change" });
    await dialog.waitFor();
    assert.equal(await page.getByRole("dialog").count(), 1, "one dialog at a time");
    assert.ok(await dialog.getByRole("heading", { name: "C. SPATIAL COMPONENTS / BOUNDARIES" }).isVisible(), "the complete record, not only metadata");
    assert.equal(await dialog.getByRole("textbox", { name: /Ordinance Number|Ordinance Title|Issuing Body|Adoption Date|Approval Date/ }).count(), 0, "linked-ordinance data stays read-only");

    // A refusal keeps the form and every entered value.
    await dialog.getByLabel("Short name").fill("B6 Map");
    await dialog.getByLabel("Municipality / City").fill("Invalid City");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    const alert = dialog.getByTestId("mpa-submit-error");
    await alert.waitFor();
    assert.match(await alert.innerText(), /Enter a municipality that exists in Palawan/);
    assert.match(await alert.innerText(), /No proposal was filed/);
    assert.equal(await dialog.getByLabel("Short name").inputValue(), "B6 Map");
    assert.equal(await dialog.getByLabel("Municipality / City").inputValue(), "Invalid City");

    await dialog.getByLabel("Municipality / City").fill("Puerto Princesa City");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("Change proposed.").waitFor();
    const updates = proposals(sent).filter((item) => item.body.request_type === "mpa" && item.body.action === "update");
    assert.equal(updates.length, 2);
    assert.deepEqual(updates[1].body.proposed_payload, { short_name: "B6 Map", municipality: "Puerto Princesa City" });
    assert.equal(updates[1].body.target_mpa_id, "map-mpa");
    // Nothing but approval requests was written: no direct MPA, component, ordinance or boundary write, and never a new-MPA proposal.
    assert.deepEqual(sent.filter((item) => item.path !== "/api/v1/approvals/" && !item.path.includes("/auth/")), []);
    assert.equal(proposals(sent).some((item) => item.body.request_type === "mpa" && item.body.action === "create"), false);
    // Back on the official, unchanged record; Admin review is the only way it changes.
    await page.getByRole("dialog", { name: "Marine Protected Area Record", exact: true }).waitFor();
    await context.close();
  });
});

test("Admin keeps direct Edit with no Propose change, and Legal Basis is read-only linked Ordinance data in Edit", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base, "Admin", "/dashboard/map/edit");
    const record = await openRecord(page);
    assert.equal(await record.getByRole("button", { name: "Propose change" }).count(), 0);
    await record.getByRole("button", { name: "Edit", exact: true }).click();
    const edit = page.getByRole("dialog", { name: /Marine Protected Area Record — Edit/ });
    await edit.waitFor();
    assert.ok(await edit.getByRole("textbox", { name: /MPA Name/ }).isEditable(), "MPA fields stay directly editable for Admin");
    // POL-01 (D1): Edit shows the stored Marine Sanctuary itself (kept, never collapsed or converted) and offers only the two adopted
    // classifications for a new assignment.
    const classification = edit.getByRole("combobox", { name: "MPA Classification" });
    assert.equal(await classification.innerText(), "Marine Sanctuary (recorded value, kept; not offered for new assignments)");
    await classification.click();
    assert.deepEqual(await page.getByRole("option").allInnerTexts(), ["Marine Sanctuary (recorded value, kept; not offered for new assignments)", "Locally Managed MPA", "NIPAS Protected Seascape"]);
    await page.keyboard.press("Escape");
    assert.match(await edit.getByTestId("legal-basis-note").innerText(), /Ordinances module/);
    for (const name of [/Ordinance Number/, /Ordinance Title/, /Issuing Body/, /Source \/ Legal Reference/, /Adoption Date/, /Approval Date/]) {
      assert.equal(await edit.getByRole("textbox", { name }).count(), 0, `${name} is not an editable control`);
    }
    assert.equal(await edit.getByRole("combobox", { name: /Legal Status/ }).count(), 0);
    // Ecosystem coverage and ordinance rules are recorded data the save cannot persist: read-only, with pointers.
    assert.equal(await edit.getByRole("checkbox", { name: /Mangrove|Seagrass|Coral reef/ }).count(), 0);
    assert.equal(await edit.locator("#add-permitted-activity, #add-prohibited-activity, #add-restriction, #add-penalty").count(), 0);
    assert.match(await edit.getByTestId("recorded-ecosystem-note").innerText(), /Ecosystem Inventory/);
    assert.equal(await edit.getByTestId("recorded-rules-note").count(), 4);
    assert.ok(await edit.getByRole("spinbutton", { name: /Declared Total MPA Area/ }).isEditable(), "the declared area is still editable");
    await context.close();
  });
});

const LEGAL_NOUN = { amend: "amendment", replace: "replacement", repeal: "repeal" } as const;

async function openLegalProposal(page: Page, action: keyof typeof LEGAL_NOUN, menuOpen = false) {
  if (!menuOpen) await page.getByRole("button", { name: "More actions for Ordinance 100" }).click();
  await page.getByRole("menuitem", { name: `Propose ${LEGAL_NOUN[action]}` }).click();
  const editor = page.getByRole("dialog", { name: `Propose ordinance ${LEGAL_NOUN[action]}` });
  await editor.waitFor();
  return editor;
}

const directLegalRoutes = (sent: Sent[]) => sent.filter((item) => /\/ordinances\/[^/]+\/(amendments|replacements|repeals)\/$/.test(item.path));

test("Staff propose an amendment, a replacement and a repeal of an existing ordinance, only through approvals", { timeout: 360_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff", "/dashboard/ordinances");
    await page.getByRole("heading", { name: "100", exact: true }).waitFor();
    await page.getByRole("button", { name: "More actions for Ordinance 100" }).click();
    // Staff get proposals only: never the Admin direct legal-layer actions, edit, or delete.
    const items = (await page.getByRole("menuitem").allInnerTexts()).map((text) => text.trim());
    assert.deepEqual(items, ["Propose correction", "Propose amendment", "Propose replacement", "Propose repeal"]);

    for (const action of ["amend", "replace", "repeal"] as const) {
      const editor = await openLegalProposal(page, action, action === "amend");
      // The target and the new instrument are identified, and the unverified nature of the citation is stated.
      const banner = await editor.getByTestId("legal-proposal-banner").innerText();
      assert.match(banner, new RegExp(`proposing the ${LEGAL_NOUN[action]} of Ordinance 100 — B6 Map Ordinance`));
      assert.match(banner, /NEW legal instrument/);
      assert.match(banner, /pending proposal only/);
      assert.match(await editor.getByTestId("citation-unverified-note").innerText(), /not independently verified legal evidence/);
      assert.ok(await editor.getByText("Unverified", { exact: true }).first().isVisible());

      // Required citation and effective date: refused locally with the entries kept.
      await editor.getByRole("textbox", { name: "Ordinance Number" }).fill(`NEW-${action}`);
      await editor.getByLabel(/Ordinance Title/).fill(`Instrument ${action}`);
      await editor.getByLabel(/Issuing Body/).fill("City Council");
      await editor.getByRole("button", { name: "Submit proposal" }).click();
      // The footer keeps the first problem; guided validation also shows each field's message inline (lib/guidedValidation).
      await editor.getByTestId("ordinance-save-error").getByText(/Enter the written legal citation/).waitFor();
      assert.match(await editor.locator("#ordinance-related-legal-reference-error").innerText(), /Enter the written legal citation/);
      assert.equal(await editor.getByLabel(/Ordinance Title/).inputValue(), `Instrument ${action}`);
      await editor.getByLabel(/Written legal citation/).fill("N/A");
      await editor.getByRole("button", { name: "Submit proposal" }).click();
      await editor.getByTestId("ordinance-save-error").getByText(/A placeholder is not enough/).waitFor();
      await editor.getByLabel(/Written legal citation/).fill("Ordinance No. 101, Series of 2023, Section 4");
      await editor.getByRole("button", { name: "Submit proposal" }).click();
      await editor.getByTestId("ordinance-save-error").getByText(/An effective date is required/).waitFor();
      assert.equal(await editor.getByLabel(/Written legal citation/).inputValue(), "Ordinance No. 101, Series of 2023, Section 4");
      assert.equal(proposals(sent).filter((item) => ["amend", "replace", "repeal"].includes(String(item.body.action))).length, ["amend", "replace", "repeal"].indexOf(action), "nothing is sent while it is incomplete");

      await editor.getByLabel(/Legal relationship effective date/).fill(action === "repeal" ? "2099-05-01" : "2024-01-01");
      await editor.getByLabel("Relationship note").fill("Proposed by Staff.");
      await editor.getByRole("button", { name: "Submit proposal" }).click();
      await page.getByText(`Ordinance ${LEGAL_NOUN[action]} proposed.`).waitFor();
      await editor.waitFor({ state: "detached" });

      const submitted = proposals(sent).filter((item) => item.body.action === action);
      assert.equal(submitted.length, 1);
      const body = submitted[0].body;
      assert.equal(body.request_type, "ordinance");
      assert.equal(body.target_ordinance_id, "ord-100");
      const payload = body.proposed_payload as Record<string, unknown>;
      assert.equal((payload.metadata as Record<string, unknown>).ordinance_number, `NEW-${action}`);
      assert.equal((payload.metadata as Record<string, unknown>).source_reference, "Ordinance No. 101, Series of 2023, Section 4");
      assert.equal(payload.effective_date, action === "repeal" ? "2099-05-01" : "2024-01-01");
      assert.equal(payload.relationship_note, "Proposed by Staff.");
      assert.deepEqual(payload.mpa_associations, [{ mpa_id: "map-mpa", relationship_scope: "primary", is_primary: true }]);
      assert.equal("legal_status" in payload, false);
    }
    // Everything sent was a proposal; the Admin-only legal-layer routes were never touched.
    assert.deepEqual(directLegalRoutes(sent), []);
    assert.deepEqual(sent.filter((item) => item.path !== "/api/v1/approvals/" && !item.path.includes("/auth/")), []);
    await context.close();
  });
});

test("a refused legal proposal keeps every entry and shows the backend's reason, then can be corrected and sent", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff", "/dashboard/ordinances");
    await page.getByRole("heading", { name: "100", exact: true }).waitFor();
    const editor = await openLegalProposal(page, "amend");
    await editor.getByRole("textbox", { name: "Ordinance Number" }).fill("REFUSED-1");
    await editor.getByLabel(/Ordinance Title/).fill("Refused instrument");
    await editor.getByLabel(/Issuing Body/).fill("City Council");
    await editor.getByLabel(/Written legal citation/).fill("Ordinance No. 55, Series of 2024");
    await editor.getByLabel(/Legal relationship effective date/).fill("2024-03-01");
    await editor.getByLabel("Relationship note").fill("Keep this note.");
    await editor.getByRole("button", { name: "Submit proposal" }).click();
    const alert = editor.getByRole("alert");
    await alert.waitFor();
    assert.match(await alert.innerText(), /would leave the legal outcome ambiguous/);
    // The dialog is still open and nothing was lost.
    assert.equal(await editor.getByRole("textbox", { name: "Ordinance Number" }).inputValue(), "REFUSED-1");
    assert.equal(await editor.getByLabel(/Ordinance Title/).inputValue(), "Refused instrument");
    assert.equal(await editor.getByLabel(/Written legal citation/).inputValue(), "Ordinance No. 55, Series of 2024");
    assert.equal(await editor.getByLabel(/Legal relationship effective date/).inputValue(), "2024-03-01");
    assert.equal(await editor.getByLabel("Relationship note").inputValue(), "Keep this note.");
    assert.equal(proposals(sent).filter((item) => item.body.action === "amend").length, 1, "the refused attempt reached /approvals/ once");

    await editor.getByRole("textbox", { name: "Ordinance Number" }).fill("NEW-amend-fixed");
    await editor.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("Ordinance amendment proposed.").waitFor();
    assert.equal(proposals(sent).filter((item) => item.body.action === "amend").length, 2);
    assert.deepEqual(directLegalRoutes(sent), []);
    await context.close();
  });
});

test("Admins keep their direct legal-layer actions and are not offered Staff proposals", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base, "Admin", "/dashboard/ordinances");
    await page.getByRole("heading", { name: "100", exact: true }).waitFor();
    await page.getByRole("button", { name: "More actions for Ordinance 100" }).click();
    const items = (await page.getByRole("menuitem").allInnerTexts()).map((text) => text.trim());
    assert.deepEqual(items.filter((text) => /Amend|Replace|Repeal/.test(text)), ["Amend Ordinance", "Replace Ordinance", "Repeal Ordinance"]);
    assert.equal(items.some((text) => /^Propose/.test(text)), false);
    await context.close();
  });
});

test("Staff request tracking labels legal lifecycle proposals and their targets", { timeout: 120_000 }, async () => {
  await withServer(async (browser, base) => {
    const approvals = [
      approval("l1", "ordinance", "amend", "pending", { target_ordinance_id: "ord-100", target_ordinance_number: "100", proposal_label: "Amendment of Ordinance 100 by Ordinance NEW-1" }),
      approval("l2", "ordinance", "replace", "pending", { target_ordinance_id: "ord-100", target_ordinance_number: "100", proposal_label: "Replacement of Ordinance 100 by Ordinance NEW-2" }),
      approval("l3", "ordinance", "repeal", "rejected", { target_ordinance_id: "ord-100", target_ordinance_number: "100", proposal_label: "Repeal of Ordinance 100 by Ordinance NEW-3", rejection_reason: "Not yet enacted." }),
    ];
    const { page, context } = await open(browser, base, "Staff", "/dashboard/notifications", { approvals });
    await page.getByText("Amendment of Ordinance 100 by Ordinance NEW-1").waitFor();
    assert.ok(await page.getByText("Ordinance amendment", { exact: true }).first().isVisible());
    assert.ok(await page.getByText("Replacement of Ordinance 100 by Ordinance NEW-2").isVisible());
    assert.ok(await page.getByText("Ordinance replacement", { exact: true }).first().isVisible());
    assert.ok(await page.getByText(/not official until approved/).first().isVisible());
    await page.getByRole("tab", { name: /Rejected/ }).click();
    await page.getByText("Repeal of Ordinance 100 by Ordinance NEW-3").waitFor();
    assert.ok(await page.getByText("Ordinance repeal", { exact: true }).first().isVisible());
    assert.ok(await page.getByText(/Not yet enacted\./).isVisible());
    await context.close();
  });
});

for (const theme of ["dark", "light"] as const) {
  test(`the Staff legal proposal form fits phone width and passes axe (${theme})`, { timeout: 240_000 }, async () => {
    await withServer(async (browser, base) => {
      const { page, context } = await open(browser, base, "Staff", "/dashboard/ordinances", { width: 390, theme });
      await page.getByRole("heading", { name: "100", exact: true }).waitFor();
      const editor = await openLegalProposal(page, "replace");
      await editor.getByTestId("legal-proposal-banner").waitFor();
      await editor.getByRole("button", { name: "Submit proposal" }).click();
      await editor.getByRole("alert").waitFor();
      await noAxeFindingsDialog(page, `${theme}: legal proposal form`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${theme}: no horizontal page overflow`);
      await context.close();
    });
  });
}

async function noAxeFindingsDialog(page: Page, label: string) {
  const found = await scanAccessibility(page, { include: '[role="dialog"]' });
  assert.deepEqual(found.map((finding) => `${finding.id}: ${finding.help}`), [], `${label}: accessibility`);
}

test("Staff proposes a change to an existing component: a refusal keeps the dialog and input, then it submits as a component update", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff", "/dashboard/map/edit");
    await openManagement(page);
    await page.getByRole("button", { name: /B6 Parent Reserve/ }).first().click();
    await page.getByRole("button", { name: "Propose component change" }).click();
    const dialog = page.getByRole("dialog", { name: "Propose component change" });
    await dialog.waitFor();
    assert.equal(await dialog.getByLabel("Component name").inputValue(), "B6 Parent Reserve", "the dialog starts from the current record");
    await dialog.getByLabel("Component name").fill("Rejected Name");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    const alert = dialog.getByRole("alert");
    await alert.waitFor();
    assert.match(await alert.innerText(), /A component with this name already exists/);
    assert.equal(await dialog.getByLabel("Component name").inputValue(), "Rejected Name");

    await dialog.getByLabel("Component name").fill("B6 Parent Reserve (Revised)");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("Component change proposed.").waitFor();
    const updates = proposals(sent).filter((item) => item.body.request_type === "mpa_component");
    assert.equal(updates.length, 2);
    assert.equal(updates[1].body.action, "update");
    assert.equal(updates[1].body.target_spatial_component_id, "comp-parent");
    assert.deepEqual(updates[1].body.proposed_payload, { name: "B6 Parent Reserve (Revised)" }, "only the changed field is proposed");
    assert.deepEqual(sent.filter((item) => item.path !== "/api/v1/approvals/" && !item.path.includes("/auth/")), [], "Staff never PATCH the component");
    await context.close();
  });
});

test("Admin editing is unchanged: metadata edits are direct and include the new fields, and the duplicate-MPA confirmation applies to the direct entry", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin", "/dashboard/map/edit");
    await openManagement(page);
    await page.getByRole("button", { name: "Edit MPA metadata" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit MPA metadata" });
    await dialog.getByLabel("Short name").fill("B6 Map");
    await dialog.getByLabel("Municipality / City").fill("Puerto Princesa City");
    await dialog.getByLabel("Province").fill("Palawan");
    await dialog.getByRole("button", { name: "Save metadata" }).click();
    await page.getByText("MPA metadata updated.").waitFor();
    const patch = sent.find((item) => item.path === "/api/v1/mpas/map-mpa/" && item.method === "PATCH")!;
    assert.equal(patch.body.short_name, "B6 Map");
    assert.equal(patch.body.municipality, "Puerto Princesa City");
    assert.equal(patch.body.province, "Palawan");
    assert.equal(proposals(sent).length, 0, "Admin edits stay direct");

    // The direct manual entry now applies the same identity rule as Staff proposals (the workspace page action, no view switch).
    await page.getByRole("button", { name: "Add MPA Record" }).click();
    const form = await fillNewMpaForm(page, "Existing Sanctuary");
    await form.getByRole("button", { name: "Save MPA Record", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Possible duplicate MPA" });
    await confirm.waitFor();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    const inline = form.getByTestId("mpa-submit-error");
    await inline.waitFor();
    assert.match(await inline.innerText(), /Saving was cancelled\. Nothing was saved\./);
    assert.equal(await form.getByRole("textbox", { name: "MPA Name / Complete Name" }).inputValue(), "Existing Sanctuary", "cancelling keeps the entry");

    await form.getByRole("button", { name: "Save MPA Record", exact: true }).click();
    await page.getByRole("dialog", { name: "Possible duplicate MPA" }).getByRole("button", { name: "This is a distinct MPA" }).click();
    await inline.getByText(/already exists/).waitFor();
    const entries = sent.filter((item) => item.path === "/api/v1/manual-mpa-entries/");
    assert.equal(entries.length, 3);
    assert.equal(entries[0].body.confirm_distinct_mpa, undefined);
    assert.equal(entries[2].body.confirm_distinct_mpa, true);
    assert.equal(proposals(sent).length, 0);
    assert.equal(await form.getByRole("textbox", { name: "Ordinance Title" }).inputValue(), "B6 Sanctuary Ordinance", "a refused save keeps every entry");
    await context.close();
  });
});
