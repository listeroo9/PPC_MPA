import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";

/**
 * The auth card shakes once for a REJECTED sign-in attempt (the server refused the credentials or the code) and for nothing else. The shake is
 * supplementary: the error text, its alert semantics and the focus behaviour are unchanged. Mocked API; the Web Animations API is spied on so
 * every shake is counted and its travel is sampled frame by frame.
 */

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

type Mode = { login: "ok" | 401 | 400 | 429 | 503 | "network"; verify: 401 | 400 | 429 | 503 | "network" };

async function openLogin(browser: Browser, base: string, modes: Mode, options: { reducedMotion?: boolean; width?: number; height?: number } = {}) {
  const context: BrowserContext = await browser.newContext({ viewport: { width: options.width ?? 1366, height: options.height ?? 768 }, reducedMotion: options.reducedMotion ? "reduce" : "no-preference" });
  // count every shake: a Web Animation on an element whose keyframes are translateX offsets
  await context.addInitScript(() => {
    const w = window as unknown as { __shakes: Array<{ t: number; frames: string[]; duration: number }> };
    w.__shakes = [];
    const original = Element.prototype.animate;
    Element.prototype.animate = function patched(this: Element, keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) {
      const frames = Array.isArray(keyframes) ? keyframes.map((frame) => String((frame as Keyframe).transform ?? "")) : [];
      if (frames.length && frames.every((frame) => /^translateX\(/.test(frame))) w.__shakes.push({ t: performance.now(), frames, duration: typeof options === "object" ? Number(options?.duration) : Number(options) });
      return original.call(this, keyframes as Keyframe[], options);
    };
  });
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const fail = async (mode: 401 | 400 | 429 | 503 | "network") => {
      if (mode === "network") return route.abort("connectionrefused");
      return route.fulfill({ status: mode, contentType: "application/json", headers: mode === 429 ? { "retry-after": "30" } : {}, body: JSON.stringify({ detail: "No active account found with the given credentials." }) });
    };
    if (url.pathname.endsWith("/auth/refresh/") || url.pathname.endsWith("/auth/me/")) return route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ detail: "No session." }) });
    if (url.pathname.endsWith("/system-settings/public/")) return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    if (url.pathname.endsWith("/auth/login/")) {
      if (modes.login !== "ok") return fail(modes.login);
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ challenge_id: "chal-1", purpose: "login_mfa", expires_at: future(600), resend_available_at: future(60) }) });
    }
    if (url.pathname.endsWith("/auth/login/verify/")) return fail(modes.verify);
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
  await page.goto(`${base}/login`);
  await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
  await page.waitForFunction(() => document.getAnimations().length === 0);
  return { page, context, modes };
}

const shakes = (page: Page) => page.evaluate(() => (window as unknown as { __shakes: unknown[] }).__shakes.length);
const fillCredentials = async (page: Page) => {
  await page.getByLabel("Email Address").fill("staff@example.test");
  await page.getByLabel("Password", { exact: true }).fill("secret-pass");
  await page.getByLabel(/I agree to the/).check();
};
const submitCredentials = (page: Page) => page.getByRole("button", { name: "Log in", exact: true }).click();
/** Horizontal position and width of the card. (An error alert makes the card taller and re-centres it vertically, so only the horizontal axis says whether a shake left it where it was.) */
const cardRect = (page: Page) => page.evaluate(() => { const card = document.querySelector("[data-auth-brand]")!.parentElement!; const r = card.getBoundingClientRect(); return [r.x, r.width]; });

/** Samples the card's horizontal offset (from its resting position) on every frame for `ms`. */
async function sampleTravel(page: Page, rest: number[], ms: number) {
  return page.evaluate(({ restX, duration }) => new Promise<number[]>((resolveSamples) => {
    const samples: number[] = [];
    const card = document.querySelector("[data-auth-brand]")!.parentElement!;
    const start = performance.now();
    const tick = () => { samples.push(card.getBoundingClientRect().x - restX); if (performance.now() - start < duration) requestAnimationFrame(tick); else resolveSamples(samples); };
    tick();
  }), { restX: rest[0], duration: ms });
}

