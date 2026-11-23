import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type BrowserContext, type Page, type Route } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { newFindings, scanAccessibility } from "../test-utils/axe.ts";

/**
 * Phase 2C-E: item-based Researcher API workflows in the browser, against MOCKED APIs only.
 * Covers the request builder, the Admin item review, claim preview / accept / decline, direct
 * issuance with targets, per-dataset revocation and the research catalog settings.
 * Command: node --test --experimental-strip-types src/app/pages/ResearchItemWorkflows.browser.test.ts
 */

type Dto = Record<string, unknown>;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MPAS = Array.from({ length: 30 }, (_, index) => ({ id: uuid(index + 1), name: `MPA ${String(index + 1).padStart(2, "0")}`, mpa_type: "reserve", barangay: index % 2 ? "Sabang" : "Cabayugan" }));
const ORDINANCES = [{ id: uuid(901), ordinance_number: "ORD-1", title: "Sabang Reef Sanctuary" }, { id: uuid(902), ordinance_number: "ORD-2", title: "Tagbanua Reserve" }];
const STATUS_CODE = `ppcs_0123456789ab_${"Q".repeat(43)}`;
const CLAIM = `ppcc_0123456789ab_${"S".repeat(43)}`;
const TOKEN = `ppcr_ba9876543210_${"T".repeat(43)}`;
const TOKEN_LIKE_TEXT = `Compare with ppcr_0123456789ab_${"x".repeat(43)} and <b>bold</b> & "quotes"`;

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

function pageOf<T>(rows: T[], url: URL, size = 25) {
  const page = Number(url.searchParams.get("page") ?? "1");
  const search = (url.searchParams.get("search") ?? "").toLowerCase();
  const filtered = rows.filter((row) => !search || JSON.stringify(row).toLowerCase().includes(search));
  return { results: filtered.slice((page - 1) * size, page * size), next: page * size < filtered.length ? `?page=${page + 1}` : null, previous: null };
}

async function newContext(browser: Browser, options: { theme?: "dark" | "light"; width?: number; admin?: boolean } = {}) {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1280, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  if (options.admin) await seedAuthenticatedSession(context, "research-items-test-refresh");
  return context;
}

interface Calls { [key: string]: Array<{ method: string; path: string; query: string; body: Dto | undefined }> }

async function route(context: BrowserContext, handler: (path: string, url: URL, method: string, body: Dto | undefined) => [number, unknown] | undefined) {
  const calls: Calls["x"] = [];
  await context.route("**/api/v1/**", async (r: Route) => {
    const request = r.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^.*\/api\/v1/, "");
    const body = request.postData() ? (JSON.parse(request.postData()!) as Dto) : undefined;
    calls.push({ method: request.method(), path, query: url.search, body });
    if (path === "/auth/refresh/") return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ access: "a", refresh: "research-items-test-refresh" }) });
    if (path === "/auth/me/") return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "user-1", email: "admin@example.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false }) });
    const result = handler(path, url, request.method(), body) ?? [404, { detail: "Not found." }];
    await r.fulfill({ status: result[0], contentType: "application/json", body: JSON.stringify(result[1]) });
  });
  return calls;
}

async function animationsSettled(page: Page) {
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined))));
}

async function assertNoAxeFindings(page: Page, where: string) {
  const findings = newFindings(await scanAccessibility(page), []);
  assert.deepEqual(findings, [], `${where}: ${JSON.stringify(findings)}`);
}

async function noHorizontalOverflow(page: Page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no horizontal page scroll");
}

async function holds(page: Page, needle: string) {
  return page.evaluate((value) => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href, history.state]).includes(value), needle);
}

