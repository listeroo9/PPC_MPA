import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test, { after, before } from "node:test";
import { chromium, type Browser, type BrowserContext, type Download, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { extractPdfText } from "../test-utils/pdfExtract.ts";

/**
 * REPORT-04B: browser printing of Analytics & Reports (mocked API, isolated fixtures).
 * - Print analytics / Ctrl+P: the whole page over several sheets in light colours whatever the theme, without the app header,
 *   sidebar, tabs, buttons, notifications or dialogs; every MPA in the filters (all table pages); the scope and the time printing
 *   was initiated (Asia/Manila); refused (button) or a notice (Ctrl+P) while the MPA list is loading or unavailable.
 * - Print report (PDF): the same document as Download PDF in a new tab; popup blocked -> download; failure -> no tab left;
 *   object URLs revoked only after their tab is closed; refused like Download PDF (not generated, outdated, data missing).
 * - Other pages print as before (the print rules apply only while Reports is mounted).
 *
 * Run: node --test --experimental-strip-types src/app/pages/ReportsPrint.browser.test.ts
 */

const pad = (i: number) => String(i + 1).padStart(12, "0");
const mpaId = (i: number) => `00000000-0000-4000-8000-${pad(i)}`;
const ordId = (i: number) => `10000000-0000-4000-8000-${pad(i)}`;
const nameOf = (i: number) => i === 0 ? "Santo Niño Reserve" : `MPA ${String(i + 1).padStart(2, "0")} Marine Sanctuary and Fish Reserve of Barangay ${i % 2 ? "Binduyan" : "Bacungan"}`;
const LONG_TITLE = "An Ordinance Declaring the Coastal Waters of Barangay Binduyan as a Marine Sanctuary, Providing for Its Management, Zoning of Core and Buffer Areas, Penalties for Violations Thereof, and Appropriating Funds Therefor";

const mpaDto = (i: number) => ({
  id: mpaId(i), name: nameOf(i), short_name: null, municipality: "Puerto Princesa City", province: "Palawan", mpa_type: "marine sanctuary", sitio: null,
  barangay: "Barangay Binduyan", declared_area_ha: i % 3 === 1 ? null : "10.2500", status: "active", date_established: "2004-06-15",
  archived: i === 2, archived_at: i === 2 ? "2026-01-01T00:00:00Z" : null, component_count: 1, location_description: null, public_description: null, public_history: null, archive_reason: null,
  primary_ordinance_status: "available", primary_ordinance: null,
  calculated_extent: { area_ha: 5.5 + i, complete: true, boundary_version_ids: [`bv-c${i}`] },
});
// MPA 06 is governed by an unnumbered ordinance (REPORT-04C refinement: its title prints once, in a full-width detail row)
const UNNUMBERED = 5;
const ordDto = (i: number) => ({ ordinance_id: ordId(i), ordinance_number: i === UNNUMBERED ? "" : `2004-${10 + i}`, title: i === 0 ? LONG_TITLE : `Ordinance for ${nameOf(i)}`, issuing_body: "City Council",
  legal_status: "active", lifecycle_status: "active", date_enacted: null, effectivity_date: null });
const resolution = (i: number) => ({ state: "current", current_ordinance_id: ordId(i), latest_amendment_context: null, candidate_ordinance_ids: [ordId(i)] });
const componentDto = (i: number) => ({
  component_id: `c${i}`, mpa_id: mpaId(i), name: `${nameOf(i)} Core`, component_type: "reserve", parent_component_id: null, display_order: 0, status: "active",
  retired_at: null, retirement_reason: null, establishing_ordinance: { ordinance_id: ordId(i), ordinance_number: `2004-${10 + i}`, title: `Ordinance for ${nameOf(i)}` },
  zone_name: null, site_name: null, boundary_description: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
});
const boundaryDto = (i: number) => ({
  boundary_version_id: `bv-c${i}`, spatial_component_id: `c${i}`, status: "current", verification_status: "verified", effective_date: null, source_ordinance: null,
  declared_area_ha: null, reviewer_id: null, reviewer_name: null, reviewed_at: null, verification_note: null, source_checked: null,
  created_by_id: "admin-1", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
  geometry: { type: "MultiPolygon", coordinates: [[[[118.7, 9.7], [118.72, 9.7], [118.72, 9.72], [118.7, 9.72], [118.7, 9.7]]]] },
});
const meat = (id: string, i: number, date: string, lifecycle = "active") => ({
  assessment_id: id, mpa_id: mpaId(i), mpa_name: nameOf(i), assessment_date: date, submitted_by_id: "staff-1", submitted_by_name: "Field Staff", status: "reviewed",
  evaluator_name: "Evaluator", evaluator_organization: null, evaluator_role: null, notes: null, admin_feedback: null, reviewed_by_id: "admin-1", reviewed_by_name: "Admin",
  reviewed_at: `${date}T05:00:00Z`, returned_by_id: null, returned_by_name: null, returned_at: null, created_at: `${date}T00:00:00Z`, updated_at: `${date}T05:00:00Z`,
  responses: [], lifecycle_status: lifecycle, lifecycle_changed_at: null, lifecycle_changed_by_id: null, lifecycle_changed_by_name: null, lifecycle_reason: null,
  result: { management_level_achieved: "Established", overall_rating: "Good", total_cumulative_score: 30, level_scores: {}, thresholds_satisfied: {}, age_years: 20, management_level_label: "Established" },
});
const incident = (n: number, i: number) => ({
  incident_id: `30000000-0000-4000-8000-${pad(n)}`, mpa_id: mpaId(i), mpa_name: nameOf(i), reported_by_id: "staff-1", reported_by_name: "Reporter Secret",
  violation_type: "Illegal fishing", severity: "Medium", priority: "HIGH", status: "Open", review_status: "approved", reviewed_by_id: "admin-1", reviewed_by_name: "Reviewer Secret",
  reviewed_at: "2026-02-01T00:00:00Z", review_feedback: "Feedback Secret", suspects: "Suspect Secret", evidence_description: "Evidence Secret", location_description: "North marker buoy",
  raw_location_text: "Raw Secret", latitude: 9.7512, longitude: 118.7534, notes: "Notes Secret", occurred_at: "2026-01-10T02:00:00Z", report_source: null, source_description: null,
  location_certainty: null, incident_narrative: "Narrative Secret", immediate_action: "Action Secret", immediate_response_required: false,
  reported_at: "2026-01-20T04:00:00Z", created_at: "2026-01-20T04:00:00Z", updated_at: "2026-02-01T00:00:00Z", analysis: null,
});
const SECRETS = /Secret|9\.7512|118\.7534/;

interface Options { mpaCount?: number; theme?: "dark" | "light"; failMpas?: boolean; holdMpas?: boolean; blockPopups?: boolean; failFont?: boolean }

let vite: ViteDevServer;
let browser: Browser;
let base = "";
before(async () => {
  vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  base = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  await vite?.close();
});

async function open(options: Options = {}): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, locale: "en-US", timezoneId: "Asia/Manila" });
  await context.addInitScript(([theme, blockPopups]) => {
    try { localStorage.setItem("mpa-theme", theme as string); } catch { /* ignore */ }
    const w = window as unknown as { __printCalls: number; __pdfUrls: string[] };
    w.__printCalls = 0;
    w.__pdfUrls = [];
    window.print = () => { w.__printCalls += 1; };
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (object: Blob | MediaSource) => { const url = create(object); if (object instanceof Blob && object.type === "application/pdf") w.__pdfUrls.push(url); return url; };
    if (blockPopups) window.open = () => null;
  }, [options.theme ?? "dark", Boolean(options.blockPopups)] as const);
  await seedAuthenticatedSession(context, "reports-print");
  const page = await context.newPage();
  const ids = Array.from({ length: options.mpaCount ?? 3 }, (_, i) => i);
  await page.route((url) => url.hostname !== "127.0.0.1", (route) => route.abort());
  if (options.failFont) await page.route("**/NotoSansReport-*", (route) => route.request().resourceType() === "fetch" ? route.abort() : route.continue());
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let status = 200;
    let body: unknown = list([]);
    if (p.endsWith("/auth/refresh/")) body = { access: "a", refresh: "reports-print" };
    else if (p.endsWith("/auth/me/")) body = { id: "admin-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/mpas/") {
      if (options.holdMpas) return; // never answered: the MPA list stays loading
      if (options.failMpas) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "Service unavailable" }) });
      body = list(ids.map(mpaDto));
    } else if (p === "/api/v1/meat-assessments/") body = list([meat("a1", 0, "2025-05-10"), meat("a2", 0, "2026-02-01"), meat("a3", 1, "2026-01-12"), meat("a4", 1, "2026-03-01", "inactive")].filter((row) => !url.searchParams.get("lifecycle") || row.lifecycle_status === url.searchParams.get("lifecycle")));
    else if (p === "/api/v1/incidents/") body = list([incident(1, 0), incident(2, 1)]);
    else if (p === "/api/v1/ordinances/") {
      const forMpa = url.searchParams.get("mpa_id");
      const index = forMpa ? ids.findIndex((i) => mpaId(i) === forMpa) : -1;
      body = list(index >= 0 ? [ordDto(index)] : ids.map(ordDto));
    } else if (/^\/api\/v1\/ordinances\/[^/]+\/$/.test(p)) {
      const index = ids.findIndex((i) => ordId(i) === p.split("/")[4]);
      body = { ...ordDto(index), summary: null, source_reference: null, retired_at: null, retirement_reason: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
        date_roles: [], linked_mpas: [{ mpa: { mpa_id: mpaId(index), name: nameOf(index), status: "active", archived_at: null }, relationship_scope: "primary", is_primary: true }],
        relationship_summary: { incoming: 0, outgoing: 0 }, legal_resolution: { [mpaId(index)]: resolution(index) } };
    } else if (/^\/api\/v1\/mpas\/[^/]+\/components\/$/.test(p)) {
      const index = ids.findIndex((i) => mpaId(i) === p.split("/")[4]);
      body = list(index >= 0 ? [componentDto(index)] : []);
    } else if (/^\/api\/v1\/components\/[^/]+\/current-boundary\/$/.test(p)) body = boundaryDto(Number(p.split("/")[4].slice(1)));
    else if (p.includes("system-settings")) body = {};
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }).catch(() => undefined);
  });
  await page.goto(`${base}/dashboard/reports`);
  await page.getByRole("heading", { name: "Analytics & Reports", level: 1 }).waitFor();
  if (!options.failMpas && !options.holdMpas) {
    await page.waitForFunction(() => !document.querySelector('[data-testid="spatial-loading"]')
      && !document.body.innerText.includes("Loading backend ordinance associations")
      && !document.querySelector('[aria-label="Loading reviewed MEAT assessments"]'), null, { timeout: 60_000 });
  }
  return { page, context };
}