test("a rejected login shakes the card once and replays on a second rejection; the error and the entered values stay", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await openLogin(browser, base, { login: 401, verify: 401 });
    const rest = await cardRect(page);
    await fillCredentials(page);
    const first = sampleTravel(page, rest, 700);
    await submitCredentials(page);
    const alert = page.getByRole("alert").filter({ hasText: /Check your email address and password|incorrect|invalid|credentials/i });
    await page.getByRole("alert").first().waitFor();
    const travel = await first;
    assert.equal(await shakes(page), 1, "one shake for the rejection");
    const spy = await page.evaluate(() => (window as unknown as { __shakes: Array<{ frames: string[]; duration: number }> }).__shakes[0]);
    assert.deepEqual(spy.frames, ["translateX(0px)", "translateX(-5px)", "translateX(5px)", "translateX(-3px)", "translateX(3px)", "translateX(0px)"], "left, right, smaller left, smaller right, rest");
    assert.ok(spy.duration >= 250 && spy.duration <= 350, `about 300ms (${spy.duration}ms, from --motion-shake)`);
    assert.ok(Math.min(...travel) < -2 && Math.max(...travel) > 2, "the card really moves both ways");
    assert.ok(travel.every((x) => Math.abs(x) <= 5.5), "never more than 5px");
    assert.ok(Math.abs(travel[travel.length - 1]) < 0.01, "it ends exactly where it started");
    assert.deepEqual(await cardRect(page), rest, "the card is back at its exact resting position and size");
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("[data-auth-brand]")!.parentElement!).transform), "none", "no transform is left behind");
    assert.ok(await alert.count() > 0 || (await page.getByRole("alert").count()) > 0, "the error text is shown (the shake is supplementary)");
    assert.equal(await page.getByRole("heading", { level: 1, name: "Management Login" }).count(), 1, "still on the credentials stage");
    assert.equal(await page.getByLabel("Email Address").inputValue(), "staff@example.test", "the entered email is kept");

    // a second rejection straight away replays it
    await page.waitForTimeout(450);
    await page.getByLabel("Password", { exact: true }).fill("another-wrong-pass");
    const second = sampleTravel(page, rest, 700);
    await submitCredentials(page);
    const travel2 = await second;
    assert.equal(await shakes(page), 2, "the second consecutive rejection shakes again (replays reliably)");
    assert.ok(Math.min(...travel2) < -2 && Math.max(...travel2) > 2);
    assert.deepEqual(await cardRect(page), rest, "and returns to rest again");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, "no horizontal overflow");
    assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), [], "accessibility");
    await context.close();
  });
});

test("a rejected verification code shakes, stays on the code stage with its error, and can be corrected at once", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await openLogin(browser, base, { login: "ok", verify: 401 });
    await fillCredentials(page);
    await submitCredentials(page);
    await page.getByRole("heading", { level: 1, name: "Verify your login" }).waitFor();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const rest = await cardRect(page);
    assert.equal(await shakes(page), 0, "moving to the code stage is not a rejection");
    await page.locator("#login-otp").fill("123456");
    await page.getByRole("button", { name: "Verify and Log In" }).click();
    await page.getByRole("alert").filter({ hasText: /incorrect or expired/i }).waitFor();
    assert.equal(await shakes(page), 1, "the rejected code shakes the card");
    await page.waitForTimeout(450);
    assert.deepEqual(await cardRect(page), rest, "the card is back at rest");
    assert.equal(await page.getByRole("heading", { level: 1, name: "Verify your login" }).count(), 1, "still on the code stage");
    await page.locator("#login-otp").fill("654321");
    assert.equal(await page.locator("#login-otp").inputValue(), "654321", "the field is immediately editable");
    await page.getByRole("button", { name: "Verify and Log In" }).click();
    await page.waitForFunction(() => (window as unknown as { __shakes: unknown[] }).__shakes.length === 2);
    await context.close();
  });
});

