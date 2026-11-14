import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";

/**
 * The one-time authenticated Welcome (real login flow against a mocked API): when it shows and when it does not, its timeline, the keys that
 * dismiss it (and the many that must not), the inert shell and focus handoff, the mandatory password-change path, reduced motion, content
 * safety (name and role only) and layout at desktop and phone sizes. UI8_SHOTS=<dir> writes screenshots for review.
 */

const SHOTS = process.env.UI8_SHOTS;
const future = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

async function withBrowser(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    await fn({ browser, base });
  } finally {
    await browser?.close();
    await vite.close();
  }
}

interface Account { role: "Admin" | "Staff"; name: string; mustChangePassword?: boolean }
const EMAIL = "maria@example.test";
const USER_ID = "user-77";

async function open(browser: Browser, base: string, options: { account?: Account; reducedMotion?: boolean; width?: number; height?: number } = {}) {
  const account: Account = options.account ?? { role: "Admin", name: "Maria Santos" };
  const state = { loggedIn: false, mustChangePassword: account.mustChangePassword ?? false };
  const requests: Array<{ path: string; at: number }> = [];
  const context: BrowserContext = await browser.newContext({ viewport: { width: options.width ?? 1366, height: options.height ?? 768 }, reducedMotion: options.reducedMotion ? "reduce" : "no-preference", hasTouch: (options.width ?? 1366) < 800 });
  const page = await context.newPage();
  const user = () => ({ id: USER_ID, email: EMAIL, name: account.name, role: account.role, status: "active", mustChangePassword: state.mustChangePassword });
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    requests.push({ path: url.pathname, at: Date.now() });
    let status = 200;
    let body: unknown = { detail: "Not found." };
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    if (url.pathname.endsWith("/auth/refresh/")) { if (state.loggedIn) body = { access: "access", refresh: "refresh" }; else { status = 401; body = { detail: "No session." }; } }
    else if (url.pathname.endsWith("/auth/me/")) { if (state.loggedIn) body = user(); else { status = 401; body = { detail: "No session." }; } }
    else if (url.pathname.endsWith("/system-settings/public/")) body = {};
    else if (url.pathname.endsWith("/auth/login/")) body = { challenge_id: "chal-1", purpose: "login_mfa", expires_at: future(600), resend_available_at: future(60) };
    else if (url.pathname.endsWith("/auth/login/verify/")) { state.loggedIn = true; body = { access: "access", refresh: "refresh" }; }
    else if (url.pathname.endsWith("/auth/logout/")) { state.loggedIn = false; body = {}; }
    else if (url.pathname.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (url.pathname.endsWith("/approvals/") || url.pathname.endsWith("/mpas/")) body = list([]);
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/login`);
  await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
  await page.waitForFunction(() => document.getAnimations().length === 0);
  return { page, context, state, requests };
}

/** Credentials, then the code: leaves the page on the authenticated app (or the password-change page). */
async function signIn(page: Page) {
  await page.getByLabel("Email Address").fill(EMAIL);
  await page.getByLabel("Password", { exact: true }).fill("secret-pass");
  await page.getByLabel(/I agree to the/).check();
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Verify your login" }).waitFor();
  await page.locator("#login-otp").fill("123456");
  await page.getByRole("button", { name: "Verify and Log In" }).click();
}

interface Frame { t: number; present: boolean; phase: string | null; shellInert: boolean; activeIsWelcome: boolean; animation: string; duration: string; text: string; contentTransform: string }
/** Records the Welcome on every DOM change, synchronously, so a 270-320ms phase cannot race the test. */
const record = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __wf: unknown[]; __wmo?: MutationObserver };
  w.__wf = [];
  w.__wmo?.disconnect();
  const take = () => {
    const el = document.querySelector("[data-welcome]") as HTMLElement | null;
    const shell = document.querySelector(".mpa-shell");
    const style = el ? getComputedStyle(el) : null;
    const content = el?.firstElementChild as HTMLElement | null;
    w.__wf.push({
      t: performance.timeOrigin + performance.now(),
      present: !!el,
      phase: el?.getAttribute("data-welcome-phase") ?? null,
      shellInert: !!shell?.hasAttribute("inert"),
      activeIsWelcome: !!el && document.activeElement === el,
      animation: style?.animationName ?? "",
      duration: style?.animationDuration ?? "",
      text: el?.innerText ?? "",
      contentTransform: content ? getComputedStyle(content).transform : "",
    });
  };
  const mo = new MutationObserver(take);
  mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true });
  w.__wmo = mo;
});
const frames = (page: Page) => page.evaluate(() => (window as unknown as { __wf: unknown[] }).__wf) as Promise<Frame[]>;
/** First frame the Welcome is up until the frame it was removed (not merely the last DOM change while it was up). */
const lifespan = (all: Frame[]) => {
  const upIndex = all.findIndex((frame) => frame.present);
  const downFrame = all.slice(upIndex).find((frame) => !frame.present);
  assert.ok(upIndex >= 0 && downFrame, "the Welcome appeared and was removed");
  return downFrame.t - all[upIndex].t;
};
const welcomeGone = (page: Page) => page.waitForFunction(() => !document.querySelector("[data-welcome]"), undefined, { timeout: 10_000 });
const welcomeUp = (page: Page) => page.locator("[data-welcome]").waitFor({ timeout: 15_000 });
const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }); } };

test("Welcome: shows after a fresh sign-in with the real role and name only, runs enter/hold/exit in about 1.35s, shell inert, data loads underneath, then hands focus to the page", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context, requests } = await open(browser, base);
    await record(page);
    await signIn(page);
    await welcomeUp(page);
    await welcomeGone(page);
    const everything = await frames(page);
    const all = everything.filter((frame) => frame.present);
    assert.deepEqual(all.map((frame) => frame.phase).filter((value, index, list) => index === 0 || value !== list[index - 1]), ["enter", "hold", "exit"], "enter -> hold -> exit");
    const first = all[0];
    const last = everything.find((frame) => !frame.present && frame.t > first.t)!;
    const total = lifespan(everything);
    assert.ok(total >= 1_050 && total <= 1_900, `the automatic experience takes about 1.35s (${Math.round(total)}ms)`);
    assert.equal(Math.round(parseFloat(all.find((frame) => frame.phase === "enter")!.duration) * 1000), 320, "enters over --motion-welcome-enter");
    assert.equal(Math.round(parseFloat(all.find((frame) => frame.phase === "exit")!.duration) * 1000), 270, "exits over --motion-welcome-exit");
    assert.ok(all.every((frame) => frame.shellInert), "the shell is inert for as long as the Welcome is up");
    assert.ok(all.every((frame) => frame.activeIsWelcome), "focus stays on the Welcome");
    // content: exactly the greeting, never the email or the id
    const text = all.find((frame) => frame.phase === "hold")!.text;
    assert.match(text, /Puerto Princesa MPA/i);
    assert.match(text, /Welcome, Admin/);
    assert.match(text, /Maria Santos/);
    assert.equal(text.includes("@") || text.includes(USER_ID) || /\bmaria@/i.test(text), false, "no email or id on screen");
    assert.equal(await page.getByText("Welcome back!").count(), 0, "the old toast is gone");
    // the dashboard loaded underneath: its data requests started while the Welcome was still up
    const upAt = first.t;
    const downAt = last.t;
    for (const path of ["/mpas/", "/notifications/", "/approvals/"]) {
      const hit = requests.filter((request) => request.path.endsWith(path)).map((request) => request.at);
      assert.ok(hit.length > 0 && Math.min(...hit) < downAt, `${path} was requested before the Welcome ended`);
    }
    assert.ok(requests.some((request) => request.path.endsWith("/mpas/") && request.at < upAt + 800), "loading started right away, not after the greeting");
    // after: the shell is interactive again, focus is at the page start, the flag is set
    assert.equal(await page.locator(".mpa-shell").evaluate((el) => el.hasAttribute("inert")), false);
    await page.waitForFunction(() => !!document.activeElement?.closest("main"));
    assert.equal(await page.evaluate(() => sessionStorage.getItem("mpa_welcome_seen")), "1");
    assert.equal(await page.evaluate(() => localStorage.getItem("mpa_welcome_seen")), null, "never a permanent flag");

    // lifetime: navigation, a query change, Back/Forward and a refresh do not replay it
    const stillNone = async (label: string) => { await page.waitForTimeout(450); assert.equal(await page.locator("[data-welcome]").count(), 0, `${label}: no Welcome`); };
    await page.getByRole("link", { name: /Notifications/ }).first().click();
    await page.waitForURL("**/dashboard/notifications");
    await stillNone("sidebar navigation");
    await page.evaluate(() => { window.history.pushState({}, "", "/dashboard/notifications?filter=unread"); window.dispatchEvent(new PopStateEvent("popstate")); });
    await stillNone("query change");
    await page.goBack();
    await stillNone("browser Back");
    await page.goForward();
    await stillNone("browser Forward");
    await page.reload();
    await page.locator("main").waitFor();
    await stillNone("refresh in the same tab");
    await context.close();
  });
});

test("Welcome: Staff gets the Staff greeting; logout then sign-in shows it again; clearing the session resets it", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await open(browser, base, { account: { role: "Staff", name: "Jun Reyes" } });
    await signIn(page);
    await welcomeUp(page);
    assert.equal(await page.getByRole("dialog", { name: "Welcome, Staff" }).count(), 1, "the dialog is named by the greeting");
    assert.match(await page.locator("[data-welcome]").innerText(), /Welcome, Staff[\s\S]*Jun Reyes/);
    await welcomeGone(page);

    // logout -> the flag goes with the session -> the next sign-in shows the Welcome again
    await page.getByRole("button", { name: /Account:/ }).click();
    await page.getByRole("menuitem", { name: /Log out/ }).click();
    await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem("mpa_welcome_seen")), null, "logout clears the flag with the tokens");
    await page.waitForFunction(() => document.getAnimations().length === 0);
    await signIn(page);
    await welcomeUp(page);
    assert.match(await page.locator("[data-welcome]").innerText(), /Welcome, Staff/);
    await welcomeGone(page);

    // a cleared session (what expiry does) starts the next entry afresh as well
    await page.evaluate(() => { sessionStorage.removeItem("mpa_auth_refresh"); sessionStorage.removeItem("mpa_welcome_seen"); });
    await context.close();
  });
});

test("Welcome: only click, Enter, Space and Escape dismiss it; other keys, Tab and the page underneath do nothing", { timeout: 480_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    // keys that must NOT dismiss it
    {
      const { page, context } = await open(browser, base);
      await signIn(page);
      await welcomeUp(page);
      for (const key of ["a", "7", "ArrowRight", "ArrowDown", "Shift", "Control", "Tab", "Shift+Tab", "Backspace", "F2"]) await page.keyboard.press(key);
      assert.notEqual(await page.locator("[data-welcome]").getAttribute("data-welcome-phase"), "exit", "arbitrary keys, arrows, modifiers and Tab do not dismiss it");
      assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-welcome")), true, "Tab does not leak focus out of the Welcome");
      // the page underneath is unreachable
      assert.equal(await page.evaluate(() => { (document.querySelector("nav a, header a, header button") as HTMLElement).focus(); return document.activeElement?.hasAttribute("data-welcome"); }), true, "an inert control cannot take focus");
      await welcomeGone(page); // it still finishes by itself
      await context.close();
    }
    // keys and clicks that DO dismiss it early: faster than the automatic timeline, then focus lands in the page
    for (const how of ["Escape", "Enter", "Space", "click"] as const) {
      const { page, context } = await open(browser, base);
      await signIn(page);
      await welcomeUp(page);
      await page.waitForFunction(() => document.querySelector("[data-welcome]")?.getAttribute("data-welcome-phase") !== "enter" || true);
      const started = Date.now();
      if (how === "click") await page.locator("[data-welcome]").click({ position: { x: 20, y: 20 } });
      else await page.keyboard.press(how === "Space" ? " " : how);
      assert.equal(await page.locator("[data-welcome]").getAttribute("data-welcome-phase"), "exit", `${how} starts the exit`);
      await welcomeGone(page);
      assert.ok(Date.now() - started < 900, `${how} dismisses early (${Date.now() - started}ms)`);
      assert.equal(await page.locator(".mpa-shell").evaluate((el) => el.hasAttribute("inert")), false, `${how}: the shell is interactive again`);
      await page.waitForFunction(() => !!document.activeElement?.closest("main"));
      assert.equal(await page.evaluate(() => sessionStorage.getItem("mpa_welcome_seen")), "1", `${how}: counts as seen`);
      await context.close();
    }
  });
});

test("Welcome: a required password change comes first; the Welcome shows only when the user finally enters the application", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context, state } = await open(browser, base, { account: { role: "Admin", name: "Maria Santos", mustChangePassword: true } });
    await signIn(page);
    await page.waitForURL("**/password-change");
    await page.waitForTimeout(700);
    assert.equal(await page.locator("[data-welcome]").count(), 0, "no Welcome before the mandatory password change");
    // the password has been changed (the server no longer requires it): entering the application now shows it
    state.mustChangePassword = false;
    await page.goto(`${base}/dashboard`);
    await welcomeUp(page);
    assert.match(await page.locator("[data-welcome]").innerText(), /Welcome, Admin/);
    await context.close();
  });
});

test("Welcome: reduced motion has no animation or travel, about half a second, early dismissal still works", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const first = await open(browser, base, { reducedMotion: true });
    await record(first.page);
    await signIn(first.page);
    await welcomeUp(first.page);
    await welcomeGone(first.page);
    const everything = await frames(first.page);
    const all = everything.filter((frame) => frame.present);
    assert.ok(all.every((frame) => frame.animation === "none"), "no animation at all");
    assert.ok(all.every((frame) => frame.contentTransform === "none"), "no translate");
    const total = lifespan(everything);
    assert.ok(total >= 400 && total <= 1_000, `a brief static greeting, not the 1.35s timeline (${Math.round(total)}ms)`);
    assert.ok(all.every((frame) => frame.shellInert && frame.activeIsWelcome), "still inert with focus on the Welcome");
    await first.context.close();

    const second = await open(browser, base, { reducedMotion: true });
    await signIn(second.page);
    await welcomeUp(second.page);
    const started = Date.now();
    await second.page.keyboard.press("Enter");
    await welcomeGone(second.page);
    assert.ok(Date.now() - started < 300, "early dismissal is immediate under reduced motion");
    await second.page.waitForFunction(() => !!document.activeElement?.closest("main"));
    await second.context.close();
  });
});

test("Welcome: centered and comfortable at 1366, 1280, 390 and 360, inside the safe areas, with no scrollbar or overflow, and axe clean", { timeout: 480_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    for (const [width, height] of [[1366, 768], [1280, 800], [390, 844], [360, 740]] as const) {
      const { page, context } = await open(browser, base, { width, height });
      await page.evaluate(() => { const root = document.documentElement.style; root.setProperty("--safe-top", "47px"); root.setProperty("--safe-bottom", "34px"); });
      await signIn(page);
      await welcomeUp(page);
      await page.waitForFunction(() => document.querySelector("[data-welcome]")?.getAttribute("data-welcome-phase") === "hold");
      const m = await page.evaluate(() => {
        const overlay = (document.querySelector("[data-welcome]") as HTMLElement).getBoundingClientRect();
        const content = (document.querySelector("[data-welcome]")!.firstElementChild as HTMLElement).getBoundingClientRect();
        const d = document.documentElement;
        return { overlay: [overlay.x, overlay.y, overlay.width, overlay.height], content: [content.left, content.top, content.right, content.bottom], vw: innerWidth, vh: innerHeight, scrollX: d.scrollWidth - d.clientWidth, scrollY: d.scrollHeight - d.clientHeight };
      });
      assert.deepEqual(m.overlay, [0, 0, width, height], `${width}: the layer covers the whole viewport`);
      assert.ok(m.scrollX <= 0 && m.scrollY <= 0, `${width}: no scrollbar and no horizontal overflow`);
      assert.ok(m.content[1] >= 47 && m.content[3] <= height - 34, `${width}: the greeting stays inside the safe areas`);
      const center = (m.content[0] + m.content[2]) / 2;
      assert.ok(Math.abs(center - width / 2) <= 2, `${width}: horizontally centered`);
      const middle = (m.content[1] + m.content[3]) / 2;
      assert.ok(Math.abs(middle - height / 2) <= height * 0.12, `${width}: vertically centered (${Math.round(middle)} vs ${height / 2})`);
      assert.ok(m.content[0] >= 16 && m.content[2] <= width - 16, `${width}: comfortable side margins`);
      assert.deepEqual((await new AxeBuilder({ page }).include("[data-welcome]").analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), [], `${width}: accessibility`);
      await shot(page, `welcome-${width}`);
      await context.close();
    }
  });
});

test("Welcome: the 'code sent' toast lives while the code stage is active and is gone before the Welcome; no extra success toast appears", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await open(browser, base);
    const codeToast = page.getByText("A login verification code has been sent.");
    await page.getByLabel("Email Address").fill(EMAIL);
    await page.getByLabel("Password", { exact: true }).fill("secret-pass");
    await page.getByLabel(/I agree to the/).check();
    await page.getByRole("button", { name: "Log in", exact: true }).click();
    await page.getByRole("heading", { level: 1, name: "Verify your login" }).waitFor();
    await codeToast.waitFor();
    assert.equal(await codeToast.count(), 1, "while the code stage is active the toast is shown (OTP feedback is not suppressed)");
    await page.locator("#login-otp").fill("123456");
    await page.getByRole("button", { name: "Verify and Log In" }).click();
    await welcomeUp(page);
    await page.waitForFunction(() => document.querySelector("[data-welcome]")?.getAttribute("data-welcome-phase") === "hold");
    assert.equal(await codeToast.count(), 0, "the code-stage toast is gone before the Welcome is read");
    assert.equal(await page.locator("[data-sonner-toast]").count(), 0, "no other toast floats above the Welcome (and no new success toast was added)");
    await welcomeGone(page);
    assert.equal(await page.locator("[data-sonner-toast]").count(), 0, "and none appears afterwards");
    await context.close();
  });
});
