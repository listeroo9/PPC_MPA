import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { chromium, type Browser, type BrowserContext, type Page, type Route } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { newFindings, scanAccessibility } from "../test-utils/axe.ts";

/**
 * Phase 2C-F: the researcher access experience, against MOCKED APIs only (no backend, no database).
 * Request status page, API guide, target-aware data page and ZIP manifest, claim-preview reliability,
 * and the Admin per-dataset access state.
 * Command: node --test --experimental-strip-types --test-concurrency=1 src/app/pages/ResearcherAccessExperience.browser.test.ts
 */

type Dto = Record<string, unknown>;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const REFERENCE = uuid(7777);
const STATUS_CODE = `ppcs_0123456789ab_${"Q".repeat(43)}`;
const TOKEN = `ppcr_ba9876543210_${"T".repeat(43)}`;
const CLAIM = `ppcc_0123456789ab_${"S".repeat(43)}`;
const MPA_A = uuid(1);
const MPA_B = uuid(2);
const ECO_X = uuid(3);
const SECRET_SHAPE = /ppc[crs]_[0-9a-f]{12}_/;

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

async function newContext(browser: Browser, options: { theme?: "dark" | "light"; width?: number; admin?: boolean } = {}) {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1280, height: 900 }, acceptDownloads: true });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  if (options.admin) await seedAuthenticatedSession(context, "access-experience-test-refresh");
  return context;
}

interface Call { method: string; path: string; query: string; body: Dto | undefined; auth: string | null }

async function route(context: BrowserContext, handler: (path: string, url: URL, method: string, body: Dto | undefined, auth: string | null) => [number, unknown, Record<string, string>?] | "abort" | undefined) {
  const calls: Call[] = [];
  // The API may be on another origin: answer preflights and expose Retry-After like a real CORS-enabled backend.
  const CORS = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization,accept,content-type",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-expose-headers": "Retry-After",
  };
  await context.route("**/api/v1/**", async (r: Route) => {
    const request = r.request();
    if (request.method() === "OPTIONS") return r.fulfill({ status: 204, headers: CORS });
    const url = new URL(request.url());
    const path = url.pathname.replace(/^.*\/api\/v1/, "");
    const body = request.postData() ? (JSON.parse(request.postData()!) as Dto) : undefined;
    const auth = request.headers()["authorization"] ?? null;
    calls.push({ method: request.method(), path, query: url.search, body, auth });
    if (path === "/auth/refresh/") return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ access: "a", refresh: "access-experience-test-refresh" }) });
    if (path === "/auth/me/") return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "user-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false }) });
    const result = handler(path, url, request.method(), body, auth) ?? [404, { detail: "Not found." }];
    if (result === "abort") return r.abort();
    await r.fulfill({ status: result[0], contentType: "application/json", headers: { ...CORS, ...result[2] }, body: JSON.stringify(result[1]) });
  });
  return calls;
}

async function assertNoAxeFindings(page: Page, where: string) {
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
  const findings = newFindings(await scanAccessibility(page), []);
  assert.deepEqual(findings, [], `${where}: ${JSON.stringify(findings)}`);
}

