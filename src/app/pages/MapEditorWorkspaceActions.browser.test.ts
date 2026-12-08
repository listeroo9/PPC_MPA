import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import AxeBuilder from "@axe-core/playwright";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Phase 2E-B with a mocked API: the Boundary Management actions (MPA and component lifecycle requests, component create/edit or
 * proposals, new and continued boundary drafts) are reachable from the Map Editor workspace, run the existing workflows, respect the
 * roles, and never publish a boundary. Every non-GET request is recorded so the test proves what was, and was not, sent.
 */

interface Sent { method: string; path: string; body: Record<string, unknown> }

const mpa = (id: string, name: string, archived = false) => ({
  id, name, short_name: null, municipality: null, province: null, mpa_type: "marine sanctuary", barangay: "Tagburos", declared_area_ha: "10.2500",
  status: archived ? "archived" : "active", date_established: null, archived, archived_at: archived ? "2026-10-01T00:00:00Z" : null, component_count: archived ? 0 : 4,
  location_description: null, public_description: null, public_history: null, archive_reason: archived ? "Closed season" : null,
  primary_ordinance_status: "available", primary_ordinance: null,
});
const component = (id: string, name: string, parent: string | null, order: number, status = "active") => ({
  component_id: id, mpa_id: "ws-mpa", name, component_type: parent ? "zone" : "reserve", parent_component_id: parent, display_order: order,
  status, retired_at: status === "retired" ? "2026-09-01T00:00:00Z" : null, retirement_reason: status === "retired" ? "Merged" : null, establishing_ordinance: null,
  zone_name: null, site_name: null, boundary_description: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
});
const version = (id: string, componentId: string, status: string, createdBy: string | null) => ({
  boundary_version_id: id, spatial_component_id: componentId, status, verification_status: status === "current" ? "verified" : "unreviewed",
  effective_date: null, source_ordinance: null, declared_area_ha: null, reviewer_id: null, reviewer_name: null, reviewed_at: null,
  verification_note: null, source_checked: null, created_by_id: createdBy, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
});
const approval = (requestType: string, action: string) => ({
  approval_request_id: "new-request", request_type: requestType, action, status: "pending", requester_id: "staff-1", requester_name: "Field Staff", reviewer_id: null,
  reviewer_name: null, target_mpa_id: null, target_mpa_name: null, target_spatial_component_id: null, target_component_name: null,
  target_boundary_version_id: null, target_boundary: null, target_ordinance_id: null, target_ordinance_number: null, proposal_label: null, result_mpa_id: null,
  result_spatial_component_id: null, result_boundary_version_id: null, result_ordinance_id: null, reason: null, rejection_reason: null, decision_note: null,
  submitted_at: "2026-11-20T00:00:00Z", reviewed_at: null,
});
// The saved draft's geometry differs from the current boundary, so continuing it provably loads the draft, not the current version.
const OWN_DRAFT = { type: "MultiPolygon", coordinates: [[[[118.81, 9.81], [118.83, 9.81], [118.83, 9.83], [118.81, 9.83], [118.81, 9.81]]]] };
const SQUARE = { type: "MultiPolygon", coordinates: [[[[118.7, 9.7], [118.72, 9.7], [118.72, 9.72], [118.7, 9.72], [118.7, 9.7]]]] };
const COMPONENTS = [
  component("comp-parent", "WS Parent Reserve", null, 0),
  component("comp-draft", "WS Draft Zone", "comp-parent", 1),
  component("comp-empty", "WS Empty Zone", "comp-parent", 2),
  component("comp-retired", "WS Retired Zone", "comp-parent", 3, "retired"),
  component("comp-pending", "WS Pending Zone", "comp-parent", 4),
  component("comp-locked", "WS Locked Zone", "comp-parent", 5),
];
const HISTORY: Record<string, unknown[]> = {
  "comp-parent": [version("bv-cur", "comp-parent", "current", "admin-1")],
  "comp-draft": [version("bv-own", "comp-draft", "draft", "staff-1")],
  "comp-empty": [],
  "comp-retired": [],
  "comp-pending": [version("bv-pend", "comp-pending", "pending", "staff-1")],
  "comp-locked": [version("bv-lock", "comp-locked", "draft", "other-staff")],
};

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

