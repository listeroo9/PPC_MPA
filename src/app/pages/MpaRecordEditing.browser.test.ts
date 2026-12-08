import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Phase 2E-D with a mocked API: the MPA record's Save Changes sends only the fields the user changed (the free-text location
 * description and other metadata the form cannot edit are never overwritten), and sections A–H present the authoritative data as
 * read-only information: linked-ordinance rules with their labels, types, section references, scope and recorded penalties (only the
 * rules that apply to this MPA), ecosystem records summarised without invented totals, and calculated versus declared area.
 * Every non-GET request is recorded so the test proves what was, and was not, sent.
 */

interface Sent { method: string; path: string; body: Record<string, unknown> }

const HAND_WRITTEN = "Hand-written: north cove, past the mangrove boardwalk";
const LONG_RULE = "Vessels longer than twelve metres may transit the buffer only along the marked navigation lane, at no more than five knots, between sunrise and sunset, and must not anchor, drift or idle within two hundred metres of any coral outcrop, mooring buoy or research marker.";
const MPA = {
  id: "rec-mpa", name: "Record Test Sanctuary", short_name: "RTS", municipality: "Puerto Princesa City", province: null, mpa_type: "marine sanctuary",
  sitio: "Sitio Uno", barangay: "Bacungan", declared_area_ha: "10.2500", status: "active", date_established: "2004-06-15", archived: false, archived_at: null,
  component_count: 2, location_description: HAND_WRITTEN, public_description: "A community-managed reef.", public_history: "Declared in 2004.",
  archive_reason: null, primary_ordinance_status: "available", primary_ordinance: null, future_backend_field: "kept by the server",
};
const component = (id: string, name: string, order: number, status = "active") => ({
  component_id: id, mpa_id: "rec-mpa", name, component_type: order === 0 ? "reserve" : "buffer", parent_component_id: null, display_order: order,
  status, retired_at: status === "retired" ? "2026-09-01T00:00:00Z" : null, retirement_reason: status === "retired" ? "Merged" : null, establishing_ordinance: null,
  zone_name: null, site_name: null, boundary_description: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
});
const SQUARE = { type: "MultiPolygon", coordinates: [[[[118.7, 9.7], [118.72, 9.7], [118.72, 9.72], [118.7, 9.72], [118.7, 9.7]]]] };
const CURRENT = {
  boundary_version_id: "bv-core", spatial_component_id: "comp-core", status: "current", verification_status: "verified", effective_date: null, source_ordinance: null,
  declared_area_ha: null, reviewer_id: null, reviewer_name: null, reviewed_at: null, verification_note: null, source_checked: null, created_by_id: "admin-1",
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
};
const ORDINANCE = { ordinance_id: "ord-7", ordinance_number: "7", title: "Record Test Sanctuary Ordinance of 2004", issuing_body: "City Council", legal_status: "active", lifecycle_status: "active", date_enacted: null, effectivity_date: null };
const rule = (id: string, type: string, label: string | null, description: string, extra: Record<string, unknown> = {}) => ({
  rule_id: id, rule_type: type, rule_label: label, description, scope_type: "entire_mpa", scope: null, spatial_component_id: null, component: null,
  icon_key: null, penalty_amount: null, penalty_currency: null, section_reference: null, ...extra,
});
const onComponent = (id: string, name: string) => ({ scope_type: "component", spatial_component_id: id, component: { component_id: id, name, status: "active" } });
const section = (label: string) => ({ section_reference: { section_id: `s-${label}`, section_label: label } });
const CUSTOM_ICON = "custom:00000000-0000-4000-8000-000000000009";
const RULES = [
  rule("r-perm", "permitted", "Snorkeling", "Snorkeling is permitted in daylight.", { ...section("Section 4"), icon_key: CUSTOM_ICON }),
  rule("r-core", "prohibited", "Anchoring", "Anchoring is prohibited in the core zone.", { ...section("Section 5"), icon_key: "no_anchoring.png", ...onComponent("comp-core", "Core Zone") }),
  rule("r-elsewhere", "prohibited", "Fishing (other MPA)", "Fishing in the Other Reef core zone is prohibited.", onComponent("comp-other-mpa", "Other Reef Core")),
  rule("r-cond", "conditional", null, "Boats must keep within marked channels.", { scope: "Navigation lanes" }),
  rule("r-long", "management", "Buffer transit", LONG_RULE, section("Section 6")),
  rule("r-pen1", "penalty", "First offense", "Fine and confiscation of gear.", { penalty_amount: "2500.00", penalty_currency: "PHP", ...section("Section 8") }),
  rule("r-pen2", "penalty", "Second offense", "Imprisonment of up to six months."),
  rule("r-old", "exception", "Research access", "Permitted researchers may enter the old buffer.", { ...onComponent("comp-old", "Old Buffer"), component: { component_id: "comp-old", name: "Old Buffer", status: "retired" } }),
];
const eco = (id: string, type: string, kind: string | null, value: string | null, unit = "hectares", verification = "verified") => ({
  ecosystem_record_id: id, mpa_id: "rec-mpa", mpa_name: MPA.name, ecosystem_type: type, area_value: value, area_unit: unit, record_kind: kind,
  observation_date: kind === "monitoring" ? "2026-03-01" : null, status: null, source_reference: null, source_document_id: null, recorded_by_id: null, notes: null,
  verification_status: verification, verified_at: null, verified_by_id: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
});
const ECOSYSTEMS = [
  eco("eco-m1", "mangrove", "baseline", "10.0000"),
  eco("eco-m2", "mangrove", "baseline", "4.0000"),
  eco("eco-s1", "seagrass", "baseline", "3", "square kilometres", "unreviewed"),
  eco("eco-c1", "coral-reef", "monitoring", "1.5000"),
  eco("eco-c2", "coral-reef", null, "2.0000"),
];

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

const approvalSummary = (id: string, requestType: string, action: string, body: Record<string, unknown>) => ({
  approval_request_id: id, request_type: requestType, action, status: "pending", requester_id: "staff-1", requester_name: "Test Staff",
  reviewer_id: null, reviewer_name: null, target_mpa_id: body.target_mpa_id ?? null, target_mpa_name: null,
  target_spatial_component_id: body.target_spatial_component_id ?? null, target_component_name: null,
  target_boundary_version_id: body.target_boundary_version_id ?? null, target_boundary: null, target_ordinance_id: null, target_ordinance_number: null,
  proposal_label: null, result_mpa_id: null, result_spatial_component_id: null, result_boundary_version_id: null, result_ordinance_id: null,
  reason: body.reason ?? null, rejection_reason: null, decision_note: null, submitted_at: "2026-12-07T00:00:00Z", reviewed_at: null,
});

