import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/** Public ordinance panel, authenticated-map pictograms and the New Field Incident header. Mocked API (no backend). */

async function withServer(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn(browser, `http://127.0.0.1:${address.port}`); } finally { await browser.close(); await vite.close(); }
}

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ring = (lng: number) => ({ type: "Polygon", coordinates: [[[lng, 9.7], [lng + 0.04, 9.7], [lng + 0.04, 9.74], [lng, 9.74], [lng, 9.7]]] });
const mpa = (n: number, name: string, lng: number) => ({
  id: id(n), name, mpa_type: "marine sanctuary", barangay: "Bacungan", status: "active", date_established: null, public_description: null, public_history: null, area_ha: 100, geometry: ring(lng),
  spatial_components: [{ id: id(100 + n), name: "Core Zone", component_type: "zone", parent_component_id: null, display_order: 0, geometry: ring(lng) }],
});
const MPAS = [mpa(1, "Alpha Sanctuary", 118.4), mpa(2, "Bravo Sanctuary", 118.5)];
const rule = (n: number, type: string, label: string | null, description: string, extra: Record<string, unknown> = {}) => ({
  id: id(200 + n), type, label, description, icon_key: null, scope_type: "entire_mpa", component_id: null, component_name: null, penalty_amount: null, penalty_currency: null, ...extra,
});
const instrument = (number: string, rules: unknown[]) => ({ number, title: `Ordinance ${number}`, issuing_body: "City Council", legal_status: "active", date_enacted: "2020-01-02", effectivity_date: null, dates: [], rules });
const RULES = [
  rule(1, "prohibited", "Fishing", "No fishing.", { icon_key: "no_fishing.png" }),
  rule(2, "prohibited", "Anchoring", "No anchoring.", { icon_key: "bundled:no_anchoring.png" }),
  rule(3, "prohibited", "Unknown icon", "Unknown.", { icon_key: "no_such_icon.png" }),
  rule(4, "permitted", null, "Emergency passage."),
  rule(9, "permitted", "Same text.", "Same text."),
  rule(5, "conditional", "Permit", "Needs a permit."),
  rule(6, "exception", "Research", "With clearance."),
  rule(7, "penalty", "First offense", "Fine.", { penalty_amount: "5000.00", penalty_currency: "USD" }),
  rule(8, "prohibited", "Core only", "Core rule.", { scope_type: "component", component_id: id(101), component_name: "Core Zone" }),
];
const withheld = (state: string) => ({ state, ordinance: null, amendment: null });
const CURRENT = { state: "current", ordinance: instrument("101-A", RULES), amendment: null };

type Reply = unknown | "fail";
async function openMap(browser: Browser, base: string, reply: () => Reply, options: { theme?: string; width?: number; setting?: boolean } = {}) {
  const width = options.width ?? 1440;
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 800, serviceWorkers: "block" });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  await context.route((url) => !url.hostname.includes("127.0.0.1"), (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  const requests: Array<{ path: string; authorization?: string }> = [];
  await context.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    let status = 200;
    let body: unknown = [];
    if (p.endsWith("/public/mpas/")) body = MPAS;
    else if (p.endsWith("/ordinance/")) {
      requests.push({ path: p, authorization: route.request().headers().authorization });
      const value = reply();
      if (value === "fail") { status = 503; body = { detail: "down" }; } else body = value;
    } else if (p.endsWith("/system-settings/public/")) body = { publicMap: { showMpaInformation: true, showOrdinanceInformation: options.setting ?? true, defaultBasemap: "street" } };
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => { throw error; });
  await page.goto(`${base}/view-map`);
  await page.locator(".leaflet-overlay-pane path").first().waitFor({ state: "attached", timeout: 30_000 });
  return { page, context, requests };
}
const select = async (page: Page, name = /Alpha Sanctuary/) => { await page.locator("ul[aria-label='Marine protected areas'] button").filter({ hasText: name }).first().click(); };
const item = (page: Page, text: string) => page.locator("li").filter({ hasText: text }).first();

