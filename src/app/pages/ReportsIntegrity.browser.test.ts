import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { chromium, type Browser, type Download, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { extractPdfText } from "../test-utils/pdfExtract.ts";

/**
 * REPORT-02: Analytics & Reports data integrity and export correctness, for all six report types under normal, empty, loading,
 * partial-failure and complete-failure conditions (mocked API, isolated fixtures).
 * - a dataset that is loading or failed is never reported as a confirmed zero; a required one blocks generation and CSV export;
 * - baseline coverage separates "no qualifying record" from a recorded 0 ha;
 * - empty sections carry a message; the assessment year is stated as filtering MEAT only; the area description is accurate;
 * - field reports carry the MPA and the occurrence date, never personal or investigative fields; each report exports its own CSV.
 *
 * REPORT-02 completion: the report scope (MPA list) is required by every report; spatial data is required only where areas and
 * components are the content; individual dataset failures; the Comprehensive ZIP; Analytics vs Report Builder export independence;
 * CSV formula-injection protection; legal history effect labels; the headline area is complete, labelled partial, or not given.
 *
 * Run: node --test --experimental-strip-types src/app/pages/ReportsIntegrity.browser.test.ts
 */

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const mpaId = (i: number) => `00000000-0000-4000-8000-00000000000${i + 1}`;
const ordId = (i: number) => `10000000-0000-4000-8000-00000000000${i + 1}`;
const NAMES = ["Turtle Bay Marine Sanctuary", "Santo Niño Reserve", "Pambato Reef"];
const BARANGAYS = ["Barangay Binduyan", "Barangay Bacungan", "Barangay Honda"];

const mpaDto = (i: number) => ({
  id: mpaId(i), name: NAMES[i], short_name: null, municipality: "Puerto Princesa City", province: "Palawan", mpa_type: "marine sanctuary", sitio: null,
  barangay: BARANGAYS[i], declared_area_ha: i === 1 ? null : "10.2500", status: "active", date_established: i === 1 ? null : "2004-06-15",
  archived: false, archived_at: null, component_count: 1, location_description: null, public_description: null, public_history: null, archive_reason: null,
  primary_ordinance_status: "available", primary_ordinance: null,
  calculated_extent: i === 2 ? { area_ha: null, complete: false, boundary_version_ids: [] } : { area_ha: i === 0 ? 21.829012 : 5.512345, complete: true, boundary_version_ids: [`bv-c${i}`] },
});
const ordDto = (i: number) => ({ ordinance_id: ordId(i), ordinance_number: `2004-${10 + i}`, title: `Ordinance for ${NAMES[i]}`, issuing_body: "City Council", legal_status: "active", lifecycle_status: "active", date_enacted: null, effectivity_date: null });
/** A historical (repealed) ordinance also linked to the first MPA: it must never read as in effect. */
const REPEALED = { ordinance_id: "10000000-0000-4000-8000-000000000099", ordinance_number: "1999-01", title: "Repealed ordinance for Turtle Bay", issuing_body: "City Council", legal_status: "repealed", lifecycle_status: "active", date_enacted: null, effectivity_date: null };
const FORMULA_LOCATION = '=HYPERLINK("http://evil.example","click")';
const FORMULA_NOTE = "@SUM(1+1) cover note";
const resolution = (i: number) => ({ state: "current", current_ordinance_id: ordId(i), latest_amendment_context: null, candidate_ordinance_ids: [ordId(i)] });
const componentDto = (i: number) => ({
  component_id: `c${i}`, mpa_id: mpaId(i), name: `${NAMES[i]} Core`, component_type: "reserve", parent_component_id: null, display_order: 0, status: "active",
  retired_at: null, retirement_reason: null, establishing_ordinance: { ordinance_id: ordId(i), ordinance_number: `2004-${10 + i}`, title: `Ordinance for ${NAMES[i]}` },
  zone_name: null, site_name: null, boundary_description: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
});
const boundaryDto = (i: number) => i === 2 ? null : ({
  boundary_version_id: `bv-c${i}`, spatial_component_id: `c${i}`, status: "current", verification_status: "verified", effective_date: null, source_ordinance: null,
  declared_area_ha: i === 1 ? "4.0000" : null, reviewer_id: null, reviewer_name: null, reviewed_at: null, verification_note: null, source_checked: null,
  created_by_id: "admin-1", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
  geometry: { type: "MultiPolygon", coordinates: [[[[118.7 + i, 9.7], [118.72 + i, 9.7], [118.72 + i, 9.72], [118.7 + i, 9.72], [118.7 + i, 9.7]]]] },
});
const meat = (id: string, i: number, date: string, result: unknown, lifecycle = "active") => ({
  assessment_id: id, mpa_id: mpaId(i), mpa_name: NAMES[i], assessment_date: date, submitted_by_id: "staff-1", submitted_by_name: "Field Staff", status: "reviewed",
  evaluator_name: "Evaluator", evaluator_organization: null, evaluator_role: null, notes: null, admin_feedback: null, reviewed_by_id: "admin-1", reviewed_by_name: "Admin",
  reviewed_at: `${date}T05:00:00Z`, returned_by_id: null, returned_by_name: null, returned_at: null, created_at: `${date}T00:00:00Z`, updated_at: `${date}T05:00:00Z`,
  responses: [], result, lifecycle_status: lifecycle, lifecycle_changed_at: null, lifecycle_changed_by_id: null, lifecycle_changed_by_name: null, lifecycle_reason: null,
});
const meatResult = (level: string, rating: string, total: number) => ({ management_level_achieved: level, overall_rating: rating, total_cumulative_score: total, level_scores: {}, thresholds_satisfied: {}, age_years: 20, management_focus_scores: {} });
const ASSESSMENTS = [
  meat("a1", 0, "2025-05-10", meatResult("Established", "Good", 30)),
  meat("a2", 0, "2026-02-01", meatResult("Sustained", "Very Good", 52)),
  meat("a3", 1, "2026-01-12", null), // not calculable: date established not recorded
  meat("a4", 2, "2026-03-01", meatResult("Institutionalized", "Excellent", 99), "inactive"),
];
const incident = (n: number, mpa: number | null, occurredAt: string | null, status: string, review = "approved", violation: string | null = "Illegal fishing") => ({
  incident_id: `30000000-0000-4000-8000-00000000000${n}`, mpa_id: mpa === null ? null : mpaId(mpa), mpa_name: mpa === null ? null : NAMES[mpa],
  reported_by_id: "staff-1", reported_by_name: "Reporter Secret", violation_type: violation, severity: "Medium", priority: n === 2 ? null : "HIGH", status,
  review_status: review, reviewed_by_id: "admin-1", reviewed_by_name: "Reviewer Secret", reviewed_at: "2026-02-01T00:00:00Z", review_feedback: "Feedback Secret",
  suspects: "Suspect Secret", evidence_description: "Evidence Secret", location_description: mpa === null ? "Unassigned shoreline" : "North marker buoy",
  raw_location_text: "Raw Secret", latitude: 9.7512, longitude: 118.7534, notes: "Notes Secret", occurred_at: occurredAt, report_source: null,
  source_description: null, location_certainty: null, incident_narrative: "Narrative Secret", immediate_action: "Action Secret", immediate_response_required: false,
  reported_at: "2026-01-20T04:00:00Z", created_at: "2026-01-20T04:00:00Z", updated_at: "2026-02-01T00:00:00Z", analysis: null,
});
const INCIDENTS = [
  incident(1, 0, "2025-06-30T17:00:00Z", "Open"), // Asia/Manila date 2025-07-01
  incident(2, 1, null, "Investigating"),
  { ...incident(3, null, "2026-01-10T02:00:00Z", "Resolved"), location_description: FORMULA_LOCATION }, // formula-like text
  incident(4, 0, "2026-01-11T02:00:00Z", "Open", "pending_review", "PENDING-SECRET"),
];
const eco = (n: number, mpa: number, type: string, kind: string | null, area: string | null, unit: string, verification: string) => ({
  ecosystem_record_id: `40000000-0000-4000-8000-00000000000${n}`, mpa_id: mpaId(mpa), mpa_name: NAMES[mpa], ecosystem_type: type, area_value: area, area_unit: unit,
  record_kind: kind, observation_date: "2025-04-01", status: "Fair", source_reference: "CENRO survey 2025", source_document_id: null, recorded_by_id: "staff-1",
  notes: "Ecosystem note text", verification_status: verification, verified_at: null, verified_by_id: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
});
const ECOSYSTEMS = [
  eco(1, 0, "mangrove", "baseline", "12345.6789", "hectares", "verified"),
  eco(2, 0, "seagrass", "baseline", "0.0000", "hectares", "unreviewed"), // a real zero
  { ...eco(3, 1, "coral-reef", "monitoring", "45.5", "%", "verified"), notes: FORMULA_NOTE }, // no qualifying coral reef baseline; formula-like note
];

interface Options { mpaCount?: number; empty?: boolean; failMpas?: boolean; failIncidents?: boolean; failMeat?: boolean; failEcosystems?: boolean; failOrdinances?: boolean; failSpatial?: boolean; holdIncidents?: boolean; role?: "Admin" | "Staff" }
interface State { releaseIncidents?: () => void }

async function withServer(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn(browser, `http://127.0.0.1:${address.port}`); } finally { await browser.close(); await vite.close(); }
}