interface OpenOptions {
  width?: number;
  theme?: "dark" | "light";
  /** POL-03: refuse an approval submission (by its body) with this status and detail; `once` refuses only the first match. */
  refuseApproval?: { match: (body: Record<string, unknown>) => boolean; status: number; detail: string; once?: boolean };
  /** POL-03: what the single-record GET returns for these fields (another user's save after the form was opened). */
  serverChanges?: Record<string, unknown>;
}

async function open(browser: Browser, base: string, role: "Admin" | "Staff", options: OpenOptions = {}) {
  const width = options.width ?? 1440;
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 1024 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "record-editing-refresh");
  const page = await context.newPage();
  const sent: Sent[] = [];
  const stored = { ...MPA };
  const approvals: Array<Record<string, unknown>> = [];
  let draft: Record<string, unknown> | null = null;
  let refusedOnce = false;
  await page.route("https://*tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("https://server.arcgisonline.com/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const body = (method === "GET" ? {} : route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    if (method !== "GET") sent.push({ method, path: p, body });
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let status = 200;
    let response: unknown = { detail: "Not found." };
    if (p.endsWith("/auth/refresh/")) response = { access: "a", refresh: "record-editing-refresh" };
    else if (p.endsWith("/auth/me/")) response = { id: role === "Admin" ? "admin-1" : "staff-1", email: "user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) response = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/approvals/" && method === "POST") {
      const refusal = options.refuseApproval;
      if (refusal && refusal.match(body) && !(refusal.once && refusedOnce)) {
        refusedOnce = true;
        status = refusal.status;
        response = { code: "validation_error", detail: refusal.detail };
      } else {
        const created = approvalSummary(`req-${approvals.length + 1}`, String(body.request_type), String(body.action), body);
        approvals.push(created);
        status = 201;
        response = created;
      }
    }
    else if (p === "/api/v1/approvals/") response = list(approvals);
    else if (p === "/api/v1/components/comp-core/boundaries/" && method === "POST") {
      draft = { ...CURRENT, boundary_version_id: "bv-draft", status: "draft", verification_status: null, created_by_id: role === "Admin" ? "admin-1" : "staff-1", geometry: body.geometry };
      status = 201;
      response = draft;
    }
    else if (p === "/api/v1/boundaries/bv-draft/submit/" && method === "POST") {
      draft = { ...draft, status: "pending" };
      const created = approvalSummary(`req-${approvals.length + 1}`, "mpa_boundary", "update", { target_mpa_id: "rec-mpa", target_spatial_component_id: "comp-core", target_boundary_version_id: "bv-draft" });
      approvals.push(created);
      status = 201;
      response = created;
    }
    else if (p === "/api/v1/boundaries/bv-draft/" && draft) response = draft;
    else if (p === "/api/v1/mpas/") response = list([stored]);
    else if (p === "/api/v1/mpas/rec-mpa/" && method === "PATCH") {
      if ("declared_area_ha" in body && !body.declared_area_source) {
        status = 400;
        response = { code: "approval_request_conflict", detail: "Changing the declared legal area requires a justification and a supporting source.",
          issues: [{ code: "declared_area_source_required", detail: "Changing the declared legal area requires a justification and a supporting source.", context: {} }] };
      } else {
        const { declared_area_source: _source, ...fields } = body;
        Object.assign(stored, fields);
        response = stored;
      }
    }
    else if (p === "/api/v1/mpas/rec-mpa/") response = { ...stored, ...options.serverChanges };
    else if (p === "/api/v1/mpas/rec-mpa/components/") response = list([component("comp-core", "Core Zone", 0), component("comp-old", "Old Buffer", 1, "retired")]);
    else if (p === "/api/v1/components/comp-core/current-boundary/") response = { ...CURRENT, geometry: SQUARE };
    else if (p.endsWith("/current-boundary/")) { status = 404; response = { detail: "No current boundary." }; }
    else if (p === "/api/v1/components/comp-core/boundaries/") response = list([CURRENT]);
    else if (p.endsWith("/boundaries/")) response = list([]);
    else if (p === "/api/v1/boundaries/bv-core/") response = { ...CURRENT, geometry: SQUARE };
    else if (p === "/api/v1/ordinances/") response = list([ORDINANCE]);
    else if (p === "/api/v1/ordinances/ord-7/") {
      response = {
        ...ORDINANCE, summary: null, source_reference: null, retired_at: null, retirement_reason: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
        date_roles: [], linked_mpas: [
          { mpa: { mpa_id: "rec-mpa", name: MPA.name, status: "active", archived_at: null }, relationship_scope: "primary", is_primary: true },
          { mpa: { mpa_id: "other-mpa", name: "Other Reef", status: "active", archived_at: null }, relationship_scope: "primary", is_primary: true },
        ],
        relationship_summary: { incoming: 0, outgoing: 0 },
        legal_resolution: { "rec-mpa": { state: "current", current_ordinance_id: "ord-7", latest_amendment_context: null, candidate_ordinance_ids: ["ord-7"] } },
      };
    } else if (p === "/api/v1/ordinances/ord-7/rules/") response = list(RULES);
    else if (p === "/api/v1/ordinances/ord-7/relationships/") response = list([]);
    else if (p === `/api/v1/public/activity-icons/${CUSTOM_ICON.slice(7)}/image/`) return route.fulfill({ status: 200, contentType: "image/png", body: readFileSync("src/assets/threats/no_fishing.png") });
    else if (p === "/api/v1/ecosystems/") response = list(ECOSYSTEMS);
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(response) });
  });
  await page.goto(`${base}/dashboard/map/edit`);
  await page.locator("main").waitFor();
  return { page, context, sent };
}

const writes = (sent: Sent[]) => sent.filter((item) => !item.path.includes("/auth/"));
const recordDialog = (page: Page) => page.getByTestId("mpa-record-dialog");

async function openRecord(page: Page, scope: Page | Locator = page) {
  await scope.getByRole("button", { name: /Record Test Sanctuary/ }).first().click();
  await page.getByRole("button", { name: "Open MPA record" }).click();
  await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
  await recordDialog(page).getByTestId("record-rule").first().waitFor();
}