async function open(browser: Browser, base: string, role: "Staff" | "Admin", options: { width?: number; theme?: "dark" | "light" } = {}) {
  const width = options.width ?? 1440;
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 1024 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "workspace-actions-refresh");
  const page = await context.newPage();
  const sent: Sent[] = [];
  const gets: string[] = [];
  await page.route("https://*tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("https://server.arcgisonline.com/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const body = (method === "GET" ? {} : route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    if (method !== "GET") sent.push({ method, path: p, body });
    else gets.push(p);
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let status = 200;
    let response: unknown = { detail: "Not found." };
    const componentMatch = p.match(/^\/api\/v1\/components\/([^/]+)\/(boundaries|current-boundary)?\/?$/);
    if (p.endsWith("/auth/refresh/")) response = { access: "a", refresh: "workspace-actions-refresh" };
    else if (p.endsWith("/auth/me/")) response = { id: role === "Admin" ? "admin-1" : "staff-1", email: "user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) response = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/approvals/" && method === "POST") {
      if (body.reason === "DENY-ME") { status = 403; response = { detail: "You do not have permission to perform this action." }; }
      else { status = 201; response = approval(String(body.request_type), String(body.action)); }
    } else if (p === "/api/v1/approvals/") response = list([]);
    else if (method === "POST" && /^\/api\/v1\/(mpas|components)\/[^/]+\/(archive|reactivate|retire)\/$/.test(p)) {
      const ack = body.public_visibility_acknowledgement as { mpa_id?: string } | undefined;
      if (body.reason === "DENY-ME") { status = 403; response = { detail: "You do not have permission to perform this action." }; }
      else if (body.reason === "CHILDREN") { status = 400; response = { code: "lifecycle_validation_error", detail: "x", issues: [{ code: "active_children_prevent_retirement", detail: "A component with active children cannot be retired.", context: {} }] }; }
      else if (body.reason === "STALE") { status = 409; response = { code: "lifecycle_state_conflict", detail: "The MPA already has the requested lifecycle status.", issues: [{ code: "stale_mpa_request", detail: "The MPA already has the requested lifecycle status.", context: {} }] }; }
      else if (body.reason === "LAST-TOP" && !ack) {
        status = 409;
        response = { code: "approval_request_conflict", detail: "x", issues: [{ code: "unacknowledged_public_visibility_conflict", detail: "Retiring this component removes WS Map MPA from the public map because it would no longer have any active top-level component with a published boundary. Reactivate a component to restore it. Acknowledge that MPA explicitly to continue.", context: { mpa_id: "ws-mpa", mpa_name: "WS Map MPA" } }] };
      } else response = p.startsWith("/api/v1/mpas/") ? mpa("ws-mpa", "WS Map MPA", p.endsWith("/archive/")) : COMPONENTS[0];
    }
    else if (p === "/api/v1/mpas/") response = list([mpa("ws-mpa", "WS Map MPA"), mpa("ws-archived", "WS Archived MPA", true)]);
    else if (p === "/api/v1/mpas/ws-mpa/" && method === "GET") response = mpa("ws-mpa", "WS Map MPA");
    else if (p === "/api/v1/mpas/ws-mpa/" && method === "PATCH") response = { ...mpa("ws-mpa", "WS Map MPA"), ...body };
    else if (p === "/api/v1/mpas/ws-archived/" && method === "GET") response = mpa("ws-archived", "WS Archived MPA", true);
    else if (p === "/api/v1/mpas/ws-mpa/components/" && method === "GET") response = list(COMPONENTS);
    else if (p === "/api/v1/mpas/ws-archived/components/") response = list([]);
    else if (componentMatch && method === "GET" && componentMatch[2] === "current-boundary") {
      if (componentMatch[1] === "comp-parent") response = { ...version("bv-cur", "comp-parent", "current", "admin-1"), geometry: SQUARE };
      else { status = 404; response = { detail: "No current boundary." }; }
    } else if (componentMatch && method === "GET" && componentMatch[2] === "boundaries") response = list(HISTORY[componentMatch[1]] ?? []);
    else if (componentMatch && method === "POST" && componentMatch[2] === "boundaries") {
      status = 201; response = { ...version("bv-new", componentMatch[1], "draft", role === "Admin" ? "admin-1" : "staff-1"), geometry: body.geometry ?? SQUARE };
    } else if (componentMatch && method === "PATCH" && !componentMatch[2]) {
      const existing = COMPONENTS.find((item) => item.component_id === componentMatch[1]);
      response = existing ? { ...existing, name: String(body.name ?? existing.name) } : { detail: "Not found." };
    } else if (componentMatch && method === "GET" && !componentMatch[2]) {
      response = COMPONENTS.find((item) => item.component_id === componentMatch[1]) ?? { detail: "Not found." };
    } else if (p === "/api/v1/boundaries/bv-own/" && method === "PATCH") {
      response = { ...version("bv-own", "comp-draft", "draft", "staff-1"), geometry: body.geometry ?? SQUARE };
    } else if (p === "/api/v1/boundaries/bv-own/") response = { ...version("bv-own", "comp-draft", "draft", "staff-1"), geometry: OWN_DRAFT };
    else if (p === "/api/v1/boundaries/bv-cur/") response = { ...version("bv-cur", "comp-parent", "current", "admin-1"), geometry: SQUARE };
    else if (p === "/api/v1/ordinances/" || p === "/api/v1/ecosystems/") response = list([]);
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(response) });
  });
  await page.goto(`${base}/dashboard/map/edit`);
  await page.locator("main").waitFor();
  return { page, context, sent, gets };
}

const writes = (sent: Sent[]) => sent.filter((item) => !item.path.includes("/auth/"));
const proposals = (sent: Sent[]) => sent.filter((item) => item.path === "/api/v1/approvals/" && item.method === "POST");
const panel = (page: Page) => page.getByRole("complementary", { name: "MPA list and selection details" });
const actions = (scope: Page | Locator) => scope.getByRole("region", { name: "Manage components & lifecycle" });

/** The repository axe scan, plus the failing selectors and colours in the message when it finds anything. */
async function panelAxe(page: Page, label: string) {
  // The selection details: the actions panel and the spatial details, including the selected component row and its status badge (its
  // Light-theme contrast was fixed in Phase 2E-C, so nothing is excluded).
  const include = '[aria-labelledby="workspace-actions-heading"], [aria-label="Backend spatial data"]';
  const found = await scanAccessibility(page, { include });
  if (found.length === 0) return;
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).include(include).analyze();
  const detail = violations.flatMap((violation) => violation.nodes.map((node) => `${violation.id} ${node.target.join(" ")} :: ${node.failureSummary?.replace(/\s+/g, " ")}`));
  assert.fail(`${label}: ${detail.join(" | ")}`);
}