test("the public panel renders the ordinance, its rules, pictograms and recorded currency anonymously", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const theme of ["dark", "light"]) {
      const { page, context, requests } = await openMap(browser, base, () => CURRENT, { theme });
      await select(page);
      await page.getByText("Ordinance: 101-A").waitFor();
      await page.getByText("No fishing.").waitFor();
      assert.deepEqual(requests, [{ path: `/api/v1/public/mpas/${id(1)}/ordinance/`, authorization: undefined }]);
      for (const label of ["No fishing.", "No anchoring."]) {
        const icon = item(page, label).locator("img");
        assert.equal(await icon.getAttribute("alt"), "");
        await page.waitForFunction((src) => [...document.images].some((img) => img.src.endsWith(src!) && img.naturalWidth > 0), await icon.getAttribute("src"));
      }
      assert.equal(await item(page, "Unknown icon").locator("img").count(), 0, "an unknown key shows no broken image");
      await page.getByRole("button", { name: "Ecosystems", exact: true }).click();
      await page.getByText("Ecosystem coverage is not published on this map.").waitFor();
      const main = await page.locator("main").innerText();
      for (const text of ["For reference only.", "The date this ordinance took effect is not confirmed here.", "Ecosystem coverage is not published on this map."]) assert.ok(main.includes(text), text);
      assert.ok(!main.includes("No ecosystem coverage data"), "the public map never claims that no ecosystem data exists");
      assert.ok(!/\.png|bundled:/.test(main), "no icon file name is shown");
      assert.ok(main.includes("USD 5,000") && !main.includes("PHP"), "the recorded currency is shown");
      for (const text of ["Emergency passage.", "Needs a permit.", "With clearance.", "City Council", "2020-01-02", "Not recorded"]) assert.ok(main.includes(text), text);
      assert.equal(await page.getByText("Same text.").count(), 1, "identical label and description print once");
      assert.equal(await page.getByText("Core rule.").count(), 0, "a component rule waits for its component");
      await page.getByText("Select a component to see its rules.").waitFor();
      assert.deepEqual((await scanAccessibility(page, { include: "main" })).map((finding) => `${finding.id}: ${finding.help}`), [], theme);
      await page.locator("main").getByRole("button", { name: /Core Zone/ }).first().click();
      await page.getByText("Core rule.").waitFor();
      await context.close();
    }
  });
});

test("every state is worded distinctly, and a failure is retryable and never says that no ordinance exists", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    let reply: Reply = "fail";
    const { page, context } = await openMap(browser, base, () => reply);
    await select(page);
    await page.getByText("Legal information is temporarily unavailable.").first().waitFor();
    assert.equal(await page.getByText(/No applicable ordinance/).count(), 0);
    reply = CURRENT;
    await page.getByRole("button", { name: "Retry" }).first().click();
    await page.getByText("No fishing.").waitFor();
    const cases: Array<[unknown, string]> = [
      [withheld("none"), "No applicable ordinance is recorded for this MPA."],
      [withheld("repealed"), "has been repealed and no successor"],
      [withheld("replaced"), "has been replaced and no current successor"],
      [withheld("undetermined"), "could not be determined from the recorded legal relationships"],
      [withheld("not_disclosed"), "not available for public disclosure."],
      [{ state: "not_yet_effective", ordinance: instrument("9", []), amendment: null }, "not yet in effect. Its rules"],
      [{ ...CURRENT, ordinance: instrument("8", []) }, "An ordinance is recorded, but no activity rules have been registered for it."],
      [{ state: "malformed" }, "Legal information is temporarily unavailable."],
    ];
    let other = true;
    for (const [value, expected] of cases) {
      reply = value;
      await select(page, other ? /Bravo Sanctuary/ : /Alpha Sanctuary/);
      other = !other;
      await page.getByText(expected).first().waitFor();
      assert.equal(await page.getByText("No fishing.").count(), 0, `${expected}: no rule of the previous MPA stays on screen`);
    }
    await context.close();

    const amended = { state: "amended", ordinance: instrument("1", [RULES[0]]), amendment: instrument("2", [RULES[1]]) };
    const second = await openMap(browser, base, () => amended, { width: 1280 });
    await select(second.page);
    await second.page.getByText("Rules are not merged.").waitFor();
    await second.page.getByText("not necessarily a complete consolidated statement").waitFor();
    for (const [heading, own, foreign] of [["Governing ordinance: No. 1", "No fishing.", "No anchoring."], ["Latest amendment: No. 2", "No anchoring.", "No fishing."]]) {
      const section = second.page.locator("section").filter({ has: second.page.getByRole("heading", { name: heading }) }).last();
      const content = await section.innerText();
      assert.ok(content.includes(own) && !content.includes(foreign), heading);
    }
    await second.context.close();

    const off = await openMap(browser, base, () => CURRENT, { setting: false });
    await select(off.page);
    await off.page.getByRole("heading", { name: "Approved Field Incidents" }).waitFor();
    await off.page.waitForTimeout(500);
    assert.equal(await off.page.getByText("Legal Basis").count(), 0);
    assert.equal(off.requests.length, 0, "hidden legal information is not requested");
    await off.context.close();
  });
});