async function noHorizontalOverflow(page: Page, where: string) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${where}: no horizontal page scroll`);
}

async function holds(page: Page, needle: string) {
  return page.evaluate((value) => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, location.href, history.state]).includes(value), needle);
}

// ---------------------------------------------------------------------- request status page
const STATUS_RESULT = {
  status: "approved", submitted_at: "2026-11-19T00:00:00Z", reviewed_at: "2026-11-19T02:00:00Z",
  items: [
    { scope: "mpas:read", target_mode: "selected", decision: "approved" },
    { scope: "ordinances:read", target_mode: "assisted", decision: "approved" },
    { scope: "ecosystems:read", target_mode: "all", decision: "rejected" },
  ],
  confirmation: "pending", claimed: false, access: "awaiting_confirmation",
  next_step: "Approved. Open the claim link from your email to review the records matched to your description.",
};

test("request status: lookup by reference + code shows decisions, partial approval and required confirmation; failures are generic", { timeout: 200_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    for (const theme of ["dark", "light"] as const) {
      const context = await newContext(browser, { theme });
      let mode: "ok" | "missing" | "throttled" | "offline" = "missing";
      const calls = await route(context, (path) => {
        if (path !== "/public/research-access/requests/status/") return undefined;
        if (mode === "offline") return "abort";
        if (mode === "throttled") return [429, { detail: "Request was throttled. Expected available in 1800 seconds." }, { "Retry-After": "1800" }];
        if (mode === "missing") return [404, { detail: "Not found." }];
        return [200, STATUS_RESULT];
      });
      const page = await context.newPage();
      await page.goto(`${base}/researchers`);
      await page.getByRole("navigation", { name: "Researcher portal" }).getByRole("link", { name: "Request status" }).click();
      await page.waitForURL("**/researchers/request-status");
      assert.equal(await page.locator("form").count(), 0, "no <form>: password managers do not offer to save the code");
      assert.equal(await page.locator("#rs-code").getAttribute("type"), "password");
      assert.equal(await page.locator('meta[name="referrer"][content="no-referrer"]').count(), 1);
      assert.equal(await page.getByRole("button", { name: "Check status" }).isDisabled(), true, "both values are required");

      await page.locator("#rs-reference").fill(REFERENCE);
      await page.locator("#rs-code").fill(STATUS_CODE);
      await page.getByRole("button", { name: "Check status" }).click();
      await page.getByRole("alert").getByText("We couldn't find a request with that reference and status code.").waitFor();

      mode = "throttled";
      await page.getByRole("button", { name: "Check status" }).click();
      await page.getByRole("alert").getByText("Too many status checks from this network. Please try again in about 30 minutes.").waitFor();

      mode = "offline";
      await page.getByRole("button", { name: "Check status" }).click();
      await page.getByRole("alert").getByText("Couldn't check your request right now.").waitFor();

      mode = "ok";
      await page.getByRole("button", { name: "Check status" }).click();
      const result = page.locator("[data-status-result]");
      await result.waitFor();
      assert.equal(await result.locator("[data-overall-status]").innerText(), "Partly approved");
      await result.locator("[data-partial-approval]").waitFor();
      await result.locator("[data-confirmation-required]").getByText("Your confirmation is needed.").waitFor();
      assert.deepEqual(await result.locator("[data-status-item]").evaluateAll((items) => items.map((item) => [item.getAttribute("data-status-item"), (item as HTMLElement).innerText.replace(/\s+/g, " ").trim()])), [
        ["mpas:read", "MPA records Specific records you chose Approved"],
        ["ordinances:read", "Ordinances Records you described Approved"],
        ["ecosystems:read", "Ecosystems All eligible records Not approved"],
      ]);
      assert.equal(await result.locator("[data-next-step]").innerText(), STATUS_RESULT.next_step);
      await result.getByText("Access claimed").waitFor();
      assert.equal(await result.locator("[data-current-access]").innerText(), "Waiting for your confirmation");

      // Secret handling: POST body only, anonymous, never in storage/URL/history; cleared on Finish and on pagehide.
      const lookups = calls.filter((call) => call.path === "/public/research-access/requests/status/");
      assert.ok(lookups.every((call) => call.method === "POST" && call.auth === null && !call.query.includes("ppcs_")));
      assert.deepEqual(lookups.at(-1)!.body, { reference: REFERENCE, status_code: STATUS_CODE });
      assert.equal(await holds(page, STATUS_CODE), false);
      assert.equal(page.url().includes("ppcs_") || page.url().includes(REFERENCE), false);
      await assertNoAxeFindings(page, `status result (${theme})`);
      await page.getByRole("button", { name: "Finish and clear" }).click();
      assert.deepEqual([await page.locator("#rs-reference").inputValue(), await page.locator("#rs-code").inputValue()], ["", ""]);
      assert.equal(await page.locator("[data-status-result]").count(), 0);
      await page.locator("#rs-code").fill(STATUS_CODE);
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
      assert.equal(await page.locator("#rs-code").inputValue(), "", "pagehide clears the code");
      assert.equal((await page.content()).includes(STATUS_CODE), false);
      await context.close();
    }
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("request status: rejected, declined and claimed requests show their own next steps; phone width fits", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await newContext(browser, { width: 390, theme: "light" });
    let answer: Dto = STATUS_RESULT;
    await route(context, (path) => (path === "/public/research-access/requests/status/" ? [200, answer] : undefined));
    const page = await context.newPage();
    await page.goto(`${base}/researchers/request-status`);
    await page.locator("#rs-reference").fill(REFERENCE);
    await page.locator("#rs-code").fill(STATUS_CODE);
    const cases: Array<[Dto, string, string]> = [
      [{ ...STATUS_RESULT, status: "rejected", items: STATUS_RESULT.items.map((item) => ({ ...item, decision: "rejected" })), confirmation: null, access: "none", next_step: "Your request was not approved." }, "Not approved", "Request access again"],
      [{ ...STATUS_RESULT, confirmation: "declined", access: "ended", next_step: "This access is no longer available." }, "Declined by you", "Request access again"],
      [{ ...STATUS_RESULT, items: STATUS_RESULT.items.map((item) => ({ ...item, decision: "approved" })), confirmation: "accepted", claimed: true, access: "active", next_step: "Your access was claimed." }, "Approved", "Open Download data"],
      // Phase 2C-G1: an approved, claimed request whose grant was later revoked (or whose token expired) is not shown as plain "Approved".
      [{ ...STATUS_RESULT, items: STATUS_RESULT.items.map((item) => ({ ...item, decision: "approved" })), confirmation: "not_required", claimed: true, access: "ended", next_step: "This access is no longer available. Submit a new request if you still need data." }, "Approved — access ended", "Request access again"],
      [{ ...STATUS_RESULT, status: "pending", reviewed_at: null, items: STATUS_RESULT.items.map((item) => ({ ...item, decision: "pending" })), confirmation: null, access: "none", next_step: "Your request is waiting for review." }, "Waiting for review", ""],
    ];
    for (const [body, overall, action] of cases) {
      answer = body;
      await page.getByRole("button", { name: "Check status" }).click();
      const result = page.locator("[data-status-result]");
      await result.locator("[data-next-step]").getByText(String(body.next_step)).waitFor();
      assert.equal(await result.locator("[data-overall-status]").innerText(), overall);
      assert.equal(await result.locator("[data-confirmation-required]").count(), 0, `${overall}: no confirmation prompt`);
      if (action) await result.getByRole("link", { name: action }).waitFor();
      if (body.access === "ended") assert.equal(await result.getByRole("link", { name: "Open Download data" }).count(), 0, "no download link for ended access");
      await noHorizontalOverflow(page, `status ${overall} at 390px`);
    }
    await assertNoAxeFindings(page, "status at 390px (light)");
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("the receipt after sending points to the status page without putting the code anywhere", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await newContext(browser);
    await route(context, (path, url) => {
      if (path === "/public/research-access/catalog/" && !url.searchParams.get("dataset")) return [200, { datasets: [] }];
      if (path === "/public/research-access/requests/") return [201, { status: "received", reference: REFERENCE, status_code: STATUS_CODE }];
      return undefined;
    });
    const page = await context.newPage();
    await page.goto(`${base}/researchers/request`);
    await page.locator("#rr-name").fill("Dr. Reef");
    await page.locator("#rr-email").fill("reef@example.invalid");
    await page.locator("#rr-purpose").fill("Coral cover study");
    await page.getByRole("checkbox", { name: /MPA Records/ }).check();
    await page.locator('[data-item-editor="mpas:read"]').getByRole("radio", { name: /^All eligible records/ }).check();
    await page.getByRole("button", { name: "Review request" }).click();
    await page.getByRole("button", { name: "Send request" }).click();
    const link = page.getByRole("link", { name: "Request status" }).last();
    assert.equal(await link.getAttribute("href"), "/researchers/request-status", "a plain link: no reference or code in it");
    await page.getByRole("button", { name: "I have saved them — hide the code" }).click();
    await page.getByRole("main").getByRole("link", { name: "Request status" }).click();
    await page.waitForURL("**/researchers/request-status");
    assert.deepEqual([await page.locator("#rs-reference").inputValue(), await page.locator("#rs-code").inputValue()], ["", ""], "nothing is carried over");
    assert.equal(await holds(page, STATUS_CODE), false);
    assert.equal(await holds(page, REFERENCE), false);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

// ---------------------------------------------------------------------- API guide
test("API guide: documents the implemented contract with placeholders only; both themes and phone width", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    for (const [theme, width] of [["dark", 1280], ["light", 390]] as const) {
      const context = await newContext(browser, { theme, width });
      await route(context, () => undefined);
      const page = await context.newPage();
      await page.goto(`${base}/researchers`);
      if (width > 600) await page.getByRole("navigation", { name: "Researcher portal" }).getByRole("link", { name: "API guide" }).click();
      else await page.getByRole("main").getByRole("link", { name: "API guide" }).click();
      await page.waitForURL("**/researchers/api-guide");
      await page.getByRole("heading", { name: "Research API guide", level: 1 }).waitFor();
      const text = await page.locator("main").innerText();
      for (const fact of [
        "Authorization: Bearer $PPC_RESEARCH_TOKEN", "GET /research/access/", "/mpas.geojson", "/mpas/{mpa_id}/boundary.geojson",
        "/ordinances/{ordinance_id}/", "/incident-statistics/", "?mpa=", "?ordinance=", "default 25, maximum 100", "120 requests per minute",
        "cannot sign in to the", "currently_available", "only narrows", "Retry-After",
      ]) assert.ok(text.includes(fact), `${theme}: guide mentions ${fact}`);
      assert.deepEqual(await page.locator("[data-guide-route]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-guide-route"))), [
        "mpas:read", "spatial:read", "ordinances:read", "effectiveness:read", "ecosystems:read", "incident-stats:read",
      ]);
      for (const code of ["400", "401", "403", "404", "405", "429", "503"]) await page.getByRole("rowheader", { name: code, exact: true }).waitFor();
      assert.equal(SECRET_SHAPE.test(await page.content()), false, "no real-looking token, claim or status code in the guide");
      assert.equal(/raw-incidents|researcher role|POST \//i.test(text), false, "no invented endpoints or roles");
      if (width < 600) await noHorizontalOverflow(page, "API guide at 390px");
      await assertNoAxeFindings(page, `API guide (${theme}, ${width}px)`);
      await context.close();
    }
  } finally {
    await browser?.close();
    await vite.close();
  }
});

// ---------------------------------------------------------------------- target-aware data page
function ordinanceRecord(id: string): Dto {
  return {
    id, ordinance_number: `N-${id}`, title: `Ordinance ${id}`, issuing_body: "Council", summary: null,
    legal_status: "active", lifecycle_status: "active", retired_at: null, date_enacted: "2006-11-09", effectivity_date: null,
    dates: [], mpas: [], declared_areas: [], rules: [], relationships: [], source_documents: [],
  };
}

const SELECTED_ACCESS = {
  credential: { name: "Coral study", organization: "Example University", token_prefix: "ba9876543210", expires_at: "2026-12-31T00:00:00Z" },
  datasets: [
    { scope: "mpas:read", target_kind: "mpa", target_mode: "selected", target_filter: "mpa", targets: [
      { id: MPA_A, label: "Reef A", currently_available: true },
      { id: MPA_B, label: null, currently_available: false },
    ] },
    { scope: "ordinances:read", target_kind: "ordinance", target_mode: "all", target_filter: "ordinance" },
    { scope: "ecosystems:read", target_kind: "mpa", target_mode: "selected", target_filter: "mpa", targets: [{ id: ECO_X, label: null, currently_available: false }] },
  ],
  limits: { rate: "120/min", page_size_default: 25, page_size_max: 100 },
};

/** Fake Research API: the grant decides the rows; ?mpa= narrows them and is echoed in next links. */
function dataHandler(seen: Call[]) {
  return (path: string, url: URL, _method: string, _body: Dto | undefined, auth: string | null): [number, unknown] | undefined => {
    if (!path.startsWith("/research/")) return undefined;
    if (auth !== `Bearer ${TOKEN}`) return [401, { detail: "Invalid or inactive research API credential." }];
    if (path === "/research/access/") return [200, SELECTED_ACCESS];
    const page = Number(url.searchParams.get("page") ?? "1");
    const size = Number(url.searchParams.get("page_size") ?? "25");
    const filter = url.searchParams.get("mpa");
    const echo = filter ? `mpa=${filter}&` : "";
    const slice = <T,>(rows: T[]) => rows.slice((page - 1) * size, page * size);
    const next = (total: number) => (page * size < total ? `${url.origin}${url.pathname}?${echo}page=${page + 1}&page_size=${size}` : null);
    if (path === "/research/mpas/") {
      // Granted: MPA A only (B is unavailable). The filter can only narrow: A -> A's rows, anything else -> nothing.
      const rows = filter === null || filter === MPA_A ? Array.from({ length: 130 }, (_, i) => ({ id: `rec-${i}`, name: `Reef A record ${i}` })) : [];
      return [200, { count: rows.length, next: next(rows.length), previous: null, results: slice(rows) }];
    }
    if (path === "/research/ordinances/") {
      const rows = [ordinanceRecord("o1"), ordinanceRecord("o2")];
      return [200, { count: rows.length, next: null, previous: null, results: rows }];
    }
    if (path === "/research/ecosystems/") return [200, { count: 0, next: null, previous: null, results: [] }];
    void seen;
    return [403, { detail: "This research API credential is not authorized for this dataset." }];
  };
}

async function readDownload(page: Page, click: () => Promise<void>) {
  const [download] = await Promise.all([page.waitForEvent("download"), click()]);
  const { readFile } = await import("node:fs/promises");
  return { name: download.suggestedFilename(), bytes: new Uint8Array(await readFile((await download.path())!)) };
}

test("data page: effective access from /research/access/, a filter limited to approved available records, unavailable and missing datasets", { timeout: 240_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await newContext(browser);
    const seen: Call[] = [];
    const calls = await route(context, dataHandler(seen));
    const page = await context.newPage();
    const consoleLines: string[] = [];
    page.on("console", (message) => consoleLines.push(message.text()));
    await page.goto(`${base}/researchers/data`);
    await page.locator("#rd-token").fill(TOKEN);
    await page.getByRole("button", { name: "Check access" }).click();
    const overview = page.locator("[data-access-overview]");
    await overview.getByText("Access confirmed.").waitFor();
    assert.deepEqual(calls.filter((call) => call.path.startsWith("/research/")).map((call) => call.path), ["/research/access/"], "one access call, no probes");

    // The overview mirrors the grant exactly: specific records with availability, all-records without a list, missing datasets.
    const mpas = overview.locator('[data-access-dataset="mpa-records"]');
    await mpas.getByText("Specific records").waitFor();
    assert.deepEqual(await mpas.locator("[data-access-target]").evaluateAll((rows) => rows.map((row) => [row.getAttribute("data-access-target"), (row as HTMLElement).innerText.replace(/\s+/g, " ").trim()])), [
      ["available", "Reef A"],
      ["unavailable", "Approved record — not available right now Not included in downloads"],
    ]);
    await overview.locator('[data-access-dataset="ordinances"]').getByText("All eligible records").waitFor();
    assert.equal(await overview.locator('[data-access-dataset="ordinances"] [data-access-target]').count(), 0, "an all-records grant lists no records");
    for (const id of ["mpa-boundaries", "effectiveness-assessments", "incident-statistics"]) await overview.locator(`[data-access-dataset="${id}"]`).getByText("Not in your access").waitFor();
    assert.match(await page.locator("#rd-dataset option[value=mpa-boundaries]").innerText(), /\(not in your access\)/);
    await assertNoAxeFindings(page, "data page access overview (dark)");

    // A dataset outside the access: no Download.
    await page.locator("#rd-dataset").selectOption("incident-statistics");
    await page.getByText("Your approved access doesn't include this dataset.").waitFor();
    assert.equal(await page.getByRole("button", { name: /^Download / }).count(), 0);
    // A selected dataset whose only approved record is unavailable: explained, nothing to download, never treated as retrievable.
    await page.locator("#rd-dataset").selectOption("ecosystems");
    await page.getByText("none of your approved records is available right now").waitFor();
    assert.equal(await page.getByRole("button", { name: /^Download / }).count(), 0);
    assert.equal(await page.locator("#rd-filter").count(), 0);
    // An all-records dataset: no filter is offered (the summary is not a discovery tool).
    await page.locator("#rd-dataset").selectOption("ordinances");
    await page.locator('[data-records-scope="all"]').waitFor();
    assert.equal(await page.locator("#rd-filter").count(), 0);

    // MPA Records: the filter offers only the available approved record.
    await page.locator("#rd-dataset").selectOption("mpa-records");
    assert.deepEqual(await page.locator("#rd-filter option").allInnerTexts(), ["All my approved records (1)", "Only: Reef A"]);
    await page.locator("#rd-format").selectOption("json");
    const whole = await readDownload(page, () => page.getByRole("button", { name: "Download MPA Records (JSON)" }).click());
    assert.match(whole.name, /^puerto-princesa-mpa-records-\d{4}-\d{2}-\d{2}\.json$/);
    assert.equal(JSON.parse(strFromU8(whole.bytes)).count, 130);
    await page.getByText("Only your approved records: Reef A (1 approved record was not available and is not included).", { exact: false }).waitFor();
    // The workbook names the record scope on its About sheet.
    await page.locator("#rd-format").selectOption("xlsx");
    const book = await readDownload(page, () => page.getByRole("button", { name: "Download MPA Records (Excel)" }).click());
    const bookText = Object.values(unzipSync(book.bytes)).map((part) => strFromU8(part)).join(" ");
    assert.ok(bookText.includes("Only your approved records: Reef A"), "About sheet states the record scope");
    assert.equal(bookText.includes(MPA_B), false, "no unavailable record id in the workbook");
    await page.locator("#rd-format").selectOption("json");

    await page.locator("#rd-filter").selectOption(MPA_A);
    assert.equal(await page.locator("[data-summary-records]").innerText(), "Only: Reef A");
    const filtered = await readDownload(page, () => page.getByRole("button", { name: "Download MPA Records (JSON)" }).click());
    assert.match(filtered.name, /^puerto-princesa-mpa-records-filtered-\d{4}-\d{2}-\d{2}\.json$/, "fixed marker, no record name in the filename");
    const parsed = JSON.parse(strFromU8(filtered.bytes));
    assert.deepEqual([parsed.dataset, parsed.count, parsed.results.length], ["mpa-records", 130, 130]);
    await page.getByText(/Downloaded 130 records as puerto-princesa-mpa-records-filtered-.*\(only Reef A\)/).waitFor();
    const filteredPages = calls.filter((call) => call.path === "/research/mpas/" && call.query.includes("mpa="));
    assert.deepEqual(filteredPages.map((call) => call.query), [1, 2].map((n) => `?page=${n}&page_size=100&mpa=${MPA_A}`), "both pages keep the filter");

    // Security: Bearer only, never in a URL, storage or console; nothing to other origins.
    const research = calls.filter((call) => call.path.startsWith("/research/"));
    assert.ok(research.every((call) => call.auth === `Bearer ${TOKEN}` && !call.query.includes("ppcr_")));
    assert.equal(await holds(page, TOKEN), false);
    assert.equal(consoleLines.some((line) => line.includes(TOKEN)), false);

    // Finish clears the token AND the access details.
    await page.getByRole("button", { name: "Finish and clear token" }).click();
    assert.equal(await page.locator("#rd-token").inputValue(), "");
    assert.equal(await page.locator("[data-access-overview]").count(), 0);
    assert.equal((await page.content()).includes("Reef A"), false);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: the ZIP manifest describes each dataset's record scope; light theme and phone width", { timeout: 240_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await newContext(browser, { theme: "light", width: 390 });
    const calls = await route(context, dataHandler([]));
    const page = await context.newPage();
    await page.goto(`${base}/researchers/data`);
    await page.locator("#rd-token").fill(TOKEN);
    await page.locator("#rd-dataset").selectOption("all");
    await page.getByRole("button", { name: "Check access" }).click();
    await page.locator("[data-access-overview]").getByText("Access confirmed.").waitFor();
    await noHorizontalOverflow(page, "data page overview at 390px");
    await assertNoAxeFindings(page, "data page overview (light, 390px)");

    const zip = await readDownload(page, () => page.getByRole("button", { name: "Download all available datasets (ZIP)" }).click());
    const files = unzipSync(zip.bytes);
    assert.deepEqual(Object.keys(files).sort(), ["manifest.json", "mpa-records/mpa-records.json", "mpa-records/mpa-records.xlsx", "ordinances/ordinances.json", "ordinances/ordinances.xlsx"]);
    const manifest = JSON.parse(strFromU8(files["manifest.json"]));
    assert.equal(manifest.manifest_version, 2);
    const byId = Object.fromEntries(manifest.datasets.map((entry: { id: string }) => [entry.id, entry]));
    assert.deepEqual(byId["mpa-records"].record_scope.records, [{ id: MPA_A, label: "Reef A" }]);
    assert.equal(byId["mpa-records"].record_scope.unavailable_record_count, 1);
    assert.equal(byId.ordinances.record_scope.mode, "all_eligible_records");
    assert.deepEqual([byId.ecosystems.status, byId.ecosystems.record_scope.mode, byId.ecosystems.record_scope.records, byId.ecosystems.record_scope.unavailable_record_count], ["empty", "selected_records", [], 1]);
    assert.deepEqual(["mpa-boundaries", "effectiveness-assessments", "incident-statistics"].map((id) => [byId[id].status, byId[id].record_scope]), Array(3).fill(["not_included", null]));
    const everything = Object.values(files).map((data) => strFromU8(data)).join("\n");
    for (const needle of [TOKEN, "ppcr_", ":read", MPA_B, ECO_X, "Example University", "Coral study"]) assert.equal(everything.includes(needle), false, needle);
    // The package requested only granted datasets, never with a filter, and re-read the access at build time.
    const research = calls.filter((call) => call.path.startsWith("/research/"));
    assert.deepEqual([...new Set(research.map((call) => call.path))].sort(), ["/research/access/", "/research/ecosystems/", "/research/mpas/", "/research/ordinances/"]);
    assert.equal(research.some((call) => /[?&](mpa|ordinance)=/.test(call.query)), false);
    await page.getByText(/Datasets with data: MPA Records, Ordinances\. Authorized but empty: Ecosystems\./).waitFor();
    await noHorizontalOverflow(page, "data page after ZIP at 390px");
  } finally {
    await browser?.close();
    await vite.close();
  }
});

// ---------------------------------------------------------------------- claim preview reliability
test("claim preview: temporary failures and throttling offer Retry with no claim button; confirmation cannot be bypassed", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await newContext(browser);
    let previewMode: "offline" | "server" | "throttled" | "ok" = "offline";
    const calls = await route(context, (path) => {
      if (path === "/public/research-access/claims/preview/") {
        if (previewMode === "offline") return "abort";
        if (previewMode === "server") return [503, { detail: "Service unavailable." }];
        if (previewMode === "throttled") return [429, { detail: "Request was throttled." }, { "Retry-After": "120" }];
        return [200, {
          confirmation_required: true, token_lifetime_days: 7, claim_expires_at: "2026-11-25T00:00:00Z",
          datasets: [{ scope: "ordinances:read", target_kind: "ordinance", target_mode: "selected", targets: [{ id: uuid(901), label: "ORD-1 — Sabang Reef Sanctuary", source: "matched_by_admin" }] }],
        }];
      }
      if (path === "/public/research-access/claims/redeem/") return [400, { detail: "Invalid or expired claim.", code: "claim_invalid" }];
      return undefined;
    });
    const page = await context.newPage();
    await page.goto(`${base}/research/claim#${CLAIM}`);
    const retry = page.locator("[data-preview-retry]");
    await retry.getByText("We couldn't load what was approved. Your link has not been used.").waitFor();
    assert.equal(await page.getByRole("button", { name: /claim my access/i }).count(), 0, "no claim button without a preview");
    await assertNoAxeFindings(page, "claim preview failure");

    previewMode = "server";
    await retry.getByRole("button", { name: "Try again" }).click();
    await retry.getByText("We couldn't load what was approved.").waitFor();
    previewMode = "throttled";
    await retry.getByRole("button", { name: "Try again" }).click();
    await retry.getByText("Too many attempts from this network. Please try again in about 2 minutes.").waitFor();
    assert.equal(await page.getByRole("button", { name: /claim my access/i }).count(), 0);

    previewMode = "ok";
    await retry.getByRole("button", { name: "Try again" }).click();
    await page.locator("[data-claim-preview]").waitFor();
    await page.getByRole("button", { name: "Accept matched records and claim my access" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Claim my access", exact: true }).count(), 0, "a plain claim is never offered when confirmation is required");
    assert.equal(calls.filter((call) => call.path.endsWith("/redeem/")).length, 0, "nothing redeemed by loading or retrying");
    assert.ok(calls.filter((call) => call.path.endsWith("/preview/")).every((call) => call.method === "POST" && JSON.stringify(call.body) === JSON.stringify({ claim: CLAIM }) && !call.query.includes("ppcc_")));
    assert.equal((new URL(page.url()).pathname + new URL(page.url()).search).includes("ppcc_"), false, "never in the path or query (only the fragment, which no server receives)");
    assert.equal((await page.content()).includes(CLAIM), false);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

// ---------------------------------------------------------------------- Admin: effective dataset state
function clientDto(id: string, overrides: Dto = {}): Dto {
  return {
    id, name: `Client ${id}`, organization: "Example University", contact_email: "lab@example.invalid", purpose: "Study",
    status: "active", effective_status: "active", token_prefix: "ab0000000000", scopes: ["mpas:read", "spatial:read"],
    created_at: "2026-11-01T00:00:00Z", created_by: { id: "admin-1", display_name: "Admin One" }, expires_at: "2026-12-01T00:00:00Z",
    last_used_at: null, revoked_at: null, revoked_by: null, revocation_reason: null, rotated_from_client_id: null, rotated_to_client_id: null,
    ...overrides,
  };
}

function grantDto(id: string, revokedScope: string | null): Dto {
  return {
    id: `grant-${id}`, researcher_confirmation: "not_required", researcher_responded_at: null, revoked_at: null, request_id: null,
    items: ["mpas:read", "spatial:read"].map((scope) => ({
      id: `item-${scope}`, scope, target_kind: "mpa", target_mode: "all", revoked_at: scope === revokedScope ? "2026-11-10T00:00:00Z" : null, targets: [],
    })),
  };
}

test("Admin credentials: a revoked dataset or an expired credential is never shown as currently authorized", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    for (const theme of ["dark", "light"] as const) {
      const context = await newContext(browser, { admin: true, theme });
      const live = clientDto("live");
      const expired = clientDto("old", { effective_status: "expired", expires_at: "2026-11-02T00:00:00Z" });
      await route(context, (path) => {
        if (path === "/admin/research-api-clients/") return [200, { count: 2, next: null, previous: null, results: [{ ...live, revoked_scopes: ["spatial:read"] }, { ...expired, revoked_scopes: [] }] }];
        if (path === "/admin/research-api-clients/live/") {
          const grant = grantDto("live", "spatial:read") as { items: Array<{ scope: string; target_mode: string; targets: unknown[] }> };
          grant.items[0] = { ...grant.items[0], target_mode: "selected", targets: [
            { id: uuid(11), label: "Reef A", origin: "admin_issued", currently_available: true },
            { id: uuid(12), label: "Reef B", origin: "admin_issued", currently_available: false },
          ] };
          return [200, { ...live, revoked_scopes: ["spatial:read"], grant }];
        }
        if (path === "/admin/research-api-clients/old/") return [200, { ...expired, grant: grantDto("old", null) }];
        if (path.startsWith("/admin/research-api-access-logs") || path.includes("/access-logs")) return [200, { count: 0, next: null, previous: null, results: [] }];
        return undefined;
      });
      const page = await context.newPage();
      await page.goto(`${base}/dashboard/research-api-access`);
      await page.getByRole("columnheader", { name: "Issued datasets" }).waitFor();
      const liveRow = page.locator('[data-research-client="live"]');
      const oldRow = page.locator('[data-research-client="old"]');
      await oldRow.locator("[data-scope-chips]").waitFor();
      // Phase 2C-G1: the list row knows which issued datasets were revoked (revoked_scopes) and never shows them as active.
      assert.equal(await liveRow.locator('[data-scope-chip="spatial:read"]').getAttribute("data-scope-state"), "revoked");
      assert.equal(await liveRow.locator('[data-scope-chip="spatial:read"]').innerText(), "Spatial boundaries (revoked)");
      assert.equal(await liveRow.locator('[data-scope-chip="mpas:read"]').getAttribute("data-scope-state"), "active");
      assert.equal(await oldRow.locator('[data-scope-chips="not-usable"]').count(), 1, "an expired credential's datasets are marked not usable");

      await liveRow.getByRole("button", { name: "View" }).click();
      const dialog = page.getByRole("dialog", { name: "Client live" });
      await dialog.locator('[data-client-dataset="spatial:read"][data-dataset-state="revoked"]').getByText("Revoked").waitFor();
      await dialog.locator('[data-client-dataset="mpas:read"][data-dataset-state="active"]').getByText("Active").waitFor();
      // Admin grant detail marks an approved record that is not available now (no reason given).
      await dialog.locator('[data-grant-item="mpas:read"]').getByText("Reef A (admin issued), Reef B (admin issued, not available now)").waitFor();
      await assertNoAxeFindings(page, `credential detail with a revoked dataset (${theme})`);
      await page.keyboard.press("Escape");

      await oldRow.getByRole("button", { name: "View" }).click();
      const oldDialog = page.getByRole("dialog", { name: "Client old" });
      await oldDialog.locator('[data-client-dataset="mpas:read"]').getByText("Credential expired").waitFor();
      assert.equal(await oldDialog.locator('[data-dataset-state="active"]').count(), 0, "nothing active on an expired credential");
      await context.close();
    }
  } finally {
    await browser?.close();
    await vite.close();
  }
});

