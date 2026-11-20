import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page, type Request } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

const ADMIN_BASE = "/api/v1/admin/research-access-requests/";
const REDEEM_PATH = "/api/v1/public/research-access/claims/redeem/";
const PREVIEW_PATH = "/api/v1/public/research-access/claims/preview/";
const SECRET = `ppcc_0123456789ab_${"S".repeat(43)}`;
const TOKEN = `ppcr_ba9876543210_${"T".repeat(43)}`;

type Dto = Record<string, unknown>;

function requestDto(id: string, overrides: Dto = {}): Dto {
  return {
    id,
    requester_name: `Researcher ${id}`,
    requester_email: `${id}@example.invalid`,
    organization: "Alpha Lab",
    purpose: `Purpose for ${id}`,
    requested_scopes: ["mpas:read", "spatial:read"],
    status: "pending",
    submitted_at: "2026-11-09T00:00:00Z",
    reviewed_at: null,
    reviewed_by: null,
    granted_scopes: null,
    claim_lifetime_days: null,
    token_lifetime_days: null,
    admin_note: null,
    claim: { state: "none", expires_at: null, claimed_at: null, invalidated_at: null, claims_issued: 0 },
    credential: null,
    claim_email: "none",
    rejection_email: "none",
    ...overrides,
  };
}

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({
    configFile: resolve(process.cwd(), "vite.config.ts"),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0 },
  });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

interface AdminMock {
  role: "Admin" | "Staff";
  failEmailOn?: string; // request id whose approval email "fails"
}

