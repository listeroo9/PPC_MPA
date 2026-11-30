import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { scanAccessibility } from "../test-utils/axe.ts";

/**
 * Icon Library and icon picker in the real MPA record form. The API is a small STATEFUL MOCK, so these tests cover the interface only:
 * what the server allows is proved by backend/apps/api/test_activity_icons*.py.
 *
 *   node --test --experimental-strip-types src/app/pages/ActivityIconLibrary.browser.test.ts
 */

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
interface Icon { n: number; name: string; category: "allowed" | "prohibited"; active: boolean; rules?: number; pending?: number }
interface Mock { icons: Icon[]; calls: string[]; uploads: Array<{ name: string; category: string; image: Buffer }>; list: "ok" | 503 | "offline" | "slow"; fail: { status: number; body: unknown } | null; imageStatus: number; next: number }

let vite: ViteDevServer, base: string, browser: Browser;
test.before(async () => {
  vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  base = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ headless: true });
  const warm = await openForm(); // warm the module graph
  await warm.context.close();
});
test.after(async () => { await browser?.close(); await vite?.close(); });

const PIXEL = readFileSync("src/assets/threats/no_fishing.png");
const dto = (icon: Icon) => ({ id: id(icon.n), icon_key: `custom:${id(icon.n)}`, name: icon.name, category: icon.category, is_active: icon.active, width: 64, height: 64 });