async function selectMpa(page: Page, name: RegExp) {
  await panel(page).getByRole("button", { name }).first().click();
  await actions(panel(page)).waitFor();
}

async function selectComponent(page: Page, name: RegExp) {
  await panel(page).getByRole("region", { name: "Backend spatial data" }).getByRole("button", { name }).first().click();
  await actions(panel(page)).getByRole("heading", { name: new RegExp(`Selected component: ${name.source}`) }).waitFor();
}

test("Staff use the workspace actions: every change is an approval request or a draft, and a cancel sends nothing", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff");
    await page.getByRole("button", { name: "Propose MPA Record" }).waitFor();
    assert.equal(await page.getByRole("region", { name: "Manage components & lifecycle" }).count(), 0, "nothing to manage without a selection");
    await selectMpa(page, /WS Map MPA/);
    const box = actions(panel(page));
    assert.equal(await box.getByRole("button", { name: "Add component" }).count(), 0, "no Admin-only direct create");
    await box.getByText(/submitted for Admin review/).waitFor();
    await box.getByText(/Select a component on the map or in the list above/).waitFor();
    // Boundary Management and its entry are gone (Phase 2E-C).
    assert.equal(await page.getByRole("button", { name: "Records & components" }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Boundary Management" }).count(), 0);
    assert.equal(await box.getByRole("button", { name: "Edit MPA metadata" }).count(), 0, "no Admin-only direct metadata edit");

    // Metadata change: a proposal through the full metadata dialog, never a PATCH.
    await box.getByRole("button", { name: "Propose metadata change" }).click();
    const proposeMetadata = page.getByRole("dialog", { name: "Propose MPA metadata change" });
    await proposeMetadata.getByLabel("Public description").fill("A community-managed reef.");
    await proposeMetadata.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("MPA metadata change proposed.").waitFor();
    assert.deepEqual([proposals(sent).at(-1)!.body.request_type, proposals(sent).at(-1)!.body.action, proposals(sent).at(-1)!.body.target_mpa_id], ["mpa", "update", "ws-mpa"]);
    assert.deepEqual(proposals(sent).at(-1)!.body.proposed_payload, { public_description: "A community-managed reef." }, "only the changed field");
    // POL-03: the dialog's footer button sits where the success toast appears; a hovered toast stays open (Sonner), so move the pointer away.
    await page.mouse.move(5, 5);

    // MPA archive: Cancel sends nothing and keeps the selection; a reason is required; a permission denial keeps the dialog.
    await box.getByRole("button", { name: "Request archive" }).click();
    let lifecycle = page.getByRole("dialog", { name: "Request MPA archive" });
    const beforeCancel = writes(sent).length;
    await lifecycle.getByRole("button", { name: "Cancel" }).click();
    await lifecycle.waitFor({ state: "detached" });
    assert.equal(writes(sent).length, beforeCancel, "Cancel creates nothing");
    await actions(panel(page)).waitFor();
    assert.equal(await panel(page).getByRole("button", { name: "Open MPA record" }).count(), 1, "the same MPA stays selected");
    await box.getByRole("button", { name: "Request archive" }).click();
    lifecycle = page.getByRole("dialog", { name: "Request MPA archive" });
    await lifecycle.getByRole("button", { name: "Submit request" }).click();
    await lifecycle.getByText("A reason is required for this request.").waitFor();
    await lifecycle.getByLabel(/Reason/).fill("DENY-ME");
    await lifecycle.getByRole("button", { name: "Submit request" }).click();
    await lifecycle.getByRole("alert").waitFor();
    assert.equal(await lifecycle.isVisible(), true, "a refused request keeps the dialog open");
    await lifecycle.getByLabel(/Reason/).fill("Seasonal closure ended.");
    await lifecycle.getByRole("button", { name: "Submit request" }).click();
    await page.getByText("Lifecycle request submitted.").waitFor();
    assert.deepEqual(
      { type: proposals(sent).at(-1)!.body.request_type, action: proposals(sent).at(-1)!.body.action, target: proposals(sent).at(-1)!.body.target_mpa_id },
      { type: "mpa", action: "archive", target: "ws-mpa" },
    );

    // New component proposal through the existing component dialog.
    await box.getByRole("button", { name: "Propose new component" }).click();
    const create = page.getByRole("dialog", { name: "Propose new component" });
    await create.getByLabel("Component name").fill("WS Outer Buffer");
    await create.getByLabel("Component type").selectOption("buffer");
    await create.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("New component proposed.").waitFor();
    assert.deepEqual([proposals(sent).at(-1)!.body.request_type, proposals(sent).at(-1)!.body.action], ["mpa_component", "create"]);

    // Selected component: change proposal and retirement request.
    await selectComponent(page, /WS Parent Reserve/);
    assert.equal(await box.getByRole("button", { name: "Propose boundary revision" }).isEnabled(), true);
    await box.getByRole("button", { name: "Propose component change" }).click();
    const change = page.getByRole("dialog", { name: "Propose component change" });
    await change.getByLabel("Component name").fill("WS Parent Reserve North");
    await change.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("Component change proposed.").waitFor();
    assert.deepEqual(
      [proposals(sent).at(-1)!.body.request_type, proposals(sent).at(-1)!.body.action, proposals(sent).at(-1)!.body.target_spatial_component_id],
      ["mpa_component", "update", "comp-parent"],
    );
    await box.getByRole("button", { name: "Request retirement" }).click();
    const retire = page.getByRole("dialog", { name: "Request component retirement" });
    await retire.getByLabel(/Reason/).fill("Merged into the buffer.");
    await retire.getByRole("button", { name: "Submit request" }).click();
    await retire.waitFor({ state: "detached" });
    assert.deepEqual([proposals(sent).at(-1)!.body.action, proposals(sent).at(-1)!.body.target_spatial_component_id], ["retire", "comp-parent"]);

    // A retired component offers only reactivation.
    await selectComponent(page, /WS Retired Zone/);
    await box.getByText("Retired components are read-only.").waitFor();
    assert.equal(await box.getByRole("button", { name: /boundary|Propose component change/ }).count(), 0);
    await box.getByRole("button", { name: "Request component reactivation" }).click();
    const reactivate = page.getByRole("dialog", { name: "Request component reactivation" });
    await reactivate.getByRole("button", { name: "Submit request" }).click();
    await reactivate.waitFor({ state: "detached" });
    assert.deepEqual([proposals(sent).at(-1)!.body.action, proposals(sent).at(-1)!.body.target_spatial_component_id], ["reactivate", "comp-retired"]);

    // A new boundary revision with no existing draft: saved as a draft only.
    await selectComponent(page, /WS Empty Zone/);
    // Disabled until the component's boundary history has loaded, then enabled (no draft, nothing pending).
    const start = box.locator("button:not([disabled])", { hasText: "Create initial boundary draft" });
    await start.waitFor();
    await start.click();
    const draft = page.getByRole("dialog", { name: "Propose boundary revision" });
    await draft.getByText("New draft, not saved yet").waitFor();
    assert.equal(await draft.getByRole("button", { name: "Apply Boundary" }).count(), 0, "Staff cannot apply");
    await draft.getByLabel("GeoJSON Polygon or MultiPolygon").fill(JSON.stringify(SQUARE));
    await draft.getByRole("button", { name: "Save Draft" }).click();
    // Once saved, the same dialog edits that draft (its title changes); Staff submit it separately for approval.
    const saved = page.getByRole("dialog", { name: "Edit boundary draft" });
    await saved.getByText("Editing a saved draft").waitFor();
    await saved.getByRole("button", { name: "Close" }).first().click();
    await saved.waitFor({ state: "detached" });

    // An existing own draft is continued (the saved version is loaded), not replaced by a second draft.
    await selectComponent(page, /WS Draft Zone/);
    await box.getByRole("button", { name: "Continue boundary draft" }).click();
    let continued = page.getByRole("dialog", { name: "Edit boundary draft" });
    await continued.getByText("Editing a saved draft").waitFor();
    const geometry = continued.getByLabel("GeoJSON Polygon or MultiPolygon");
    assert.match(await geometry.inputValue(), /118\.81/, "the saved draft's own geometry is loaded");
    // Close without saving writes nothing.
    const beforeClose = writes(sent).length;
    await continued.getByRole("button", { name: "Close" }).first().click();
    await continued.waitFor({ state: "detached" });
    assert.equal(writes(sent).length, beforeClose, "closing a continued draft writes nothing");
    // Saving updates that same draft (PATCH), never a second draft (POST).
    await box.getByRole("button", { name: "Continue boundary draft" }).click();
    continued = page.getByRole("dialog", { name: "Edit boundary draft" });
    await continued.getByText("Editing a saved draft").waitFor();
    const patched = page.waitForResponse((response) => response.url().endsWith("/api/v1/boundaries/bv-own/") && response.request().method() === "PATCH");
    await continued.getByLabel("GeoJSON Polygon or MultiPolygon").fill(JSON.stringify(SQUARE));
    await continued.getByRole("button", { name: "Save Draft" }).click();
    await patched;
    assert.equal(await continued.getByRole("button", { name: "Apply Boundary" }).count(), 0, "Staff cannot apply");
    await continued.getByRole("button", { name: "Close" }).first().click();
    await continued.waitFor({ state: "detached" });

    const direct = writes(sent).filter((item) => item.path !== "/api/v1/approvals/");
    assert.deepEqual(direct.map((item) => `${item.method} ${item.path}`), [
      "POST /api/v1/components/comp-empty/boundaries/",
      "PATCH /api/v1/boundaries/bv-own/",
    ], "Staff write only their own boundary drafts: one new draft, one update of the existing draft");
    assert.equal(sent.some((item) => item.method === "POST" && item.path === "/api/v1/components/comp-draft/boundaries/"), false, "no second draft for the continued component");
    assert.equal(sent.some((item) => /apply/.test(item.path)), false, "no boundary is published");
    await context.close();
  });
});

