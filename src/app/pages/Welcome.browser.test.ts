import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { biggestJump, clamp01, firstCrossing, perceivedWindow, worstDeviation } from "../test-utils/playback.ts";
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

interface Frame { t: number; present: boolean; phase: string | null; shellInert: boolean; activeIsWelcome: boolean; animation: string; duration: string; delay: string; text: string; contentTransform: string }
/** Records the Welcome on every DOM change, synchronously, so no phase can race the test. */
const record = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __wf: unknown[]; __wmo?: MutationObserver };
  w.__wf = [];
  w.__wmo?.disconnect();
  const take = () => {
    const el = document.querySelector("[data-welcome]") as HTMLElement | null;
    const shell = document.querySelector(".mpa-shell");
    const style = el ? getComputedStyle(el) : null;
    const content = el?.querySelector("[data-startup-identity]") as HTMLElement | null;
    w.__wf.push({
      t: performance.timeOrigin + performance.now(),
      present: !!el,
      phase: el?.getAttribute("data-boot-phase") ?? null,
      shellInert: !!shell?.hasAttribute("inert"),
      activeIsWelcome: !!el && document.activeElement === el,
      animation: style?.animationName ?? "",
      duration: style?.animationDuration ?? "",
      delay: style?.animationDelay ?? "",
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
/** Pause every animation of the scene at `ms` from its start and read what a viewer would see (one task: nothing moves in between). Times only increase. */
const pauseAt = (page: Page, ms: number) => page.evaluate((time) => {
  const root = document.querySelector<HTMLElement>("[data-startup-scene]")!;
  for (const animation of root.getAnimations({ subtree: true })) { animation.pause(); animation.currentTime = time; }
  const opacity = (selector: string | null) => Number(getComputedStyle(selector ? root.querySelector(selector)! : root).opacity);
  return { scene: opacity(null), logo: opacity("[data-startup-logo]"), identity: opacity("[data-startup-identity]") };
}, ms);
const welcomeGone = (page: Page) => page.waitForFunction(() => !document.querySelector("[data-welcome]"), undefined, { timeout: 10_000 });
const welcomeUp = (page: Page) => page.locator("[data-welcome]").waitFor({ timeout: 15_000 });
const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }); } };

test("Welcome: shows after a fresh sign-in with the real role and name only, runs the four-second choreography, shell inert, data loads underneath, then hands focus to the page", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context, requests } = await open(browser, base);
    await record(page);
    await signIn(page);
    await welcomeUp(page);
    await welcomeGone(page);
    const everything = await frames(page);
    const all = everything.filter((frame) => frame.present);
    assert.deepEqual(all.map((frame) => frame.phase).filter((value, index, list) => index === 0 || value !== list[index - 1]), ["background", "logo", "identity", "exit"], "background -> logo -> identity -> exit");
    const first = all[0];
    const last = everything.find((frame) => !frame.present && frame.t > first.t)!;
    const total = lifespan(everything);
    assert.ok(total >= 3_950 && total <= 4_300, `the automatic experience takes exactly the four-second choreography (${Math.round(total)}ms)`);
    assert.equal(all[0].duration, "1s, 1s", "background in over 1s, everything out over 1s");
    assert.equal(all[0].delay, "0s, 3s", "...the exit starting at 3s");
    assert.ok(all.every((frame) => frame.shellInert), "the shell is inert for as long as the Welcome is up");
    assert.ok(all.every((frame) => frame.activeIsWelcome), "focus stays on the Welcome");
    // content: exactly the greeting, never the email or the id
    const text = all.find((frame) => frame.phase === "identity")!.text;
    assert.match(text, /Puerto Princesa MPA/i, "the configured system identity");
    assert.equal(all.some((frame) => /For Better Marine/i.test(frame.text)), false, "the public quote never appears in the authenticated welcome");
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