async function open(browser: Browser, base: string, options: Options = {}, settle = true) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, locale: "en-US", timezoneId: "Asia/Manila" });
  await context.addInitScript(() => { try { localStorage.setItem("mpa-theme", "dark"); } catch { /* ignore */ } });
  await seedAuthenticatedSession(context, "reports-integrity");
  const page = await context.newPage();
  const state: State = {};
  const count = options.empty ? 0 : options.mpaCount ?? 3;
  const ids = Array.from({ length: count }, (_, i) => i);
  await page.route((url) => url.hostname !== "127.0.0.1", (route) => route.abort());
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    const fail = () => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "Service unavailable" }) });
    let status = 200;
    let body: unknown = list([]);
    if (p.endsWith("/auth/refresh/")) body = { access: "a", refresh: "reports-integrity" };
    else if (p.endsWith("/auth/me/")) body = options.role === "Staff"
      ? { id: "staff-1", email: "staff@example.test", name: "Test Staff", role: "Staff", status: "active", mustChangePassword: false }
      : { id: "admin-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/mpas/") { if (options.failMpas) return fail(); body = list(ids.map(mpaDto)); }
    else if (p === "/api/v1/meat-assessments/") {
      if (options.failMeat) return fail();
      const lifecycle = url.searchParams.get("lifecycle");
      body = list(options.empty ? [] : ASSESSMENTS.filter((row) => !lifecycle || row.lifecycle_status === lifecycle));
    } else if (p === "/api/v1/incidents/") {
      if (options.failIncidents) return fail();
      if (options.holdIncidents) await new Promise<void>((release) => { state.releaseIncidents = release; });
      body = list(options.empty ? [] : INCIDENTS);
    } else if (p === "/api/v1/ecosystems/") {
      if (options.failEcosystems) return fail();
      body = list(options.empty ? [] : ECOSYSTEMS);
    } else if (p === "/api/v1/ordinances/") {
      if (options.failOrdinances) return fail();
      const forMpa = url.searchParams.get("mpa_id");
      const index = forMpa ? ids.findIndex((i) => mpaId(i) === forMpa) : -1;
      body = list(index === 0 ? [ordDto(0), REPEALED] : index > 0 ? [ordDto(index)] : ids.map(ordDto));
    } else if (/^\/api\/v1\/ordinances\/[^/]+\/$/.test(p)) {
      const index = ids.findIndex((i) => ordId(i) === p.split("/")[4]);
      body = { ...ordDto(index), summary: null, source_reference: null, retired_at: null, retirement_reason: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
        date_roles: [], linked_mpas: [{ mpa: { mpa_id: mpaId(index), name: NAMES[index], status: "active", archived_at: null }, relationship_scope: "primary", is_primary: true }],
        relationship_summary: { incoming: 0, outgoing: 0 }, legal_resolution: { [mpaId(index)]: resolution(index) } };
    } else if (/^\/api\/v1\/mpas\/[^/]+\/components\/$/.test(p)) {
      if (options.failSpatial) return fail();
      const index = ids.findIndex((i) => mpaId(i) === p.split("/")[4]);
      body = list(index >= 0 ? [componentDto(index)] : []);
    } else if (/^\/api\/v1\/components\/[^/]+\/current-boundary\/$/.test(p)) {
      const boundary = boundaryDto(Number(p.split("/")[4].slice(1)));
      if (boundary) body = boundary; else { status = 404; body = { detail: "No current boundary." }; }
    } else if (p.includes("system-settings")) body = {};
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }).catch(() => undefined);
  });
  await page.goto(`${base}/dashboard/reports`);
  if (!settle) return { page, context, state };
  await page.getByRole("heading", { name: "Analytics & Reports", level: 1 }).waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-testid="spatial-loading"]')
    && !document.body.innerText.includes("Loading backend ordinance associations")
    && !document.querySelector('[aria-label="Loading reviewed MEAT assessments"]'), null, { timeout: 60_000 });
  return { page, context, state };
}