async function selectOption(page: Page, label: string, option: string) {
  await page.getByRole("combobox", { name: label }).first().click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
async function openBuilder(page: Page) {
  // a tab click during the dev server's first module load can be lost: re-select until the Builder shows
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await page.getByRole("tab", { name: "Report Builder" }).click();
    if (await page.getByRole("combobox", { name: "Report type" }).isVisible().catch(() => false)) return;
    await page.waitForTimeout(500);
  }
  throw new Error("Report Builder did not open");
}
const printCalls = (page: Page) => page.evaluate(() => (window as unknown as { __printCalls: number }).__printCalls);
const pdfUrls = (page: Page) => page.evaluate(() => (window as unknown as { __pdfUrls: string[] }).__pdfUrls.slice());
const bytesOf = async (page: Page, url: string) => Buffer.from(await page.evaluate(async (u) => Array.from(new Uint8Array(await (await fetch(u)).arrayBuffer())), url));
const urlAlive = (page: Page, url: string) => page.evaluate(async (u) => { try { await fetch(u); return true; } catch { return false; } }, url);
async function saved(download: Download) {
  const path = await download.path();
  assert.ok(path);
  return readFileSync(path);
}
/** The PDF text with the generation time removed (the one difference allowed between two generations). */
const timeless = (bytes: Buffer) => extractPdfText(bytes).replace(/\s+/g, " ").replace(/\d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}/g, "<time>");

