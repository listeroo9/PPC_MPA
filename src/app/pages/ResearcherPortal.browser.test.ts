import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { createServer, loadEnv, type ViteDevServer } from "vite";

const TOKEN = `ppcr_ba9876543210_${"T".repeat(43)}`;
// Same base URL the app resolves (VITE_API_BASE_URL from .env.local, else the localhost default).
const API = (loadEnv("development", process.cwd(), "VITE_").VITE_API_BASE_URL || "http://127.0.0.1:8000/api/v1").replace(/\/+$/, "");
const API_ORIGIN = new URL(API).origin;
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization,accept,content-type",
  "access-control-allow-methods": "GET,POST,OPTIONS",
};
const INCONSISTENT = "The dataset changed while it was being prepared. Please try the download again.";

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

interface Seen { url: string; auth: string | null }
interface Mock {
  /** Per-call behaviour override: return a status/body to replace the default scripted answer. */
  status: number;
  total: number;
  mutate?: (path: string, page: number, body: Record<string, unknown>) => Record<string, unknown>;
  failPage?: { path: string; page: number; once: boolean };
  scopes: Array<"mpas:read" | "spatial:read">;
  seen: Seen[];
  requestBodies: Array<{ headers: Record<string, string>; body: unknown }>;
  submitStatus: number;
}

function newMock(): Mock {
  return { status: 200, total: 250, scopes: ["mpas:read", "spatial:read"], seen: [], requestBodies: [], submitStatus: 201 };
}

function pageBody(path: string, page: number, size: number, total: number): Record<string, unknown> {
  const start = (page - 1) * size;
  const ids = Array.from({ length: Math.max(0, Math.min(size, total - start)) }, (_, i) => `id-${start + i}`);
  const next = start + size < total ? `${API}${path}?page=${page + 1}&page_size=${size}` : null;
  if (path.endsWith(".geojson")) {
    return {
      type: "FeatureCollection", numberMatched: total, numberReturned: ids.length, next, previous: null,
      features: ids.map((id) => ({ type: "Feature", id, geometry: null, properties: { n: id } })),
    };
  }
  return { count: total, next, previous: null, results: ids.map((id) => ({ id, name: id })) };
}

async function openPortal(browser: Browser, mock: Mock) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await context.addInitScript(() => {
    const w = window as unknown as { __blobs: { created: string[]; revoked: string[] } };
    w.__blobs = { created: [], revoked: [] };
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (obj: Blob | MediaSource) => { const url = create(obj); w.__blobs.created.push(url); return url; };
    URL.revokeObjectURL = (url: string) => { w.__blobs.revoked.push(url); revoke(url); };
  });
  const page = await context.newPage();
  const consoleLines: string[] = [];
  page.on("console", (message) => consoleLines.push(message.text()));
  page.on("pageerror", (error) => consoleLines.push(String(error)));
  const downloads: string[] = [];
  page.on("download", (download) => downloads.push(download.suggestedFilename()));
  const offOrigin: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith("http://127.0.0.1") && !url.startsWith(API_ORIGIN)) offOrigin.push(url);
  });
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const json = (status: number, body: unknown) => route.fulfill({ status, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(body) });
    if (url.pathname.endsWith("/public/research-access/requests/")) {
      mock.requestBodies.push({ headers: request.headers(), body: request.postDataJSON() });
      if (mock.submitStatus === 429) return json(429, { detail: "Request was throttled." });
      if (mock.submitStatus === 400) return json(400, { purpose: ["Purpose is too short."] });
      if (mock.submitStatus === 0) return route.abort();
      return json(201, { detail: "received" });
    }
    const path = url.pathname.replace(new URL(API).pathname, "");
    if (!path.startsWith("/research/mpas")) return json(404, {});
    const auth = request.headers()["authorization"] ?? null;
    mock.seen.push({ url: request.url(), auth });
    const pageNo = Number(url.searchParams.get("page") ?? "1");
    const size = Number(url.searchParams.get("page_size") ?? "25");
    const scope = path.endsWith(".geojson") ? "spatial:read" : "mpas:read";
    if (auth !== `Bearer ${TOKEN}`) return json(401, { detail: "Invalid or inactive research API credential." });
    if (mock.status !== 200) return json(mock.status, { detail: "x" });
    if (!mock.scopes.includes(scope)) return json(403, { detail: "no scope" });
    if (mock.failPage && mock.failPage.path === path && mock.failPage.page === pageNo) {
      if (mock.failPage.once) mock.failPage = undefined;
      return route.abort();
    }
    let body = pageBody(path, pageNo, size, mock.total);
    if (mock.mutate) body = mock.mutate(path, pageNo, body);
    return json(200, body);
  });
  return { page, context, consoleLines, downloads, offOrigin };
}