const LABELS = {
  management: "MPA Management Summary", effectiveness: "Management Effectiveness Report", field: "Field Operations Report",
  ecosystem: "Ecosystem Inventory Report", ordinance: "Ordinance Summary", comprehensive: "Comprehensive MPA Report",
} as const;
type Type = keyof typeof LABELS;
const TYPES = Object.keys(LABELS) as Type[];

async function selectOption(page: Page, label: string, option: string) {
  await page.getByRole("combobox", { name: label }).first().click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
async function saved(download: Download) {
  const path = await download.path();
  assert.ok(path);
  return readFileSync(path);
}
/** The text jsPDF draws (decoded through the embedded font's ToUnicode map), one string per drawn line, joined with spaces. */
function pdfText(bytes: Buffer) {
  return extractPdfText(bytes).replace(/\s+/g, " ");
}
/** Demonstration labels of the approved REPORT-03A reference that must never appear in a real report. */
const DEMO_LABELS = /NORMAL SAMPLE|LONG-TITLE SAMPLE|REPORT-03A|Fictitious data/;
const reportAlert = (page: Page) => page.getByTestId("report-error");
/**
 * A phrase is present in the PDF text: wrapped lines read as their words (REPORT-03B wraps at spaces only, so the phrase is
 * compared word for word with the whitespace normalized, not squashed).
 */
function assertPdfHas(pdf: string, phrase: string, message?: string) {
  const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
  assert.ok(normalize(pdf).includes(normalize(phrase)), message ?? `PDF contains: ${phrase}`);
}

/** Generates a report; returns its PDF text, or the refusal message when generation is refused. */
async function generate(page: Page, type: Type, year?: string): Promise<{ pdf?: string; refused?: string }> {
  if (await page.getByRole("tab", { name: "Report Builder", selected: false }).count()) await page.getByRole("tab", { name: "Report Builder" }).click();
  await selectOption(page, "Report type", LABELS[type]);
  if (year) await selectOption(page, "Assessment year (evaluation date)", year);
  await page.getByRole("button", { name: "Generate report" }).first().click();
  const pdfButton = page.getByRole("button", { name: "Download PDF" });
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll("button")].find((element) => element.textContent?.includes("Download PDF"));
    return (button && !button.hasAttribute("disabled")) || Boolean(document.querySelector('[data-testid="report-error"]'));
  }, null, { timeout: 15_000 });
  if (await pdfButton.isDisabled()) return { refused: (await reportAlert(page).first().innerText()).trim() };
  const download = page.waitForEvent("download");
  await pdfButton.click();
  return { pdf: pdfText(await saved(await download)) };
}
/** The Analytics tab's export (the MPA monitoring table, whatever the Builder's report type). */
async function exportAnalytics(page: Page): Promise<{ name?: string; csv?: string; refused?: string }> {
  if (await page.getByRole("tab", { name: "Analytics", selected: false }).count()) await page.getByRole("tab", { name: "Analytics" }).click();
  const download = page.waitForEvent("download", { timeout: 4_000 }).catch(() => null);
  await page.getByRole("button", { name: "Export MPA monitoring CSV", exact: true }).click();
  const file = await download;
  if (!file) return { refused: (await reportAlert(page).first().innerText()).trim() };
  return { name: file.suggestedFilename(), csv: (await saved(file)).toString("utf8") };
}
/** The Report Builder's export of the generated report (a CSV, or a ZIP of CSV files for Comprehensive). */
async function exportReport(page: Page): Promise<{ name: string; bytes: Buffer; csv: string }> {
  const download = page.waitForEvent("download", { timeout: 10_000 });
  await page.getByRole("button", { name: /^Export report (CSV|ZIP \(CSV files\))$/ }).click();
  const file = await download;
  const bytes = await saved(file);
  return { name: file.suggestedFilename(), bytes, csv: bytes.toString("utf8") };
}
const csvLines = (csv: string) => csv.replace(/^\uFEFF/, "").split("\n");
const SECRETS = /Reporter Secret|Reviewer Secret|Feedback Secret|Suspect Secret|Evidence Secret|Raw Secret|Notes Secret|Narrative Secret|Action Secret|PENDING-SECRET|9\.7512|118\.7534/;

