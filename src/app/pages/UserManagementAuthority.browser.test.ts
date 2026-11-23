import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * User Management + Protected Authority (Admin-to-Admin operations). The API is mocked and mimics the verified backend contract
 * (authority_password / authority_code in the body, 403 {detail, code}); no real backend, secrets or accounts are involved.
 */

const HOLDER_PASSWORD = "Holder-pass-1";
const GOOD_CODE = "123456";
const BAD_CODE = "000000";

function user(userId: string, displayName: string, role: "admin" | "staff", status = "active") {
  return { userId, email: `${userId}@example.test`, displayName, emailVerified: true, emailVerifiedAt: "2026-01-01T00:00:00Z", role, status, lastLoginAt: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" };
}
const USERS = [user("me", "Test Holder", "admin"), user("admin-2", "Other Admin", "admin"), user("staff-1", "Field Staff", "staff")];

async function withApp(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    await fn({ browser, base: `http://127.0.0.1:${address.port}` });
  } finally {
    await browser?.close();
    await vite.close();
  }
}

interface Mutation { method: string; path: string; body: Record<string, unknown> }
interface Options { authority: "none" | "active"; denyAll?: boolean; viewport?: { width: number; height: number } }

async function open(browser: Browser, base: string, options: Options) {
  const context = await browser.newContext({ viewport: options.viewport ?? { width: 1280, height: 900 } });
  await seedAuthenticatedSession(context, "um-authority-refresh");
  const page = await context.newPage();
  const mutations: Mutation[] = [];
  const users = [...USERS]; // a removed account leaves the list, as it does from the real backend
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^.*\/api\/v1/, "");
    const method = request.method();
    let status = 200;
    let body: unknown = { detail: "Not found." };
    const posted = request.postData();
    const payload = posted ? (JSON.parse(posted) as Record<string, unknown>) : {};
    const authorityFailure = (needed: boolean, password: unknown, code: unknown): { status: number; body: unknown } | null => {
      if (!needed) return null;
      if (options.denyAll || options.authority !== "active") return { status: 403, body: { detail: "This action requires Protected Authority verification.", code: "protected_authority_required" } };
      if (!password || !code) return { status: 403, body: { detail: "Protected Authority verification failed.", code: "protected_authority_verification_failed" } };
      if (password !== HOLDER_PASSWORD || code !== GOOD_CODE) return { status: 403, body: { detail: "Protected Authority verification failed.", code: "protected_authority_verification_failed" } };
      return null;
    };
    if (path === "/auth/refresh/") body = { access: "a", refresh: "um-authority-refresh" };
    else if (path === "/auth/me/") body = { id: "me", email: "me@example.test", name: "Test Holder", role: "Admin", status: "active", mustChangePassword: false, authority: options.authority };
    else if (path === "/notifications/") body = { count: 0, next: null, previous: null, results: [], unread_count: 0, unreadCount: 0 };
    else if (path === "/auth/users/" && method === "GET") body = { count: users.length, next: null, previous: null, results: users };
    else if (path === "/auth/users/" && method === "POST") {
      mutations.push({ method, path, body: payload });
      const failure = authorityFailure(payload.role === "admin", payload.authority_password, payload.authority_code);
      if (failure) ({ status, body } = failure);
      else { status = 201; body = user("new-user", String(payload.display_name), payload.role === "admin" ? "admin" : "staff"); }
    } else if (/^\/auth\/users\/[^/]+\/$/.test(path) && method === "PATCH") {
      mutations.push({ method, path, body: payload });
      const target = users.find((candidate) => path.includes(candidate.userId))!;
      const needed = target.role === "admin" ? (payload.status !== target.status || payload.role !== target.role || payload.email !== target.email) : payload.role === "admin";
      const failure = authorityFailure(needed, payload.authority_password, payload.authority_code);
      if (failure) ({ status, body } = failure);
      else body = { ...target, ...(payload.status ? { status: payload.status } : {}), ...(payload.role ? { role: payload.role } : {}) };
    } else if (/reset-password\/$/.test(path) && method === "POST") {
      mutations.push({ method, path, body: payload });
      const target = users.find((candidate) => path.includes(`/${candidate.userId}/`))!;
      const failure = authorityFailure(target.role === "admin", payload.authority_password, payload.authority_code);
      if (failure) ({ status, body } = failure);
      else body = target;
    } else if (/^\/auth\/users\/[^/]+\/$/.test(path) && method === "DELETE") {
      mutations.push({ method, path, body: payload });
      const target = users.find((candidate) => path.includes(`/${candidate.userId}/`))!;
      const failure = authorityFailure(target.role === "admin", payload.current_password, payload.authority_code);
      if (failure) ({ status, body } = failure);
      else { users.splice(users.indexOf(target), 1); await route.fulfill({ status: 204 }); return; }
    } else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/dashboard/user-management`);
  await page.getByText("Other Admin").first().waitFor();
  return { page, context, mutations };
}

const dialog = (page: Page) => page.getByRole("dialog");
const passwordField = (page: Page) => dialog(page).getByLabel(/^Your password/);
const codeField = (page: Page) => dialog(page).getByLabel(/^6-digit authenticator code/);
const authorityBlock = (page: Page) => dialog(page).locator("[data-authority-check]");
const notice = (page: Page) => dialog(page).locator("[data-authority-notice]");

async function chooseOption(page: Page, comboboxIndex: number, name: string) {
  await dialog(page).getByRole("combobox").nth(comboboxIndex).click();
  await page.getByRole("option", { name, exact: true }).click();
}
async function rowAction(page: Page, who: string, item: string) {
  await page.getByRole("button", { name: `More actions for ${who}` }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
  await dialog(page).waitFor();
}
async function openCreate(page: Page) {
  await page.getByRole("button", { name: "Add User" }).click();
  await dialog(page).waitFor();
  await dialog(page).getByLabel(/^Display name/).fill("New Person");
  await dialog(page).getByLabel(/^Email/).fill("new.person@example.test");
  await dialog(page).getByLabel(/^Initial password/).fill("initial-pass-1");
}
async function openDelete(page: Page, who: string) {
  await page.getByRole("button", { name: `View ${who}` }).click();
  await page.getByRole("button", { name: "Delete Account" }).click();
  await dialog(page).waitFor();
}
const storedText = (page: Page) => page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));

test("a Protected Authority holder can create, edit, promote, reset and delete Admin accounts", { timeout: 240_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context, mutations } = await open(browser, base, { authority: "active" });

    // create an Admin: the check appears only once Admin is chosen
    await openCreate(page);
    assert.equal(await authorityBlock(page).count(), 0, "creating Staff (the default) asks for nothing extra");
    await chooseOption(page, 0, "Admin");
    await authorityBlock(page).waitFor();
    await passwordField(page).fill(HOLDER_PASSWORD);
    await codeField(page).fill(GOOD_CODE);
    await dialog(page).getByRole("button", { name: "Create account" }).click();
    await dialog(page).waitFor({ state: "hidden" });
    assert.deepEqual(mutations.at(-1)?.body, { display_name: "New Person", email: "new.person@example.test", role: "admin", initial_password: "initial-pass-1", status: "active", authority_password: HOLDER_PASSWORD, authority_code: GOOD_CODE });

    // change another Admin's status
    await rowAction(page, "Other Admin", "Edit");
    assert.equal(await authorityBlock(page).count(), 0, "opening Edit asks for nothing until a protected field changes");
    await chooseOption(page, 1, "Suspended");
    await authorityBlock(page).waitFor();
    await passwordField(page).fill(HOLDER_PASSWORD);
    await codeField(page).fill(GOOD_CODE);
    await dialog(page).getByRole("button", { name: "Save changes" }).click();
    await dialog(page).waitFor({ state: "hidden" });
    assert.deepEqual(mutations.at(-1)?.body, { display_name: "Other Admin", email: "admin-2@example.test", role: "admin", status: "suspended", authority_password: HOLDER_PASSWORD, authority_code: GOOD_CODE });

    // promote Staff to Admin
    await rowAction(page, "Field Staff", "Edit");
    assert.equal(await authorityBlock(page).count(), 0);
    await chooseOption(page, 0, "Admin");
    await authorityBlock(page).waitFor();
    await passwordField(page).fill(HOLDER_PASSWORD);
    await codeField(page).fill(GOOD_CODE);
    await dialog(page).getByRole("button", { name: "Save changes" }).click();
    await dialog(page).waitFor({ state: "hidden" });
    assert.equal(mutations.at(-1)?.body.role, "admin");
    assert.equal(mutations.at(-1)?.body.authority_code, GOOD_CODE);

    // reset another Admin's password
    await rowAction(page, "Other Admin", "Reset password");
    assert.match(await dialog(page).innerText(), /Protected Authority action/);
    await dialog(page).getByLabel(/^Temporary password/).fill("temp-pass-123");
    await dialog(page).getByLabel(/^Confirm temporary password/).fill("temp-pass-123");
    await passwordField(page).fill(HOLDER_PASSWORD);
    await codeField(page).fill(GOOD_CODE);
    assert.equal(await dialog(page).getByText(/recovery key/i).count(), 0, "the old recovery-key field is gone");
    await dialog(page).getByRole("button", { name: "Reset password" }).click();
    await dialog(page).waitFor({ state: "hidden" });
    assert.deepEqual(mutations.at(-1)?.body, { temporary_password: "temp-pass-123", confirm_temporary_password: "temp-pass-123", authority_password: HOLDER_PASSWORD, authority_code: GOOD_CODE });

    // permanently delete another Admin: the existing password field is reused, only the code is added
    await openDelete(page, "Other Admin");
    assert.match(await dialog(page).innerText(), /lose access permanently[\s\S]*is kept and still shows who did it/, "confirmation explains access ends and history is kept");
    assert.equal(await passwordField(page).count(), 0, "no second password field in the delete dialog");
    const deleteButton = dialog(page).getByRole("button", { name: "Permanently delete" });
    await dialog(page).getByLabel(/^Enter your current Admin password/).fill(HOLDER_PASSWORD);
    assert.equal(await deleteButton.isDisabled(), true, "needs the code too");
    await codeField(page).fill(GOOD_CODE);
    assert.equal(await deleteButton.isEnabled(), true);
    await deleteButton.click();
    await dialog(page).waitFor({ state: "hidden" });
    assert.deepEqual(mutations.at(-1)?.body, { current_password: HOLDER_PASSWORD, authority_code: GOOD_CODE });
    await page.getByRole("button", { name: "View Other Admin" }).waitFor({ state: "detached" });
    assert.equal(await page.getByText("Other Admin").count(), 0, "the removed account no longer appears in User Management");

    const stored = await storedText(page);
    for (const sensitive of [HOLDER_PASSWORD, GOOD_CODE, "temp-pass-123"]) assert.ok(!stored.includes(sensitive), `${sensitive} must not be in browser storage`);
    await context.close();
  });
});

test("a rejected code or a refused holder gets a clear message, the credentials are cleared and the dialog stays open", { timeout: 180_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    let s = await open(browser, base, { authority: "active" });
    await openCreate(s.page);
    await chooseOption(s.page, 0, "Admin");
    await passwordField(s.page).fill(HOLDER_PASSWORD);
    await codeField(s.page).fill(BAD_CODE);
    await dialog(s.page).getByRole("button", { name: "Create account" }).click();
    await dialog(s.page).getByRole("alert").filter({ hasText: "wasn't accepted" }).waitFor();
    assert.equal(await codeField(s.page).inputValue(), "", "the code is cleared after a failure");
    assert.equal(await passwordField(s.page).inputValue(), "");
    assert.equal(await dialog(s.page).getByLabel(/^Display name/).inputValue(), "New Person", "the rest of the form is kept");
    await passwordField(s.page).fill(HOLDER_PASSWORD);
    await codeField(s.page).fill(GOOD_CODE);
    await dialog(s.page).getByRole("button", { name: "Create account" }).click();
    await dialog(s.page).waitFor({ state: "hidden" });
    await s.context.close();

    // incomplete input is explained before any request
    s = await open(browser, base, { authority: "active" });
    await openCreate(s.page);
    await chooseOption(s.page, 0, "Admin");
    await passwordField(s.page).fill(HOLDER_PASSWORD);
    await codeField(s.page).fill("12");
    await dialog(s.page).getByRole("button", { name: "Create account" }).click();
    await dialog(s.page).getByRole("alert").filter({ hasText: "6-digit code" }).waitFor();
    assert.equal(s.mutations.length, 0);
    await s.context.close();

    // the page thinks this Admin is a holder but the backend refuses: the 403 is explained
    s = await open(browser, base, { authority: "active", denyAll: true });
    await openCreate(s.page);
    await chooseOption(s.page, 0, "Admin");
    await passwordField(s.page).fill(HOLDER_PASSWORD);
    await codeField(s.page).fill(GOOD_CODE);
    await dialog(s.page).getByRole("button", { name: "Create account" }).click();
    await dialog(s.page).getByRole("alert").filter({ hasText: "Ask a Protected Authority holder" }).waitFor();
    await s.context.close();
  });
});

test("an ordinary Admin is told why Admin operations are unavailable and still manages Staff exactly as before", { timeout: 240_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context, mutations } = await open(browser, base, { authority: "none" });

    await openCreate(page);
    await chooseOption(page, 0, "Admin");
    await notice(page).waitFor();
    assert.match(await notice(page).innerText(), /Protected Authority required/);
    assert.equal(await codeField(page).count(), 0, "no credential fields for someone who cannot use them");
    assert.equal(await dialog(page).getByRole("button", { name: "Create account" }).isDisabled(), true);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();

    await rowAction(page, "Other Admin", "Edit");
    await chooseOption(page, 1, "Suspended");
    await notice(page).waitFor();
    assert.equal(await dialog(page).getByRole("button", { name: "Save changes" }).isDisabled(), true);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();

    await rowAction(page, "Other Admin", "Reset password");
    await notice(page).waitFor();
    assert.equal(await dialog(page).getByRole("button", { name: "Reset password" }).isDisabled(), true);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();

    await openDelete(page, "Other Admin");
    await notice(page).waitFor();
    await dialog(page).getByLabel(/^Enter your current Admin password/).fill("anything");
    assert.equal(await dialog(page).getByRole("button", { name: "Permanently delete" }).isDisabled(), true);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    assert.equal(mutations.length, 0, "nothing was sent for any Admin operation");

    // Staff management: no authority UI anywhere, same bodies as before
    await openCreate(page);
    await chooseOption(page, 0, "Staff");
    assert.equal(await authorityBlock(page).count() + await notice(page).count(), 0);
    await dialog(page).getByRole("button", { name: "Create account" }).click();
    await dialog(page).waitFor({ state: "hidden" });
    assert.deepEqual(mutations.at(-1)?.body, { display_name: "New Person", email: "new.person@example.test", role: "staff", initial_password: "initial-pass-1", status: "active" });

    await rowAction(page, "Field Staff", "Edit");
    await dialog(page).getByLabel(/^Display name/).fill("Field Staff Renamed");
    await dialog(page).getByLabel(/^Email/).fill("renamed@example.test");
    await chooseOption(page, 1, "Suspended");
    assert.equal(await authorityBlock(page).count() + await notice(page).count(), 0);
    await dialog(page).getByRole("button", { name: "Save changes" }).click();
    await dialog(page).waitFor({ state: "hidden" });
    assert.deepEqual(mutations.at(-1)?.body, { display_name: "Field Staff Renamed", email: "renamed@example.test", role: "staff", status: "suspended" });

    await rowAction(page, "Field Staff", "Reset password");
    assert.equal(await authorityBlock(page).count() + await notice(page).count(), 0);
    await dialog(page).getByLabel(/^Temporary password/).fill("temp-pass-123");
    await dialog(page).getByLabel(/^Confirm temporary password/).fill("temp-pass-123");
    await dialog(page).getByRole("button", { name: "Reset password" }).click();
    await dialog(page).waitFor({ state: "hidden" });
    assert.deepEqual(mutations.at(-1)?.body, { temporary_password: "temp-pass-123", confirm_temporary_password: "temp-pass-123" });

    await openDelete(page, "Field Staff");
    assert.equal(await authorityBlock(page).count() + await notice(page).count(), 0);
    await dialog(page).getByLabel(/^Enter your current Admin password/).fill("my-password");
    await dialog(page).getByRole("button", { name: "Permanently delete" }).click();
    await dialog(page).waitFor({ state: "hidden" });
    assert.deepEqual(mutations.at(-1)?.body, { current_password: "my-password" });
    await page.getByRole("button", { name: "View Field Staff" }).waitFor({ state: "detached" });
    await context.close();
  });
});

test("cancelling any Admin dialog sends nothing and leaves no credentials behind", { timeout: 180_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context, mutations } = await open(browser, base, { authority: "active" });

    await openCreate(page);
    await chooseOption(page, 0, "Admin");
    await passwordField(page).fill(HOLDER_PASSWORD);
    await codeField(page).fill(GOOD_CODE);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await dialog(page).waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Add User" }).click();
    await dialog(page).waitFor();
    assert.equal(await passwordField(page).inputValue(), "", "reopening shows empty credentials");
    assert.equal(await codeField(page).inputValue(), "");
    await page.keyboard.press("Escape");
    await dialog(page).waitFor({ state: "hidden" });

    await rowAction(page, "Other Admin", "Reset password");
    await dialog(page).getByLabel(/^Temporary password/).fill("temp-pass-123");
    await passwordField(page).fill(HOLDER_PASSWORD);
    await codeField(page).fill(GOOD_CODE);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await dialog(page).waitFor({ state: "hidden" });
    await rowAction(page, "Other Admin", "Reset password");
    assert.equal(await passwordField(page).inputValue(), "");
    assert.equal(await codeField(page).inputValue(), "");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();

    await openDelete(page, "Other Admin");
    await dialog(page).getByLabel(/^Enter your current Admin password/).fill(HOLDER_PASSWORD);
    await codeField(page).fill(GOOD_CODE);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await dialog(page).waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Delete Account" }).click();
    await dialog(page).waitFor();
    assert.equal(await codeField(page).inputValue(), "");
    assert.equal(await dialog(page).getByLabel(/^Enter your current Admin password/).inputValue(), "");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();

    assert.equal(mutations.length, 0, "no request was sent by cancelling");
    await context.close();
  });
});

test("the protected dialogs fit a phone with no horizontal scroll and reachable buttons", { timeout: 180_000 }, async () => {
  await withApp(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, { authority: "active", viewport: { width: 390, height: 844 } });
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const checkDialog = async (label: string, submit: string) => {
      await authorityBlock(page).waitFor();
      assert.ok((await overflow()) <= 0, `${label}: no horizontal page overflow`);
      const box = await dialog(page).boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 390 + 1, `${label}: dialog fits the viewport width`);
      const button = dialog(page).getByRole("button", { name: submit });
      await button.scrollIntoViewIfNeeded();
      const buttonBox = await button.boundingBox();
      assert.ok(buttonBox && buttonBox.y >= 0 && buttonBox.y + buttonBox.height <= 844 && buttonBox.x + buttonBox.width <= 391, `${label}: the submit button can be scrolled into view`);
      await dialog(page).getByRole("button", { name: "Cancel" }).click();
      await dialog(page).waitFor({ state: "hidden" });
    };

    await openCreate(page);
    await chooseOption(page, 0, "Admin");
    await checkDialog("create", "Create account");

    await page.getByRole("button", { name: "More actions for Other Admin" }).click();
    await page.getByRole("menuitem", { name: "Reset password", exact: true }).click();
    await dialog(page).waitFor();
    await checkDialog("reset", "Reset password");

    await openDelete(page, "Other Admin");
    await checkDialog("delete", "Permanently delete");
    await context.close();
  });
});