/** Print-media measurements of the page as it would print (Chromium). */
async function printProbe(page: Page) {
  await page.emulateMedia({ media: "print" });
  try {
    return await page.evaluate(() => {
      const shown = (el: Element | null) => Boolean(el) && getComputedStyle(el!).display !== "none" && (el as HTMLElement).getClientRects().length > 0;
      const main = document.getElementById("app-main")!;
      const luminance = (color: string) => {
        const [r, g, b] = (color.match(/[\d.]+/g) ?? ["0", "0", "0"]).slice(0, 3).map(Number).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const texts = [...document.querySelectorAll<HTMLElement>("[data-print-report] :is(h1, h2, h3, p, td, th, dt, dd, li, span)")]
        .filter((el) => shown(el) && [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim()));
      const contrasts = texts.map((el) => 1.05 / (luminance(getComputedStyle(el).color) + 0.05));
      return {
        mainScrolls: main.scrollHeight > main.clientHeight + 2 && getComputedStyle(main).overflowY !== "visible",
        mainOverflow: getComputedStyle(main).overflowY,
        header: shown(document.querySelector('[data-shell="app-header"]')),
        sidebar: shown(document.querySelector('[data-shell="app-sidebar"]')),
        tabs: shown(document.querySelector('[data-print-report] [role="tablist"]')),
        buttons: [...document.querySelectorAll("[data-print-report] button")].filter(shown).length,
        toasts: [...document.querySelectorAll("[data-sonner-toast]")].filter(shown).length,
        dialogs: [...document.querySelectorAll('[data-slot="dialog-content"], [data-slot="dialog-overlay"]')].filter(shown).length,
        rows: [...document.querySelectorAll('[data-testid="monitoring-row"]')].filter(shown).length,
        printScope: shown(document.querySelector('[data-testid="print-scope"]')) ? (document.querySelector('[data-testid="print-scope"]') as HTMLElement).innerText : "",
        minContrast: Math.min(...contrasts),
        textCount: texts.length,
        horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        printedText: (document.querySelector("[data-print-report]") as HTMLElement).innerText,
      };
    });
  } finally {
    await page.emulateMedia({ media: null }); // back to the default (page.pdf then prints with print media)
  }
}
async function printPdf(page: Page) {
  return page.pdf({ format: "A4", printBackground: false, margin: { top: "12mm", bottom: "12mm", left: "12mm", right: "12mm" } });
}
const pageCount = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;

for (const theme of ["dark", "light"] as const) {
  test(`Print analytics (${theme} theme): every MPA in the filters over several sheets, light paper, no app chrome, scope and print time`, { timeout: 240_000 }, async () => {
    const { page, context } = await open({ mpaCount: 40, theme });
    try {
      await page.clock.setFixedTime(new Date("2026-12-20T01:05:00Z"));
      // the table's later page is on screen: printing still includes every MPA in scope
      await page.getByRole("button", { name: /next/i }).first().click();
      await page.clock.setFixedTime(new Date("2026-12-20T09:42:00Z"));
      await page.getByRole("button", { name: "Print analytics" }).click();
      assert.equal(await printCalls(page), 1);
      assert.equal(await page.getByTestId("print-prepared-at").textContent(), "20 Dec 2026, 17:42 (Asia/Manila)", "the time printing was initiated, Manila time");
      const probe = await printProbe(page);
      const active = 40 - 1; // MPA 3 is archived; the default lifecycle filter is Active MPAs
      assert.equal(probe.rows, active, "every MPA in scope prints, not only the visible table page");
      assert.ok(!probe.mainScrolls, `main is not a clipping scroll box in print (${probe.mainOverflow})`);
      assert.deepEqual([probe.header, probe.sidebar, probe.tabs, probe.buttons, probe.toasts], [false, false, false, 0, 0], "no app chrome, tabs, buttons or notifications");
      assert.ok(probe.minContrast >= 4.5, `all printed text has AA contrast on white (min ${probe.minContrast.toFixed(2)} over ${probe.textCount} elements)`);
      assert.ok(!probe.horizontalOverflow, "nothing overflows the page width");
      const systemName = (await page.getByTestId("header-system-name").textContent())?.trim() ?? "";
      assert.ok(systemName.length > 5, "the configured system name is known");
      for (const line of [systemName, "Analytics", "Selected MPA", "All MPAs in the lifecycle filter", "Lifecycle filter", "Active MPAs", "Assessment year", "no date filter", "Prepared for printing", "17:42 (Asia/Manila)"]) {
        assert.ok(probe.printScope.includes(line), `print scope shows: ${line}`);
      }
      assert.doesNotMatch(probe.printedText, SECRETS, "no personal or exact-location incident fields are printed");
      // REPORT-04C: a concise monitoring summary: counts and legal references by number, no repeated titles or provenance
      assert.ok(!probe.printedText.includes(LONG_TITLE), "the long ordinance title is not printed in the Analytics summary");
      assert.ok(!probe.printedText.includes("established by"), "no component provenance");
      assert.match(probe.printedText, /Current\s+Ordinance No\. 2004-10\s+Linked legal records: 1/);
      assert.match(probe.printedText, /1 active\s+1 top-level\s+0 nested/);
      assert.match(probe.printedText, /This monitoring summary presents component counts and current legal references\./);
      // an unnumbered ordinance: a concise cell, and its full recorded title once in a detail row labelled with the MPA and its role
      assert.match(probe.printedText, /Current\s+Unnumbered ordinance\s+Linked legal records: 1/);
      const unnumberedTitle = `Ordinance for ${nameOf(UNNUMBERED)}`;
      assert.equal(probe.printedText.split(unnumberedTitle).length - 1, 1, "the unnumbered ordinance's title prints exactly once");
      await page.emulateMedia({ media: "print" });
      const detailRow = (await page.getByTestId("print-legal-detail-row").innerText()).replace(/\s+/g, " ").trim();
      await page.emulateMedia({ media: null });
      assert.equal(detailRow, `${nameOf(UNNUMBERED)} — Unnumbered ordinance (current governing ordinance) ${unnumberedTitle}`, "the detail row names the MPA and the ordinance's role above the title");
      assert.equal(await page.getByTestId("print-legal-detail-row").count(), 1, "only the unnumbered ordinance gets a detail row");
      const pdf = await printPdf(page);
      const pages = pageCount(pdf);
      assert.ok(pages >= 3, `the analytics print spans several sheets (${pages})`);
      // the last MPA of the scope is printed (on the last sheets, not lost to clipping)
      assert.ok(probe.printedText.includes(nameOf(39)), "the final record is printed");
    } finally { await context.close(); }
  });
}

test("Ctrl+P: the browser's own print is stamped with its time and the chosen filters; an open dialog and toasts are not printed", { timeout: 180_000 }, async () => {
  const { page, context } = await open({ mpaCount: 4 });
  try {
    await selectOption(page, "MPA lifecycle filter", "All MPAs");
    await selectOption(page, "Selected MPA", nameOf(0));
    await selectOption(page, "Assessment year (evaluation date)", "2026");
    await page.getByRole("button", { name: `Details: ${nameOf(0)}` }).click();
    await page.getByRole("dialog").waitFor();
    await page.clock.setFixedTime(new Date("2026-12-21T02:15:00Z"));
    await page.evaluate(() => window.dispatchEvent(new Event("beforeprint"))); // what the browser fires for Ctrl+P (not intercepted)
    assert.equal(await page.getByTestId("print-prepared-at").textContent(), "21 Dec 2026, 10:15 (Asia/Manila)");
    const probe = await printProbe(page);
    assert.equal(probe.dialogs, 0, "the open dialog is not printed");
    assert.equal(probe.rows, 1, "single-MPA scope");
    for (const line of [nameOf(0), "All MPAs", "Assessment year: 2026", "MEAT assessments only"]) assert.ok(probe.printScope.includes(line), `print scope shows: ${line}`);
    await page.keyboard.press("Escape");
    // a toast on screen (Builder generation) is not printed
    await openBuilder(page);
    await selectOption(page, "Report type", "Ordinance Summary");
    await page.getByRole("button", { name: "Generate report" }).click();
    await page.locator("[data-sonner-toast]").first().waitFor();
    const builder = await printProbe(page);
    assert.equal(builder.toasts, 0);
    assert.ok(builder.printScope.includes("Report Builder preview: Ordinance Summary"));
    assert.ok(builder.printScope.includes("Report preview. For the complete formatted report, use Print report (PDF) in the Report Builder."));
  } finally { await context.close(); }
});

test("MPA list loading or unavailable: Print analytics is refused; a browser print carries a clear notice instead of figures", { timeout: 180_000 }, async () => {
  for (const [option, word] of [["holdMpas", "still loading"], ["failMpas", "unavailable"]] as const) {
    const { page, context } = await open({ [option]: true });
    try {
      if (option === "failMpas") await page.getByTestId("scope-error").waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: "Print analytics" }).click();
      assert.equal(await printCalls(page), 0, `${option}: the print dialog is not opened`);
      assert.match(await page.getByTestId("report-error").textContent() ?? "", option === "holdMpas" ? /still loading/ : /unavailable/);
      const probe = await printProbe(page);
      assert.match(probe.printScope, new RegExp(`MPA records were ${word === "still loading" ? "still loading" : "unavailable"}`));
      assert.match(probe.printScope, /MPA records \(report scope\): (still loading|unavailable)/);
      assert.doesNotMatch(probe.printedText, /MPAs in scope\s*0\b/, "no fabricated zero");
    } finally { await context.close(); }
  }
});

