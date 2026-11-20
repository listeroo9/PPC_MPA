import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

const ADMIN_BASE = "/api/v1/admin/research-api-clients/";
const FIRST_SECRET = `ppcr_aaaaaaaaaaaa_${"F".repeat(43)}`;
const ROTATED_SECRET = `ppcr_bbbbbbbbbbbb_${"R".repeat(43)}`;

function client(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: `Client ${id}`,
    organization: "Palawan State University",
    contact_email: "lab@example.invalid",
    purpose: "Reef study",
    status: "active",
    effective_status: "active",
    token_prefix: id.padEnd(12, "0").slice(0, 12),
    scopes: ["mpas:read"],
    created_at: "2026-11-01T00:00:00Z",
    created_by: { id: "admin-b", display_name: "Admin B" },
    expires_at: null,
    last_used_at: null,
    revoked_at: null,
    revoked_by: null,
    revocation_reason: null,
    rotated_from_client_id: null,
    rotated_to_client_id: null,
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

interface MockOptions {
  role: "Admin" | "Staff";
  failList?: boolean;
}

async function openPage(browser: Browser, base: string, options: MockOptions) {
  const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  await seedAuthenticatedSession(context, "research-page-test-refresh");
  const page = await context.newPage();
  const adminCalls: Array<{ method: string; path: string; body: unknown }> = [];
  const clients: Array<Record<string, unknown>> = [
    client("active01", { name: "Active Lab", scopes: ["mpas:read", "spatial:read"], last_used_at: "2026-11-05T00:00:00Z" }),
    client("expired1", { name: "Expired Lab", effective_status: "expired", expires_at: "2026-11-02T00:00:00Z" }),
    client("revoked1", { name: "Revoked Lab", status: "revoked", effective_status: "revoked", revoked_at: "2026-11-03T00:00:00Z", revocation_reason: "Study ended" }),
  ];

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    let status = 200;
    let body: unknown = { detail: "Not found." };

    if (pathname.endsWith("/auth/refresh/")) {
      body = { access: "research-page-test-access", refresh: "research-page-test-refresh" };
    } else if (pathname.endsWith("/auth/me/")) {
      body = { id: "user-1", email: "user@example.test", name: `Test ${options.role}`, role: options.role, status: "active", mustChangePassword: false };
    } else if (pathname.startsWith(ADMIN_BASE)) {
      const payload = request.postData() ? JSON.parse(request.postData()!) : undefined;
      adminCalls.push({ method, path: pathname, body: payload });
      const rest = pathname.slice(ADMIN_BASE.length).split("/").filter(Boolean);
      if (options.failList && method === "GET" && rest.length === 0) {
        status = 500;
        body = { detail: "A server error occurred." };
      } else if (rest.length === 0 && method === "GET") {
        body = { count: clients.length, next: null, previous: null, results: clients };
      } else if (rest.length === 1 && method === "GET") {
        const found = clients.find((item) => item.id === rest[0]);
        if (found) {
          body = {
            ...found,
            grant: {
              id: `grant-${found.id}`, researcher_confirmation: "not_required", researcher_responded_at: null, revoked_at: null, request_id: null,
              items: (found.scopes as string[]).map((scope) => ({ id: `item-${scope}`, scope, target_kind: scope === "ordinances:read" ? "ordinance" : "mpa", target_mode: "all", revoked_at: null, targets: [] })),
            },
          };
        } else status = 404;
      } else if (rest.length === 0 && method === "POST") {
        const created = client("created1", { name: payload.name, scopes: (payload.items as Array<{ scope: string }>).map((item) => item.scope), created_at: "2026-11-08T00:00:00Z" });
        clients.unshift(created);
        status = 201;
        body = { client: created, credential: FIRST_SECRET };
      } else if (rest[1] === "rotate") {
        const index = clients.findIndex((item) => item.id === rest[0]);
        const existing = clients[index] as Record<string, unknown>;
        const previous: Record<string, unknown> = { ...existing, status: "revoked", effective_status: "revoked", rotated_to_client_id: "rotated1" };
        const next = client("rotated1", { name: previous.name, scopes: previous.scopes, rotated_from_client_id: previous.id });
        clients[index] = previous;
        clients.unshift(next);
        status = 201;
        body = { client: next, previous_client: previous, credential: ROTATED_SECRET };
      } else if (rest[1] === "revoke") {
        const index = clients.findIndex((item) => item.id === rest[0]);
        clients[index] = { ...clients[index], status: "revoked", effective_status: "revoked", revoked_at: "2026-11-08T01:00:00Z", revocation_reason: payload.reason };
        body = clients[index];
      } else if (rest[1] === "access-logs") {
        body = { count: 2, next: null, previous: null, results: [
          { id: "log-2", requested_at: "2026-11-07T10:00:00Z", method: "GET", path: "/api/v1/research/mpas/", status_code: 200, scope: "mpas:read", result_count: 12, ip_address: "10.0.0.9", user_agent: "QGIS/3.34" },
          { id: "log-1", requested_at: "2026-11-07T09:00:00Z", method: "GET", path: "/api/v1/research/spatial/", status_code: 403, scope: "spatial:read", result_count: null, ip_address: "10.0.0.9", user_agent: "python-requests" },
        ] };
      }
    } else {
      status = 404;
    }
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  return { page, context, adminCalls };
}

/**
 * Secondary row actions (Access logs, Rotate, Revoke) live in the row's overflow menu. Opens it and returns the item.
 * Callers that only inspect the item press Escape afterwards.
 */
async function menuItem(page: Page, clientId: string, name: string) {
  await page.getByRole("menu").waitFor({ state: "detached" }).catch(() => undefined);
  await page.locator(`[data-research-client="${clientId}"]`).getByRole("button", { name: /^More actions for/ }).click();
  // Ready = a user could act on the menu: open, focus inside it, its open animation finished, and a frame painted since. Radix mounts the content
  // first and registers the dismissable layer (Escape handling) in effects a task or two later; measured: an Escape dispatched in the same task as the
  // menu entering the DOM is ignored 15 of 15 times, one a millisecond later 0 of 15. A real key press can only fall in that gap by accident, so the helper
  // waits for the state a person is in instead of racing the first item's existence.
  await page.getByRole("menu").waitFor();
  await page.waitForFunction(() => {
    const menu = document.querySelector<HTMLElement>("[role=menu][data-state=open]");
    return Boolean(menu && menu.contains(document.activeElement) && menu.getAnimations().every((animation) => animation.playState === "finished"));
  });
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  return page.getByRole("menuitem", { name });
}

async function menuItemDisabled(page: Page, clientId: string, name: string): Promise<boolean> {
  const item = await menuItem(page, clientId, name);
  const disabled = (await item.getAttribute("aria-disabled")) === "true" || (await item.getAttribute("data-disabled")) !== null;
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "detached" }); // let the closing animation finish before the next menu opens
  return disabled;
}