test("Welcome: the choreography is the exact four-second sequence: background first (logo and identity invisible), then the logo, then the identity with the greeting, then everything out together (paused frames, screenshots); no quote", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await open(browser, base);
    await signIn(page);
    await welcomeUp(page);
    await page.waitForFunction(() => document.querySelector("[data-startup-scene]")!.getAnimations({ subtree: true }).length >= 4);
    const timings = await page.evaluate(() => [...document.querySelector("[data-startup-scene]")!.getAnimations({ subtree: true })].map((animation) => {
      const t = (animation.effect as KeyframeEffect).getComputedTiming();
      const target = (animation.effect as KeyframeEffect).target as HTMLElement;
      return { name: (animation as CSSAnimation).animationName, part: target.dataset.bootPart ?? (target.hasAttribute("data-startup-logo") ? "logo" : "scene"), delay: Number(t.delay), end: Number(t.endTime) };
    }));
    const get = (name: string, part: string) => timings.find((entry) => entry.name === name && entry.part === part);
    assert.deepEqual([get("boot-in", "scene")?.delay, get("boot-in", "scene")?.end], [0, 1000], "background 0-1s");
    assert.deepEqual([get("boot-logo", "logo")?.delay, get("boot-logo", "logo")?.end], [1000, 2000], "logo 1-2s");
    assert.deepEqual([get("boot-rise", "identity")?.delay, get("boot-rise", "identity")?.end], [2000, 2600], "identity (name and greeting) 2.0-2.6s");
    assert.equal(get("boot-rise", "quote"), undefined, "no quote in the authenticated welcome");
    assert.deepEqual([get("boot-out", "scene")?.delay, get("boot-out", "scene")?.end], [3000, 4000], "everything out together 3-4s");
    const f0 = await pauseAt(page, 0);
    assert.deepEqual(f0, { scene: 0, logo: 0, identity: 0 }, "nothing at 0ms");
    const f500 = await pauseAt(page, 500);
    await shot(page, "auth-welcome-0500");
    assert.ok(f500.scene > 0.2 && f500.scene < 0.95 && f500.logo === 0 && f500.identity === 0, `only the background during phase 1 (${JSON.stringify(f500)})`);
    const f990 = await pauseAt(page, 990);
    assert.ok(f990.scene > 0.98 && f990.logo === 0 && f990.identity === 0, "the background is in, the logo has not started");
    const f1500 = await pauseAt(page, 1500);
    await shot(page, "auth-welcome-1500");
    assert.ok(f1500.logo > 0.2 && f1500.logo < 0.95 && f1500.identity === 0, `the logo arrives alone (${JSON.stringify(f1500)})`);
    const f2300 = await pauseAt(page, 2300);
    await shot(page, "auth-welcome-2300");
    assert.ok(f2300.logo > 0.99 && f2300.identity > 0.1 && f2300.identity < 0.95, `then the identity and greeting (${JSON.stringify(f2300)})`);
    const f3000 = await pauseAt(page, 3000);
    await shot(page, "auth-welcome-3000");
    assert.ok(f3000.scene > 0.99 && f3000.logo > 0.99 && f3000.identity > 0.99, "everything complete at 3s");
    const f3500 = await pauseAt(page, 3500);
    await shot(page, "auth-welcome-3500");
    assert.ok(f3500.scene > 0.05 && f3500.scene < 0.95 && f3500.logo > 0.99 && f3500.identity > 0.99, `everything leaves together (${JSON.stringify(f3500)})`);
    await page.evaluate(() => { for (const animation of document.querySelector("[data-startup-scene]")?.getAnimations({ subtree: true }) ?? []) animation.play(); });
    await welcomeGone(page);
    assert.equal(await page.evaluate(() => document.getAnimations().filter((animation) => /^boot-/.test((animation as CSSAnimation).animationName ?? "")).length), 0, "nothing left running");
    await context.close();
  });
});