test("Admins get direct component actions and draft-or-apply boundaries; lifecycle changes are direct", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin");
    await page.getByRole("button", { name: "Add MPA Record" }).waitFor();
    await selectMpa(page, /WS Map MPA/);
    const box = actions(panel(page));
    assert.equal(await box.getByRole("button", { name: "Propose new component" }).count(), 0);
    assert.equal(await box.getByRole("button", { name: "Propose metadata change" }).count(), 0);

    // Metadata entry point: POL-03 opens the shared record form in its metadata-focused scope and saves directly.
    await box.getByRole("button", { name: "Edit MPA metadata" }).click();
    const metadata = page.getByRole("dialog", { name: "Edit MPA metadata" });
    // The record form's own fields, terms and ids (no separate metadata dialog).
    for (const [id, label] of [["management-type", "MPA Classification"], ["mpa-name", "MPA Name / Complete Name"], ["short-name", "Short Name"], ["sitio", "Sitio"],
      ["barangay", "Location / Area Covered"], ["municipality", "Municipality / City"], ["province", "Province"], ["declared-area", "Declared Total MPA Area (hectares)"],
      ["location-description", "Additional location description"], ["public-description", "Public description"], ["public-history", "Public history"]]) {
      assert.ok(await metadata.locator(`#${id}`).isVisible(), `${label} is shown`);
      assert.ok((await metadata.locator(`label[for="${id}"]`).innerText()).startsWith(label), `${label} keeps its label`);
    }
    assert.ok(await metadata.getByLabel("Date established", { exact: true }).isVisible(), "Date established is shown");
    // POL-01 (D1): the record's stored earlier value stays selected and kept (marked); only the two adopted classifications are offered.
    const typeSelect = metadata.getByRole("combobox", { name: "MPA Classification" });
    assert.equal(await typeSelect.innerText(), "Marine Sanctuary (recorded value, kept; not offered for new assignments)");
    await typeSelect.click();
    assert.deepEqual(await page.getByRole("option").allInnerTexts(), ["Marine Sanctuary (recorded value, kept; not offered for new assignments)", "Locally Managed MPA", "NIPAS Protected Seascape"]);
    await page.keyboard.press("Escape");
    assert.equal(await metadata.getByRole("heading", { name: /Proposal Information/i }).count(), 0, "no proposal section in Admin direct edit");
    assert.equal(await metadata.getByLabel(/Reason for change/).count(), 0);
    await metadata.getByLabel("Date established", { exact: true }).fill("2004-06-15");
    await metadata.getByLabel("Additional location description", { exact: true }).fill("North cove, near the pier");
    await metadata.getByLabel("Public description", { exact: true }).fill("A community-managed reef.");
    await metadata.getByLabel("Public history", { exact: true }).fill("Declared in 2004.");
    await metadata.getByRole("button", { name: "Save metadata" }).click();
    await page.getByText("MPA metadata updated.").waitFor();
    const patch = writes(sent).find((item) => item.method === "PATCH" && item.path === "/api/v1/mpas/ws-mpa/")!;
    // POL-03 (D4): only the four fields changed in the dialog are sent; untouched metadata is not rewritten (or audited as changed).
    assert.deepEqual(patch.body, {
      date_established: "2004-06-15",
      location_description: "North cove, near the pier",
      public_description: "A community-managed reef.",
      public_history: "Declared in 2004.",
    });
    assert.equal(proposals(sent).length, 0, "Admin metadata edits are direct");
    sent.length = 0;
    await selectMpa(page, /WS Map MPA/);
    await box.getByRole("button", { name: "Add component" }).click();
    const create = page.getByRole("dialog", { name: "Add spatial component" });
    await create.getByRole("button", { name: "Cancel" }).click();
    await create.waitFor({ state: "detached" });
    assert.deepEqual(writes(sent), [], "Cancel creates nothing");

    await selectComponent(page, /WS Parent Reserve/);
    await box.getByRole("button", { name: "Edit component" }).click();
    const edit = page.getByRole("dialog", { name: "Edit component metadata" });
    await edit.getByLabel("Component name").waitFor();
    await edit.getByRole("button", { name: "Cancel" }).click();
    await edit.waitFor({ state: "detached" });
    assert.deepEqual(writes(sent), [], "Cancel changes nothing");
    // A real direct save from the workspace goes to the Admin component endpoint (no approval request).
    await box.getByRole("button", { name: "Edit component" }).click();
    const save = page.getByRole("dialog", { name: "Edit component metadata" });
    await save.getByLabel("Component name").fill("WS Parent Reserve North");
    await save.getByRole("button", { name: "Save component" }).click();
    await save.waitFor({ state: "detached" });
    assert.deepEqual(writes(sent).map((item) => `${item.method} ${item.path}`), ["PATCH /api/v1/components/comp-parent/"]);
    assert.equal(writes(sent)[0].body.name, "WS Parent Reserve North");

    await box.getByRole("button", { name: "Create boundary revision" }).click();
    const draft = page.getByRole("dialog", { name: "Create boundary" });
    await draft.getByRole("button", { name: "Apply Boundary" }).waitFor();
    await draft.getByLabel("GeoJSON Polygon or MultiPolygon").fill(JSON.stringify(SQUARE));
    await draft.getByRole("button", { name: "Save Draft" }).click();
    const saved = page.getByRole("dialog", { name: "Edit boundary" });
    await saved.getByText("Editing a saved draft").waitFor();
    await saved.getByRole("button", { name: "Close" }).first().click();
    await saved.waitFor({ state: "detached" });
    assert.deepEqual(writes(sent).map((item) => `${item.method} ${item.path}`), ["PATCH /api/v1/components/comp-parent/", "POST /api/v1/components/comp-parent/boundaries/"], "saving creates a draft only; nothing is applied");
    assert.equal(proposals(sent).length, 0, "Admin direct actions send no approval requests");

    // An archived MPA: a direct reactivation (no approval request), no component creation.
    await selectMpa(page, /WS Archived MPA/);
    await box.getByText(/Reactivate this MPA through its lifecycle workflow before editing its metadata or adding components/).waitFor();
    assert.equal(await box.getByRole("button", { name: "Add component" }).count(), 0);
    assert.equal(await box.getByRole("button", { name: "Edit MPA metadata" }).count(), 0, "an archived MPA is reactivated first");
    assert.equal(await box.getByRole("button", { name: /^Request / }).count(), 0, "an Admin sees no request wording");
    await box.getByRole("button", { name: "Reactivate MPA" }).click();
    const reactivate = page.getByRole("dialog", { name: "Reactivate MPA" });
    await reactivate.getByText("recorded in the audit log as a direct Admin action").waitFor();
    sent.length = 0;
    await reactivate.getByRole("button", { name: "Reactivate MPA" }).click();
    await page.getByText("MPA reactivated.").waitFor();
    assert.deepEqual(writes(sent).map((item) => `${item.method} ${item.path}`), ["POST /api/v1/mpas/ws-archived/reactivate/"]);
    assert.equal(proposals(sent).length, 0, "no approval request for an Admin");
    await context.close();
  });
});