test("no shake for anything that is not a rejected attempt: empty fields, the unchecked agreement, a rate limit, a server error or a network failure", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context, modes } = await openLogin(browser, base, { login: 429, verify: 401 });
    // client-side: empty fields (Enter submits the form; the button itself is disabled until the agreement is ticked)
    await page.getByLabel(/I agree to the/).check();
    await page.getByLabel("Email Address").focus();
    await page.keyboard.press("Enter");
    await page.getByRole("alert").filter({ hasText: "Enter your email address and password." }).waitFor();
    assert.equal(await shakes(page), 0, "empty required fields do not shake");
    // client-side: the agreement not ticked
    await page.getByLabel(/I agree to the/).uncheck();
    await page.getByLabel("Email Address").fill("staff@example.test");
    await page.getByLabel("Password", { exact: true }).fill("secret-pass");
    // (the submit button is disabled until the agreement is ticked, so the form is submitted directly to reach the client-side check)
    await page.evaluate(() => (document.querySelector("form") as HTMLFormElement).requestSubmit());
    await page.getByRole("alert").filter({ hasText: "Please agree to the Terms and Conditions." }).waitFor();
    assert.equal(await shakes(page), 0, "the unchecked agreement does not shake");
    await page.getByLabel(/I agree to the/).check();
    for (const mode of [429, 503, "network"] as const) {
      modes.login = mode;
      await submitCredentials(page);
      await page.waitForFunction(() => !document.querySelector("button[aria-busy=true], form[aria-busy=true]"));
      await page.waitForTimeout(350);
      assert.equal(await shakes(page), 0, `${mode}: not a rejection, no shake`);
      assert.ok((await page.getByRole("alert").count()) > 0, `${mode}: the error is still shown`);
    }
    // and the same code-stage failures
    modes.login = "ok";
    await submitCredentials(page);
    await page.getByRole("heading", { level: 1, name: "Verify your login" }).waitFor();
    await page.locator("#login-otp").fill("123456");
    for (const mode of [429, 503] as const) {
      modes.verify = mode;
      await page.getByRole("button", { name: "Verify and Log In" }).click();
      await page.getByRole("alert").waitFor();
      await page.waitForTimeout(350);
      assert.equal(await shakes(page), 0, `code ${mode}: no shake`);
    }
    // an incomplete code is caught before any request
    await page.locator("#login-otp").fill("12");
    await page.getByRole("button", { name: "Verify and Log In" }).click();
    await page.getByRole("alert").filter({ hasText: "Enter the 6-digit verification code." }).waitFor();
    assert.equal(await shakes(page), 0, "a malformed code does not shake");
    await context.close();
  });
});

test("reduced motion: a rejected attempt shows its error and does NOT shake", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await openLogin(browser, base, { login: 401, verify: 401 }, { reducedMotion: true });
    const rest = await cardRect(page);
    await fillCredentials(page);
    await submitCredentials(page);
    const alert = page.getByRole("alert").filter({ hasText: /No active account found/ });
    await alert.waitFor();
    await page.waitForTimeout(400);
    assert.equal(await shakes(page), 0, "no shake under reduced motion");
    assert.deepEqual(await cardRect(page), rest);
    assert.ok((await alert.innerText()).length > 10, "the error is still explained in text");
    assert.equal(await alert.getAttribute("role"), "alert", "with its alert semantics");
    await context.close();
  });
});

test("the shake fits at phone widths: no horizontal overflow, the card back at rest", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    for (const [width, height] of [[390, 844], [360, 740]] as const) {
      const { page, context } = await openLogin(browser, base, { login: 401, verify: 401 }, { width, height });
      const rest = await cardRect(page);
      await fillCredentials(page);
      const overflow = page.evaluate(() => new Promise<number>((resolveOverflow) => {
        let worst = 0; const start = performance.now();
        const tick = () => { worst = Math.max(worst, document.documentElement.scrollWidth - document.documentElement.clientWidth); if (performance.now() - start < 700) requestAnimationFrame(tick); else resolveOverflow(worst); };
        tick();
      }));
      await submitCredentials(page);
      assert.ok((await overflow) <= 0, `${width}: the shake never makes the page scroll sideways`);
      assert.equal(await shakes(page), 1);
      assert.deepEqual(await cardRect(page), rest, `${width}: back at rest`);
      await context.close();
    }
  });
});