/** The text of the read-only sections D–H, to compare View with Edit. */
async function recordedSectionsText(page: Page) {
  const parts: string[] = [];
  for (const label of ["Ecosystem records", "Permitted activities", "Prohibited activities", "Restrictions and conditions", "Penalties and fines"]) {
    parts.push(await recordDialog(page).getByRole("list", { name: label }).or(recordDialog(page).getByLabel(label, { exact: true })).first().innerText());
  }
  return parts.join("\n---\n");
}

test("Save Changes sends only the changed fields: the hand-written location description and other metadata are never overwritten", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin");
    await page.getByRole("button", { name: "Add MPA Record" }).waitFor();
    await openRecord(page);
    const dialog = recordDialog(page);
    // Section A shows the stored sitio (not the description) and the free-text description, read-only.
    await dialog.getByText(HAND_WRITTEN, { exact: true }).waitFor();

    await dialog.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    assert.equal(await dialog.getByRole("textbox", { name: "Sitio" }).inputValue(), "Sitio Uno", "Sitio is the stored sitio, never the description");
    // POL-03 (D3): the description is now edited here (the separate metadata dialog is retired); it starts as the stored text, unchanged.
    assert.equal(await dialog.getByRole("textbox", { name: "Additional location description" }).inputValue(), HAND_WRITTEN, "the stored description, never rebuilt");
    await dialog.getByTestId("metadata-changed-only-note").waitFor();

    // The original bug: renaming used to rebuild location_description from sitio, municipality and province.
    await dialog.getByRole("textbox", { name: "MPA Name / Complete Name" }).fill("Record Test Sanctuary (Renamed)");
    await dialog.getByRole("button", { name: "Save Changes", exact: true }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
    assert.deepEqual(writes(sent).map((item) => `${item.method} ${item.path}`), ["PATCH /api/v1/mpas/rec-mpa/"]);
    assert.deepEqual(writes(sent)[0].body, { name: "Record Test Sanctuary (Renamed)" }, "exactly the changed field");
    await dialog.getByText(HAND_WRITTEN, { exact: true }).waitFor();

    // An unchanged form sends nothing at all and says so.
    await dialog.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    await dialog.getByRole("button", { name: "Save Changes", exact: true }).click();
    await page.getByText("No changes to save.").waitFor();
    assert.equal(writes(sent).length, 1, "no request for an unchanged form");

    // Editing sitio changes only sitio.
    await dialog.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    await dialog.getByRole("textbox", { name: "Sitio" }).fill("Sitio Dos");
    await dialog.getByRole("button", { name: "Save Changes", exact: true }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
    assert.deepEqual(writes(sent).at(-1)!.body, { sitio: "Sitio Dos" });
    for (const item of writes(sent)) {
      for (const key of ["location_description", "date_established", "public_description", "public_history", "mpa_type", "future_backend_field", "province"]) {
        assert.equal(key in item.body, false, `${key} is never sent by the record save`);
      }
    }
    // No rule, ecosystem, ordinance or component write was ever made from the record.
    assert.deepEqual([...new Set(writes(sent).map((item) => `${item.method} ${item.path}`))], ["PATCH /api/v1/mpas/rec-mpa/"]);
    await context.close();
  });
});

test("sections B, D and E–H show the authoritative data read-only and identically in View and Edit", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin");
    await page.getByRole("button", { name: "Add MPA Record" }).waitFor();
    await openRecord(page);
    const dialog = recordDialog(page);

    // B: linked ordinance, with a safe link to the Ordinances module (View only).
    await dialog.getByTestId("section-b-source").waitFor();
    const link = dialog.getByRole("link", { name: "Open the Ordinances module" });
    assert.equal(await link.getAttribute("href"), "/dashboard/ordinances");
    assert.match(await dialog.getByTestId("ordinance-link-note").innerText(), /search for Ordinance 7/);

    // E–H: labels, types, section references, scope and recorded penalties; only rules that apply to this MPA.
    const card = (text: string) => dialog.getByTestId("record-rule").filter({ hasText: text });
    assert.match(await card("Snorkeling is permitted").innerText(), /Snorkeling[\s\S]*Permitted[\s\S]*Applies to: Entire MPA[\s\S]*Ordinance section: Section 4/);
    assert.match(await card("Anchoring is prohibited").innerText(), /Anchoring[\s\S]*Applies to: Component: Core Zone[\s\S]*Ordinance section: Section 5/);
    assert.equal(await dialog.getByText("Fishing in the Other Reef core zone is prohibited.").count(), 0, "another MPA's component rule is not listed");
    assert.match(await dialog.getByTestId("other-mpa-rules-note").innerText(), /^1 rule of the linked ordinance applies only to components of other MPAs/);
    assert.match(await card("Boats must keep").innerText(), /No rule label recorded[\s\S]*Condition \/ restriction[\s\S]*Applies to: Entire MPA \(Navigation lanes\)/);
    assert.match(await card("Fine and confiscation").innerText(), /First offense[\s\S]*Recorded amount: PHP 2500\.00[\s\S]*Ordinance section: Section 8/);
    assert.doesNotMatch(await card("Imprisonment").innerText(), /Recorded amount/, "no amount recorded, none shown");
    await card("Buffer transit").getByText(LONG_RULE, { exact: true }).waitFor();
    assert.equal(await dialog.getByTestId("recorded-rules-note").count(), 4, "each rule section says where its data comes from");
    assert.match(await dialog.getByTestId("rules-completeness-note").innerText(), /rules recorded on Ordinance 7 only[\s\S]*not a complete legal interpretation/);
    assert.match(await card("Permitted researchers may enter").innerText(), /Exception[\s\S]*Applies to: Component: Old Buffer \(retired\)/);

    // The recorded pictograms (custom and bundled) are shown beside the rules; a rule without one shows none; keys are never text.
    for (const text of ["Snorkeling is permitted", "Anchoring is prohibited"]) {
      const image = card(text).locator("img");
      await image.waitFor();
      await page.waitForFunction((element) => (element as HTMLImageElement).naturalWidth > 0, await image.elementHandle());
      assert.equal(await image.getAttribute("alt"), "", "decorative: the activity text is beside it");
    }
    assert.equal(await card("Boats must keep").locator("img").count(), 0);
    assert.doesNotMatch((await dialog.textContent()) ?? "", /custom:|no_anchoring/);

    // D: declared versus calculated area, and ecosystem records summarised without invented totals.
    await dialog.getByText("10.250 ha", { exact: true }).waitFor();
    const ecosystems = dialog.getByRole("list", { name: "Ecosystem records" }).or(dialog.getByLabel("Ecosystem records", { exact: true })).first();
    const ecosystemText = await ecosystems.innerText();
    assert.match(ecosystemText, /Mangrove[\s\S]*2 baseline records — no single total/);
    assert.doesNotMatch(ecosystemText, /14(\.0+)? ha|Area not recorded/, "two records are neither summed nor reported as missing");
    assert.match(ecosystemText, /Seagrass[\s\S]*3 square kilometres[\s\S]*Unreviewed/);
    assert.match(ecosystemText, /Coral reef[\s\S]*No baseline coverage record[\s\S]*1 monitoring observation \(not added to coverage\)[\s\S]*1 unclassified record/);

    // View and Edit show the same authoritative data; Edit adds no inputs for it and hides the navigation link.
    const viewText = await recordedSectionsText(page);
    await dialog.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    await dialog.getByTestId("record-rule").first().waitFor();
    assert.equal(await recordedSectionsText(page), viewText, "View and Edit present D–H identically");
    assert.equal(await dialog.getByRole("link", { name: "Open the Ordinances module" }).count(), 0, "no navigation away from unsaved edits");
    assert.equal(await dialog.getByRole("textbox", { name: /^(Permitted|Prohibited) activity \d|^Restriction \d|^Penalty \d/ }).count(), 0);
    assert.equal(await dialog.getByRole("spinbutton", { name: /Declared Total MPA Area/ }).count(), 1, "the declared area is the section D input");
    assert.equal(await dialog.getByRole("spinbutton", { name: /^(Mangrove|Seagrass|Coral reef) hectares$/ }).count(), 0, "ecosystem coverage is not an input");
    await dialog.getByText("Calculated current GIS area (read-only)", { exact: true }).waitFor();
    // The declared-area guidance (restored from the retired metadata dialog) is attached to the input itself.
    assert.match(await dialog.locator("#declared-area-hint").innerText(), /kept separate from the GIS-calculated area[\s\S]*requires a justification and a legal source/);
    assert.equal(await dialog.locator("#declared-area").getAttribute("aria-describedby"), "declared-area-hint");
    await dialog.getByTestId("section-a-source").waitFor();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
    assert.deepEqual(writes(sent), [], "viewing and cancelling write nothing");
    await context.close();
  });
});