test("Admin lifecycle dialog: direct archive and retire, validation, public-visibility acknowledgement, errors, layout, themes", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [theme, width] of [["dark", 1440], ["light", 1440], ["dark", 390], ["light", 390]] as const) {
      const label = `${theme} ${width}px`;
      const { page, context, sent, gets } = await open(browser, base, "Admin", { width, theme });
      if (width < 1024) {
        await page.getByRole("button", { name: /All MPAs \(2\)/ }).click();
        await page.getByRole("button", { name: /WS Map MPA/ }).first().click();
        const sheet = page.getByRole("dialog", { name: "Selected MPA" });
        if (!(await sheet.isVisible())) await page.getByRole("button", { name: "Details" }).click();
        await actions(sheet).getByRole("button", { name: "Archive MPA" }).click();
      } else {
        await selectMpa(page, /WS Map MPA/);
        await actions(panel(page)).getByRole("button", { name: "Archive MPA" }).click();
      }
      const dialog = page.getByRole("dialog", { name: "Archive MPA" });
      await dialog.waitFor();
      assert.equal(await page.getByRole("dialog").count(), 1, `${label}: one dialog`);
      await dialog.getByText("WS Map MPA", { exact: true }).waitFor();
      await dialog.getByText(/leaves the public map/).waitFor();
      await dialog.getByText(/Researcher API/).first().waitFor();

      // Layout: the field and its label share the title's inset; nothing overflows.
      const geometry = await dialog.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const left = (node: Element | null) => (node ? node.getBoundingClientRect().left - box.left : -1);
        return {
          title: left(element.querySelector("[data-slot=dialog-title]")),
          label: left(element.querySelector("label")),
          field: left(element.querySelector("textarea")),
          fieldRight: box.right - (element.querySelector("textarea")?.getBoundingClientRect().right ?? 0),
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          width: box.width,
          viewport: window.innerWidth,
        };
      });
      assert.ok(geometry.label >= 16 && Math.abs(geometry.label - geometry.title) <= 2, `${label}: label aligns with the title (${JSON.stringify(geometry)})`);
      assert.ok(geometry.field >= 16 && geometry.fieldRight >= 16, `${label}: field is inset on both sides`);
      assert.ok(geometry.overflow <= 0, `${label}: no horizontal overflow`);
      assert.ok(geometry.width <= geometry.viewport, `${label}: fits the viewport`);
      assert.equal(await dialog.getByLabel(/Reason/).evaluate((node) => document.activeElement === node), true, `${label}: the reason field has focus`);
      assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], `${label}: dialog accessibility`);

      // Reason is required; the error is linked to the field.
      sent.length = 0;
      await dialog.getByRole("button", { name: "Archive MPA" }).click();
      const error = dialog.getByRole("alert");
      await error.getByText("A reason is required for this request.").waitFor();
      const field = dialog.getByLabel(/Reason/);
      assert.equal(await field.getAttribute("aria-invalid"), "true");
      const describedBy = (await field.getAttribute("aria-describedby")) ?? "";
      assert.ok(describedBy.split(" ").includes((await error.getAttribute("id")) ?? "missing"), `${label}: aria-describedby includes the error`);
      assert.deepEqual(writes(sent), [], `${label}: a blank reason sends nothing`);
      assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], `${label}: error state accessibility`);

      // Escape and Cancel create nothing.
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.deepEqual(writes(sent), [], `${label}: Escape sends nothing`);

      // A refused (403) and a stale (409) change keep the dialog open with the reason.
      const reopen = async () => {
        if (width < 1024) {
          await page.getByRole("button", { name: "Details" }).click();
          await actions(page.getByRole("dialog", { name: "Selected MPA" })).getByRole("button", { name: "Archive MPA" }).click();
        } else await actions(panel(page)).getByRole("button", { name: "Archive MPA" }).click();
        await dialog.waitFor();
      };
      await reopen();
      await dialog.getByLabel(/Reason/).fill("DENY-ME");
      await dialog.getByRole("button", { name: "Archive MPA" }).click();
      await dialog.getByRole("alert").getByText(/do not have permission/).waitFor();
      await dialog.getByLabel(/Reason/).fill("STALE");
      await dialog.getByRole("button", { name: "Archive MPA" }).click();
      await dialog.getByRole("alert").getByText(/already has the requested lifecycle status/).waitFor();
      assert.equal(await dialog.getByLabel(/Reason/).inputValue(), "STALE", `${label}: the reason is kept after an error`);

      // A valid reason archives directly: one POST to the Admin endpoint, no approval request.
      sent.length = 0;
      gets.length = 0;
      await dialog.getByLabel(/Reason/).fill("  Seasonal closure ended.  ");
      await dialog.getByRole("button", { name: "Archive MPA" }).click();
      await page.getByText("MPA archived.").waitFor();
      await dialog.waitFor({ state: "detached" });
      // The UI refreshes from the backend after the change: the MPA list and the MPA's components are fetched again.
      await page.waitForFunction(() => true);
      for (let attempt = 0; attempt < 40 && !(gets.includes("/api/v1/mpas/") && gets.includes("/api/v1/mpas/ws-mpa/components/")); attempt += 1) await page.waitForTimeout(100);
      assert.ok(gets.includes("/api/v1/mpas/"), `${label}: the MPA list is refreshed (${gets.join(", ")})`);
      assert.ok(gets.includes("/api/v1/mpas/ws-mpa/components/"), `${label}: the components are refreshed`);
      assert.deepEqual(writes(sent).map((item) => `${item.method} ${item.path}`), ["POST /api/v1/mpas/ws-mpa/archive/"]);
      assert.deepEqual(writes(sent)[0].body, { reason: "Seasonal closure ended." });
      assert.equal(proposals(sent).length, 0, `${label}: Admin archive sends no approval request`);
      await context.close();
    }

    // Component retirement: the public-visibility acknowledgement is asked for in the same dialog, then retried with it.
    for (const theme of ["dark", "light"] as const) {
      const { page, context, sent } = await open(browser, base, "Admin", { theme });
      await selectMpa(page, /WS Map MPA/);
      await selectComponent(page, /WS Parent Reserve/);
      const box = actions(panel(page));
      assert.equal(await box.getByRole("button", { name: "Request retirement" }).count(), 0);
      await box.getByRole("button", { name: "Retire component" }).click();
      const dialog = page.getByRole("dialog", { name: "Retire component" });
      await dialog.getByText("WS Parent Reserve", { exact: true }).waitFor();
      await dialog.getByText("In WS Map MPA").waitFor();
      // A server-side rule violation (400 with issues) shows the backend's own wording and keeps the dialog.
      await dialog.getByLabel(/Reason/).fill("CHILDREN");
      await dialog.getByRole("button", { name: "Retire component" }).click();
      await dialog.getByRole("alert").getByText("A component with active children cannot be retired.").waitFor();
      await dialog.getByLabel(/Reason/).fill("LAST-TOP");
      sent.length = 0;
      await dialog.getByRole("button", { name: "Retire component" }).click();
      const alert = dialog.getByRole("alert").filter({ hasText: "removes the MPA from the public map" }).or(dialog.getByText("This removes the MPA from the public map"));
      await alert.first().waitFor();
      await dialog.getByText(/no longer have any active top-level component/).waitFor();
      assert.equal(await dialog.getByRole("button", { name: "Retire component" }).isDisabled(), true, `${theme}: blocked until acknowledged`);
      assert.equal(await page.getByRole("dialog").count(), 1, `${theme}: acknowledgement is in the same dialog`);
      assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], `${theme}: acknowledgement accessibility`);
      await dialog.getByRole("checkbox", { name: /I understand/ }).check();
      await dialog.getByRole("button", { name: "Retire component" }).click();
      await page.getByText("Component retired.").waitFor();
      const posts = writes(sent).map((item) => `${item.method} ${item.path}`);
      assert.deepEqual(posts, ["POST /api/v1/components/comp-parent/retire/", "POST /api/v1/components/comp-parent/retire/"]);
      assert.deepEqual(writes(sent)[0].body, { reason: "LAST-TOP" }, "first attempt carries no acknowledgement");
      assert.deepEqual(writes(sent)[1].body, { reason: "LAST-TOP", public_visibility_acknowledgement: { mpa_id: "ws-mpa" } });
      assert.equal(proposals(sent).length, 0);
      await context.close();
    }
  });
});