// ---------------------------------------------------------------------- researcher builder
test("researcher builds independent dataset requests, reviews them and keeps the one-time status code in memory only", { timeout: 240_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await newContext(browser);
    let failOnce = true;
    const calls = await route(context, (path, url) => {
      if (path === "/public/research-access/catalog/" && !url.searchParams.get("dataset")) {
        return [200, { datasets: ["mpas:read", "spatial:read", "ordinances:read", "ecosystems:read", "effectiveness:read", "incident-stats:read"].map((scope) => ({
          scope, target_kind: scope === "ordinances:read" ? "ordinance" : "mpa", direct_selection: scope !== "ordinances:read",
          target_modes: scope === "ordinances:read" ? ["assisted", "all"] : ["selected", "assisted", "all"],
        })) }];
      }
      if (path === "/public/research-access/catalog/") {
        if (url.searchParams.get("dataset") === "ecosystems:read" && failOnce) { failOnce = false; return [500, { detail: "Server error." }]; }
        return [200, { dataset: url.searchParams.get("dataset"), target_kind: "mpa", ...pageOf(MPAS, url) }];
      }
      if (path === "/public/research-access/requests/") return [201, { status: "received", reference: uuid(7777), status_code: STATUS_CODE }];
      return undefined;
    });
    const page = await context.newPage();
    await page.goto(`${base}/researchers/request`);
    await page.locator("#rr-name").fill("Dr. Reef");
    await page.locator("#rr-email").fill("reef@example.invalid");
    await page.locator("#rr-purpose").fill(TOKEN_LIKE_TEXT);
    await page.locator("#rr-duration").selectOption("7");

    // MPA metadata: several records, including one from the second catalog page (pagination).
    await page.getByRole("checkbox", { name: /MPA Records/ }).check();
    const mpas = page.locator('[data-item-editor="mpas:read"]');
    await mpas.getByRole("radio", { name: /^Several records/ }).check();
    await mpas.getByRole("checkbox", { name: /^MPA 01/ }).check();
    await mpas.getByRole("checkbox", { name: /^MPA 02/ }).check();
    await mpas.getByRole("button", { name: "Load more" }).click();
    await mpas.getByRole("checkbox", { name: /^MPA 27/ }).check();
    await mpas.getByText("3 records selected").waitFor();
    await mpas.getByLabel("Search choose mpas").fill("zzz-no-match");
    await mpas.getByText("No records match.").waitFor();
    await mpas.getByLabel("Search choose mpas").fill("");
    await mpas.getByRole("button", { name: "Remove MPA 02" }).click();
    await mpas.getByText("2 records selected").waitFor();

    // Ecosystems: one record, with a catalog error first (retry) and keyboard selection.
    await page.getByRole("checkbox", { name: /Ecosystems/ }).check();
    const eco = page.locator('[data-item-editor="ecosystems:read"]');
    await eco.getByRole("radio", { name: /^One record/ }).check();
    await eco.getByText("Could not load records").waitFor();
    await eco.getByRole("button", { name: "Try again" }).click();
    const first = eco.getByRole("radio", { name: /^MPA 01/ });
    await first.focus();
    await page.keyboard.press("Space");
    await eco.getByText("1 record selected").waitFor();

    // Ordinances: not listed publicly, so only describe / all; describe with token-like text.
    await page.getByRole("checkbox", { name: /Ordinances/ }).check();
    const ord = page.locator('[data-item-editor="ordinances:read"]');
    assert.equal(await ord.getByRole("radio", { name: /^One record/ }).count(), 0, "no picking from an unlisted dataset");
    await ord.getByRole("radio", { name: /Describe it/ }).check();
    await ord.getByText("You will be asked to confirm any records they match", { exact: false }).waitFor();
    await page.getByRole("button", { name: "Review request" }).click();
    await ord.getByText("Describe the records you need.").waitFor();
    await ord.getByLabel("Describe the records you need").fill(TOKEN_LIKE_TEXT);

    // Incident statistics: explicit all.
    await page.getByRole("checkbox", { name: /Incident Statistics/ }).check();
    await page.locator('[data-item-editor="incident-stats:read"]').getByRole("radio", { name: /^All eligible records/ }).check();

    const editFindings = newFindings(await scanAccessibility(page), []);
    assert.deepEqual(editFindings, [], JSON.stringify(editFindings));

    await page.getByRole("button", { name: "Review request" }).click();
    await page.getByRole("heading", { name: "Review your request" }).waitFor();
    assert.equal(await page.locator('[data-review-item="mpas:read"] [data-review-mode]').innerText(), "2 selected records");
    assert.equal(await page.locator('[data-review-item="ecosystems:read"] [data-review-mode]').innerText(), "1 selected record");
    assert.equal(await page.locator('[data-review-item="ordinances:read"] [data-review-mode]').innerText(), "Described for an administrator to match");
    assert.equal(await page.locator('[data-review-item="incident-stats:read"] [data-review-mode]').innerText(), "All eligible records");
    assert.equal(await page.locator("main b").count(), 0, "researcher text is never rendered as HTML");
    await page.getByText(TOKEN_LIKE_TEXT).first().waitFor();
    assert.equal(calls.filter((call) => call.path === "/public/research-access/requests/").length, 0, "nothing sent before the explicit send");

    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByText("Request received.").waitFor();
    const sent = calls.find((call) => call.path === "/public/research-access/requests/")!.body!;
    assert.deepEqual(sent.items, [
      { scope: "mpas:read", target_mode: "selected", target_ids: [uuid(1), uuid(27)] },
      { scope: "ordinances:read", target_mode: "assisted", description: TOKEN_LIKE_TEXT },
      { scope: "ecosystems:read", target_mode: "selected", target_ids: [uuid(1)] },
      { scope: "incident-stats:read", target_mode: "all" },
    ]);
    assert.equal(sent.requested_token_lifetime_days, 7);
    assert.equal("requested_scopes" in sent, false);

    assert.equal(await page.getByRole("textbox", { name: "Status code", exact: true }).inputValue(), STATUS_CODE);
    assert.equal(await page.getByRole("textbox", { name: "Request reference", exact: true }).inputValue(), uuid(7777));
    await page.getByRole("button", { name: "Copy status code" }).click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), STATUS_CODE);
    assert.equal(await holds(page, STATUS_CODE), false, "status code never reaches storage or the URL");
    const receiptFindings = newFindings(await scanAccessibility(page), []);
    assert.deepEqual(receiptFindings, [], JSON.stringify(receiptFindings));
    await page.getByRole("button", { name: /hide the code/ }).click();
    assert.equal((await page.content()).includes(STATUS_CODE), false);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("request builder works at phone width in the light theme without horizontal scrolling", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await newContext(browser, { theme: "light", width: 390 });
    await route(context, (path, url) => {
      if (path === "/public/research-access/catalog/" && !url.searchParams.get("dataset")) return [404, { detail: "The research target catalog is not available." }];
      return undefined;
    });
    const page = await context.newPage();
    await page.goto(`${base}/researchers/request`);
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-theme")), "light");
    await page.getByRole("checkbox", { name: /MPA Records/ }).check();
    const mpas = page.locator('[data-item-editor="mpas:read"]');
    await page.getByText("The record list is not available right now.", { exact: false }).waitFor();
    assert.equal(await mpas.getByRole("radio", { name: /^Several records/ }).count(), 0, "catalog off fails closed to describe / all");
    await mpas.getByRole("radio", { name: /Describe it/ }).check();
    await noHorizontalOverflow(page);
    const findings = newFindings(await scanAccessibility(page), []);
    assert.deepEqual(findings, [], JSON.stringify(findings));
  } finally {
    await browser?.close();
    await vite.close();
  }
});

