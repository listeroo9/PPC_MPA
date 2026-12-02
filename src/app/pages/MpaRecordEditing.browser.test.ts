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

async function open(browser: Browser, base: string, role: "Admin" | "Staff", options: { width?: number; theme?: "dark" | "light" } = {}) {
  const width = options.width ?? 1440;
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 1024 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "record-editing-refresh");
  const page = await context.newPage();
  const sent: Sent[] = [];
  const stored = { ...MPA };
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
    else if (p === "/api/v1/approvals/") response = list([]);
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
    else if (p === "/api/v1/mpas/rec-mpa/") response = stored;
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
    assert.equal(await dialog.getByRole("textbox", { name: /Additional location description/ }).count(), 0, "the description is not an input here");
    await dialog.getByText(HAND_WRITTEN, { exact: true }).waitFor();
    await dialog.getByTestId("metadata-dialog-note").waitFor();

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
    await dialog.getByTestId("area-source-note").waitFor();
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
    assert.equal(await dialog.getByTestId("metadata-dialog-note").innerText().then((text) => /date established/i.test(text)), false, "the note no longer sends the user elsewhere for the date");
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
    await page.getByRole("option", { name: "NIPAS Seascape" }).click();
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