test("phone: actions close the details sheet first, one dialog at a time, and the selection survives; axe in both themes", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const theme of ["dark", "light"] as const) {
      const { page, context, sent } = await open(browser, base, "Staff", { width: 390, theme });
      await page.getByRole("button", { name: /All MPAs \(2\)/ }).click();
      await page.getByRole("button", { name: /WS Map MPA/ }).first().click();
      const sheet = page.getByRole("dialog", { name: "Selected MPA" });
      if (!(await sheet.isVisible())) await page.getByRole("button", { name: "Details" }).click();
      await actions(sheet).waitFor();
      assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], `${theme}: sheet accessibility`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, `${theme}: no horizontal overflow (${overflow}px)`);

      await actions(sheet).getByRole("button", { name: "Request archive" }).click();
      const lifecycle = page.getByRole("dialog", { name: "Request MPA archive" });
      await lifecycle.waitFor();
      await sheet.waitFor({ state: "detached" });
      assert.equal(await page.getByRole("dialog").count(), 1, `${theme}: exactly one dialog is open`);
      // The dialog is usable (not inert behind a closing sheet): typing and Cancel work.
      await lifecycle.getByLabel(/Reason/).fill("Phone check");
      await lifecycle.getByRole("button", { name: "Cancel" }).click();
      await lifecycle.waitFor({ state: "detached" });
      assert.deepEqual(writes(sent), [], `${theme}: Cancel creates nothing`);
      // The selection survives: the peek bar still names the MPA and its details reopen with the actions.
      await page.getByRole("button", { name: "WS Map MPA" }).first().waitFor();
      await page.getByRole("button", { name: "Details" }).click();
      await actions(page.getByRole("dialog", { name: "Selected MPA" })).waitFor();

      // A component dialog from the sheet works the same way.
      const reopened = page.getByRole("dialog", { name: "Selected MPA" });
      await actions(reopened).getByRole("button", { name: "Propose new component" }).click();
      const create = page.getByRole("dialog", { name: "Propose new component" });
      await create.waitFor();
      await reopened.waitFor({ state: "detached" });
      assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], `${theme}: dialog accessibility`);
      await create.getByRole("button", { name: "Cancel" }).click();
      await create.waitFor({ state: "detached" });

      // A boundary draft opens synchronously right after the sheet closes: still exactly one usable dialog.
      await page.getByRole("button", { name: "Details" }).click();
      let details = page.getByRole("dialog", { name: "Selected MPA" });
      await details.getByRole("region", { name: "Backend spatial data" }).getByRole("button", { name: /WS Empty Zone/ }).first().click();
      await actions(details).getByRole("heading", { name: "Selected component: WS Empty Zone" }).waitFor();
      await actions(details).getByRole("button", { name: "Create initial boundary draft" }).click();
      const draft = page.getByRole("dialog", { name: "Propose boundary revision" });
      await draft.waitFor();
      await details.waitFor({ state: "detached" });
      assert.equal(await page.getByRole("dialog").count(), 1, `${theme}: one dialog for the boundary draft`);
      await draft.getByLabel("GeoJSON Polygon or MultiPolygon").fill("{}");
      await draft.getByRole("button", { name: "Close" }).first().click();
      await draft.waitFor({ state: "detached" });
      // The component selection survives closing the dialog.
      await page.getByRole("button", { name: "Details" }).click();
      details = page.getByRole("dialog", { name: "Selected MPA" });
      await actions(details).getByRole("heading", { name: "Selected component: WS Empty Zone" }).waitFor();
      assert.deepEqual(writes(sent), [], `${theme}: nothing was written`);
      await context.close();
    }
  });
});