async function openAdminPage(browser: Browser, options: AdminMock) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await seedAuthenticatedSession(context, "research-requests-test-refresh");
  const page = await context.newPage();
  const calls: Array<{ method: string; path: string; query: string; body: Dto | undefined }> = [];
  const records: Dto[] = [
    requestDto("pend01", { requester_name: "Alpha Pending", organization: null }),
    requestDto("pend02", { requester_name: "Beta Pending" }),
    requestDto("pend03", { requester_name: "Gamma Pending" }),
    requestDto("appr01", {
      requester_name: "Delta Approved", status: "approved", reviewed_at: "2026-11-09T01:00:00Z",
      reviewed_by: { id: "admin-1", display_name: "Admin One" }, granted_scopes: ["mpas:read"], claim_lifetime_days: 1, token_lifetime_days: 3,
      claim: { state: "active", expires_at: "2026-11-10T01:00:00Z", claimed_at: null, invalidated_at: null, claims_issued: 1 }, claim_email: "sent",
    }),
    requestDto("clmd01", {
      requester_name: "Epsilon Claimed", status: "approved", reviewed_at: "2026-11-09T01:00:00Z",
      reviewed_by: { id: "admin-1", display_name: "Admin One" }, granted_scopes: ["mpas:read", "spatial:read"], claim_lifetime_days: 3, token_lifetime_days: 7,
      claim: { state: "claimed", expires_at: "2026-11-12T01:00:00Z", claimed_at: "2026-11-09T02:00:00Z", invalidated_at: null, claims_issued: 2 }, claim_email: "sent",
      credential: { client_id: "cl-1", token_prefix: "cl0000000000", scopes: ["mpas:read", "spatial:read"], effective_status: "active", expires_at: "2026-11-16T02:00:00Z", last_used_at: null },
    }),
    requestDto("rejd01", {
      requester_name: "Zeta Rejected", status: "rejected", reviewed_at: "2026-11-09T01:00:00Z",
      reviewed_by: { id: "admin-1", display_name: "Admin One" }, admin_note: "INTERNAL out of scope", rejection_email: "sent",
    }),
  ];

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    let status = 200;
    let body: unknown = { detail: "Not found." };
    if (url.pathname.endsWith("/auth/refresh/")) {
      body = { access: "research-requests-test-access", refresh: "research-requests-test-refresh" };
    } else if (url.pathname.endsWith("/auth/me/")) {
      body = { id: "user-1", email: "user@example.test", name: `Test ${options.role}`, role: options.role, status: "active", mustChangePassword: false };
    } else if (url.pathname.startsWith(ADMIN_BASE)) {
      const payload = request.postData() ? (JSON.parse(request.postData()!) as Dto) : undefined;
      calls.push({ method, path: url.pathname, query: url.search, body: payload });
      const rest = url.pathname.slice(ADMIN_BASE.length).split("/").filter(Boolean);
      const find = (id: string) => records.find((record) => record.id === id);
      if (rest.length === 0 && method === "GET") {
        const wanted = url.searchParams.get("status");
        const search = (url.searchParams.get("search") || "").toLowerCase();
        const results = records.filter((record) => (!wanted || record.status === wanted)
          && (!search || String(record.requester_name).toLowerCase().includes(search)));
        body = { count: results.length, next: null, previous: null, results };
      } else if (rest.length === 1 && method === "GET") {
        const record = find(rest[0]);
        if (record) body = record; else status = 404;
      } else if (rest[1] === "approve") {
        const record = find(rest[0])!;
        Object.assign(record, {
          status: "approved", reviewed_at: "2026-11-09T03:00:00Z", reviewed_by: { id: "admin-1", display_name: "Admin One" },
          granted_scopes: payload?.granted_scopes, claim_lifetime_days: payload?.claim_lifetime_days, token_lifetime_days: payload?.token_lifetime_days,
          admin_note: payload?.admin_note ?? null,
          claim: { state: "active", expires_at: "2026-11-10T03:00:00Z", claimed_at: null, invalidated_at: null, claims_issued: 1 },
          claim_email: options.failEmailOn === record.id ? "failed" : "sent",
        });
        body = { request: record, email_sent: options.failEmailOn !== record.id };
      } else if (rest[1] === "reject") {
        const record = find(rest[0])!;
        Object.assign(record, { status: "rejected", reviewed_at: "2026-11-09T03:00:00Z", reviewed_by: { id: "admin-1", display_name: "Admin One" }, admin_note: payload?.admin_note, rejection_email: "sent" });
        body = { request: record, email_sent: true };
      } else if (rest[1] === "reissue-claim") {
        const record = find(rest[0])!;
        record.claim = { state: "active", expires_at: "2026-11-11T03:00:00Z", claimed_at: null, invalidated_at: null, claims_issued: 2 };
        body = { request: record, email_sent: true };
      }
    } else {
      status = 404;
    }
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  return { page, calls };
}