test("Print report (PDF): the Download PDF document in a new tab; repeated prints; URLs revoked only after their tab closes; refusals", { timeout: 240_000 }, async () => {
  const { page, context } = await open({ mpaCount: 4 });
  try {
    await openBuilder(page);
    // before generation: a browser print says no report was generated
    const ungenerated = await printProbe(page);
    assert.ok(ungenerated.printScope.includes("No report has been generated"));
    await selectOption(page, "Report type", "Ordinance Summary");
    await page.getByRole("button", { name: "Generate report" }).click();
    await page.getByTestId("print-pdf-guidance").waitFor();
    const downloadEvent = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download PDF" }).click();
    const downloaded = await saved(await downloadEvent);
    const before = (await pdfUrls(page)).length; // Download PDF's own object URL (jsPDF) is not a print tab's

    const firstTab = context.waitForEvent("page");
    await page.getByRole("button", { name: "Print report (PDF)" }).click();
    const tab1 = await firstTab;
    await page.getByTestId("print-notice").filter({ hasText: "opened in a new tab" }).waitFor();
    const url1 = (await pdfUrls(page))[before];
    assert.ok(url1?.startsWith("blob:"));
    const printed = await bytesOf(page, url1);
    assert.equal(timeless(printed), timeless(downloaded), "the printed PDF is the downloaded document (apart from generation time)");
    assert.ok(timeless(printed).includes(LONG_TITLE.split(" ").slice(0, 6).join(" ")), "long ordinance title present");

    // repeated print: a second tab; the first tab's PDF stays available while it is open
    const secondTab = context.waitForEvent("page");
    await page.getByRole("button", { name: "Print report (PDF)" }).click();
    const tab2 = await secondTab;
    await page.waitForFunction((n) => (window as unknown as { __pdfUrls: string[] }).__pdfUrls.length === n + 2, before);
    assert.ok(await urlAlive(page, url1), "an open tab's PDF is not revoked");
    await tab1.close();
    const thirdTab = context.waitForEvent("page");
    await page.getByRole("button", { name: "Print report (PDF)" }).click();
    const tab3 = await thirdTab;
    await page.waitForFunction((n) => (window as unknown as { __pdfUrls: string[] }).__pdfUrls.length === n + 3, before);
    assert.ok(!(await urlAlive(page, url1)), "the closed tab's PDF is revoked at the next print");
    const urls = await pdfUrls(page);
    assert.ok(await urlAlive(page, urls[before + 1]) && await urlAlive(page, urls[before + 2]), "still-open tabs keep their PDF");
    await tab2.close();
    await tab3.close();

    // after Refresh the preview is outdated: no Print report (PDF) button; a browser print says so
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByTestId("preview-outdated").waitFor();
    assert.equal(await page.getByRole("button", { name: "Print report (PDF)" }).count(), 0);
    const outdated = await printProbe(page);
    assert.ok(outdated.printScope.includes("This preview is outdated"));
    assert.doesNotMatch(outdated.printedText, SECRETS);
  } finally { await context.close(); }
});