test("Staff see the same read-only record with Propose change and no Edit", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff");
    await page.getByRole("button", { name: "Propose MPA Record" }).waitFor();
    await openRecord(page);
    const dialog = recordDialog(page);
    assert.equal(await dialog.getByRole("button", { name: "Edit", exact: true }).count(), 0);
    await dialog.getByRole("button", { name: "Propose change" }).waitFor();
    await dialog.getByTestId("record-rule").filter({ hasText: "Recorded amount: PHP 2500.00" }).waitFor();
    await dialog.getByText(HAND_WRITTEN, { exact: true }).waitFor();
    assert.deepEqual(writes(sent), []);
    await context.close();
  });
});

test("phone and desktop, Dark and Light: no overflow, Save/Cancel reachable, keyboard and axe clean in View and Edit", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [width, theme] of [[390, "dark"], [390, "light"], [1440, "dark"], [1440, "light"]] as const) {
      const { page, context, sent } = await open(browser, base, "Admin", { width, theme });
      if (width < 1024) {
        await page.getByRole("button", { name: /All MPAs \(1\)/ }).click();
        await page.getByRole("button", { name: /Record Test Sanctuary/ }).first().click();
        const sheet = page.getByRole("dialog", { name: "Selected MPA" });
        if (!(await sheet.isVisible())) await page.getByRole("button", { name: "Details" }).click();
        await sheet.getByRole("button", { name: "Open MPA record" }).click();
        await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
        await recordDialog(page).getByTestId("record-rule").first().waitFor();
      } else {
        await page.getByRole("button", { name: "Add MPA Record" }).waitFor();
        await openRecord(page);
      }
      const dialog = recordDialog(page);
      const label = `${width}px ${theme}`;
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(await overflow() <= 0, `${label} view: no horizontal overflow`);
      assert.deepEqual((await scanAccessibility(page, { include: '[data-testid="mpa-record-dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], `${label} view: accessibility`);

      await dialog.getByRole("button", { name: "Edit", exact: true }).click();
      await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
      await dialog.getByTestId("record-rule").first().waitFor();
      assert.ok(await overflow() <= 0, `${label} edit: no horizontal overflow`);
      assert.deepEqual((await scanAccessibility(page, { include: '[data-testid="mpa-record-dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], `${label} edit: accessibility`);
      // Save and Cancel stay visible without scrolling the form, and the last section is reachable.
      for (const name of ["Save Changes", "Cancel"]) {
        const box = await dialog.getByRole("button", { name, exact: true }).boundingBox();
        assert.ok(box && box.y >= 0 && box.y + box.height <= (page.viewportSize()!.height + 1), `${label}: ${name} is on screen`);
      }
      await dialog.getByRole("list", { name: "Penalties and fines" }).scrollIntoViewIfNeeded();
      assert.ok(await dialog.getByRole("list", { name: "Penalties and fines" }).isVisible());
      // Keyboard: the name field takes focus and typing works; Escape asks before discarding a changed form.
      await dialog.getByRole("textbox", { name: "MPA Name / Complete Name" }).focus();
      await page.keyboard.type(" X");
      await page.keyboard.press("Escape");
      await page.getByText("Discard unsaved changes?").waitFor();
      await page.getByRole("button", { name: "Keep Editing" }).click();
      // Cancel in Edit with a change asks first (Phase 2E-F); Keep Editing keeps the typed value.
      await dialog.getByRole("button", { name: "Cancel" }).click();
      const confirm = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
      await confirm.waitFor();
      assert.deepEqual((await scanAccessibility(page, { include: '[role="alertdialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], `${label}: discard prompt accessibility`);
      await confirm.getByRole("button", { name: "Keep Editing" }).click();
      assert.equal(await dialog.getByRole("textbox", { name: "MPA Name / Complete Name" }).inputValue(), "Record Test Sanctuary X");
      // Discard Changes returns to the saved read-only record, sending nothing.
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("alertdialog", { name: "Discard unsaved changes?" }).getByRole("button", { name: "Discard Changes" }).click();
      await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
      assert.equal(await dialog.getByText("Record Test Sanctuary X", { exact: true }).count(), 0, "the typed change was discarded");
      // A clean Edit form cancels at once, with no prompt.
      await dialog.getByRole("button", { name: "Edit", exact: true }).click();
      await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
      assert.equal(await page.getByRole("alertdialog").count(), 0, "no prompt for an unchanged form");
      assert.deepEqual(writes(sent), [], `${label}: nothing was written`);
      await context.close();
    }
  });
});

test("the linked-ordinance link opens the Ordinances module and leaves the page usable", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin");
    await page.getByRole("button", { name: "Add MPA Record" }).waitFor();
    await openRecord(page);
    await recordDialog(page).getByRole("link", { name: "Open the Ordinances module" }).click();
    await page.getByRole("heading", { name: "Legal Ordinances Repository" }).waitFor();
    assert.equal(new URL(page.url()).pathname, "/dashboard/ordinances");
    await recordDialog(page).waitFor({ state: "detached" });
    assert.equal(await page.getByRole("dialog").count(), 0, "the record dialog closed on navigation");
    assert.notEqual(await page.evaluate(() => document.body.style.pointerEvents), "none", "no leftover modal lock");
    // A control on the new page responds.
    const search = page.getByRole("searchbox", { name: "Search ordinances" }).or(page.getByLabel("Search ordinances")).first();
    await search.fill("7");
    assert.equal(await search.inputValue(), "7");
    assert.deepEqual(writes(sent), []);
    await context.close();
  });
});

test("Date established: shown in View, editable in Edit, sent only when changed, and cleared as null", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin");
    await page.getByRole("button", { name: "Add MPA Record" }).waitFor();
    await openRecord(page);
    const dialog = recordDialog(page);
    const edit = async () => {
      await dialog.getByRole("button", { name: "Edit", exact: true }).click();
      await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    };
    const saved = async () => page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
    assert.match(await dialog.innerText(), /Date established\s*2004-06-15/, "View shows the stored date");
    // UX-11B: the linked ordinance's four legal dates are shown read-only in Legal Basis (this ordinance records none)
    assert.match(await dialog.innerText(), /Adoption Date\s*Not recorded\s*Approval Date\s*Not recorded\s*Enacted Date\s*Not recorded\s*Effectivity Date\s*Not recorded/);

    // The stored date loads; an unrelated edit leaves it out of the request.
    await edit();
    assert.equal(await dialog.getByLabel("Date established").inputValue(), "2004-06-15");
    assert.equal(await dialog.getByTestId("metadata-changed-only-note").innerText().then((text) => /date established/i.test(text)), false, "the note no longer sends the user elsewhere for the date");
    await dialog.getByRole("textbox", { name: "Short Name" }).fill("RTS 2");
    await dialog.getByRole("button", { name: "Save Changes", exact: true }).click();
    await saved();
    assert.deepEqual(writes(sent).at(-1)!.body, { short_name: "RTS 2" });

    // Changing the date sends only the date.
    await edit();
    await dialog.getByLabel("Date established").fill("2005-01-31");
    await dialog.getByRole("button", { name: "Save Changes", exact: true }).click();
    await saved();
    assert.deepEqual(writes(sent).at(-1)!.body, { date_established: "2005-01-31" });
    assert.match(await dialog.innerText(), /Date established\s*2005-01-31/);

    // Clearing it sends null, and View then says it is not recorded.
    await edit();
    await dialog.getByLabel("Date established").fill("");
    await dialog.getByRole("button", { name: "Save Changes", exact: true }).click();
    await saved();
    assert.deepEqual(writes(sent).at(-1)!.body, { date_established: null });
    assert.match(await dialog.innerText(), /Date established\s*Not recorded/);

    // Re-opening Edit with nothing changed sends nothing (a missing date is not a change).
    await edit();
    await dialog.getByRole("button", { name: "Save Changes", exact: true }).click();
    await page.getByText("No changes to save.").waitFor();
    assert.equal(writes(sent).length, 3);
    for (const item of writes(sent)) {
      for (const key of ["location_description", "public_description", "public_history", "future_backend_field"]) assert.equal(key in item.body, false, `${key} is never sent`);
    }
    await context.close();
  });
});

test("classification, declared area (with its legal-source safeguard) and clearing a field each send only that field", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin");
    await page.getByRole("button", { name: "Add MPA Record" }).waitFor();
    await openRecord(page);
    const dialog = recordDialog(page);
    const edit = async () => {
      await dialog.getByRole("button", { name: "Edit", exact: true }).click();
      await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    };
    const saved = async () => page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();

    // Classification: only the type.
    await edit();
    await dialog.getByRole("combobox", { name: "MPA Classification" }).click();
    await page.getByRole("option", { name: "NIPAS Protected Seascape" }).click();
    await dialog.getByRole("button", { name: "Save Changes", exact: true }).click();
    await saved();
    assert.deepEqual(writes(sent).at(-1)!.body, { mpa_type: "nipas-seascape" });

    // Declared area: the server asks for the legal source; the retry carries the area and its source only.
    await edit();
    await dialog.getByRole("spinbutton", { name: /Declared Total MPA Area/ }).fill("11");
    await dialog.getByRole("button", { name: "Save Changes", exact: true }).click();
    const source = page.getByRole("dialog", { name: "Declared legal area source" });
    await source.waitFor();
    await source.getByRole("button", { name: "Continue" }).click();
    await source.getByLabel("Justification").fill("Gazette correction");
    await source.getByLabel("Written source reference").fill("City Gazette 2026, p. 4");
    await source.getByRole("button", { name: "Continue" }).click();
    await saved();
    const areaPatches = writes(sent).filter((item) => "declared_area_ha" in item.body);
    assert.equal(areaPatches.length, 2, "refused once without a source, then sent with it");
    assert.deepEqual(Object.keys(areaPatches[1].body).sort(), ["declared_area_ha", "declared_area_source"]);
    assert.equal(areaPatches[1].body.declared_area_ha, 11);
    await dialog.getByText("11.000 ha", { exact: true }).first().waitFor();

    // Intentionally clearing an optional field sends null for that field only.
    await edit();
    await dialog.getByRole("textbox", { name: "Short Name" }).fill("");
    await dialog.getByRole("button", { name: "Save Changes", exact: true }).click();
    await saved();
    assert.deepEqual(writes(sent).at(-1)!.body, { short_name: null });

    // The returned record still carries everything the form never sent.
    await dialog.getByText(HAND_WRITTEN, { exact: true }).waitFor();
    for (const item of writes(sent)) {
      for (const key of ["location_description", "date_established", "public_description", "public_history", "future_backend_field", "province", "name", "sitio"]) {
        assert.equal(key in item.body, false, `${key} is never sent`);
      }
    }
    await context.close();
  });
});