test("Admin reviews research data requests: list, filters, deep link, approve, reject, re-issue", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const { page, calls } = await openAdminPage(browser, { role: "Admin", failEmailOn: "pend03" });
    await page.goto(`${base}/dashboard/research-data-requests`);

    // Page + navigation (separate from Research API Access).
    await page.getByRole("heading", { name: "Research Data Requests" }).waitFor();
    assert.ok((await page.getByRole("link", { name: "Research Data Requests" }).count()) > 0);
    assert.ok((await page.getByRole("link", { name: "Research API Access" }).count()) > 0);
    const table = page.getByRole("table", { name: "Research data requests" });
    await table.getByText("Alpha Pending").waitFor();
    assert.equal(await page.locator('[data-research-request="pend01"] [data-request-status]').innerText(), "Pending");
    assert.equal(await page.locator('[data-research-request="appr01"] [data-request-status]').innerText(), "Approved");
    assert.equal(await page.locator('[data-research-request="appr01"] [data-claim-state]').innerText(), "Unclaimed (link active)");
    assert.equal(await page.locator('[data-research-request="clmd01"] [data-claim-state]').innerText(), "Claimed");
    assert.equal(await page.locator('[data-research-request="rejd01"] [data-request-status]').innerText(), "Rejected");
    await page.locator('[data-research-request="pend01"]').getByText("Independent researcher").waitFor();
    assert.equal((await page.content()).includes("ppcc_"), false);

    // Filters.
    const searchButton = page.locator("form").filter({ has: page.locator("#research-request-search") }).getByRole("button", { name: "Search" });
    await page.locator("#research-request-status-filter").selectOption("pending");
    await page.waitForFunction(() => document.querySelectorAll("[data-research-request]").length === 3);
    assert.ok(calls.some((call) => call.query.includes("status=pending")));
    await page.locator("#research-request-search").fill("beta");
    await searchButton.click();
    await page.waitForFunction(() => document.querySelectorAll("[data-research-request]").length === 1);
    assert.ok(calls.some((call) => call.query.includes("search=beta")));
    await page.locator("#research-request-search").fill("");
    await searchButton.click();
    await page.waitForFunction(() => document.querySelectorAll("[data-research-request]").length === 3);

    // Reject requires a reason and says it is not emailed.
    await page.locator('[data-research-request="pend01"]').getByRole("button", { name: "Review" }).click();
    await page.waitForURL("**/dashboard/research-data-requests/pend01");
    const dialog = page.getByRole("dialog", { name: "Request from Alpha Pending" });
    await dialog.getByText("(unverified)").waitFor();
    await dialog.getByRole("button", { name: "Reject…" }).click();
    await dialog.getByText("This note is internal and is not emailed.").waitFor();
    await dialog.getByRole("button", { name: "Reject request" }).click();
    await dialog.getByText("A rejection reason is required.").waitFor();
    assert.equal(calls.some((call) => call.path.endsWith("/reject/")), false);
    await dialog.getByLabel("Reason").fill("Not a research use");
    await dialog.getByRole("button", { name: "Reject request" }).click();
    await dialog.getByText("Rejected. The researcher was sent a generic notice.").waitFor();
    assert.deepEqual(calls.find((call) => call.path.endsWith("/reject/"))?.body, { admin_note: "Not a research use" });
    assert.equal(await dialog.getByRole("button", { name: "Re-issue claim" }).count(), 0, "rejected requests cannot be re-issued");
    assert.equal(await dialog.getByRole("button", { name: "Approve…" }).count(), 0);
    await dialog.getByRole("button", { name: "Close" }).first().click();
    await page.waitForURL("**/dashboard/research-data-requests");

    // Approve: presets default to 1 / 3, only requested scopes are offered, at least one is required.
    await page.locator('[data-research-request="pend02"]').getByRole("button", { name: "Review" }).click();
    const approveDialog = page.getByRole("dialog", { name: "Request from Beta Pending" });
    await approveDialog.getByRole("button", { name: "Approve…" }).click();
    assert.equal(await approveDialog.getByLabel("Claim link valid for").inputValue(), "1");
    assert.equal(await approveDialog.getByLabel("API token valid for").inputValue(), "3");
    assert.deepEqual(await approveDialog.getByLabel("Claim link valid for").locator("option").allInnerTexts(), ["1 day (default)", "3 days", "7 days"]);
    assert.deepEqual(await approveDialog.getByLabel("API token valid for").locator("option").allInnerTexts(), ["1 day", "3 days (default)", "7 days", "14 days", "30 days"]);
    assert.equal(await approveDialog.getByRole("checkbox", { name: "MPA records" }).isChecked(), true);
    assert.equal(await approveDialog.getByRole("checkbox", { name: "Ordinances" }).count(), 0, "scopes that were not requested cannot be granted");
    await approveDialog.getByText("The token lifetime starts when the researcher claims").waitFor();
    await approveDialog.getByRole("checkbox", { name: "MPA records" }).uncheck();
    await approveDialog.getByRole("checkbox", { name: "Spatial boundaries" }).uncheck();
    await approveDialog.getByRole("button", { name: "Approve and email claim link" }).click();
    await approveDialog.getByText("Select at least one scope to grant.").waitFor();
    assert.equal(calls.some((call) => call.path.endsWith("/approve/")), false);
    await approveDialog.getByRole("checkbox", { name: "Spatial boundaries" }).check();
    await approveDialog.getByLabel("Claim link valid for").selectOption("3");
    await approveDialog.getByLabel("API token valid for").selectOption("14");
    await approveDialog.getByRole("button", { name: "Approve and email claim link" }).click();
    await approveDialog.getByText("Approved. A one-time claim link was emailed to the researcher.").waitFor();
    assert.deepEqual(calls.find((call) => call.path.endsWith("/pend02/approve/"))?.body, {
      granted_scopes: ["spatial:read"], claim_lifetime_days: 3, token_lifetime_days: 14,
    });
    await approveDialog.getByText("Unclaimed (link active)").first().waitFor();
    await approveDialog.getByText("starts when claimed").waitFor();

    // Re-issue only for approved + unclaimed; confirmation explains the old link dies.
    await approveDialog.getByRole("button", { name: "Re-issue claim" }).click();
    const confirm = page.getByRole("alertdialog", { name: "Re-issue claim link?" });
    await confirm.getByText("The previous link stops working immediately.").waitFor();
    await confirm.getByRole("button", { name: "Re-issue claim" }).click();
    await approveDialog.getByText("A new claim link was emailed. The previous link no longer works.").waitFor();
    await approveDialog.getByText("2 links issued (older ones no longer work)").waitFor();
    assert.ok(calls.some((call) => call.path.endsWith("/pend02/reissue-claim/") && call.method === "POST"));
    await approveDialog.getByRole("button", { name: "Close" }).first().click();

    // Approval whose email could not be delivered shows a warning with the retry path.
    await page.locator('[data-research-request="pend03"]').getByRole("button", { name: "Review" }).click();
    const failDialog = page.getByRole("dialog", { name: "Request from Gamma Pending" });
    await failDialog.getByRole("button", { name: "Approve…" }).click();
    await failDialog.getByRole("button", { name: "Approve and email claim link" }).click();
    const warning = failDialog.locator('[data-notice="warning"]');
    await warning.waitFor();
    assert.match(await warning.innerText(), /email could not be delivered\. Use Re-issue claim to retry/);
    await failDialog.getByText("Claim email: failed").waitFor();
    await failDialog.getByRole("button", { name: "Close" }).first().click();

    // Deep link (as sent in the Admin email) opens a claimed request: credential state, no re-issue, no secrets.
    await page.goto(`${base}/dashboard/research-data-requests/clmd01`);
    const claimed = page.getByRole("dialog", { name: "Request from Epsilon Claimed" });
    await claimed.getByText("ppcr_cl0000000000_…").waitFor();
    assert.equal(await claimed.locator("[data-credential-status]").innerText(), "Active");
    await claimed.getByText("Revoke or rotate it in Research API Access.").waitFor();
    assert.equal(await claimed.getByRole("button", { name: "Re-issue claim" }).count(), 0, "claimed requests cannot be re-issued");
    await claimed.getByText("2 links issued (older ones no longer work)").waitFor();
    const content = await page.content();
    for (const secretish of ["ppcc_", "claim_hash", "token_hash"]) assert.equal(content.includes(secretish), false, secretish);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("Staff never sees Research Data Requests and is denied by direct URL", { timeout: 90_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const { page, calls } = await openAdminPage(browser, { role: "Staff" });
    await page.goto(`${base}/dashboard`);
    await page.getByRole("link", { name: "Notifications" }).first().waitFor();
    assert.equal(await page.getByRole("link", { name: "Research Data Requests" }).count(), 0);
    await page.goto(`${base}/dashboard/research-data-requests/pend01`);
    await page.waitForURL("**/access-denied");
    assert.equal(await page.getByRole("heading", { name: "Research Data Requests" }).count(), 0);
    assert.equal(calls.length, 0, "Staff must not trigger request-review calls");
  } finally {
    await browser?.close();
    await vite.close();
  }
});