async function openDashboard(browser: Browser, base: string, role: "Staff" | "Admin", path: string, options: { width?: number; theme?: string } = {}) {
  const width = options.width ?? 1440;
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 1024, serviceWorkers: "block" });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "public-ordinance-refresh");
  await context.route((url) => !url.hostname.includes("127.0.0.1"), (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  const log: string[] = [];
  const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
  const MPA = { id: "m1", name: "Admin MPA", short_name: null, municipality: null, province: null, mpa_type: "marine sanctuary", barangay: "Tagburos", declared_area_ha: null, status: "active", date_established: null, archived: false, archived_at: null, component_count: 0, location_description: null, public_description: null, public_history: null, archive_reason: null, primary_ordinance_status: "available", primary_ordinance: null };
  const ordinance = { ordinance_id: "o1", ordinance_number: "100", title: "Ordinance", issuing_body: "City Council", legal_status: "active", lifecycle_status: "active", date_enacted: null, effectivity_date: null };
  const resolution = { state: "current", current_ordinance_id: "o1", latest_amendment_context: null, candidate_ordinance_ids: ["o1"] };
  const adminRule = (n: string, label: string, icon: string | null) => ({ rule_id: n, rule_type: "prohibited", rule_label: label, description: `${label} text.`, scope_type: "entire_mpa", scope: null, spatial_component_id: null, component: null, icon_key: icon, penalty_amount: null, penalty_currency: null, section_reference: null });
  await context.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    log.push(p);
    let status = 200;
    let body: unknown = { detail: "Not found." };
    if (p.endsWith("/auth/refresh/")) body = { access: "a", refresh: "public-ordinance-refresh" };
    else if (p.endsWith("/auth/me/")) body = { id: "u1", email: "user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/mpas/") body = list([MPA]);
    else if (p === "/api/v1/mpas/m1/") body = MPA;
    else if (p === "/api/v1/mpas/m1/components/") body = list([]);
    else if (p === "/api/v1/ordinances/") body = list([ordinance]);
    else if (p === "/api/v1/ordinances/o1/") body = { ...ordinance, summary: null, source_reference: null, retired_at: null, retirement_reason: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", date_roles: [], linked_mpas: [{ mpa: { mpa_id: "m1", name: "Admin MPA", status: "active", archived_at: null }, relationship_scope: "primary", is_primary: true }], relationship_summary: { incoming: 0, outgoing: 0 }, legal_resolution: { m1: resolution } };
    else if (p === "/api/v1/ordinances/o1/rules/") body = list([adminRule("r1", "Fishing", "no_fishing.png"), adminRule("r2", "Unassigned", null), adminRule("r3", "Invalid", "missing.png")]);
    else if (p === "/api/v1/ordinances/o1/relationships/") body = list([]);
    else if (p.includes("/public/")) body = [];
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  const page = await context.newPage();
  await page.goto(`${base}${path}`);
  await page.locator("main").waitFor();
  return { page, context, log };
}

test("the authenticated map shows pictograms and activity titles, never icon file names, and does not call the public endpoint", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, log } = await openDashboard(browser, base, "Admin", "/dashboard/map");
    await page.getByRole("button", { name: /Admin MPA/ }).first().click();
    const panel = page.getByRole("region", { name: "Backend ordinance and legal data" });
    await panel.getByText("Fishing text.").waitFor();
    const content = await panel.innerText();
    assert.ok(!/\.png|Icon:/.test(content), content);
    for (const text of ["Fishing", "Unassigned", "Invalid", "Scope: Entire MPA"]) assert.ok(content.includes(text), text);
    assert.equal(await panel.locator("img").count(), 1, "only the valid key has an image");
    await page.waitForFunction(() => { const img = document.querySelector<HTMLImageElement>('section[aria-label="Backend ordinance and legal data"] img'); return !!img && img.naturalWidth > 0; });
    // A bundled image that fails to load leaves no broken placeholder.
    await panel.locator("img").evaluate((img) => img.dispatchEvent(new Event("error")));
    await page.waitForFunction(() => document.querySelectorAll('section[aria-label="Backend ordinance and legal data"] img').length === 0);
    assert.equal(log.filter((path) => path.endsWith("/ordinance/")).length, 0);
    await context.close();
  });
});