test("normal data: all six reports and their CSVs carry the right content; real zeros are kept; nothing personal is exported", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base);
    const figures = await page.locator("[aria-label='Report figures']").innerText();
    assert.match(figures, /Open incidents\s*2/, "two approved incidents are open or investigating (the pending one is not counted)");
    assert.match(figures, /Sum of per-MPA extents/);
    assert.equal((await page.getByTestId("field-operations-count").innerText()).trim(), "3");
    assert.equal((await page.getByTestId("baseline-mangrove").innerText()).replace(/\s+/g, " "), "Mangrove 12,345.679 ha (1 record)");
    assert.equal((await page.getByTestId("baseline-seagrass").innerText()).replace(/\s+/g, " "), "Seagrass 0.000 ha (1 record)", "a recorded 0 ha is a real zero");
    assert.equal((await page.getByTestId("baseline-coral-reef").innerText()).replace(/\s+/g, " "), "Coral reef No qualifying baseline record");

    const pdfs: Partial<Record<Type, string>> = {};
    const csvs: Partial<Record<Type, { name: string; csv: string; bytes: Buffer }>> = {};
    assert.match(figures, /Calculated area\s*27\.341 ha\s*\(partial: 2 of 3 MPAs\)/, "a partial sum always says so in the value");
    for (const type of TYPES) {
      const result = await generate(page, type);
      assert.ok(result.pdf, `${type}: a PDF is generated (${result.refused ?? ""})`);
      pdfs[type] = result.pdf;
      const label = await page.getByRole("button", { name: /^Export report / }).innerText();
      assert.equal(label.trim(), type === "comprehensive" ? "Export report ZIP (CSV files)" : "Export report CSV", `${type}: the export says what it produces`);
      csvs[type] = await exportReport(page);
    }
    for (const type of TYPES) {
      const pdf = pdfs[type] as string;
      assert.match(pdf, /Assessment year: all years \(no date filter is applied to any section\)/, `${type}: period scope`);
      assert.match(pdf, /Open incidents (Approved field incidents|2)/, `${type}: open incidents`);
      assert.match(pdf, /Open incidents 2 /, `${type}: a loaded count is printed`);
      assert.doesNotMatch(pdf, SECRETS, `${type}: no personal, investigative or unapproved incident data`);
      assert.doesNotMatch(pdf, /\b99\b|2026-03-01|01 Mar 2026/, `${type}: the inactive assessment never appears`);
      assert.doesNotMatch(pdf, /summed/, `${type}: area never described as summed components`);
      assert.doesNotMatch(pdf, DEMO_LABELS, `${type}: no demonstration labels of the design reference`);
      assert.match(pdf, /PUERTO PRINCESA/, `${type}: place identification in the header`);
      assert.match(pdf, /Page 1 of \d+/, `${type}: page numbering`);
      assert.match(pdf, /Generated \d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}, Philippine time \(Asia\/Manila, UTC\+8\)/, `${type}: generation time in Asia/Manila`);
    }
    // management: barangay under the MPA name, linked legal history
    assertPdfHas(pdfs.management!, "Turtle Bay Marine Sanctuary Barangay Binduyan");
    assert.match(pdfs.management!, /Linked legal history/);
    assertPdfHas(pdfs.management!, "Active · Marine Sanctuary"); // capitalised like the screen; the CSV keeps "active","marine sanctuary"
    assert.doesNotMatch(pdfs.management!, /active · marine sanctuary/);
    assertPdfHas(pdfs.management!, "Sum of per-MPA extents; each is the PostGIS union of the MPA's active top-level components (overlaps counted once). Known for 2 of 3 MPAs.");
    assertPdfHas(pdfs.management!, "Calculated area 27.341 ha (partial: 2 of 3 MPAs)");
    assertPdfHas(pdfs.management!, "Partial: not a complete total. Not included: 1 MPA without a complete set of current boundaries.");
    // legal history: the governing ordinance and a historical record are distinguishable; the historical one is not in effect
    for (const type of ["management", "ordinance", "comprehensive"] as const) {
      assertPdfHas(pdfs[type]!, "Current Legal Effect", `${type}: effect column`);
      assertPdfHas(pdfs[type]!, "Current governing ordinance", type);
      assertPdfHas(pdfs[type]!, "Historical: recorded as repealed; not the current legal basis", type);
    }
    // effectiveness: review date and the not-calculable reason
    assertPdfHas(pdfs.effectiveness!, "Reviewed assessment register");
    assertPdfHas(pdfs.effectiveness!, "Evaluator", "the evaluator is kept");
    assert.match(pdfs.effectiveness!, /01 Feb 2026/);
    assertPdfHas(pdfs.effectiveness!, "not calculable: establishment date not recorded");
    // field: MPA and Manila occurrence date; no incident identifiers; the date is not replaced by the report date
    assertPdfHas(pdfs.field!, "Occurred");
    assertPdfHas(pdfs.field!, "Turtle Bay Marine Sanctuary 01 Jul 2025 Illegal fishing Open HIGH North marker buoy");
    assertPdfHas(pdfs.field!, "Santo Niño Reserve Not recorded Illegal fishing Investigating Not assessed");
    assertPdfHas(pdfs.field!, "No MPA recorded 10 Jan 2026");
    assert.doesNotMatch(pdfs.field!, UUID);
    assert.doesNotMatch(pdfs.field!, /2026-01-20|20 Jan 2026/);
    // ecosystem: status, verification, source; baseline coverage wording
    assertPdfHas(pdfs.ecosystem!, "Verification");
    assertPdfHas(pdfs.ecosystem!, "Unreviewed");
    assertPdfHas(pdfs.ecosystem!, "CENRO survey");
    assertPdfHas(pdfs.ecosystem!, "Baseline ecosystem coverage");
    assertPdfHas(pdfs.ecosystem!, "Seagrass 0.000 ha (1 record)");
    assertPdfHas(pdfs.ecosystem!, "Coral reef No qualifying baseline record");
    assert.match(pdfs.ecosystem!, /1 baseline record is not|Sum of baseline records/);
    assert.match(pdfs.ordinance!, /Ordinance register/);
    assert.match(pdfs.comprehensive!, /Ordinance register/);
    assert.match(pdfs.comprehensive!, /Field operations and ecosystem records/);
    assert.match(pdfs.comprehensive!, /Report contents MPA monitoring Page \d+ Management effectiveness Page \d+ Field operations and ecosystem records Page \d+ Ordinance register Page \d+/, "the contents list carries page numbers");
    for (const type of ["management", "comprehensive"] as const) {
      // the monitoring table's concise ordinance reference states its standing; full legal detail is in the legal section
      assert.match(pdfs[type]!, /Ordinance No\. [^ ]+ (Current|Current, as amended|Ambiguous)/, `${type}: concise legal reference with standing`);
    }

    // CSV: one file per report type
    assert.equal(csvs.field!.name, "field-incident-report.csv");
    const fieldLines = csvs.field!.csv!.replace(/^﻿/, "").trim().split("\n");
    assert.equal(fieldLines.length, 4, "header + the three approved incidents");
    assert.match(fieldLines[0], /"Incident ID","MPA","Occurred date \(Asia\/Manila\)","Occurred at \(UTC\)"/);
    assert.match(csvs.field!.csv!, /"30000000-0000-4000-8000-000000000001","Turtle Bay Marine Sanctuary","2025-07-01","2025-06-30T17:00:00Z"/);
    assert.doesNotMatch(csvs.field!.csv!, SECRETS);
    assert.ok(csvs.field!.csv!.includes(`"'=HYPERLINK(""http://evil.example"",""click"")"`), "a formula-like location is written as protected text");
    assert.equal(csvs.ecosystem!.name, "ecosystem-report.csv");
    assert.match(csvs.ecosystem!.csv!, /"12345\.6789","hectares"/, "the stored value at full precision, no thousands separator");
    assert.match(csvs.ecosystem!.csv!, /"Verification"/);
    assert.match(csvs.ecosystem!.csv!, /"Ecosystem note text"/);
    assert.ok(csvs.ecosystem!.csv!.includes(`"'${FORMULA_NOTE}"`), "a formula-like note is written as protected text");
    assert.equal(csvs.effectiveness!.name, "effectiveness-report.csv");
    assert.equal(csvs.ordinance!.name, "ordinance-report.csv");
    assert.match(csvLines(csvs.ordinance!.csv!)[0], /"Recorded legal status","Administrative lifecycle","Current Legal Effect"/);
    assert.match(csvs.ordinance!.csv!, /"Turtle Bay Marine Sanctuary","1999-01","Repealed ordinance for Turtle Bay","repealed","active","Historical: recorded as repealed; not the current legal basis"/);
    assert.match(csvs.ordinance!.csv!, /"Turtle Bay Marine Sanctuary","2004-10","Ordinance for Turtle Bay Marine Sanctuary","active","active","Current governing ordinance"/);
    assert.match(csvs.management!.csv!, /Repealed ordinance for Turtle Bay: Historical: recorded as repealed; not the current legal basis \(recorded status: repealed/, "management legal history states each record's effect");
    assert.equal(csvs.management!.name, "mpa-management-report.csv");
    assert.match(csvs.management!.csv!, /"21\.829012","10\.25"/, "server extent at full precision, declared area as recorded");
    assert.match(csvs.management!.csv!, /"Santo Niño Reserve","active","Barangay Bacungan","marine sanctuary","5\.512345","Not recorded"/, "no component value as the MPA's declared area");
    for (const type of TYPES.filter((item) => item !== "comprehensive")) assert.doesNotMatch(csvs[type]!.csv!, /2026-03-01|"99"/, `${type} CSV: no inactive assessment`);

    // Comprehensive: a ZIP of one CSV per section plus a summary; counts match; each file holds only its dataset
    assert.match(csvs.comprehensive!.name, /^PPC_MPA_Comprehensive_MPA_Report_all_years_\d{4}-\d{2}-\d{2}\.zip$/);
    const entries = unzipSync(new Uint8Array(csvs.comprehensive!.bytes));
    const zipFiles = Object.fromEntries(Object.entries(entries).map(([name, data]) => [name, strFromU8(data).replace(/^\uFEFF/, "")]));
    assert.deepEqual(Object.keys(zipFiles).sort(), ["00-summary.csv", "01-mpa-monitoring.csv", "02-spatial-components.csv", "03-meat-latest-per-mpa.csv", "04-meat-reviewed-assessments.csv", "05-ecosystem-records.csv", "06-field-incidents.csv", "07-ordinances-legal-history.csv"]);
    for (const [name, data] of Object.entries(entries)) assert.deepEqual([...data.slice(0, 3)], [0xef, 0xbb, 0xbf], `${name}: UTF-8 byte-order mark`);
    const summaryCsv = zipFiles["00-summary.csv"];
    assert.match(summaryCsv, /"Report","Generated \(Asia\/Manila\)","\d{4}-\d{2}-\d{2} \d{2}:\d{2}"/);
    assert.match(summaryCsv, /"Filters","MPA lifecycle","Active MPAs",""/);
    assert.match(summaryCsv, /"Filters","Assessment year","Assessment year: all years \(no date filter is applied to any section\)",""/);
    for (const label of ["MPA records \\(report scope\\)", "Spatial components and current boundaries", "Reviewed MEAT assessments \\(active only\\)", "Ordinances and legal resolutions", "Ecosystem records", "Approved field incidents"]) {
      assert.match(summaryCsv, new RegExp(`"Dataset availability","${label}","Loaded"`), label);
    }
    for (const name of Object.keys(zipFiles).filter((item) => item !== "00-summary.csv")) {
      const rows = csvLines(zipFiles[name]).length - 1;
      assert.match(summaryCsv, new RegExp(`"Files","${name.replace(/\./g, "\\.")}","${rows}"`), `${name}: the summary count matches its ${rows} rows`);
    }
    assert.match(summaryCsv, /"Figures","Calculated area \(ha\)","27\.341357","Partial sum \(2 of 3 MPAs\)\. Sum of per-MPA extents/, "full precision, labelled partial");
    assert.match(summaryCsv, /"Figures","Declared area","Not summed"/);
    assert.equal(csvLines(zipFiles["01-mpa-monitoring.csv"]).length, 4, "header + 3 MPAs");
    assert.equal(csvLines(zipFiles["06-field-incidents.csv"]).length, 4, "header + 3 approved incidents");
    assert.equal(zipFiles["06-field-incidents.csv"], csvs.field!.csv!.replace(/^\uFEFF/, ""), "the ZIP's incidents equal the Field report CSV");
    assert.equal(zipFiles["05-ecosystem-records.csv"], csvs.ecosystem!.csv!.replace(/^\uFEFF/, ""), "the ZIP's ecosystem records equal the Ecosystem report CSV");
    assert.equal(zipFiles["07-ordinances-legal-history.csv"], csvs.ordinance!.csv!.replace(/^\uFEFF/, ""));
    assert.equal(zipFiles["04-meat-reviewed-assessments.csv"], csvs.effectiveness!.csv!.replace(/^\uFEFF/, ""));
    assert.match(csvLines(zipFiles["02-spatial-components.csv"])[0], /^"MPA","Component","Hierarchy"/);
    assert.match(csvLines(zipFiles["03-meat-latest-per-mpa.csv"])[0], /^"Measure","Value","MPAs"$/);
    for (const [name, text] of Object.entries(zipFiles)) {
      assert.doesNotMatch(text, SECRETS, `${name}: nothing personal or unapproved`);
      assert.doesNotMatch(text, /2026-03-01|"99"/, `${name}: no inactive assessment`);
    }
    assert.ok(zipFiles["06-field-incidents.csv"].includes(`"'=HYPERLINK(""http://evil.example"",""click"")"`), "protection inside the ZIP");

    // Analytics export: always the MPA monitoring table, whatever the Builder selected before
    const monitoring: string[] = [];
    for (const type of ["field", "ecosystem", "comprehensive"] as const) {
      await page.getByRole("tab", { name: "Report Builder" }).click();
      await selectOption(page, "Report type", LABELS[type]);
      const exported = await exportAnalytics(page);
      assert.equal(exported.name, "mpa-monitoring.csv", `after selecting ${type}: the monitoring CSV`);
      assert.match(csvLines(exported.csv!)[0], /^"MPA","Lifecycle status","Location \/ Area Covered","Type","Calculated area ha","Declared area ha"/);
      assert.equal(csvLines(exported.csv!).length, 4, "every MPA in scope (header + 3)");
      monitoring.push(exported.csv!);
    }
    assert.ok(monitoring.every((csv) => csv === monitoring[0]), "the Builder's report type never changes the Analytics export");
    assert.equal(monitoring[0], csvs.management!.csv!, "the same table as the management CSV");
    // changing the report type cleared the preview (as before); generate again to read its area description
    assert.ok((await generate(page, "comprehensive")).pdf);

    // the preview's area description, and a year filter that applies to MEAT only
    assert.match(await page.getByTestId("calculated-area-guidance").innerText(), /combined by geometric union within the MPA[\s\S]*headline total is the sum/);
    const filtered = await generate(page, "field", "2025");
    assert.match(filtered.pdf!, /Assessment year: 2025 \(evaluation date\), applied to MEAT assessments only; field incidents, ecosystem records and ordinances are not filtered by date/);
    assertPdfHas(filtered.pdf!, "No MPA recorded 10 Jan 2026", "incidents are not filtered by the assessment year");
    await context.close();
  });
});