// ---------------------------------------------------------------------- keyboard only
test("keyboard only: status lookup and the data page record filter work without a pointer", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await newContext(browser);
    const calls = await route(context, (path, url, method, body, auth) => {
      if (path === "/public/research-access/requests/status/") return [200, STATUS_RESULT];
      return dataHandler([])(path, url, method, body, auth);
    });
    const page = await context.newPage();
    await page.goto(`${base}/researchers/request-status`);
    await page.locator("#rs-reference").focus();
    await page.keyboard.type(REFERENCE);
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "rs-code", "Tab reaches the status code field");
    await page.keyboard.type(STATUS_CODE);
    await page.keyboard.press("Tab"); // Show
    await page.keyboard.press("Tab"); // Check status
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.innerText.trim()), "Check status");
    await page.keyboard.press("Enter");
    await page.locator("[data-status-result]").waitFor();
    assert.ok(calls.some((call) => call.path === "/public/research-access/requests/status/"));

    await page.goto(`${base}/researchers/data`);
    await page.locator("#rd-token").focus();
    await page.keyboard.type(TOKEN);
    await page.keyboard.press("Tab"); // Show
    await page.keyboard.press("Tab"); // Check access
    await page.keyboard.press("Enter");
    await page.locator("[data-access-overview]").getByText("Access confirmed.").waitFor();
    await page.locator("#rd-filter").focus();
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.locator("#rd-filter").inputValue(), MPA_A, "the filter select is operable with the keyboard");
    assert.equal(await page.locator("[data-summary-records]").innerText(), "Only: Reef A");
    const visible = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement;
      return getComputedStyle(element).outlineStyle !== "none" || getComputedStyle(element).boxShadow !== "none";
    });
    assert.ok(visible, "the focused select shows a focus indicator");
  } finally {
    await browser?.close();
    await vite.close();
  }
});