test("Print report (PDF): a blocked popup downloads the same PDF; a generation failure leaves no tab behind", { timeout: 240_000 }, async () => {
  {
    const { page, context } = await open({ mpaCount: 3, blockPopups: true });
    try {
      await openBuilder(page);
      await selectOption(page, "Report type", "Field Operations Report");
      await page.getByRole("button", { name: "Generate report" }).click();
      const downloadEvent = page.waitForEvent("download");
      await page.getByRole("button", { name: "Print report (PDF)" }).click();
      const download = await downloadEvent;
      assert.match(download.suggestedFilename(), /^PPC_MPA_Field_Operations_Report_\d{4}\.pdf$/);
      const text = timeless(await saved(download));
      assert.ok(text.includes(nameOf(0)) && !SECRETS.test(text), "the field report, without personal or exact-location fields");
      assert.match(await page.getByTestId("print-notice").textContent() ?? "", /blocked the new tab, so the PDF report was downloaded/);
      assert.equal(context.pages().length, 1);
    } finally { await context.close(); }
  }
  {
    const { page, context } = await open({ mpaCount: 3, failFont: true });
    try {
      await openBuilder(page);
      await selectOption(page, "Report type", "Ordinance Summary");
      await page.getByRole("button", { name: "Generate report" }).click();
      const opened = context.waitForEvent("page");
      await page.getByRole("button", { name: "Print report (PDF)" }).click();
      const pending = await opened;
      await page.getByTestId("report-error").filter({ hasText: "Unable to generate the PDF report for printing." }).waitFor({ timeout: 30_000 });
      await page.waitForFunction(() => true);
      assert.ok(pending.isClosed() || await pending.waitForEvent("close", { timeout: 5_000 }).then(() => true), "the pending tab is closed after the failure");
      assert.equal(context.pages().length, 1, "no abandoned blank tab");
      assert.equal(await page.getByRole("button", { name: "Print report (PDF)" }).isEnabled(), true, "printing can be retried");
    } finally { await context.close(); }
  }
});

test("other pages print as before: the Reports print rules are removed when Reports unmounts", { timeout: 180_000 }, async () => {
  const { page, context } = await open({ mpaCount: 3 });
  try {
    assert.equal(await page.evaluate(() => document.documentElement.dataset.printScope), "reports");
    await page.getByRole("link", { name: "View detailed effectiveness" }).click();
    await page.waitForURL(/\/dashboard\/effectiveness/);
    await page.waitForFunction(() => !document.querySelector("[data-print-report]"), null, { timeout: 15_000 });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.printScope ?? null), null);
    const probe = await printProbe(page).catch(() => null);
    await page.emulateMedia({ media: "print" });
    const shell = await page.evaluate(() => ({ header: getComputedStyle(document.querySelector('[data-shell="app-header"]')!).display, main: getComputedStyle(document.getElementById("app-main")!).overflowY }));
    await page.emulateMedia({ media: null });
    assert.notEqual(shell.header, "none", "another page's header prints as it did before REPORT-04B");
    assert.equal(shell.main, "auto", "another page's main keeps its scroll container (unchanged)");
    void probe;
  } finally { await context.close(); }
});