/** The editable controls of the open record form, by accessible name (id-free, so Admin and Staff compare by what is shown). */
async function controlNames(dialog: Locator): Promise<string[]> {
  return dialog.locator('input:not([type="hidden"]), textarea, select, button[role="combobox"], button[role="checkbox"]').evaluateAll((elements) =>
    elements.map((element) => {
      const labelled = (element as HTMLInputElement).labels?.[0]?.textContent?.trim();
      return element.getAttribute("aria-label") || labelled || element.id;
    }).sort());
}

const approvalWrites = (sent: Sent[]) => writes(sent).filter((item) => item.path === "/api/v1/approvals/");

/** Waits for the record to return to View after a submission, failing with the form's own error message if it reports one instead. */
async function backToView(page: Page) {
  const view = page.getByRole("heading", { name: "Marine Protected Area Record", exact: true });
  const error = recordDialog(page).getByTestId("mpa-submit-error").or(recordDialog(page).getByTestId("mpa-validation-message"));
  await view.or(error).first().waitFor();
  if (await error.first().isVisible()) assert.fail(`the form reported: ${await error.first().innerText()}`);
}

test("POL-03: Staff Propose change opens the SAME record edit form as an Admin (same fields), without Retire/Reactivate, with a reason", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const admin = await open(browser, base, "Admin");
    await admin.page.getByRole("button", { name: "Add MPA Record" }).waitFor();
    await openRecord(admin.page);
    await recordDialog(admin.page).getByRole("button", { name: "Edit", exact: true }).click();
    await admin.page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    const adminControls = await controlNames(recordDialog(admin.page));
    assert.equal(await recordDialog(admin.page).getByRole("button", { name: /^Retire component/ }).count(), 0, "POL-06: no in-form Retire for Admin either");
    await admin.context.close();

    const { page, context, sent } = await open(browser, base, "Staff");
    await page.getByRole("button", { name: "Propose MPA Record" }).waitFor();
    await openRecord(page);
    const dialog = recordDialog(page);
    await dialog.getByRole("button", { name: "Propose change" }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record — Propose change" }).waitFor();
    const staffControls = await controlNames(dialog);
    assert.deepEqual(staffControls.filter((name) => name !== "Reason for change (optional)"), adminControls, "the same editable fields and controls");
    assert.ok(staffControls.includes("Reason for change (optional)"));
    // Pre-filled with the official record, including the public information and the stored classification.
    assert.equal(await dialog.getByRole("textbox", { name: "MPA Name / Complete Name" }).inputValue(), MPA.name);
    assert.equal(await dialog.getByRole("textbox", { name: "Public description" }).inputValue(), MPA.public_description);
    assert.equal(await dialog.getByRole("textbox", { name: "Public history" }).inputValue(), MPA.public_history);
    assert.equal(await dialog.getByRole("textbox", { name: "Additional location description" }).inputValue(), HAND_WRITTEN);
    assert.match(await dialog.getByRole("combobox", { name: "MPA Classification" }).innerText(), /Marine Sanctuary/);
    // Lifecycle changes are separate requests with their own reason: no Retire / Reactivate here, a pointer instead (POL-06: as for Admin).
    // The retired components stay readable through the same read-only list.
    assert.equal(await dialog.getByRole("button", { name: /^Retire component/ }).count(), 0);
    assert.equal(await dialog.getByRole("button", { name: "Show retired components (1)" }).count(), 1);
    await dialog.getByTestId("lifecycle-actions-note-info").waitFor();
    await dialog.getByTestId("mpa-proposal-note").waitFor();
    await dialog.getByRole("button", { name: "Submit proposal" }).waitFor();
    assert.equal(await dialog.getByRole("button", { name: "Send to Admin" }).count(), 0, "never the new-MPA submission");
    assert.deepEqual(writes(sent), []);
    await context.close();
  });
});