async function openForm(options: { role?: "Admin" | "Staff"; theme?: "dark" | "light"; width?: number; height?: number; mock?: Partial<Mock> } = {}) {
  const role = options.role ?? "Admin";
  const mock: Mock = { icons: [], calls: [], uploads: [], list: "ok", fail: null, imageStatus: 200, next: 100, ...options.mock };
  const context: BrowserContext = await browser.newContext({ viewport: { width: options.width ?? 1280, height: options.height ?? 900 } });
  context.setDefaultTimeout(20_000);
  await context.addInitScript((theme) => { try { localStorage.setItem("mpa-theme", theme); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "icon-library-refresh");
  await context.addInitScript(() => {
    const live = new Set<string>();
    const [create, revoke] = [URL.createObjectURL.bind(URL), URL.revokeObjectURL.bind(URL)];
    URL.createObjectURL = (value: Blob) => { const url = create(value); live.add(url); return url; };
    URL.revokeObjectURL = (url: string) => { live.delete(url); revoke(url); };
    (window as unknown as { liveUrls: Set<string> }).liveUrls = live;
  });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(String(error)));
  await page.route("https://*tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: "" }));
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname.replace("/api/v1", ""), method = request.method();
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    const list = { count: 0, next: null, previous: null, results: [] };
    if (path.startsWith("/public/activity-icons/")) return mock.imageStatus === 200 ? route.fulfill({ status: 200, contentType: "image/png", body: PIXEL }) : json(mock.imageStatus, {});
    if (path.startsWith("/activity-icons/")) {
      mock.calls.push(`${method} ${path}`);
      const icon = mock.icons.find((item) => path.includes(id(item.n)));
      if (path === "/activity-icons/" && method === "GET") {
        if (mock.list === "slow") await new Promise((done) => setTimeout(done, 1500));
        if (mock.list === "offline") return route.abort("connectionrefused");
        if (mock.list === 503) return json(503, { detail: "Service temporarily unavailable." });
        return json(200, { results: mock.icons.filter((item) => role === "Admin" || item.active).map(dto) });
      }
      if (mock.fail && !(method === "GET")) { const { status, body } = mock.fail; mock.fail = null; return json(status, body); }
      if (path === "/activity-icons/" && method === "POST") {
        const body = request.postDataJSON() as { name: string; category: "allowed" | "prohibited"; image_base64: string };
        mock.uploads.push({ name: body.name, category: body.category, image: Buffer.from(body.image_base64, "base64") });
        assert.deepEqual(Object.keys(body).sort(), ["category", "image_base64", "name"], "no file name or declared type is sent");
        const created: Icon = { n: mock.next++, name: body.name, category: body.category, active: true };
        mock.icons.push(created);
        return json(201, dto(created));
      }
      if (!icon) return json(404, { detail: "Not found." });
      if (method === "GET") return json(200, { ...dto(icon), usage: { rules: icon.rules ?? 0, pending_proposals: icon.pending ?? 0 } });
      if (method === "PATCH") Object.assign(icon, request.postDataJSON());
      if (path.endsWith("/archive/")) icon.active = false;
      if (path.endsWith("/restore/")) icon.active = true;
      if (method === "DELETE") { mock.icons = mock.icons.filter((item) => item !== icon); return route.fulfill({ status: 204 }); }
      return json(200, dto(icon));
    }
    if (path === "/auth/refresh/") return json(200, { access: "a", refresh: "icon-library-refresh" });
    if (path === "/auth/me/") return json(200, { id: "user-1", email: "user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false });
    if (path === "/notifications/") return json(200, { ...list, unread_count: 0, unreadCount: 0 });
    return json(200, list);
  });
  await page.goto(`${base}/dashboard/map/edit`, { timeout: 60_000 }); // a cold Vite start takes about 20 s
  await page.getByRole("button", { name: /Add MPA Record|Propose/ }).first().click({ timeout: 40_000 });
  await page.getByTestId("mpa-record-dialog").waitFor();
  return { context, page, mock, problems };
}

async function openPicker(page: Page, kind: "permitted" | "prohibited" = "permitted") {
  const record = page.getByTestId("mpa-record-dialog");
  await record.locator(`#add-${kind}-activity`).scrollIntoViewIfNeeded();
  await record.locator(`#add-${kind}-activity`).click();
  await record.getByRole("button", { name: new RegExp(`Icon.*for ${kind}`, "i") }).last().click();
  const picker = page.getByRole("dialog", { name: kind === "permitted" ? "Allowed Icons" : "Prohibited Icons" });
  await picker.waitFor();
  return picker;
}

async function openLibrary(page: Page, kind: "permitted" | "prohibited" = "permitted") {
  await openPicker(page, kind);
  await page.getByRole("button", { name: "Icon Library" }).click();
  const library = page.getByRole("dialog", { name: "Icon Library" });
  await library.waitFor();
  await library.getByText("Loading custom icons…").waitFor({ state: "detached" });
  return library;
}

const editor = (page: Page) => page.getByRole("dialog", { name: /^(Add|Edit) Icon$/ });
const row = (page: Page, name: string) => page.getByRole("dialog", { name: "Icon Library" }).getByRole("listitem").filter({ hasText: name });
const liveUrls = (page: Page) => page.evaluate(() => (window as unknown as { liveUrls: Set<string> }).liveUrls.size);
const noKeys = async (page: Page) => assert.doesNotMatch(await page.locator("body").innerText(), /custom:|[0-9a-f]{8}-[0-9a-f]{4}-|\.png\b|bundled:/i, "no identifier or file name is shown");

/** A drawn picture in a given format, made by the browser itself. */
async function picture(page: Page, type: string, width: number, height: number, options: { transparent?: boolean; noise?: boolean } = {}) {
  return Buffer.from(await page.evaluate(([type, width, height, options]) => {
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext("2d")!;
    if (!options.transparent) { context.fillStyle = "#1188cc"; context.fillRect(0, 0, width / 2, height); }
    if (options.noise) { const data = context.createImageData(width, height); crypto.getRandomValues(new Uint8Array(0)); for (let i = 0; i < data.data.length; i += 1) data.data[i] = Math.floor(Math.random() * 256); context.putImageData(data, 0, 0); }
    return canvas.toDataURL(type).split(",")[1];
  }, [type, width, height, options] as const), "base64");
}

async function readPng(page: Page, data: Buffer) {
  return page.evaluate(async (encoded) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${encoded}`)).blob());
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    const alpha = (x: number) => context.getImageData(x, Math.floor(bitmap.height / 2), 1, 1).data[3];
    return { width: bitmap.width, height: bitmap.height, left: alpha(1), right: alpha(bitmap.width - 2) };
  }, data.toString("base64"));
}

test("add an icon: PNG, JPEG and WebP are converted to a fitted PNG with transparency, and the icon is selectable at once", { timeout: 240_000 }, async () => {
  const { context, page, mock, problems } = await openForm();
  try {
    const library = await openLibrary(page);
    const cases = [["Wide", "image/png", 1024, 512, 256, 128], ["Tall", "image/webp", 300, 900, 85, 256], ["Photo", "image/jpeg", 640, 640, 256, 256], ["Small", "image/png", 40, 20, 40, 20]] as const;
    for (const [name, type, width, height, w, h] of cases) {
      await library.getByRole("button", { name: "Add Icon" }).click();
      const dialog = editor(page);
      assert.ok(await dialog.getByText("Icon images may be publicly visible. Do not upload confidential images.").isVisible());
      assert.equal(await dialog.getByText(/not available yet|has not been set up/).count(), 0);
      await dialog.getByRole("tab", { name: "Allowed" }).click();
      await dialog.getByLabel("Icon Name").fill(name);
      await dialog.locator("#ordinance-icon-file").setInputFiles({ name: "../../secret file.png", mimeType: type, buffer: await picture(page, type, width, height) });
      await dialog.getByText(`${w} × ${h} pixels`, { exact: true }).waitFor();
      await dialog.getByRole("button", { name: "Save Icon" }).click();
      await dialog.waitFor({ state: "detached" });
      await row(page, name).waitFor();
      const upload = mock.uploads.at(-1)!;
      assert.deepEqual([upload.name, upload.category, upload.image.subarray(1, 4).toString()], [name, "allowed", "PNG"]);
      assert.ok(upload.image.length <= 300 * 1024);
      const stored = await readPng(page, upload.image);
      assert.deepEqual([stored.width, stored.height], [w, h], "fitted, not stretched, cropped or enlarged");
      assert.equal(stored.left, 255);
      assert.equal(stored.right, type === "image/jpeg" ? 255 : 0, "transparent areas stay transparent");
    }
    assert.equal(await liveUrls(page), 0, "every preview URL was released");
    await page.getByText("Small was added to the icon library.").waitFor();
    await page.keyboard.press("Escape");
    const picker = page.getByRole("dialog", { name: "Allowed Icons" });
    for (const [name] of cases) assert.ok(await picker.getByRole("button", { name: new RegExp(`^${name} `) }).isVisible(), name);
    await noKeys(page);
    await picker.getByRole("button", { name: /^Wide / }).click();
    const button = page.getByTestId("mpa-record-dialog").getByRole("button", { name: /Icon.*for Permitted/i });
    assert.match(await button.innerText(), /Wide/);
    assert.ok(await button.locator("img").evaluate((img: HTMLImageElement) => img.complete && img.src.endsWith("/image/")));
    await noKeys(page);
    assert.equal(await page.getByTestId("mpa-record-dialog").count(), 1, "saving an icon never submits the record form behind it");
    assert.deepEqual(problems, []);
  } finally { await context.close(); }
});

test("unsuitable images are refused in the browser with a clear reason and nothing is sent", { timeout: 180_000 }, async () => {
  const { context, page, mock } = await openForm();
  try {
    const library = await openLibrary(page);
    await library.getByRole("button", { name: "Add Icon" }).click();
    const dialog = editor(page), input = dialog.locator("#ordinance-icon-file");
    assert.equal(await input.getAttribute("accept"), "image/png,image/jpeg,image/webp");
    await dialog.getByRole("tab", { name: "Allowed" }).click();
    await dialog.getByLabel("Icon Name").fill("Bad");
    const good = await picture(page, "image/png", 32, 32);
    for (const [label, mimeType, buffer, message] of [
      ["text", "text/plain", Buffer.from("x"), "Choose a PNG, JPEG, or WebP image."],
      ["gif", "image/gif", Buffer.from("GIF89a"), "Choose a PNG, JPEG, or WebP image."],
      ["svg", "image/svg+xml", Buffer.from("<svg/>"), "Choose a PNG, JPEG, or WebP image."],
      ["empty", "image/png", Buffer.alloc(0), "Choose a non-empty image file."],
      ["too large", "image/png", Buffer.alloc(5 * 1024 * 1024 + 1), "Icon images must be 5 MB or smaller."],
      ["svg named png", "image/png", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' width='9' height='9'/>"), "This file is not a valid PNG, JPEG, or WebP image."],
      ["damaged", "image/png", Buffer.concat([good.subarray(0, 45), Buffer.alloc(40)]), "The image could not be read. It may be damaged; choose another file."],
      ["too many pixels", "image/png", await picture(page, "image/png", 4097, 2), "Choose an image of at most 4096 × 4096 pixels."],
      ["transparent", "image/png", await picture(page, "image/png", 32, 32, { transparent: true }), "The image is completely transparent. Choose another file."],
    ] as const) {
      await input.setInputFiles({ name: "icon.png", mimeType, buffer });
      await dialog.getByRole("alert").getByText(message).waitFor().catch(() => assert.fail(`${label}: expected "${message}"`));
      assert.equal(await dialog.getByRole("img", { name: "Icon preview" }).count(), 0, `${label}: no preview`);
      await dialog.getByRole("button", { name: "Save Icon" }).click();
      assert.ok(await dialog.isVisible(), label);
    }
    // the last choice wins, also while an earlier one is still being prepared
    await input.setInputFiles({ name: "a.png", mimeType: "image/png", buffer: await picture(page, "image/png", 3000, 3000) });
    await input.setInputFiles({ name: "b.png", mimeType: "image/png", buffer: await picture(page, "image/png", 30, 10) });
    await dialog.getByText("30 × 10 pixels", { exact: true }).waitFor();
    await page.waitForTimeout(600);
    assert.ok(await dialog.getByText("30 × 10 pixels", { exact: true }).isVisible());
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(await liveUrls(page), 0);
    assert.deepEqual([mock.uploads.length, mock.calls.filter((call) => call.startsWith("POST")).length], [0, 0]);
  } finally { await context.close(); }
});

test("missing fields and server refusals keep the dialog, its values and a readable reason", { timeout: 180_000 }, async () => {
  const { context, page, mock } = await openForm();
  try {
    const library = await openLibrary(page);
    await library.getByRole("button", { name: "Add Icon" }).click();
    const dialog = editor(page), save = dialog.getByRole("button", { name: "Save Icon" });
    const problem = (text: string | RegExp) => dialog.getByRole("alert").getByText(text).waitFor();
    await save.click(); await problem("Select an icon category.");
    await dialog.getByRole("tab", { name: "Prohibited" }).click();
    await save.click(); await problem("Icon name is required.");
    await dialog.getByLabel("Icon Name").fill("Jet Ski");
    await save.click(); await problem("Choose an icon image.");
    await dialog.locator("#ordinance-icon-file").setInputFiles({ name: "i.png", mimeType: "image/png", buffer: await picture(page, "image/png", 64, 64) });
    await dialog.getByText("64 × 64 pixels", { exact: true }).waitFor();
    for (const [status, code, detail] of [
      [409, "icon_name_duplicate", "An icon with this name already exists in this category."], [409, "icon_image_duplicate", "This image is already in the library for this category."],
      [409, "icon_limit_reached", "The library can hold at most 200 custom icons."], [400, "icon_image_invalid", "The image could not be accepted."], [503, "", "Request limiting is temporarily unavailable."],
      [429, "", "Request was throttled."],
    ] as const) {
      mock.fail = { status, body: { code, detail } };
      await save.click();
      await problem(new RegExp(detail.slice(0, 30)));
      assert.equal(await dialog.getByLabel("Icon Name").inputValue(), "Jet Ski");
      assert.ok(await dialog.getByText("64 × 64 pixels", { exact: true }).isVisible(), "the prepared image is kept");
      await page.waitForFunction(() => document.activeElement?.querySelector('[role="alert"]') !== null);
    }
    await save.click();
    await dialog.waitFor({ state: "detached" });
    assert.ok(await row(page, "Jet Ski").isVisible());
    assert.equal(mock.uploads.length, 1);
  } finally { await context.close(); }
});

test("rename, category change, archive, restore and delete update the library and the picker", { timeout: 240_000 }, async () => {
  const { context, page, mock } = await openForm({ mock: { icons: [{ n: 1, name: "Snorkeling", category: "allowed", active: true }, { n: 2, name: "Kayaking", category: "allowed", active: true, rules: 2, pending: 1 }, { n: 3, name: "Old Dive", category: "allowed", active: false, rules: 1 }] } });
  try {
    const library = await openLibrary(page);
    assert.equal(await library.getByRole("button", { name: /^(Edit|Archive|Delete) icon No Fishing/ }).count(), 0, "built-in icons have no management actions");
    assert.match(await row(page, "Old Dive").innerText(), /archived/i);

    await library.getByRole("button", { name: "Edit icon Snorkeling" }).click();
    let dialog = editor(page);
    assert.equal(await dialog.locator("#ordinance-icon-file").count(), 0, "a saved image cannot be replaced");
    await dialog.getByText("A saved image cannot be replaced.", { exact: false }).waitFor();
    await dialog.getByLabel("Icon Name").fill("Free Diving");
    await dialog.getByRole("tab", { name: "Prohibited" }).click();
    await dialog.getByRole("button", { name: "Save Icon" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.match(await row(page, "Free Diving").innerText(), /prohibited/i);

    await library.getByRole("button", { name: "Edit icon Kayaking" }).click();
    dialog = editor(page);
    await dialog.getByText("The category cannot change while this icon is used by 2 ordinance rules and 1 pending proposal.").waitFor();
    assert.ok(await dialog.getByRole("tab", { name: "Prohibited" }).isDisabled());
    await dialog.getByLabel("Icon Name").fill("Sea Kayaking");
    await dialog.getByRole("button", { name: "Save Icon" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.ok(mock.calls.includes(`PATCH /activity-icons/${id(2)}/`));

    await library.getByRole("button", { name: "Delete icon Sea Kayaking" }).click();
    const confirm = page.getByRole("alertdialog", { name: "Delete icon?" });
    await confirm.getByText(/cannot be deleted because it is used by 2 ordinance rules and 1 pending proposal\. Archive it instead/).waitFor();
    assert.equal(await confirm.getByRole("button", { name: "Delete icon" }).count(), 0);
    await confirm.getByRole("button", { name: "Cancel" }).click();

    await library.getByRole("button", { name: "Archive icon Sea Kayaking" }).focus();
    await page.keyboard.press("Enter");
    await library.getByRole("button", { name: "Restore icon Sea Kayaking" }).waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Restore icon Sea Kayaking");
    await library.getByRole("button", { name: "Restore icon Old Dive" }).click();
    await library.getByRole("button", { name: "Archive icon Old Dive" }).waitFor();

    await library.getByRole("combobox", { name: "Filter icon library" }).click();
    await page.getByRole("option", { name: "Archived" }).click();
    assert.deepEqual(await library.getByRole("listitem").count(), 1);
    await library.getByRole("combobox", { name: "Filter icon library" }).click();
    await page.getByRole("option", { name: "All", exact: true }).click();
    await library.getByRole("textbox", { name: "Search icon library" }).fill("free");
    assert.equal(await library.getByRole("listitem").count(), 1);
    await library.getByRole("textbox", { name: "Search icon library" }).fill("");

    await library.getByRole("button", { name: "Delete icon Free Diving" }).click();
    await confirm.getByText(/will be permanently deleted\. It is not used by any rule or pending proposal/).waitFor();
    await confirm.getByRole("button", { name: "Delete icon" }).click();
    await confirm.waitFor({ state: "detached" });
    assert.equal(await row(page, "Free Diving").count(), 0);
    await page.waitForFunction(() => document.activeElement?.textContent?.includes("Add Icon"));
    await page.keyboard.press("Escape");
    const picker = page.getByRole("dialog", { name: "Allowed Icons" });
    assert.ok(await picker.getByRole("button", { name: /^Old Dive/ }).isVisible(), "a restored icon is selectable again");
    assert.equal(await picker.getByRole("button", { name: /Sea Kayaking/ }).count(), 0, "an archived icon cannot be selected");
    await noKeys(page);
  } finally { await context.close(); }
});

test("changes made by another administrator are reported and the list catches up", { timeout: 180_000 }, async () => {
  const { context, page, mock } = await openForm({ mock: { icons: [1, 2, 3, 4].map((n) => ({ n, name: `Icon ${n}`, category: "allowed" as const, active: true })) } });
  try {
    const library = await openLibrary(page);
    const remove = (n: number) => { mock.icons = mock.icons.filter((icon) => icon.n !== n); };
    remove(1);
    await library.getByRole("button", { name: "Archive icon Icon 1" }).click();
    await library.getByRole("alert").getByText("This icon no longer exists. Another administrator may have deleted it.").waitFor();
    await row(page, "Icon 1").waitFor({ state: "detached" });
    await library.getByRole("button", { name: "Edit icon Icon 2" }).click();
    remove(2);
    await editor(page).getByLabel("Icon Name").fill("X");
    await editor(page).getByRole("button", { name: "Save Icon" }).click();
    await editor(page).getByRole("alert").getByText("This icon no longer exists.", { exact: false }).waitFor();
    await editor(page).getByRole("button", { name: "Cancel" }).click();
    await row(page, "Icon 2").waitFor({ state: "detached" });
    await library.getByRole("button", { name: "Delete icon Icon 3" }).click();
    const confirm = page.getByRole("alertdialog", { name: "Delete icon?" });
    await confirm.getByRole("button", { name: "Delete icon" }).waitFor();
    mock.fail = { status: 409, body: { code: "icon_in_use", detail: "This icon is used by a rule or a pending proposal. Archive it instead." } };
    await confirm.getByRole("button", { name: "Delete icon" }).click();
    await confirm.getByRole("alert").getByText("Archive it instead.", { exact: false }).waitFor();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await confirm.waitFor({ state: "detached" });
    mock.icons.push({ n: 9, name: "Added Elsewhere", category: "allowed", active: true });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Icon Library" }).click();
    await row(page, "Added Elsewhere").waitFor();
  } finally { await context.close(); }
});

test("loading, empty and failure states are honest and recoverable", { timeout: 180_000 }, async () => {
  const { context, page, mock } = await openForm({ mock: { list: "slow" } });
  try {
    const picker = await openPicker(page);
    await picker.getByRole("status").getByText("Loading custom icons…").waitFor();
    await picker.getByText("No allowed icons available. Add one in the Icon Library.").waitFor();
    assert.equal(mock.calls.filter((call) => call === "GET /activity-icons/").length, 1, "one request for one opening");
    mock.list = 503;
    await page.getByRole("button", { name: "Icon Library" }).click();
    const library = page.getByRole("dialog", { name: "Icon Library" });
    await library.getByRole("alert").getByText(/The icon list could not be refreshed\./).waitFor();
    assert.ok(await row(page, "No Fishing").first().isVisible());
    mock.list = "ok";
    mock.icons.push({ n: 1, name: "Recovered", category: "allowed", active: true });
    await library.getByRole("button", { name: "Try again" }).click();
    await row(page, "Recovered").waitFor();
    assert.equal(await library.getByRole("alert").count(), 0);
  } finally { await context.close(); }
  const offline = await openForm({ mock: { list: "offline" } });
  try {
    const library = await openLibrary(offline.page, "prohibited");
    await library.getByRole("alert").getByText(/Custom icons could not be loaded\. Built-in icons are still available\. Unable to connect/).waitFor();
    assert.equal(await library.getByText(/has not been set up|not available yet/).count(), 0);
    assert.ok(await library.getByRole("button", { name: "Add Icon" }).isDisabled());
  } finally { await offline.context.close(); }
});

test("the picker separates categories, can remove an icon, and shows a placeholder for an icon that cannot be loaded", { timeout: 180_000 }, async () => {
  const { context, page } = await openForm({ mock: { imageStatus: 404, icons: [{ n: 1, name: "Snorkeling", category: "allowed", active: true }, { n: 2, name: "Jet Ski", category: "prohibited", active: true }, { n: 3, name: "Gone", category: "allowed", active: false }] } });
  try {
    let picker = await openPicker(page, "prohibited");
    assert.ok(await picker.getByRole("button", { name: /^Jet Ski/ }).isVisible());
    assert.ok(await picker.getByRole("button", { name: /^No Fishing prohibited/ }).isVisible(), "built-in icons are still offered");
    assert.equal(await picker.getByRole("button", { name: /Snorkeling/ }).count(), 0);
    await picker.getByRole("button", { name: /^No Fishing prohibited/ }).click();
    const record = page.getByTestId("mpa-record-dialog");
    assert.match(await record.getByRole("button", { name: /Icon.*for Prohibited/i }).innerText(), /No Fishing/);
    picker = await openPicker(page, "permitted");
    assert.deepEqual(await picker.getByRole("button").allInnerTexts().then((texts) => texts.filter((text) => /Gone|Jet Ski|No Fishing/.test(text))), []);
    await picker.getByRole("textbox", { name: "Search icon names" }).fill("snork");
    await picker.getByRole("button", { name: /^Snorkeling/ }).click();
    const button = record.getByRole("button", { name: /Icon.*for Permitted/i });
    await button.getByText("Icon unavailable").waitFor();
    assert.match(await button.innerText(), /Snorkeling/);
    await noKeys(page);
    await button.click();
    await page.getByRole("button", { name: "No icon" }).click();
    assert.match(await button.innerText(), /Select icon/);
  } finally { await context.close(); }
});

test("Staff select active icons and never see management", { timeout: 180_000 }, async () => {
  const { context, page, mock } = await openForm({ role: "Staff", mock: { icons: [{ n: 1, name: "Snorkeling", category: "allowed", active: true }, { n: 2, name: "Hidden", category: "allowed", active: false }] } });
  try {
    const picker = await openPicker(page);
    await picker.getByRole("button", { name: /^Snorkeling/ }).waitFor();
    assert.equal(await page.getByRole("button", { name: /Icon Library|Add Icon|Edit icon|Archive icon|Delete icon/ }).count(), 0);
    assert.equal(await picker.getByText("Hidden").count(), 0);
    await picker.getByRole("button", { name: /^Snorkeling/ }).click();
    assert.match(await page.getByTestId("mpa-record-dialog").getByRole("button", { name: /Icon.*for Permitted/i }).innerText(), /Snorkeling/);
    assert.deepEqual([...new Set(mock.calls)], ["GET /activity-icons/"]);
  } finally { await context.close(); }
});

for (const theme of ["dark", "light"] as const) {
  for (const [width, height] of [[320, 640], [768, 1024], [1440, 900]]) {
    test(`accessible and free of overflow: ${theme} ${width}px`, { timeout: 180_000 }, async () => {
      const { context, page } = await openForm({ theme, width, height, mock: { icons: [{ n: 1, name: "Snorkeling with a very long descriptive name that has to wrap on a phone", category: "allowed", active: true }, { n: 2, name: "Archived one", category: "prohibited", active: false, rules: 3 }] } });
      const shot = async (name: string) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/icons-${name}-${theme}-${width}.png` }); };
      const fits = async (selector: string) => {
        assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, `${selector}: page overflow`);
        assert.ok(await page.locator(selector).last().evaluate((element) => element.scrollWidth - element.clientWidth <= 1), `${selector}: dialog overflow`);
      };
      const clean = async (name: string) => { await page.waitForTimeout(700); assert.deepEqual(await scanAccessibility(page, { include: `[role="dialog"]:has(${name}), [role="alertdialog"]:has(${name})` }), [], name); };
      try {
        const library = await openLibrary(page);
        await row(page, "Archived one").scrollIntoViewIfNeeded();
        await fits("[data-icon-library-content]");
        await clean('[aria-label="Icons"]');
        await shot("library");
        await library.getByRole("button", { name: "Add Icon" }).click();
        const dialog = editor(page);
        await dialog.getByRole("tab", { name: "Allowed" }).click();
        await dialog.getByLabel("Icon Name").fill("Snorkeling");
        await dialog.locator("#ordinance-icon-file").setInputFiles({ name: "i.png", mimeType: "image/png", buffer: PIXEL });
        await dialog.getByText("256 × 256 pixels", { exact: true }).waitFor();
        await fits('[role="dialog"]:has(#ordinance-icon-name)');
        await clean("#ordinance-icon-name");
        await shot("add");
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await page.waitForFunction(() => document.activeElement?.textContent?.includes("Add Icon"));
        await library.getByRole("button", { name: "Delete icon Archived one" }).click();
        await page.getByText(/used by 3 ordinance rules\. It is already archived/).waitFor();
        await page.waitForTimeout(700);
        assert.deepEqual(await scanAccessibility(page, { include: '[role="alertdialog"]' }), []);
        await shot("delete");
        await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Delete icon Archived one");
        await page.keyboard.press("Escape");
        await library.waitFor({ state: "detached" });
        const picker = page.getByRole("dialog", { name: "Allowed Icons" });
        await picker.getByRole("button", { name: /^Snorkeling with/ }).waitFor();
        await fits('[role="dialog"]:has([aria-label="Search icon names"])');
        await clean('[aria-label="Search icon names"]');
        assert.ok(await picker.getByText(/^Choose a built-in or custom icon/).evaluate((element) => element.getBoundingClientRect().width) >= 180, "the description is not squeezed beside the button");
        assert.ok(await picker.getByText(/^Snorkeling with/).evaluate((element) => element.scrollWidth <= element.clientWidth + 1 && getComputedStyle(element).textOverflow !== "ellipsis"), "a long name is shown completely");
        await shot("picker");
      } finally { await context.close(); }
    });
  }
}