// ---------------------------------------------------------------------- Admin review
function reviewDto(id: string, overrides: Dto = {}): Dto {
  return {
    id, requester_name: "Dr. Reef", requester_email: "reef@example.invalid", organization: "PSU", purpose: TOKEN_LIKE_TEXT,
    requested_scopes: ["ecosystems:read", "mpas:read", "ordinances:read"], status: "pending", submitted_at: "2026-11-19T00:00:00Z",
    reviewed_at: null, reviewed_by: null, granted_scopes: null, claim_lifetime_days: null, token_lifetime_days: null, admin_note: null,
    claim: { state: "none", expires_at: null, claimed_at: null, invalidated_at: null, claims_issued: 0 }, credential: null,
    claim_email: "none", rejection_email: "none", requested_token_lifetime_days: 7,
    items: [
      { id: "item-mpas", scope: "mpas:read", target_kind: "mpa", target_mode: "selected", assisted_description: null, decision: "pending", resolution_note: null,
        targets: [
          { id: uuid(1), label: "MPA 01", origin: "researcher", currently_available: true },
          { id: uuid(2), label: "MPA 02", origin: "researcher", currently_available: false },
        ] },
      { id: "item-eco", scope: "ecosystems:read", target_kind: "mpa", target_mode: "all", assisted_description: null, decision: "pending", resolution_note: null, targets: [] },
      { id: "item-ord", scope: "ordinances:read", target_kind: "ordinance", target_mode: "assisted", assisted_description: TOKEN_LIKE_TEXT, decision: "pending", resolution_note: null, targets: [] },
    ],
    grant: null,
    ...overrides,
  };
}