interface ClaimMock {
  mode: "valid" | "invalid" | "throttle-then-valid";
}

async function openClaimPage(browser: Browser, mock: ClaimMock) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const redeemRequests: Array<{ url: string; body: Dto | undefined; hasAuth: boolean }> = [];
  let attempts = 0;
  await page.route("**/api/v1/**", async (route) => {
    const request: Request = route.request();
    const url = new URL(request.url());
    // Phase 2C-F: the claim button only appears after a successful read-only preview (no fallback). In
    // "invalid" mode the preview still succeeds and redeeming fails, as when a link expires in between.
    if (url.pathname === PREVIEW_PATH) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          confirmation_required: false, token_lifetime_days: 3, claim_expires_at: "2026-11-12T00:00:00Z",
          datasets: [{ scope: "mpas:read", target_kind: "mpa", target_mode: "all", targets: [] }],
        }),
      });
      return;
    }
    if (url.pathname === REDEEM_PATH) {
      attempts += 1;
      redeemRequests.push({
        url: request.url(),
        body: request.postData() ? (JSON.parse(request.postData()!) as Dto) : undefined,
        hasAuth: Boolean(request.headers()["authorization"]),
      });
      if (mock.mode === "invalid") {
        await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ detail: "Invalid or expired claim.", code: "claim_invalid" }) });
      } else if (mock.mode === "throttle-then-valid" && attempts === 1) {
        await route.fulfill({ status: 429, contentType: "application/json", headers: { "Retry-After": "30" }, body: JSON.stringify({ detail: "Request was throttled." }) });
      } else {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ credential: TOKEN, client: { name: "Dr. Maria Reef", organization: "Independent researcher", scopes: ["mpas:read"], token_prefix: "ba9876543210", expires_at: "2026-11-12T00:00:00Z" } }),
        });
      }
      return;
    }
    await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: "Not found." }) });
  });
  return { page, redeemRequests };
}