// Review screenshots only (skipped unless POL03_SHOTS_DIR is set): the shared record edit form for Admin and Staff, Dark and Light.
const POL03_SHOTS = process.env.POL03_SHOTS_DIR;
test("POL-03 screenshots: Admin Edit and Staff Propose change, Dark and Light", { timeout: 300_000, skip: !POL03_SHOTS }, async () => {
  const { mkdirSync } = await import("node:fs");
  mkdirSync(POL03_SHOTS!, { recursive: true });
  await withServer(async (browser, base) => {
    for (const theme of ["dark", "light"] as const) {
      for (const role of ["Admin", "Staff"] as const) {
        const { page, context } = await open(browser, base, role, { theme });
        await page.setViewportSize({ width: 1280, height: 900 });
        await openRecord(page);
        const dialog = recordDialog(page);
        await dialog.getByRole("button", { name: role === "Admin" ? "Edit" : "Propose change", exact: true }).click();
        await page.getByRole("heading", { name: role === "Admin" ? /Marine Protected Area Record — Edit/ : /Marine Protected Area Record — Propose change/ }).waitFor();
        await page.waitForTimeout(800);
        const name = `record-edit-${role.toLowerCase()}-${theme}`;
        await page.screenshot({ path: resolve(POL03_SHOTS!, `${name}.png`) });
        // The public information, lifecycle pointer and (Staff) reason further down the same form.
        await dialog.locator("#public-information").scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
        await page.screenshot({ path: resolve(POL03_SHOTS!, `${name}-public-info.png`) });
        if (role === "Staff") {
          await dialog.locator("#proposal-reason").scrollIntoViewIfNeeded();
          await page.waitForTimeout(300);
          await page.screenshot({ path: resolve(POL03_SHOTS!, `${name}-reason.png`) });
        }
        await context.close();
      }
    }
  });
});