test("empty data: every report is generated with explicit empty-section messages and legitimate zeros", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base, { empty: true });
    assert.match(await page.locator("[aria-label='Report figures']").innerText(), /Open incidents\s*0/, "a loaded empty list is a real zero");
    for (const type of TYPES) {
      const { pdf, refused } = await generate(page, type);
      assert.ok(pdf, `${type}: generated (${refused ?? ""})`);
      assert.match(pdf, /MPAs in scope 0 /, `${type}: zero MPAs in scope`);
      assert.match(pdf, /Open incidents 0 /, `${type}: zero open incidents (loaded)`);
      if (type === "management" || type === "comprehensive") assertPdfHas(pdf, "No MPAs match the selected filters.", `${type}: monitoring empty message`);
      if (type === "management" || type === "comprehensive" || type === "ordinance") assertPdfHas(pdf, "No ordinances linked to the MPAs in scope.", `${type}: ordinance empty message`);
      if (type === "field" || type === "comprehensive") assertPdfHas(pdf, "No approved field incidents for the MPAs in scope.", `${type}: incident empty message`);
      if (type === "ecosystem" || type === "comprehensive") {
        assertPdfHas(pdf, "No ecosystem records for the MPAs in scope.", `${type}: ecosystem empty message`);
        assertPdfHas(pdf, "Mangrove No qualifying baseline record", `${type}: no qualifying record, not 0.000 ha`);
        assert.doesNotMatch(pdf, /0\.000 ha/);
      }
      if (type === "effectiveness" || type === "comprehensive") assertPdfHas(pdf, "No reviewed assessments in scope.", `${type}: assessment empty message`);
    }
    await context.close();
  });
});