async function storageHolds(page: Page, needle: string): Promise<boolean> {
  return page.evaluate((value) => [
    window.location.href,
    ...Object.keys(localStorage).map((key) => `${key}=${localStorage.getItem(key)}`),
    ...Object.keys(sessionStorage).map((key) => `${key}=${sessionStorage.getItem(key)}`),
  ].join("\n").includes(value), needle);
}

test("claim page: secret stays out of the URL/history, nothing redeems on load, token is shown once", { timeout: 90_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const { page, redeemRequests } = await openClaimPage(browser, { mode: "valid" });
    await page.goto(`${base}/research/claim#${SECRET}`);
    await page.getByRole("button", { name: "Claim my access" }).waitFor();
    // The fragment is stripped from the address bar and history immediately.
    assert.equal(page.url().includes("#"), false);
    assert.equal(page.url().includes("ppcc_"), false);
    assert.equal(await page.evaluate(() => window.location.hash), "");
    assert.equal(await page.locator('meta[name="referrer"][content="no-referrer"]').count(), 1);
    // Link scanners/prefetchers that only load the page cannot consume the claim.
    await page.waitForTimeout(500);
    assert.equal(redeemRequests.length, 0, "no redemption until the researcher presses the button");
    assert.equal((await page.content()).includes(SECRET), false, "secret is never rendered");

    await page.getByRole("button", { name: "Claim my access" }).click();
    await page.getByText("Copy your API token now. It will not be shown again.").waitFor();
    assert.equal(await page.getByLabel("API token").inputValue(), TOKEN);
    assert.equal(redeemRequests.length, 1);
    assert.deepEqual(redeemRequests[0].body, { claim: SECRET }, "secret travels only in the POST body");
    assert.equal(redeemRequests[0].url.includes("ppcc_"), false);
    assert.equal(redeemRequests[0].hasAuth, false, "anonymous call sends no Authorization header");
    assert.equal(await storageHolds(page, TOKEN), false);
    assert.equal(await storageHolds(page, SECRET), false);
    await page.getByText("Mpa records", { exact: false }).count();

    await page.getByRole("button", { name: "Done" }).click();
    await page.getByText("The token can no longer be shown here.").waitFor();
    assert.equal((await page.content()).includes(TOKEN), false, "token is gone after Done");
    assert.equal(await page.getByLabel("API token").count(), 0);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("claim page: invalid claim is generic; missing fragment is explained; throttling allows a retry", { timeout: 120_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });

    const invalid = await openClaimPage(browser, { mode: "invalid" });
    await invalid.page.goto(`${base}/research/claim#${SECRET}`);
    await invalid.page.getByRole("button", { name: "Claim my access" }).click();
    const alert = invalid.page.getByRole("alert");
    await alert.waitFor();
    assert.match(await alert.innerText(), /Invalid or expired claim\./);
    assert.equal(await invalid.page.getByLabel("API token").count(), 0);
    assert.equal(await invalid.page.getByRole("button", { name: "Claim my access" }).count(), 0);

    const missing = await openClaimPage(browser, { mode: "valid" });
    await missing.page.goto(`${base}/research/claim`);
    await missing.page.getByText("This claim link is missing or incomplete.").waitFor();
    assert.equal(await missing.page.getByRole("button", { name: "Claim my access" }).count(), 0);
    await missing.page.goto(`${base}/research/claim#ppcc_not-a-real-secret`);
    await missing.page.getByText("This claim link is missing or incomplete.").waitFor();
    assert.equal(missing.redeemRequests.length, 0);

    const throttled = await openClaimPage(browser, { mode: "throttle-then-valid" });
    await throttled.page.goto(`${base}/research/claim#${SECRET}`);
    await throttled.page.getByRole("button", { name: "Claim my access" }).click();
    await throttled.page.getByRole("alert").waitFor();
    // A throttled attempt does not burn the claim: the researcher can try again.
    await throttled.page.getByRole("button", { name: "Claim my access" }).click();
    await throttled.page.getByText("Copy your API token now. It will not be shown again.").waitFor();
    assert.equal(throttled.redeemRequests.length, 2);
    assert.deepEqual(throttled.redeemRequests[1].body, { claim: SECRET });
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("claim page: the in-memory secret is cleared when the researcher leaves or finishes (same SPA session)", { timeout: 120_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    // Client-side navigation keeps the SPA (and its module memory) alive, unlike a page reload.
    const spaNavigate = (page: Page, path: string) => page.evaluate((target) => {
      window.history.pushState({}, "", target);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, path);

    // 1. Leave without redeeming, then come back to /research/claim with no fragment.
    const left = await openClaimPage(browser, { mode: "valid" });
    await left.page.goto(`${base}/research/claim#${SECRET}`);
    await left.page.getByRole("button", { name: "Claim my access" }).waitFor();
    await spaNavigate(left.page, "/login");
    await left.page.waitForFunction(() => window.location.pathname === "/login");
    await left.page.waitForTimeout(900); // longer than the grace period used to tolerate remounts
    await spaNavigate(left.page, "/research/claim");
    await left.page.getByText("This claim link is missing or incomplete.").waitFor();
    assert.equal(await left.page.getByRole("button", { name: "Claim my access" }).count(), 0, "secret must not be recoverable after leaving");
    assert.equal(left.redeemRequests.length, 0);
    assert.equal((await left.page.content()).includes(SECRET), false);

    // 2. Redeem, press Done, then come back: nothing recoverable.
    const finished = await openClaimPage(browser, { mode: "valid" });
    await finished.page.goto(`${base}/research/claim#${SECRET}`);
    await finished.page.getByRole("button", { name: "Claim my access" }).click();
    await finished.page.getByRole("button", { name: "Done" }).click();
    await finished.page.getByText("The token can no longer be shown here.").waitFor();
    await spaNavigate(finished.page, "/login");
    await finished.page.waitForFunction(() => window.location.pathname === "/login");
    await finished.page.waitForTimeout(900);
    await spaNavigate(finished.page, "/research/claim");
    await finished.page.getByText("This claim link is missing or incomplete.").waitFor();
    assert.equal(await finished.page.getByRole("button", { name: "Claim my access" }).count(), 0);
    assert.equal(finished.redeemRequests.length, 1, "only the original redemption was ever sent");
    for (const needle of [SECRET, TOKEN]) assert.equal(await storageHolds(finished.page, needle), false);

    // 3. A quick remount (StrictMode-style) must still keep the secret: the original flow still works.
    const normal = await openClaimPage(browser, { mode: "valid" });
    await normal.page.goto(`${base}/research/claim#${SECRET}`);
    await normal.page.getByRole("button", { name: "Claim my access" }).click();
    await normal.page.getByText("Copy your API token now. It will not be shown again.").waitFor();
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("claim page: a second claim link opened in the same tab (hash-only, no remount) replaces the first cleanly", { timeout: 120_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const { page, redeemRequests } = await openClaimPage(browser, { mode: "valid" });
    const SECRET_B = `ppcc_ba0123456789_${"B".repeat(43)}`;
    const SECRET_C = `ppcc_ca0123456789_${"C".repeat(43)}`;

    // A: ready, nothing redeemed. Then claim A completely so a stale result/token exists.
    await page.goto(`${base}/research/claim#${SECRET}`);
    await page.getByRole("button", { name: "Claim my access" }).waitFor();
    await page.getByRole("button", { name: "Claim my access" }).click();
    await page.getByText("Copy your API token now. It will not be shown again.").waitFor();
    assert.equal(redeemRequests.length, 1);
    await page.evaluate(() => { (window as unknown as { __noReload: boolean }).__noReload = true; });

    // B arrives as a hash-only navigation on the already-open page.
    await page.goto(`${base}/research/claim#${SECRET_B}`);
    await page.getByRole("button", { name: "Claim my access" }).waitFor();
    assert.equal(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload), true, "the SPA was not reloaded");
    assert.equal(await page.getByLabel("API token").count(), 0, "the previous token/result is gone");
    assert.equal(page.url().includes("#"), false, "fragment stripped from the URL");
    assert.equal(await page.evaluate(() => window.location.hash), "");
    assert.equal(await storageHolds(page, SECRET_B), false);
    await page.waitForTimeout(500);
    assert.equal(redeemRequests.length, 1, "nothing redeems until the button is pressed");

    // Only B is submitted when the researcher presses the button.
    await page.getByRole("button", { name: "Claim my access" }).click();
    await page.getByText("Copy your API token now. It will not be shown again.").waitFor();
    assert.equal(redeemRequests.length, 2);
    assert.deepEqual(redeemRequests[1].body, { claim: SECRET_B });
    assert.ok(redeemRequests.every((entry) => !entry.url.includes("ppcc_") && !entry.hasAuth));

    // A third link (set from inside the page) also starts fresh, and a stale secret is not reusable.
    await page.evaluate((hash) => { window.location.hash = hash; }, SECRET_C);
    await page.getByRole("button", { name: "Claim my access" }).waitFor();
    assert.equal(page.url().includes("#"), false);
    assert.equal(await page.getByLabel("API token").count(), 0);
    assert.equal(redeemRequests.length, 2, "still no automatic redemption");

    // Finishing / leaving leaves nothing behind.
    await page.getByRole("button", { name: "Claim my access" }).click();
    await page.getByText("Copy your API token now. It will not be shown again.").waitFor();
    assert.deepEqual(redeemRequests[2].body, { claim: SECRET_C });
    await page.getByRole("button", { name: "Done" }).click();
    for (const value of [SECRET, SECRET_B, SECRET_C, TOKEN]) {
      assert.equal(await storageHolds(page, value), false);
      assert.equal((await page.content()).includes(value), false);
    }
    await page.goto(`${base}/research/claim`);
    await page.getByText("This claim link is missing or incomplete.").waitFor();
  } finally {
    await browser?.close();
    await vite.close();
  }
});