test("POL-03: a Staff record proposal files the existing approval requests with the reason; never mpa/create or a direct write; the record is unchanged", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff");
    await page.getByRole("button", { name: "Propose MPA Record" }).waitFor();
    await openRecord(page);
    const dialog = recordDialog(page);
    await dialog.getByRole("button", { name: "Propose change" }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record — Propose change" }).waitFor();
    await dialog.getByRole("textbox", { name: "MPA Name / Complete Name" }).fill("Record Test Sanctuary (Proposed)");
    await dialog.getByRole("textbox", { name: "Public description" }).fill("An updated reef description.");
    await dialog.getByRole("combobox", { name: "MPA Classification" }).click();
    // POL-01: an earlier classification is corrected to an adopted one through the normal proposal workflow
    assert.equal(await page.getByRole("option", { name: "Marine Reserve" }).count(), 0, "earlier classifications are not offered for assignment");
    await page.getByRole("option", { name: "NIPAS Protected Seascape" }).click();
    await dialog.getByRole("textbox", { name: "Component Name" }).first().fill("Core Zone A");
    await dialog.getByRole("button", { name: "Add component" }).click();
    const added = dialog.getByRole("article", { name: /^Boundary component/ }).last();
    await added.getByRole("textbox", { name: "Component Name" }).fill("North Buffer");
    await added.getByRole("combobox", { name: "Component Role / Zone Type" }).selectOption("buffer");
    await added.getByRole("combobox", { name: "Parent Boundary" }).click();
    await page.getByRole("option", { name: "Core Zone A" }).click();
    // A child without geometry is reported as not evaluated (never as a passed containment check); the server checks its boundary later.
    assert.match(await dialog.getByTestId("containment-not-evaluated").innerText(), /not evaluated for North Buffer[\s\S]*It is not a\s+passed check/);
    await dialog.getByRole("textbox", { name: "Reason for change (optional)" }).fill("Corrected from the 2026 survey.");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await backToView(page);

    const posted = approvalWrites(sent).map((item) => item.body);
    assert.deepEqual(posted.map((body) => `${body.request_type}/${body.action}`), ["mpa/update", "mpa_component/update", "mpa_component/create"]);
    assert.deepEqual(posted[0], {
      request_type: "mpa", action: "update", target_mpa_id: "rec-mpa", reason: "Corrected from the 2026 survey.",
      proposed_payload: { name: "Record Test Sanctuary (Proposed)", mpa_type: "nipas-seascape", public_description: "An updated reef description." },
    }, "only the changed metadata, with the reason");
    assert.deepEqual(posted[1], { request_type: "mpa_component", action: "update", target_spatial_component_id: "comp-core", target_mpa_id: "rec-mpa", proposed_payload: { name: "Core Zone A" }, reason: "Corrected from the 2026 survey." });
    assert.deepEqual(posted[2], { request_type: "mpa_component", action: "create", target_mpa_id: "rec-mpa", proposed_payload: { name: "North Buffer", component_type: "buffer", parent_component_id: "comp-core", display_order: 2 }, reason: "Corrected from the 2026 survey." });
    // Only approval requests: no PATCH/POST to the MPA or its components, and never a new-MPA proposal.
    assert.deepEqual(writes(sent).filter((item) => item.path !== "/api/v1/approvals/"), []);
    assert.equal(posted.some((body) => body.action === "create" && body.request_type === "mpa"), false);
    // The official record is unchanged until approval.
    await dialog.getByText(MPA.name, { exact: true }).first().waitFor();
    assert.match(await dialog.innerText(), /Classification\s*Marine Sanctuary/);
    await context.close();
  });
});

test("POL-03: refusals send nothing; a partial failure reports each request, locks the form, and Retry remaining never re-sends a filed one", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff", {
      refuseApproval: { match: (body) => body.request_type === "mpa_component", status: 400, detail: "A component with this name is already pending.", once: true },
    });
    await page.getByRole("button", { name: "Propose MPA Record" }).waitFor();
    await openRecord(page);
    const dialog = recordDialog(page);
    await dialog.getByRole("button", { name: "Propose change" }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record — Propose change" }).waitFor();

    // Nothing to propose, or only a reason: refused, nothing sent.
    await dialog.getByRole("textbox", { name: "Reason for change (optional)" }).fill("Only a reason.");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await dialog.getByTestId("mpa-submit-error").filter({ hasText: "No changes to propose." }).waitFor();

    // A new child under a new parent cannot be expressed by the existing requests: refused with the order that works.
    await dialog.getByRole("button", { name: "Add component" }).click();
    const parent = dialog.getByRole("article", { name: /^Boundary component/ }).last();
    await parent.getByRole("textbox", { name: "Component Name" }).fill("New Parent");
    await parent.getByRole("combobox", { name: "Component Role / Zone Type" }).selectOption("zone");
    await dialog.getByRole("button", { name: "Add component" }).click();
    const child = dialog.getByRole("article", { name: /^Boundary component/ }).last();
    await child.getByRole("textbox", { name: "Component Name" }).fill("New Child");
    await child.getByRole("combobox", { name: "Component Role / Zone Type" }).selectOption("buffer");
    await child.getByRole("combobox", { name: "Parent Boundary" }).click();
    await page.getByRole("option", { name: "New Parent" }).click();
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await dialog.getByTestId("mpa-submit-error").filter({ hasText: "a parent must exist before its child is proposed" }).waitFor();
    assert.deepEqual(writes(sent), [], "a refusal sends nothing");

    // Partial failure: remove the child; the MPA details are filed, the component request is refused, the rest is not attempted.
    await child.getByRole("button", { name: /^Remove component/ }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove component" }).click();
    await dialog.getByRole("textbox", { name: "Short Name" }).fill("RTS-P");
    await dialog.getByRole("textbox", { name: "Component Name" }).first().fill("Core Zone B");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    const outcomes = dialog.getByTestId("proposal-outcomes");
    await outcomes.waitFor();
    assert.deepEqual(await outcomes.locator("li").evaluateAll((items) => items.map((item) => item.getAttribute("data-status"))), ["submitted", "failed", "not-attempted"]);
    await dialog.getByTestId("mpa-submit-error").filter({ hasText: "Already filed and waiting for Admin review: MPA details" }).waitFor();
    assert.equal(await dialog.getByRole("textbox", { name: "Short Name" }).isDisabled(), true, "the form is locked after a request was filed");
    // Cancel after a partial submission never claims that nothing was sent.
    await dialog.getByRole("button", { name: "Cancel" }).click();
    const prompt = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
    await prompt.waitFor();
    const wording = await prompt.getByTestId("discard-description").innerText();
    assert.match(wording, /already sent and stay with an Admin for review/);
    assert.doesNotMatch(wording, /not been submitted|nothing is sent/);
    await prompt.getByRole("button", { name: "Keep Editing" }).click();
    await prompt.waitFor({ state: "detached" });

    await dialog.getByRole("button", { name: "Retry remaining" }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
    const posted = approvalWrites(sent).map((item) => `${item.body.request_type}/${item.body.action}`);
    assert.deepEqual(posted, ["mpa/update", "mpa_component/update", "mpa_component/update", "mpa_component/create"], "the filed mpa/update is not sent again");
    await context.close();
  });
});