test("loading: a still-loading incident list blocks field and comprehensive reports, is never a zero elsewhere, and recovers", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, state } = await open(browser, base, { holdIncidents: true });
    const figures = page.locator("[aria-label='Report figures']");
    assert.equal(await figures.getByRole("status", { name: "Loading" }).count() >= 1, true, "the open-incident figure is a loading placeholder");
    assert.doesNotMatch(await figures.innerText(), /Open incidents\s*0/);
    assert.equal(await page.getByTestId("field-operations-count").getByRole("status", { name: "Loading" }).count(), 1);
    for (const type of ["field", "comprehensive"] as const) {
      const result = await generate(page, type);
      assert.equal(result.pdf, undefined, `${type}: not generated while incidents load`);
      assert.match(result.refused!, /Wait for approved field incident records to finish loading before generating this report\./);
    }
    for (const type of ["management", "effectiveness", "ecosystem", "ordinance"] as const) {
      const { pdf } = await generate(page, type);
      assert.match(pdf!, /Open incidents Not available \(still loading when generated\)/, `${type}: labelled, not zero`);
    }
    // the Analytics (monitoring) export does not use incidents, so it is not blocked by them
    assert.equal((await exportAnalytics(page)).name, "mpa-monitoring.csv");
    state.releaseIncidents?.();
    await page.waitForFunction(() => document.querySelector('[data-testid="field-operations-count"]')?.textContent?.trim() === "3", null, { timeout: 15_000 });
    const { pdf } = await generate(page, "field");
    assert.match(pdf!, /Open incidents 2 /);
    await context.close();
  });
});