test("Admin narrows, matches with a note and approves per dataset; token-like researcher text renders as text; conflicts are explained", { timeout: 200_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await newContext(browser, { admin: true, theme: "light" });
    const records: Record<string, Dto> = { r1: reviewDto("r1"), r2: reviewDto("r2", { requester_name: "Dr. Second" }) };
    const calls = await route(context, (path, url, method, body) => {
      if (path === "/admin/research-access-requests/" && method === "GET") return [200, { count: 2, next: null, previous: null, results: Object.values(records).map(({ items, grant, ...row }) => row) }];
      const match = path.match(/^\/admin\/research-access-requests\/(r\d)\/(approve\/)?$/);
      if (match && method === "GET") return [200, records[match[1]]];
      if (match && match[2] && match[1] === "r2") return [409, { code: "research_client_state_conflict", detail: "Only a pending access request can be approved." }];
      if (match && match[2]) {
        records.r1 = { ...records.r1, status: "approved", reviewed_at: "2026-11-19T01:00:00Z", reviewed_by: { id: "a", display_name: "Admin" },
          granted_scopes: ["ecosystems:read", "mpas:read", "ordinances:read"], claim_lifetime_days: 1, token_lifetime_days: 3,
          claim: { state: "active", expires_at: "2026-11-20T01:00:00Z", claimed_at: null, invalidated_at: null, claims_issued: 1 }, claim_email: "sent" };
        void body;
        return [200, { request: records.r1, email_sent: true }];
      }
      if (path === "/admin/research-targets/") {
        const dataset = url.searchParams.get("dataset");
        if (dataset === "ordinances:read") {
          const linked = url.searchParams.get("linked_mpa");
          const rows = linked ? ORDINANCES.slice(0, 1) : ORDINANCES;
          return [200, { count: rows.length, next: null, previous: null, results: rows.map((row) => ({ ...row, linked_mpa_ids: [] })) }];
        }
        const rows = MPAS.slice(0, 5).map((row) => ({ id: row.id, name: row.name, mpa_type: row.mpa_type, barangay: row.barangay, status: "active", archived: false }));
        return [200, { count: rows.length, next: null, previous: null, results: rows }];
      }
      return undefined;
    });
    const page = await context.newPage();
    await page.goto(`${base}/dashboard/research-data-requests/r1`);
    const dialog = page.getByRole("dialog", { name: "Request from Dr. Reef" });
    await dialog.locator("[data-request-items]").waitFor();
    assert.equal(await dialog.locator("b").count(), 0, "researcher text is not HTML");
    assert.equal(await dialog.locator("[data-assisted-description]").innerText(), TOKEN_LIKE_TEXT);
    await dialog.locator("[data-target-unavailable]").first().waitFor();
    await dialog.getByText("Requested duration").waitFor();

    await dialog.getByRole("button", { name: "Approve…" }).click();
    const mpas = dialog.locator('[data-decision-panel="mpas:read"]');
    assert.equal(await mpas.getByRole("checkbox").count(), 2, "only the researcher's picks can be kept");
    await mpas.getByRole("checkbox", { name: /MPA 02/ }).uncheck();
    const eco = dialog.locator('[data-decision-panel="ecosystems:read"]');
    await eco.getByRole("radio", { name: "Only specific records" }).check();
    await eco.getByRole("checkbox", { name: /^MPA 03/ }).check();
    const ord = dialog.locator('[data-decision-panel="ordinances:read"]');
    await ord.locator("[data-linked-mpa-finder] summary").click();
    await ord.locator("[data-linked-mpa-finder]").getByRole("radio", { name: /^MPA 04/ }).check();
    await ord.getByRole("checkbox", { name: /ORD-1/ }).waitFor();
    assert.ok(calls.some((call) => call.path === "/admin/research-targets/" && call.query.includes(`linked_mpa=${uuid(4)}`)), "any MPA can be the linked filter");
    await ord.getByRole("button", { name: "MPA 01" }).click();
    await ord.getByRole("checkbox", { name: /ORD-1/ }).check();
    await dialog.getByRole("button", { name: "Review decision" }).click();
    await ord.getByText("Explain how the matched records fit the researcher's description.").waitFor();
    await ord.getByLabel("Matching note").fill("Matched by MPA 01's establishing ordinance");
    await dialog.getByRole("button", { name: "Review decision" }).click();
    const summary = dialog.locator("[data-approval-summary]");
    await summary.waitFor();
    assert.match(await summary.locator('[data-summary-item="mpas:read"]').innerText(), /1 of 2 selected record/);
    assert.match(await summary.locator('[data-summary-item="ecosystems:read"]').innerText(), /narrowed from all/);
    assert.match(await summary.locator('[data-summary-item="ordinances:read"]').innerText(), /researcher must confirm/);
    await summary.getByText("must be accepted by the researcher").waitFor();
    const findings = newFindings(await scanAccessibility(page), []);
    assert.deepEqual(findings, [], JSON.stringify(findings));
    await dialog.getByRole("button", { name: "Approve and email claim link" }).click();
    await dialog.getByText("Approved. A one-time claim link was emailed to the researcher.").waitFor();
    const approve = calls.find((call) => call.path === "/admin/research-access-requests/r1/approve/")!;
    assert.deepEqual(approve.body, {
      items: [
        { request_item_id: "item-mpas", decision: "approved", target_mode: "selected", target_ids: [uuid(1)] },
        { request_item_id: "item-eco", decision: "approved", target_mode: "selected", target_ids: [uuid(3)] },
        { request_item_id: "item-ord", decision: "approved", target_mode: "selected", target_ids: [], matched_target_ids: [uuid(901)], resolution_note: "Matched by MPA 01's establishing ordinance" },
      ],
      claim_lifetime_days: 1,
      token_lifetime_days: 3,
    });
    assert.ok(calls.some((call) => call.path === "/admin/research-targets/" && call.query.includes("linked_mpa=")), "relationship-aware ordinance search used");

    // Concurrent review: 409 is explained and the dialog stays usable.
    await page.goto(`${base}/dashboard/research-data-requests/r2`);
    const second = page.getByRole("dialog", { name: "Request from Dr. Second" });
    await second.getByRole("button", { name: "Approve…" }).click();
    await second.locator('[data-decision-panel="ordinances:read"]').getByRole("radio", { name: "Reject this dataset" }).check();
    await second.getByRole("button", { name: "Review decision" }).click();
    await second.getByRole("button", { name: "Approve and email claim link" }).click();
    await second.getByText("already reviewed, possibly by another administrator", { exact: false }).waitFor();
  } finally {
    await browser?.close();
    await vite.close();
  }
});