test("POL-03: a Staff boundary correction saves the Staff member's own draft and submits it as mpa_boundary/update", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Staff");
    await page.getByRole("button", { name: "Propose MPA Record" }).waitFor();
    await openRecord(page);
    const dialog = recordDialog(page);
    await dialog.getByRole("button", { name: "Propose change" }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record — Propose change" }).waitFor();
    const core = dialog.getByRole("article", { name: /^Boundary component/ }).first();
    await core.getByRole("checkbox", { name: /spatial edits as a correction/ }).click();
    await core.getByLabel("Point 3 longitude").fill("118.73");
    // The reason's help text says a boundary correction does not carry it (the existing endpoint takes none).
    assert.match(await dialog.locator("#proposal-reason-hint").innerText(), /not attached to a boundary correction/);
    await dialog.getByRole("textbox", { name: "Reason for change (optional)" }).fill("Survey correction.");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
    assert.deepEqual(writes(sent).map((item) => `${item.method} ${item.path}`), [
      "POST /api/v1/components/comp-core/boundaries/",
      "POST /api/v1/boundaries/bv-draft/submit/",
    ], "the Staff member's own draft, then its submission; no other write");
    assert.equal(JSON.stringify(writes(sent)[1].body ?? {}).includes("Survey correction."), false, "the reason is not sent with the boundary submission");
    await page.getByText("Your reason was attached to the MPA details and component requests only, not to the boundary correction.", { exact: false }).waitFor();
    await context.close();
  });
});

test("POL-03 (D4): an Admin record save refuses a same-field conflict before writing anything", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin", { serverChanges: { name: "Renamed by someone else" } });
    await page.getByRole("button", { name: "Add MPA Record" }).waitFor();
    await openRecord(page);
    const dialog = recordDialog(page);
    await dialog.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    await dialog.getByRole("textbox", { name: "MPA Name / Complete Name" }).fill("My rename");
    await dialog.getByRole("button", { name: "Save Changes", exact: true }).click();
    await dialog.getByTestId("mpa-submit-error").filter({ hasText: "was changed by someone else after you opened this form, so nothing was sent" }).waitFor();
    assert.deepEqual(writes(sent), []);
    assert.equal(await dialog.getByRole("textbox", { name: "MPA Name / Complete Name" }).inputValue(), "My rename", "the entries are kept");
    await context.close();
  });
});

test("POL-03: Admin public information edits send only the changed public fields; clearing sends null", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, "Admin");
    await page.getByRole("button", { name: "Add MPA Record" }).waitFor();
    await openRecord(page);
    const dialog = recordDialog(page);
    await dialog.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("heading", { name: /Marine Protected Area Record — Edit/ }).waitFor();
    await dialog.getByRole("textbox", { name: "Public description" }).fill("A revised public description.");
    await dialog.getByRole("textbox", { name: "Public history" }).fill("");
    await dialog.getByRole("button", { name: "Save Changes", exact: true }).click();
    await page.getByRole("heading", { name: "Marine Protected Area Record", exact: true }).waitFor();
    assert.deepEqual(writes(sent).map((item) => item.body), [{ public_description: "A revised public description.", public_history: null }]);
    await dialog.getByText("A revised public description.", { exact: true }).waitFor();
    await context.close();
  });
});

test("POL-06: the record form offers no Retire / Reactivate that the save would silently drop; retired components stay readable; both roles are pointed to the lifecycle actions", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const role of ["Admin", "Staff"] as const) {
      const { page, context, sent } = await open(browser, base, role);
      await page.getByRole("button", { name: role === "Admin" ? "Add MPA Record" : "Propose MPA Record" }).waitFor();
      await openRecord(page);
      const dialog = recordDialog(page);
      await dialog.getByRole("button", { name: role === "Admin" ? "Edit" : "Propose change", exact: true }).click();
      await page.getByRole("heading", { name: role === "Admin" ? /Marine Protected Area Record — Edit/ : /Marine Protected Area Record — Propose change/ }).waitFor();
      // No lifecycle control on a recorded component (the D5 defect: it changed the form but the save never persisted it).
      assert.equal(await dialog.getByRole("button", { name: /^Retire component/ }).count(), 0, `${role}: no in-form Retire`);
      assert.equal(await dialog.getByRole("button", { name: /^Reactivate/ }).count(), 0, `${role}: no in-form Reactivate`);
      // The retired component stays readable.
      await dialog.getByRole("button", { name: "Show retired components (1)" }).click();
      const retired = dialog.getByTestId("retired-component");
      assert.match(await retired.innerText(), /Old Buffer[\s\S]*Retired[\s\S]*Last recorded boundary/);
      assert.equal(await retired.getByRole("button").count(), 0, "read-only");
      // The dedicated lifecycle action is named for the role.
      assert.match(await dialog.getByTestId("lifecycle-actions-note-info").innerText(), role === "Admin"
        ? /separate lifecycle action[\s\S]*audit log[\s\S]*Retire component or Reactivate component/
        : /separate lifecycle request[\s\S]*reviewed by an Admin[\s\S]*Request retirement or Request component reactivation/);
      // A new, unsaved component can still be removed from the entry (nothing recorded is touched).
      await dialog.getByRole("button", { name: "Add component" }).click();
      const added = dialog.getByRole("article", { name: /^Boundary component/ }).last();
      await added.getByRole("button", { name: /^Remove component/ }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Remove component" }).click();
      assert.equal(await dialog.getByRole("button", { name: /^Remove component/ }).count(), 0);
      assert.deepEqual(writes(sent), [], `${role}: nothing is written`);
      await context.close();
    }
  });
});