test("partial failure: failed incidents block field and comprehensive and read as unavailable; failed ecosystems block ecosystem reports", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    let { page, context } = await open(browser, base, { failIncidents: true });
    assert.match(await page.locator("[aria-label='Report figures']").innerText(), /Open incidents\s*Unavailable/);
    assert.equal((await page.getByTestId("field-operations-count").innerText()).trim(), "Unavailable");
    assert.doesNotMatch(await page.locator("main").innerText(), /Open: 0|Resolved: 0/, "no zero status badges for a failed load");
    for (const type of TYPES) {
      const result = await generate(page, type);
      if (type === "field" || type === "comprehensive") {
        assert.equal(result.pdf, undefined);
        assert.match(result.refused!, /Field incident records are unavailable\. Refresh to try again before generating this report\./, type);
      } else {
        assert.match(result.pdf!, /Open incidents Unavailable \(could not be loaded\)/, `${type}: labelled, not zero`);
        assert.doesNotMatch(result.pdf!, /Open incidents 0 /);
      }
    }
    await context.close();

    ({ page, context } = await open(browser, base, { failEcosystems: true }));
    for (const type of TYPES) {
      const result = await generate(page, type);
      if (type === "ecosystem" || type === "comprehensive") assert.match(result.refused!, /Backend ecosystem records are unavailable\./, type);
      else assert.ok(result.pdf, `${type}: ecosystems are not needed`);
    }
    await context.close();
  });
});

test("complete failure: every report and CSV is refused; figures read as unavailable, never zero", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base, { failIncidents: true, failMeat: true, failEcosystems: true, failOrdinances: true, failSpatial: true });
    const figures = await page.locator("[aria-label='Report figures']").innerText();
    assert.match(figures, /Reviewed assessments\s*Unavailable/);
    assert.match(figures, /Open incidents\s*Unavailable/);
    assert.match(figures, /Current legal associations\s*Unavailable/);
    const expected: Record<Type, RegExp> = {
      management: /Spatial data could not be loaded for Turtle Bay Marine Sanctuary, Santo Niño Reserve, Pambato Reef/,
      effectiveness: /Reviewed MEAT assessments are unavailable/,
      field: /Field incident records are unavailable/,
      ecosystem: /Backend ecosystem records are unavailable/,
      ordinance: /Backend ordinance data is unavailable/,
      comprehensive: /Spatial data could not be loaded/,
    };
    for (const type of TYPES) {
      const result = await generate(page, type);
      assert.equal(result.pdf, undefined, `${type}: refused`);
      assert.match(result.refused!, expected[type], type);
      assert.equal(await page.getByRole("button", { name: /^Export report / }).count(), 0, `${type}: no report export without a generated report`);
    }
    const csv = await exportAnalytics(page);
    assert.equal(csv.csv, undefined, "monitoring CSV refused");
    assert.match(csv.refused!, /Spatial data could not be loaded/);
    assert.match(figures, /Calculated area\s*Unavailable/, "no area total around a technical failure");
    await context.close();
  });
});

const DATASET_FAILURES = {
  failMpas: { required: ["management", "effectiveness", "field", "ecosystem", "ordinance", "comprehensive"], message: /report scope cannot be established/, analytics: true },
  failSpatial: { required: ["management", "comprehensive"], message: /Spatial data could not be loaded/, analytics: true },
  failMeat: { required: ["management", "effectiveness", "comprehensive"], message: /Reviewed MEAT assessments are unavailable/, analytics: true },
  failOrdinances: { required: ["management", "ordinance", "comprehensive"], message: /Backend ordinance data is unavailable/, analytics: true },
  failEcosystems: { required: ["ecosystem", "comprehensive"], message: /Backend ecosystem records are unavailable/, analytics: false },
  failIncidents: { required: ["field", "comprehensive"], message: /Field incident records are unavailable/, analytics: false },
} as const;