async function storageHolds(page: Page, needle: string): Promise<boolean> {
  return page.evaluate((value) => {
    const dump = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, history.state, location.href]);
    return dump.includes(value);
  }, needle);
}

async function readDownload(page: Page, click: () => Promise<void>) {
  const [download] = await Promise.all([page.waitForEvent("download"), click()]);
  const path = await download.path();
  const { readFile } = await import("node:fs/promises");
  return { name: download.suggestedFilename(), text: await readFile(path, "utf8") };
}

async function enterToken(page: Page, base: string, token = TOKEN) {
  await page.goto(`${base}/researchers/data`);
  await page.locator("#rd-token").fill(token);
}

test("navigation and request form: public, two datasets only, safe error handling", { timeout: 120_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page } = await openPortal(browser, mock);
    await page.goto(`${base}/`);
    await page.getByRole("button", { name: "Researcher Portal" }).first().waitFor();
    assert.ok(await page.getByRole("button", { name: "Login" }).count() >= 1, "Admin/Staff login card is unchanged");
    await page.getByRole("button", { name: "Researcher Portal" }).last().click();
    await page.waitForURL("**/researchers");
    await page.getByText("Downloading data does not use up your token.").waitFor();
    assert.equal(await page.getByRole("link", { name: /login|admin|dashboard/i }).count(), 0);
    await page.getByRole("link", { name: "Request access" }).first().click();
    await page.waitForURL("**/researchers/request");

    await page.getByText("Approval or rejection updates will be sent to this email address. Please make sure it is correct.").waitFor();
    assert.equal(await page.getByText(/unverified|not verified/i).count(), 0);
    assert.equal(await page.getByRole("checkbox").count(), 5);
    assert.equal(await page.getByRole("checkbox", { disabled: true }).count(), 3, "coming-soon datasets cannot be selected");
    assert.equal(await page.getByText(/incident/i).count(), 0);

    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByRole("alert").getByText("Please fill in").waitFor();
    await page.locator("#rr-name").fill("Dr. Test");
    await page.locator("#rr-email").fill("not-an-email");
    await page.locator("#rr-purpose").fill("Coral cover study");
    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByText("valid email address").waitFor();
    await page.locator("#rr-email").fill("dr.test@example.invalid");
    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByText("choose at least one dataset").waitFor();
    assert.equal(mock.requestBodies.length, 0, "nothing is sent until the form is valid");

    await page.getByRole("checkbox", { name: /MPA Records/ }).check();
    mock.submitStatus = 429;
    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByText("Too many requests from this network.").waitFor();
    mock.submitStatus = 400;
    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByText("Purpose is too short.").waitFor();
    mock.submitStatus = 0;
    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByText("Unable to connect.").waitFor();

    mock.submitStatus = 201;
    await page.getByRole("checkbox", { name: /Spatial Boundaries/ }).check();
    await page.getByRole("button", { name: "Send request" }).click();
    await page.getByText("Request received.").waitFor();
    const last = mock.requestBodies.at(-1)!;
    assert.deepEqual(last.body, {
      requester_name: "Dr. Test", requester_email: "dr.test@example.invalid", organization: null,
      purpose: "Coral cover study", requested_scopes: ["mpas:read", "spatial:read"],
    });
    assert.equal(last.headers["authorization"], undefined, "anonymous: no Authorization header");
    assert.equal(await page.getByText(/otp|password|account|reference|id:/i).count(), 0);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: full multi-page downloads, token never leaks, Blob URLs revoked, repeat downloads", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page, consoleLines, downloads, offOrigin } = await openPortal(browser, mock);
    await enterToken(page, base);
    assert.equal(await page.locator("#rd-token").getAttribute("type"), "password");
    assert.equal(await page.locator("form").count(), 0, "no <form> so password managers don't offer to save it");
    assert.equal(await page.locator('meta[name="referrer"][content="no-referrer"]').count(), 1);
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("Access confirmed. 250 records available.").waitFor();
    assert.equal(mock.seen[0].url, `${API}/research/mpas/?page=1&page_size=1`);

    const first = await readDownload(page, () => page.getByRole("button", { name: /Download MPA Records/ }).click());
    assert.equal(first.name, `puerto-princesa-mpa-records-${new Date().toLocaleDateString("en-CA")}.json`);
    const parsed = JSON.parse(first.text);
    assert.deepEqual([parsed.dataset, parsed.count, parsed.results.length], ["mpa-records", 250, 250]);
    await page.getByText(/Downloaded 250 records as puerto-princesa-mpa-records-/).waitFor();
    // Repeated download with the same token.
    const second = await readDownload(page, () => page.getByRole("button", { name: /Download MPA Records/ }).click());
    assert.equal(JSON.parse(second.text).count, 250);

    // Spatial boundaries.
    await page.locator("#rd-dataset").selectOption("mpa-boundaries");
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("Access confirmed. 250 boundaries available.").waitFor();
    const geo = await readDownload(page, () => page.getByRole("button", { name: /Download Spatial Boundaries/ }).click());
    assert.match(geo.name, /^puerto-princesa-mpa-boundaries-\d{4}-\d{2}-\d{2}\.geojson$/);
    const collection = JSON.parse(geo.text);
    assert.deepEqual([collection.type, collection.numberMatched, collection.numberReturned, collection.features.length], ["FeatureCollection", 250, 250, 250]);
    assert.equal("next" in collection, false);

    assert.ok(mock.seen.every((call) => call.auth === `Bearer ${TOKEN}`), "Bearer header on every research request");
    assert.ok(mock.seen.every((call) => !call.url.includes("ppcr_")), "token never in a URL");
    assert.deepEqual(offOrigin.filter((url) => !url.startsWith(API)), [], "no requests to other origins");
    const blobs = await page.evaluate(() => (window as unknown as { __blobs: { created: string[]; revoked: string[] } }).__blobs);
    assert.equal(blobs.created.length, 3);
    await page.waitForTimeout(800);
    const after = await page.evaluate(() => (window as unknown as { __blobs: { created: string[]; revoked: string[] } }).__blobs);
    assert.deepEqual([...after.revoked].sort(), [...after.created].sort(), "every Blob URL is revoked");
    assert.equal(downloads.length, 3);

    assert.equal(await storageHolds(page, TOKEN), false, "not in URL/history/storage/cookies");
    assert.equal(consoleLines.some((line) => line.includes(TOKEN)), false, "never in console output");
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: token is cleared by Finish, pagehide and SPA navigation", { timeout: 120_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const { page } = await openPortal(browser, newMock());
    await enterToken(page, base);
    await page.getByRole("button", { name: "Show" }).click();
    assert.equal(await page.locator("#rd-token").getAttribute("type"), "text");
    await page.getByRole("button", { name: "Finish and clear token" }).click();
    assert.equal(await page.locator("#rd-token").inputValue(), "");

    await page.locator("#rd-token").fill(TOKEN);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    assert.equal(await page.locator("#rd-token").inputValue(), "", "pagehide clears the token");

    await page.locator("#rd-token").fill(TOKEN);
    await page.getByRole("link", { name: "Portal", exact: true }).click();
    await page.waitForURL("**/researchers");
    await page.getByRole("link", { name: "Download data" }).first().click();
    await page.waitForURL("**/researchers/data");
    assert.equal(await page.locator("#rd-token").inputValue(), "", "coming back shows an empty field");
    await page.goBack();
    await page.goForward();
    assert.equal(await page.locator("#rd-token").inputValue(), "");
    assert.equal(await storageHolds(page, TOKEN), false);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: errors are generic; interrupted download retries with the same token", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page, downloads } = await openPortal(browser, mock);

    await enterToken(page, base, `ppcr_000000000000_${"X".repeat(43)}`);
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("This token isn't valid or is no longer active.").waitFor();
    await page.locator("#rd-token").fill(TOKEN);

    mock.scopes = ["mpas:read"];
    await page.locator("#rd-dataset").selectOption("mpa-boundaries");
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("Your approved access doesn't include this dataset.").waitFor();
    assert.equal(await page.getByRole("button", { name: /Download/ }).count(), 0);

    mock.status = 429;
    await page.locator("#rd-dataset").selectOption("mpa-records");
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("The service is busy.").waitFor();
    mock.status = 200;

    mock.total = 0;
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("no data is currently available").waitFor();
    assert.equal(await page.getByRole("button", { name: /Download MPA Records/ }).isDisabled(), true);

    // Interrupted mid-download, then retry with the same token.
    mock.total = 250;
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("Access confirmed. 250").waitFor();
    mock.failPage = { path: "/research/mpas/", page: 2, once: true };
    await page.getByRole("button", { name: /Download MPA Records/ }).click();
    await page.getByText("Couldn't reach the server.").waitFor();
    assert.equal(downloads.length, 0, "no partial file");
    const retried = await readDownload(page, () => page.getByRole("button", { name: /Download MPA Records/ }).click());
    assert.equal(JSON.parse(retried.text).count, 250);
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("data page: inconsistent datasets are blocked with no file or Blob; tampered next never receives the token", { timeout: 150_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const mock = newMock();
    const { page, downloads, offOrigin } = await openPortal(browser, mock);
    await enterToken(page, base);
    await page.getByRole("button", { name: "Check access" }).click();
    await page.getByText("Access confirmed.").waitFor();
    const blobCount = () => page.evaluate(() => (window as unknown as { __blobs: { created: string[] } }).__blobs.created.length);

    const scenarios: Array<[string, Mock["mutate"], string]> = [
      ["count changes between pages", (_p, n, body) => (n === 2 ? { ...body, count: 251 } : body), "mpa-records"],
      ["duplicate ids", (_p, n, body) => (n === 2 ? { ...body, results: (body.results as Array<{ id: string }>).map((row, i) => (i === 0 ? { ...row, id: "id-0" } : row)) } : body), "mpa-records"],
      ["count mismatch", (_p, n, body) => (n === 1 ? { ...body, count: 300 } : { ...body, count: 300 }), "mpa-records"],
      ["geojson numberMatched mismatch", (_p, _n, body) => ({ ...body, numberMatched: 999 }), "mpa-boundaries"],
      ["geojson duplicate ids", (_p, n, body) => (n === 2 ? { ...body, features: (body.features as Array<{ id: string }>).map((f, i) => (i === 0 ? { ...f, id: "id-0" } : f)) } : body), "mpa-boundaries"],
    ];
    for (const [label, mutate, dataset] of scenarios) {
      mock.mutate = undefined;
      await page.locator("#rd-dataset").selectOption(dataset);
      await page.getByRole("button", { name: "Check access" }).click();
      await page.getByRole("button", { name: /^Download / }).waitFor();
      mock.mutate = mutate;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText(INCONSISTENT).waitFor();
      assert.equal(downloads.length, 0, `${label}: no download event`);
      assert.equal(await blobCount(), 0, `${label}: no Blob created`);
    }

    // Retry succeeds once the data is consistent, with the same token.
    mock.mutate = undefined;
    await page.locator("#rd-dataset").selectOption("mpa-records");
    await page.getByRole("button", { name: "Check access" }).click();
    const ok = await readDownload(page, () => page.getByRole("button", { name: /^Download / }).click());
    assert.equal(JSON.parse(ok.text).count, 250);

    // Tampered next link: other origin, then another API path with an extra query key.
    for (const evil of ["https://evil.example/api/v1/research/mpas/?page=2", `${API}/admin/research-api-clients/?page=2&token=x`]) {
      mock.mutate = (_p, n, body) => (n === 1 ? { ...body, next: evil } : body);
      const before = mock.seen.length;
      await page.getByRole("button", { name: /^Download / }).click();
      await page.getByText("The service returned something unexpected.").waitFor();
      assert.equal(mock.seen.length - before, 1, "no follow-up request was made");
      assert.equal(offOrigin.some((url) => url.includes("evil.example")), false, "token never sent to another origin");
      await page.getByRole("button", { name: "Check access" }).click();
      await page.getByRole("button", { name: /^Download / }).waitFor();
    }
    assert.equal(downloads.length, 1, "only the consistent download produced a file");
  } finally {
    await browser?.close();
    await vite.close();
  }
});