// ---------------------------------------------------------------------- claim confirmation
const PREVIEW = {
  confirmation_required: true, token_lifetime_days: 3, claim_expires_at: "2026-11-20T00:00:00Z",
  datasets: [
    { scope: "mpas:read", target_kind: "mpa", target_mode: "selected", targets: [{ id: uuid(1), label: "MPA 01", source: "selected_by_you" }] },
    { scope: "ordinances:read", target_kind: "ordinance", target_mode: "selected", targets: [{ id: uuid(901), label: "ORD-1 — Sabang Reef Sanctuary", source: "matched_by_admin" }] },
  ],
};

test("claim page previews matched records, never redeems on load, and accepts or declines explicitly", { timeout: 180_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    for (const choice of ["accept", "decline"] as const) {
      const context = await newContext(browser);
      const calls = await route(context, (path) => {
        if (path === "/public/research-access/claims/preview/") return [200, PREVIEW];
        if (path === "/public/research-access/claims/redeem/") {
          return [200, { credential: TOKEN, client: { name: "Dr. Reef", organization: "PSU", scopes: ["mpas:read", "ordinances:read"], token_prefix: "ba9876543210", expires_at: "2026-11-23T00:00:00Z" } }];
        }
        if (path === "/public/research-access/claims/decline/") return [200, { status: "declined" }];
        return undefined;
      });
      const page = await context.newPage();
      await page.goto(`${base}/research/claim#${CLAIM}`);
      const preview = page.locator("[data-claim-preview]");
      await preview.waitFor();
      assert.equal(await preview.locator('[data-preview-target="matched_by_admin"]').innerText().then((text) => /Matched by an administrator/.test(text)), true);
      assert.equal(await preview.locator('[data-preview-target="selected_by_you"]').innerText().then((text) => /Selected by you/.test(text)), true);
      assert.equal(await page.getByRole("button", { name: "Claim my access", exact: true }).count(), 0, "plain claim is not offered when matches need a decision");
      await page.waitForTimeout(300);
      assert.equal(calls.filter((call) => call.path.endsWith("/redeem/")).length, 0, "nothing redeems on load");
      assert.deepEqual(calls.find((call) => call.path.endsWith("/preview/"))?.body, { claim: CLAIM });
      assert.equal((new URL(page.url()).pathname + new URL(page.url()).search).includes("ppcc_"), false, "never in the path or query (only the fragment, which no server receives)");
      if (choice === "accept") await assertNoAxeFindings(page, "claim preview with accept/decline");
      if (choice === "accept") {
        await page.getByRole("button", { name: "Accept matched records and claim my access" }).click();
        await page.getByText("Copy your API token now.", { exact: false }).waitFor();
        assert.deepEqual(calls.find((call) => call.path.endsWith("/redeem/"))?.body, { claim: CLAIM, accept_matched_targets: true });
      } else {
        await page.getByRole("button", { name: "Decline matched records" }).click();
        const confirm = page.getByRole("alertdialog", { name: "Decline the matched records?" });
        await confirm.getByRole("button", { name: "Decline matched records" }).click();
        await page.getByRole("heading", { name: "Matched records declined" }).waitFor();
        assert.deepEqual(calls.find((call) => call.path.endsWith("/decline/"))?.body, { claim: CLAIM });
        assert.equal(calls.filter((call) => call.path.endsWith("/redeem/")).length, 0, "no credential after a decline");
        assert.equal((await page.content()).includes(CLAIM), false);
      }
      await context.close();
    }
  } finally {
    await browser?.close();
    await vite.close();
  }
});