test("desktop panel: pending and locked drafts disable revision creation with a notice; axe in both themes", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const theme of ["dark", "light"] as const) {
      const { page, context, sent } = await open(browser, base, "Staff", { theme });
      await page.getByRole("button", { name: "Propose MPA Record" }).waitFor();
      await selectMpa(page, /WS Map MPA/);
      const box = actions(panel(page));
      await selectComponent(page, /WS Pending Zone/);
      await box.getByText("A boundary revision is already pending for this component.").waitFor();
      assert.equal(await box.getByRole("button", { name: "Create initial boundary draft" }).isDisabled(), true, `${theme}: pending blocks a new revision`);
      await panelAxe(page, `${theme}: pending notice accessibility`);
      await selectComponent(page, /WS Locked Zone/);
      await box.getByText(/Another user owns the open boundary draft/).waitFor();
      assert.equal(await box.getByRole("button", { name: "Create initial boundary draft" }).isDisabled(), true, `${theme}: another user's draft blocks a new revision`);
      assert.equal(await box.getByRole("button", { name: "Continue boundary draft" }).count(), 0);
      await panelAxe(page, `${theme}: locked notice accessibility`);
      assert.deepEqual(writes(sent), []);
      await context.close();
    }
  });
});

test("the component status badge meets 4.5:1 in Dark and Light, selected and unselected", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const theme of ["dark", "light"] as const) {
      const { page, context } = await open(browser, base, "Admin", { theme });
      await page.getByRole("button", { name: "Add MPA Record" }).waitFor();
      await selectMpa(page, /WS Map MPA/);
      await selectComponent(page, /WS Parent Reserve/);
      const details = panel(page).getByRole("region", { name: "Backend spatial data" });
      const selected = details.locator('button[aria-pressed="true"] [data-status="active"]');
      const unselected = details.locator('button[aria-pressed="false"] [data-status="active"]').first();
      await selected.waitFor();
      // No exclusions: axe checks every badge in the spatial details, including the selected row.
      await panelAxe(page, `${theme}: spatial details with a selected component`);
      for (const [state, badge] of [["selected", selected], ["unselected", unselected]] as const) {
        const ratio = await badge.evaluate((element) => {
          // Composite every translucent background from the badge up to the first opaque one, then compute the WCAG ratio.
          const parse = (value: string) => {
            const m = value.match(/rgba?\(([^)]+)\)/);
            if (!m) return null;
            const [r, g, b, a = "1"] = m[1].split(/[ ,/]+/).filter(Boolean);
            return { r: Number(r), g: Number(g), b: Number(b), a: Number(a) };
          };
          const layers: Array<{ r: number; g: number; b: number; a: number }> = [];
          for (let node: Element | null = element; node; node = node.parentElement) {
            const color = parse(getComputedStyle(node).backgroundColor);
            if (color && color.a > 0) { layers.push(color); if (color.a >= 1) break; }
          }
          let base = { r: 255, g: 255, b: 255 };
          for (const layer of layers.reverse()) base = { r: layer.r * layer.a + base.r * (1 - layer.a), g: layer.g * layer.a + base.g * (1 - layer.a), b: layer.b * layer.a + base.b * (1 - layer.a) };
          const fg = parse(getComputedStyle(element).color)!;
          const lum = (c: { r: number; g: number; b: number }) => {
            const ch = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
            return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
          };
          const [hi, lo] = [lum(fg), lum(base)].sort((x, y) => y - x);
          return (hi + 0.05) / (lo + 0.05);
        });
        console.log(`# ${theme} ${state} badge contrast ${ratio.toFixed(2)}:1`);
        assert.ok(ratio >= 4.5, `${theme} ${state} badge contrast ${ratio.toFixed(2)}:1`);
      }
      await context.close();
    }
  });
});