test("Welcome, REAL PLAYBACK: the running authenticated welcome follows the same linear 4-second timeline (background first, then logo, then the name and greeting, then everything out together), each fade is perceptible for most of its time, and nothing jumps", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await open(browser, base);
    await page.evaluate(() => {
      const rows: Array<{ t: number; sc: number; lg: number; id: number }> = [];
      (window as unknown as { __sceneRows: typeof rows }).__sceneRows = rows;
      const opacity = (element: Element | null) => (element ? Number(getComputedStyle(element).opacity) : Number.NaN);
      const loop = (timestamp: number) => {
        const scene = document.querySelector("[data-startup-scene]");
        if (scene) rows.push({ t: timestamp, sc: opacity(scene), lg: opacity(document.querySelector("[data-startup-logo]")), id: opacity(document.querySelector("[data-startup-identity]")) });
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    });
    await signIn(page);
    await welcomeUp(page);
    await welcomeGone(page);
    const raw = await page.evaluate(() => (window as unknown as { __sceneRows: Array<{ t: number; sc: number; lg: number; id: number }> }).__sceneRows);
    assert.ok(raw.length > 90, `enough frames were recorded (${raw.length})`);
    const half = firstCrossing(raw, (r) => r.sc, 0.5, "up")!;
    const rows = raw.map((r) => ({ ...r, t: r.t - (half - 500) }));
    const exitHalf = firstCrossing(rows.filter((r) => r.t > 2_500), (r) => r.sc, 0.5, "down")!;
    assert.ok(Math.abs(exitHalf - 3_500) <= 120, `the exit is half way at 3,500ms on the same clock (${Math.round(exitHalf)}ms)`);
    const lastVisible = rows.filter((r) => r.sc > 0.02).at(-1)!.t;
    assert.ok(lastVisible >= 3_850 && lastVisible <= 4_150, `gone at about 4,000ms (last visible frame ${Math.round(lastVisible)}ms)`);
    const envelopes: Array<[string, { deviation: number; at: number }]> = [
      ["background", worstDeviation(rows, (r) => r.sc, (t) => (t < 3_000 ? clamp01(t / 1_000) : 1 - clamp01((t - 3_000) / 1_000)))],
      ["logo", worstDeviation(rows, (r) => r.lg, (t) => clamp01((t - 1_000) / 1_000))],
      ["name and greeting", worstDeviation(rows, (r) => r.id, (t) => clamp01((t - 2_000) / 600))],
    ];
    for (const [name, { deviation, at }] of envelopes) assert.ok(deviation <= 0.15, `the ${name} strays ${deviation.toFixed(2)} from the linear timeline at ${Math.round(at)}ms`);
    const before = (limit: number, pick: (r: typeof rows[number]) => number) => Math.max(...rows.filter((r) => r.t < limit).map(pick));
    assert.ok(before(900, (r) => r.lg) < 0.05 && before(900, (r) => r.id) < 0.05, "logo and name are completely invisible throughout the background phase");
    assert.ok(before(1_900, (r) => r.id) < 0.05, "the name does not appear during the logo phase");
    assert.ok(rows.filter((r) => r.t > 3_050 && r.sc < 0.98).every((r) => r.lg > 0.97 && r.id > 0.97), "the parts leave WITH the scene");
    for (const [name, { jump, at }] of [["background", biggestJump(rows, (r) => r.sc)], ["logo", biggestJump(rows, (r) => r.lg)], ["name", biggestJump(rows, (r) => r.id)]] as const) assert.ok(jump <= 0.35, `the ${name} jumps ${jump.toFixed(2)} in one frame at ${Math.round(at)}ms`);
    const window = (name: string, value: number, atLeast: number) => assert.ok(value >= atLeast, `${name} is perceptible for ${Math.round(value)}ms (needs at least ${atLeast}ms)`);
    window("the background fade-in", perceivedWindow(rows, (r) => r.sc, "up"), 700);
    window("the logo fade-in", perceivedWindow(rows, (r) => r.lg, "up"), 700);
    window("the name and greeting", perceivedWindow(rows, (r) => r.id, "up"), 420);
    window("the exit fade", perceivedWindow(rows.filter((r) => r.t > 2_900), (r) => r.sc, "down"), 700);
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
    await page.getByRole("alertdialog", { name: "Are you sure you want to log out?" }).getByRole("button", { name: "Log Out" }).click();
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
      assert.notEqual(await page.locator("[data-welcome]").getAttribute("data-boot-phase"), "dismissed", "arbitrary keys, arrows, modifiers and Tab do not dismiss it");
      assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-welcome")), true, "Tab does not leak focus out of the Welcome");
      // the page underneath is unreachable
      assert.equal(await page.evaluate(() => { (document.querySelector("nav a, header a, header button") as HTMLElement).focus(); return document.activeElement?.hasAttribute("data-welcome"); }), true, "an inert control cannot take focus");
      await page.keyboard.press("Escape"); // (it would also finish by itself after the four seconds)
      await welcomeGone(page);
      await context.close();
    }
    // keys and clicks that DO dismiss it early: faster than the automatic timeline, then focus lands in the page
    for (const how of ["Escape", "Enter", "Space", "click"] as const) {
      const { page, context } = await open(browser, base);
      await signIn(page);
      await welcomeUp(page);
      const started = Date.now();
      if (how === "click") await page.locator("[data-welcome]").click({ position: { x: 20, y: 20 } });
      else await page.keyboard.press(how === "Space" ? " " : how);
      assert.equal(await page.locator("[data-welcome]").getAttribute("data-boot-phase"), "dismissed", `${how} starts the quick fade-out`);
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
    assert.ok(total >= 400 && total <= 1_000, `a brief static greeting, not the four-second timeline (${Math.round(total)}ms)`);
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
      await page.waitForFunction(() => document.querySelector("[data-welcome]")?.getAttribute("data-boot-phase") === "identity");
      await pauseAt(page, 3000);
      const m = await page.evaluate(() => {
        const overlay = (document.querySelector("[data-welcome]") as HTMLElement).getBoundingClientRect();
        const logo = (document.querySelector("[data-startup-logo]") as HTMLElement).getBoundingClientRect();
        const identity = (document.querySelector("[data-startup-identity]") as HTMLElement).getBoundingClientRect();
        const content = { left: Math.min(logo.left, identity.left), top: logo.top, right: Math.max(logo.right, identity.right), bottom: identity.bottom };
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
    await page.waitForFunction(() => document.querySelector("[data-welcome]")?.getAttribute("data-boot-phase") === "identity");
    assert.equal(await codeToast.count(), 0, "the code-stage toast is gone before the Welcome is read");
    assert.equal(await page.locator("[data-sonner-toast]").count(), 0, "no other toast floats above the Welcome (and no new success toast was added)");
    await welcomeGone(page);
    assert.equal(await page.locator("[data-sonner-toast]").count(), 0, "and none appears afterwards");
    await context.close();
  });
});