test("New Field Incident header: the back button is inside the band, uncovered, and lines up with the form", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const theme of ["dark", "light"]) for (const width of [375, 768, 1440]) {
      const tag = `${theme} ${width}px`;
      const { page, context } = await openDashboard(browser, base, "Staff", "/dashboard/field-incident-log", { width, theme });
      const back = page.getByRole("button", { name: "Back to field incidents" });
      await back.waitFor();
      await page.waitForTimeout(700);
      const box = await page.evaluate(() => {
        const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
        const button = document.querySelector('button[aria-label="Back to field incidents"]')!;
        const band = button.closest("[data-glass-depth]");
        const b = rect(button);
        // every corner of the button (2px in) must hit the button itself
        const hits = [[b.left + 2, (b.top + b.bottom) / 2], [b.right - 2, (b.top + b.bottom) / 2], [(b.left + b.right) / 2, b.top + 2], [(b.left + b.right) / 2, b.bottom - 2]]
          .map(([x, y]) => button.contains(document.elementFromPoint(x, y)));
        return { button: b, band: band && rect(band), title: rect(band!.querySelector("h1")!), form: rect(document.querySelector("main form")!), hits, overflow: document.documentElement.scrollWidth - innerWidth };
      });
      assert.ok(box.band, `${tag}: the button is inside the band`);
      assert.deepEqual(box.hits, [true, true, true, true], `${tag}: nothing covers the button`);
      assert.ok(box.title.left - box.button.right >= 8, `${tag}: a clear gap before the title`);
      // the band is exactly as wide as the form, and the button sits inside it at the band's inset (16px, 20px from 640px, plus the 1px border)
      assert.ok(Math.abs(box.band!.left - box.form.left) <= 1, `${tag}: band left ${box.band!.left} vs form ${box.form.left}`);
      assert.ok(Math.abs(box.band!.right - box.form.right) <= 1, `${tag}: band right ${box.band!.right} vs form ${box.form.right}`);
      assert.ok(Math.abs(box.button.left - box.band!.left - (width < 640 ? 17 : 21)) <= 1, `${tag}: button inset ${box.button.left - box.band!.left}`);
      assert.ok(box.button.top >= box.band!.top && box.button.bottom <= box.band!.bottom, `${tag}: the button fits the band`);
      assert.ok(box.form.top - box.band!.bottom >= 8, `${tag}: the band ends ${box.band!.bottom}, above the form at ${box.form.top}`);
      assert.ok(box.overflow <= 0, `${tag}: no horizontal overflow`);
      if (width !== 768) assert.deepEqual((await scanAccessibility(page, { include: "main" })).map((finding) => `${finding.id}: ${finding.help}`), [], tag);
      await back.focus();
      await page.keyboard.press("Enter");
      await page.waitForURL(/\/dashboard\/field-incidents$/);
      await context.close();
    }
  });
});