test("each required dataset failing alone blocks exactly the reports (and exports) that need it; optional data is labelled", { timeout: 600_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [failure, expected] of Object.entries(DATASET_FAILURES)) {
      const { page, context } = await open(browser, base, { [failure]: true });
      for (const type of TYPES) {
        const result = await generate(page, type);
        if ((expected.required as readonly string[]).includes(type)) {
          assert.equal(result.pdf, undefined, `${failure}: ${type} refused`);
          assert.match(result.refused!, expected.message, `${failure}: ${type}`);
        } else {
          assert.ok(result.pdf, `${failure}: ${type} generated (${result.refused ?? ""})`);
          assert.doesNotMatch(result.pdf, /MPAs in scope 0 |Open incidents 0 |Reviewed assessments 0 /, `${failure}: ${type}: no fabricated zero`);
          if (failure === "failSpatial") {
            assertPdfHas(result.pdf, "Calculated area Unavailable (could not be loaded)", `${type}: optional spatial data labelled`);
            assertPdfHas(result.pdf, "Spatial data is optional for this report.");
          }
          if (failure === "failMeat") assertPdfHas(result.pdf, "Reviewed assessments Unavailable (could not be loaded)", type);
          if (failure === "failIncidents") assertPdfHas(result.pdf, "Open incidents Unavailable (could not be loaded)", type);
        }
      }
      const analytics = await exportAnalytics(page);
      if (expected.analytics) assert.match(analytics.refused ?? "", expected.message, `${failure}: monitoring CSV refused`);
      else assert.equal(analytics.name, "mpa-monitoring.csv", `${failure}: monitoring CSV does not need this dataset`);
      if (failure === "failMpas") {
        assert.match(await page.getByTestId("scope-error").innerText(), /MPA records are unavailable, so the report scope cannot be established/);
        const scopeFigures = await page.locator("[aria-label='Report figures']").innerText();
        assert.match(scopeFigures, /MPAs in scope\s*Unavailable/, "never 0 MPAs in scope");
        // every figure counted over the MPAs in scope is unknown without the scope (never a confirmed 0)
        for (const label of ["Calculated area", "Reviewed assessments", "Open incidents", "Current legal associations"]) {
          assert.match(scopeFigures, new RegExp(`${label}\\s*Unavailable`), `${label}: unavailable without the scope`);
        }
        assert.equal((await page.getByTestId("field-operations-count").innerText()).trim(), "Unavailable");
        assert.equal((await page.getByTestId("baseline-mangrove").innerText()).replace(/\s+/g, " "), "Mangrove Unavailable");
        assert.match(await page.getByTestId("effectiveness-section").innerText(), /unavailable until the MPA records load/);
        assert.match(await page.locator("main").innerText(), /MPA records are unavailable, so no MPA can be listed\./);
        assert.doesNotMatch(await page.locator("main").innerText(), /No MPAs match the selected lifecycle filter|Known for 0 of 0|0 MPA records in scope/);
        assert.match(await page.locator("main").innerText(), /MPA records unavailable/);
      }
      await context.close();
    }
  });
});

test("PDF resources that fail to load give a visible error, re-enable the button and succeed on the next attempt", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base, { empty: true });
    // the font download fails (e.g. offline); only the fetch, not the dev server's ?url module, which a production build inlines
    await page.route("**/NotoSansReport-*", (route) => route.request().resourceType() === "fetch" ? route.abort() : route.continue());
    await page.getByRole("tab", { name: "Report Builder" }).click();
    await selectOption(page, "Report type", LABELS.field);
    await page.getByRole("button", { name: "Generate report" }).first().click();
    const pdfButton = page.getByRole("button", { name: "Download PDF" });
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((element) => element.textContent?.includes("Download PDF") && !element.hasAttribute("disabled")), null, { timeout: 15_000 });
    await pdfButton.click();
    await page.getByTestId("report-error").filter({ hasText: "Unable to generate the PDF report." }).waitFor({ timeout: 15_000 });
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((element) => element.textContent?.includes("Download PDF") && !element.hasAttribute("disabled")), null, { timeout: 15_000 });
    await page.unroute("**/NotoSansReport-*");
    const download = page.waitForEvent("download");
    await pdfButton.click();
    assertPdfHas(pdfText(await saved(await download)), "Field Operations Report");
    await context.close();
  });
});

test("role restriction: a Staff session cannot open Analytics & Reports or any of its exports", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base, { role: "Staff" }, false);
    // frontend route check (ProtectedRoute requiredRole="admin"): an authenticated Staff session is redirected to Access denied
    await page.waitForURL(/\/access-denied$/, { timeout: 30_000 });
    await page.getByRole("heading", { name: "Access denied", level: 1 }).waitFor({ timeout: 30_000 });
    assert.match(page.url(), /\/access-denied$/, "Staff is redirected away from /dashboard/reports");
    assert.doesNotMatch(await page.locator("body").innerText(), /Sign in|Checking your session/, "the Staff session is authenticated (not a sign-in redirect)");
    assert.equal(await page.getByRole("heading", { name: "Analytics & Reports", level: 1 }).count(), 0, "the page is not rendered for Staff");
    assert.equal(await page.getByRole("button", { name: /Export MPA monitoring CSV|Export report|Download PDF/ }).count(), 0, "no export control for Staff");
    assert.doesNotMatch(await page.locator("body").innerText(), /PENDING-SECRET/);
    await context.close();
  });
});