// ---------------------------------------------------------------------- direct issue + item revoke + settings
test("Admin issues a credential for specific records, revokes one dataset, and controls catalog disclosure", { timeout: 220_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await newContext(browser, { admin: true });
    const created: Dto = {
      id: "cl-new", name: "Reef Lab", organization: "PSU", contact_email: "lab@example.invalid", purpose: TOKEN_LIKE_TEXT, status: "active", effective_status: "active",
      token_prefix: "ab12ab12ab12", scopes: ["mpas:read", "ordinances:read"], created_at: "2026-11-19T00:00:00Z", created_by: { id: "a", display_name: "Admin" },
      expires_at: null, last_used_at: null, revoked_at: null, revoked_by: null, revocation_reason: null, rotated_from_client_id: null, rotated_to_client_id: null,
    };
    const grant = {
      id: "grant-1", researcher_confirmation: "not_required", researcher_responded_at: null, revoked_at: null, request_id: null,
      items: [
        { id: "gi-mpas", scope: "mpas:read", target_kind: "mpa", target_mode: "selected", revoked_at: null as string | null, targets: [{ id: uuid(2), label: "MPA 02", origin: "admin_issued" }] },
        { id: "gi-ord", scope: "ordinances:read", target_kind: "ordinance", target_mode: "all", revoked_at: null as string | null, targets: [] },
      ],
    };
    let settings: Dto = {
      systemInformation: { name: "MPA", organization: "Org", description: "d", contactEmail: "a@example.test", contactPhone: "1", version: "1.0" },
      map: { defaultBasemap: "street", defaultCenter: { lat: 9.74, lng: 118.74 }, defaultZoom: 11, coordinateSystem: "WGS84", areaUnit: "hectares" },
      publicMap: { defaultBasemap: "street", showEcosystemLayer: true, showMpaInformation: true, showOrdinanceInformation: true, showConservationOverview: true },
      effectiveness: { enabledFrequencies: ["Monthly", "Quarterly", "Semi-Annual", "Annual"], showAssessmentDates: true, notifyOnReturnedAssessment: true },
      notifications: { boundaryRequests: true, ordinanceRequests: true, returnedAssessments: true, approvalEvents: true },
      researchCatalog: { enabled: true, listMpas: true, listOrdinances: false },
    };
    const clients: Dto[] = [];
    const calls = await route(context, (path, url, method, body) => {
      if (path === "/admin/research-api-clients/" && method === "GET") return [200, { count: clients.length, next: null, previous: null, results: clients }];
      if (path === "/admin/research-api-clients/" && method === "POST") { clients.unshift(created); return [201, { client: { ...created, grant }, credential: TOKEN }]; }
      if (path === "/admin/research-api-clients/cl-new/" && method === "GET") return [200, { ...created, grant }];
      if (path === "/admin/research-grants/grant-1/items/gi-mpas/revoke/") {
        grant.items[0].revoked_at = "2026-11-19T02:00:00Z";
        return [200, { id: "gi-mpas", grant_id: "grant-1", scope: "mpas:read", revoked_at: "2026-11-19T02:00:00Z", revocation_reason: (body as Dto).reason }];
      }
      if (path === "/admin/research-targets/") {
        const rows = MPAS.slice(0, 4).map((row) => ({ id: row.id, name: row.name, mpa_type: row.mpa_type, barangay: row.barangay, status: "active", archived: false }));
        return [200, { count: rows.length, next: null, previous: null, results: rows }];
      }
      if (path === "/system-settings/" && method === "GET") return [200, settings];
      if (path === "/system-settings/" && method === "PATCH") { settings = { ...settings, ...(body as Dto) }; return [200, settings]; }
      void url;
      return undefined;
    });
    const page = await context.newPage();
    await page.goto(`${base}/dashboard/research-api-access`);
    await page.getByRole("button", { name: "Create Research Client" }).first().click();
    const create = page.getByRole("dialog", { name: "Create Research Client" });
    await create.getByLabel("Client name").fill("Reef Lab");
    await create.getByLabel("Organization").fill("PSU");
    await create.getByLabel("Contact email").fill("lab@example.invalid");
    await create.getByLabel("Purpose").fill(TOKEN_LIKE_TEXT);
    await create.getByRole("checkbox", { name: "MPA records" }).check();
    await create.getByRole("checkbox", { name: "Ordinances" }).check();
    await create.locator('[data-direct-item="mpas:read"]').getByRole("radio", { name: "Specific records" }).check();
    await create.getByRole("button", { name: "Generate Key" }).click();
    await create.getByText("MPA records: select at least one record.").waitFor();
    await create.getByText("Ordinances: choose all eligible records or specific records.").waitFor();
    await create.locator('[data-direct-item="mpas:read"]').getByRole("checkbox", { name: /^MPA 02/ }).check();
    await assertNoAxeFindings(page, "direct-issue dialog with an open target picker");
    await create.locator('[data-direct-item="ordinances:read"]').getByRole("radio", { name: "All eligible records" }).check();
    await create.getByRole("button", { name: "Generate Key" }).click();
    await page.getByRole("dialog", { name: "Research credential created" }).getByRole("button", { name: "Done" }).click();
    const post = calls.find((call) => call.path === "/admin/research-api-clients/" && call.method === "POST")!;
    assert.deepEqual(post.body?.items, [
      { scope: "mpas:read", target_mode: "selected", target_ids: [uuid(2)] },
      { scope: "ordinances:read", target_mode: "all" },
    ]);

    await page.locator('[data-research-client="cl-new"]').getByRole("button", { name: "View" }).first().click();
    const detail = page.getByRole("dialog", { name: "Reef Lab" });
    const mpaItem = detail.locator('[data-grant-item="mpas:read"]');
    await mpaItem.getByText("MPA 02 (admin issued)").waitFor();
    await assertNoAxeFindings(page, "credential detail with the grant");
    await mpaItem.getByRole("button", { name: "Revoke dataset…" }).click();
    const revoke = page.getByRole("alertdialog", { name: "Revoke MPA records?" });
    await revoke.getByRole("button", { name: "Revoke dataset" }).click();
    await revoke.getByText("A revocation reason is required.").waitFor();
    await revoke.getByLabel("Reason").fill("Study scope narrowed");
    await revoke.getByRole("button", { name: "Revoke dataset" }).click();
    await mpaItem.locator("[data-grant-item-revoked]").waitFor();
    assert.deepEqual(calls.find((call) => call.path.endsWith("/items/gi-mpas/revoke/"))?.body, { reason: "Study scope narrowed" });
    assert.equal(await detail.locator('[data-grant-item="ordinances:read"]').getByRole("button", { name: "Revoke dataset…" }).count(), 1, "other datasets stay usable");
    await page.keyboard.press("Escape");

    // Catalog settings: off by default, warning on enable, saved through the audited settings API.
    const loaded = page.waitForResponse((response) => response.url().endsWith("/system-settings/") && response.request().method() === "GET");
    await page.goto(`${base}/dashboard/system-settings`);
    await loaded; // the page replaces its initial cached settings when this arrives
    await page.waitForLoadState("networkidle"); // the layout and the page both refresh settings; let both land first
    const ordinanceToggle = page.getByRole("switch", { name: "List ordinances in the catalog" });
    await ordinanceToggle.waitFor();
    assert.equal(await ordinanceToggle.getAttribute("aria-checked"), "false");
    assert.equal(await page.locator("[data-ordinance-disclosure-warning]").count(), 0);
    // A real pointer click once the section's reveal animation has finished (a click while it is
    // still moving can miss), then keyboard operation (focus + Space) both ways.
    await ordinanceToggle.scrollIntoViewIfNeeded();
    await animationsSettled(page);
    await ordinanceToggle.click();
    assert.equal(await ordinanceToggle.getAttribute("aria-checked"), "true", "pointer click toggles the switch");
    await ordinanceToggle.focus();
    await page.keyboard.press("Space");
    assert.equal(await ordinanceToggle.getAttribute("aria-checked"), "false");
    await page.keyboard.press("Space");
    assert.equal(await ordinanceToggle.getAttribute("aria-checked"), "true");
    await page.locator("[data-ordinance-disclosure-warning]").getByText("numbers and titles", { exact: false }).waitFor();
    await assertNoAxeFindings(page, "settings with the disclosure warning");
    const saved = page.waitForRequest((request) => request.url().endsWith("/system-settings/") && request.method() === "PATCH");
    await page.getByRole("button", { name: "Save Changes" }).click();
    const patchBody = (await saved).postDataJSON() as Dto;
    assert.deepEqual(patchBody.researchCatalog, { enabled: true, listMpas: true, listOrdinances: true });
    assert.ok(calls.some((call) => call.path === "/system-settings/" && call.method === "PATCH"));
  } finally {
    await browser?.close();
    await vite.close();
  }
});