async function storageAndUrlContain(page: Page, secret: string): Promise<boolean> {
  return page.evaluate((value) => {
    const all = [
      window.location.href,
      ...Object.keys(localStorage).map((key) => `${key}=${localStorage.getItem(key)}`),
      ...Object.keys(sessionStorage).map((key) => `${key}=${sessionStorage.getItem(key)}`),
    ].join("\n");
    return all.includes(value);
  }, secret);
}

test("Admin manages research credentials with one-time secret reveal", { timeout: 120_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const { page, adminCalls } = await openPage(browser, base, { role: "Admin" });
    await page.goto(`${base}/dashboard/research-api-access`);

    // Navigation + list
    await page.getByRole("link", { name: "Research API Access" }).waitFor();
    await page.getByRole("heading", { name: "Research API Access" }).waitFor();
    await page.getByText("Manage read-only credentials for approved external research clients.").waitFor();
    const table = page.getByRole("table", { name: "Research API clients" });
    await table.getByText("Active Lab").waitFor();
    assert.equal(await page.locator('[data-research-client="active01"] [data-research-status]').innerText(), "Active");
    assert.equal(await page.locator('[data-research-client="expired1"] [data-research-status]').innerText(), "Expired");
    assert.equal(await page.locator('[data-research-client="revoked1"] [data-research-status]').innerText(), "Revoked");
    await page.locator('[data-research-client="active01"]').getByText("Spatial boundaries").waitFor();
    assert.equal(await menuItemDisabled(page, "expired1", "Rotate"), true);
    assert.equal(await menuItemDisabled(page, "revoked1", "Revoke"), true);
    assert.equal(await menuItemDisabled(page, "revoked1", "Rotate"), true);
    assert.equal(await menuItemDisabled(page, "expired1", "Revoke"), false);
    assert.equal((await page.content()).includes("token_hash"), false);

    // Create: validation
    await page.getByRole("button", { name: "Create Research Client" }).click();
    const createDialog = page.getByRole("dialog", { name: "Create Research Client" });
    await createDialog.getByRole("button", { name: "Generate Key" }).click();
    const errors = createDialog.getByRole("alert");
    await errors.getByText("Client name is required.").waitFor();
    await errors.getByText("Select at least one read scope.").waitFor();
    await errors.getByText("Enter a valid contact email.").waitFor();
    assert.equal(adminCalls.filter((call) => call.method === "POST").length, 0, "invalid form must not submit");
    await createDialog.getByText(/Available: verified ecosystem records only/).waitFor();

    // Create: valid with scope selection
    await createDialog.getByLabel("Client name").fill("PSU Marine Biology Research Team");
    await createDialog.getByLabel("Organization").fill("Palawan State University");
    await createDialog.getByLabel("Contact email").fill("marinebio@example.invalid");
    await createDialog.getByLabel("Purpose").fill("Reef monitoring comparison");
    await createDialog.getByRole("checkbox", { name: "MPA records" }).check();
    await createDialog.getByRole("checkbox", { name: "Spatial boundaries" }).check();
    await createDialog.getByRole("checkbox", { name: "Ordinances" }).check();
    await createDialog.getByRole("checkbox", { name: "Ordinances" }).uncheck();
    // Phase 2C-E: every dataset needs an explicit record choice (never implicit all-record access).
    await createDialog.getByRole("button", { name: "Generate Key" }).click();
    await createDialog.getByRole("alert").getByText("MPA records: choose all eligible records or specific records.").waitFor();
    for (const scope of ["mpas:read", "spatial:read"]) {
      await createDialog.locator(`[data-direct-item="${scope}"]`).getByRole("radio", { name: "All eligible records" }).check();
    }
    await createDialog.getByRole("button", { name: "Generate Key" }).click();

    const reveal = page.getByRole("dialog", { name: "Research credential created" });
    await reveal.getByText("Copy this credential now. It will not be shown again.").waitFor();
    assert.equal(await reveal.getByLabel("Credential").inputValue(), FIRST_SECRET);
    const createCall = adminCalls.find((call) => call.method === "POST" && call.path === ADMIN_BASE);
    assert.deepEqual((createCall?.body as { items: unknown }).items, [
      { scope: "mpas:read", target_mode: "all" },
      { scope: "spatial:read", target_mode: "all" },
    ]);
    assert.equal("scopes" in (createCall?.body as object), false, "the item payload replaces the legacy scopes array");
    // Backdrop and Escape do not dismiss the reveal.
    await page.keyboard.press("Escape");
    await reveal.getByLabel("Credential").waitFor();
    await reveal.getByRole("button", { name: "Copy" }).click();
    await reveal.getByText("Copied to clipboard.").waitFor();
    assert.equal(await storageAndUrlContain(page, FIRST_SECRET), false);
    await reveal.getByRole("button", { name: "Done" }).click();
    await reveal.waitFor({ state: "detached" });
    assert.equal((await page.content()).includes(FIRST_SECRET), false, "secret must be gone after Done");
    await table.getByText("PSU Marine Biology Research Team").waitFor();
    // Viewing the client never shows the secret again.
    await page.locator('[data-research-client="created1"]').getByRole("button", { name: "View" }).click();
    const detail = page.getByRole("dialog", { name: "PSU Marine Biology Research Team" });
    await detail.getByText("ppcr_created10000_…").waitFor();
    assert.equal((await page.content()).includes(FIRST_SECRET), false);
    await detail.getByRole("button", { name: "Close" }).first().click();

    // Rotate
    await (await menuItem(page, "active01", "Rotate")).click();
    const rotateDialog = page.getByRole("alertdialog", { name: "Rotate Active Lab?" });
    await rotateDialog.getByText("The existing credential will stop working immediately. A new credential will be generated and shown once.").waitFor();
    await rotateDialog.getByRole("button", { name: "Rotate credential" }).click();
    const rotatedReveal = page.getByRole("dialog", { name: "New research credential" });
    assert.equal(await rotatedReveal.getByLabel("Credential").inputValue(), ROTATED_SECRET);
    await rotatedReveal.getByRole("button", { name: "Done" }).click();
    await rotatedReveal.waitFor({ state: "detached" });
    assert.equal((await page.content()).includes(ROTATED_SECRET), false);
    await page.locator('[data-research-client="rotated1"] [data-research-status]').getByText("Active").waitFor();
    await page.locator('[data-research-client="active01"] [data-research-status]').getByText("Revoked").waitFor();

    // Revoke requires a reason
    await (await menuItem(page, "rotated1", "Revoke")).click();
    const revokeDialog = page.getByRole("alertdialog", { name: "Revoke Active Lab?" });
    await revokeDialog.getByText("Revoking this credential immediately blocks future Research API requests.", { exact: false }).waitFor();
    await revokeDialog.getByRole("button", { name: "Revoke credential" }).click();
    await revokeDialog.getByText("A revocation reason is required.").waitFor();
    assert.equal(adminCalls.some((call) => call.path.endsWith("/revoke/")), false);
    await revokeDialog.getByLabel("Reason").fill("Live verification complete");
    await revokeDialog.getByRole("button", { name: "Revoke credential" }).click();
    await revokeDialog.waitFor({ state: "detached" });
    await page.locator('[data-research-client="rotated1"] [data-research-status]').getByText("Revoked").waitFor();
    assert.equal(await menuItemDisabled(page, "rotated1", "Revoke"), true);
    const revokeCall = adminCalls.find((call) => call.path.endsWith("/revoke/"));
    assert.deepEqual(revokeCall?.body, { reason: "Live verification complete" });

    // Access logs
    await (await menuItem(page, "expired1", "Access logs")).click();
    const logsDialog = page.getByRole("dialog", { name: "Access logs — Expired Lab" });
    const logRows = logsDialog.getByRole("table", { name: "Research API access logs" }).locator("tbody tr");
    await logRows.first().waitFor();
    assert.equal(await logRows.count(), 2);
    assert.match(await logRows.first().innerText(), /GET \/api\/v1\/research\/mpas\/[\s\S]*200[\s\S]*mpas:read[\s\S]*12/);
    assert.match(await logRows.nth(1).innerText(), /403/);

    // No secret ever reached storage or the URL.
    assert.equal(await storageAndUrlContain(page, FIRST_SECRET), false);
    assert.equal(await storageAndUrlContain(page, ROTATED_SECRET), false);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("Staff never sees Research API Access and is denied by direct URL", { timeout: 90_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const { page, adminCalls } = await openPage(browser, base, { role: "Staff" });
    await page.goto(`${base}/dashboard`);
    await page.getByRole("link", { name: "Notifications" }).first().waitFor();
    assert.equal(await page.getByRole("link", { name: "Research API Access" }).count(), 0);
    await page.goto(`${base}/dashboard/research-api-access`);
    await page.waitForURL("**/access-denied");
    assert.equal(await page.getByRole("heading", { name: "Research API Access" }).count(), 0);
    assert.equal(adminCalls.length, 0, "Staff must not trigger credential-management requests");
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("API errors render safely", { timeout: 90_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const { page } = await openPage(browser, base, { role: "Admin", failList: true });
    await page.goto(`${base}/dashboard/research-api-access`);
    const alert = page.getByRole("alert").filter({ hasText: "Unable to load research clients" });
    await alert.waitFor();
    assert.match(await alert.innerText(), /A server error occurred\./);
    assert.doesNotMatch(await alert.innerText(), /Traceback|Exception|token_hash/);
  } finally {
    await browser?.close();
    await vite.close();
  }
});