// ---------------------------------------------------------------------- phone width, both roles, pickers open
test("phone width: researcher picker (catalog on) and Admin decision panel fit without horizontal scrolling and pass axe", { timeout: 200_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const researcher = await newContext(browser, { theme: "dark", width: 390 });
    await route(researcher, (path, url) => {
      if (path === "/public/research-access/catalog/" && !url.searchParams.get("dataset")) {
        return [200, { datasets: [{ scope: "mpas:read", target_kind: "mpa", direct_selection: true, target_modes: ["selected", "assisted", "all"] }] }];
      }
      if (path === "/public/research-access/catalog/") return [200, { dataset: "mpas:read", target_kind: "mpa", ...pageOf(MPAS, url) }];
      return undefined;
    });
    const page = await researcher.newPage();
    await page.goto(`${base}/researchers/request`);
    await page.getByRole("checkbox", { name: /MPA Records/ }).check();
    const mpas = page.locator('[data-item-editor="mpas:read"]');
    await mpas.getByRole("radio", { name: /^Several records/ }).check();
    await mpas.getByRole("checkbox", { name: /^MPA 01/ }).check();
    await mpas.getByRole("checkbox", { name: /^MPA 02/ }).check();
    await noHorizontalOverflow(page);
    await assertNoAxeFindings(page, "researcher picker at 390px (dark)");
    await researcher.close();

    const admin = await newContext(browser, { theme: "dark", width: 390, admin: true });
    await route(admin, (path, url) => {
      if (path === "/admin/research-access-requests/" ) return [200, { count: 0, next: null, previous: null, results: [] }];
      if (path === "/admin/research-access-requests/r1/") return [200, reviewDto("r1")];
      if (path === "/admin/research-targets/") {
        const ordinances = url.searchParams.get("dataset") === "ordinances:read";
        const rows = ordinances
          ? ORDINANCES.map((row) => ({ ...row, linked_mpa_ids: [] }))
          : MPAS.slice(0, 5).map((row) => ({ id: row.id, name: row.name, mpa_type: row.mpa_type, barangay: row.barangay, status: "active", archived: false }));
        return [200, { count: rows.length, next: null, previous: null, results: rows }];
      }
      return undefined;
    });
    const adminPage = await admin.newPage();
    await adminPage.goto(`${base}/dashboard/research-data-requests/r1`);
    const dialog = adminPage.getByRole("dialog", { name: "Request from Dr. Reef" });
    await dialog.getByRole("button", { name: "Approve…" }).click();
    const ord = dialog.locator('[data-decision-panel="ordinances:read"]');
    await ord.locator("[data-linked-mpa-finder] summary").click();
    await ord.locator("[data-linked-mpa-finder]").getByRole("radio", { name: /^MPA 03/ }).waitFor();
    await noHorizontalOverflow(adminPage);
    await assertNoAxeFindings(adminPage, "Admin decision panel at 390px (dark)");
    await admin.close();
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("claim page: a preview that reports an invalid claim shows the generic invalid state and redeems nothing", { timeout: 120_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await newContext(browser);
    const calls = await route(context, (path) => {
      if (path === "/public/research-access/claims/preview/") return [400, { detail: "Invalid or expired claim.", code: "claim_invalid" }];
      return undefined;
    });
    const page = await context.newPage();
    await page.goto(`${base}/research/claim#${CLAIM}`);
    await page.getByText("Invalid or expired claim.", { exact: false }).waitFor();
    assert.equal(await page.getByRole("button", { name: /claim my access/i }).count(), 0);
    assert.equal(calls.filter((call) => call.path.endsWith("/redeem/")).length, 0);
    assert.equal((await page.content()).includes(CLAIM), false);
  } finally {
    await browser?.close();
    await vite.close();
  }
});
