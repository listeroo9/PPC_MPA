import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";

/**
 * Auth phase: the Login card keeps its logo + system name still while credentials <-> OTP change underneath (StageSwitch), focus lands in the
 * first frame of each stage, the leaving form is inert (never two interactive forms), the card keeps its width, and reduced motion swaps at once.
 * The API is mocked; nothing about authentication itself is under test here. UI8_SHOTS=<dir> writes screenshots for review.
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

async function openLogin(browser: Browser, base: string, size: { width: number; height: number }, reducedMotion = false): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext({ viewport: size, reducedMotion: reducedMotion ? "reduce" : "no-preference", hasTouch: size.width < 800 });
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = { detail: "Not found." };
    if (url.pathname.endsWith("/auth/refresh/") || url.pathname.endsWith("/auth/me/")) { status = 401; body = { detail: "No session." }; }
    else if (url.pathname.endsWith("/system-settings/public/")) body = {};
    else if (url.pathname.endsWith("/auth/login/")) body = { challenge_id: "chal-1", purpose: "login_mfa", expires_at: future(600), resend_available_at: future(60) };
    else if (url.pathname.endsWith("/auth/login/verify/")) { status = 401; body = { detail: "Invalid code." }; }
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/login`);
  await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
  await page.waitForFunction(() => document.getAnimations().length === 0); // the page's own opening (fade + hair of scale) is over: measure real sizes
  return { page, context };
}

const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }); } };

interface Frame {
  phases: string[];
  stage: string | null;
  inert: boolean;
  ariaHidden: string | null;
  direction: string | null;
  duration: string;
  active: string;
  interactiveForms: number;
  logo: [number, number, number, number];
  cardLeft: number;
  cardWidth: number;
  overflowX: number;
}

/** Records the login card on every DOM change (synchronously, so a 160-240ms change cannot race the test). */
const record = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __frames: unknown[]; __mo?: MutationObserver };
  w.__frames = [];
  w.__mo?.disconnect();
  const take = () => {
    const stages = [...document.querySelectorAll("[data-stage]")] as HTMLElement[];
    const stage = stages[0] ?? null;
    const logo = document.querySelector("[data-auth-brand] img") as HTMLElement | null;
    const card = document.querySelector("[data-auth-brand]")?.parentElement as HTMLElement | null;
    const logoRect = logo?.getBoundingClientRect();
    const cardRect = card?.getBoundingClientRect();
    w.__frames.push({
      phases: stages.map((el) => `${el.getAttribute("data-stage")}:${el.getAttribute("data-stage-phase")}`),
      stage: stage?.getAttribute("data-stage") ?? null,
      inert: !!stage?.hasAttribute("inert"),
      ariaHidden: stage?.getAttribute("aria-hidden") ?? null,
      direction: stage?.getAttribute("data-stage-direction") ?? null,
      duration: stage ? getComputedStyle(stage).animationDuration : "",
      active: document.activeElement?.id ?? document.activeElement?.tagName ?? "",
      interactiveForms: [...document.querySelectorAll("form")].filter((form) => !form.closest("[inert]") && form.closest("[aria-hidden=true]") === null).length,
      logo: logoRect ? [logoRect.x, logoRect.y, logoRect.width, logoRect.height] : [0, 0, 0, 0],
      cardLeft: cardRect?.left ?? 0,
      cardWidth: cardRect?.width ?? 0,
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    });
  };
  const mo = new MutationObserver(take);
  mo.observe(document.getElementById("root")!, { subtree: true, childList: true, attributes: true });
  w.__mo = mo;
  take();
});
const frames = (page: Page) => page.evaluate(() => (window as unknown as { __frames: unknown[] }).__frames) as Promise<Frame[]>;
const phaseSequence = (all: Frame[]) => all.flatMap((frame) => frame.phases).filter((value, index, list) => index === 0 || value !== list[index - 1]);
const settled = (page: Page) => page.waitForFunction(() => { const stages = document.querySelectorAll("[data-stage]"); return stages.length === 1 && stages[0].getAttribute("data-stage-phase") === "idle"; });

async function submitCredentials(page: Page) {
  await page.getByLabel("Email Address").fill("staff@example.test");
  await page.getByLabel("Password", { exact: true }).fill("secret-pass");
  await page.getByLabel(/I agree to the/).check();
  await page.getByRole("button", { name: "Log in", exact: true }).click();
}

test("Auth: the logo and system name stay still, credentials -> OTP exits then enters, one interactive form, OTP focused in the first frame, Back reverses and refocuses the email", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await openLogin(browser, base, { width: 1366, height: 768 });
    // branding: decorative logo with fixed dimensions, system name as text, present on the credentials stage
    const logo = page.locator("[data-auth-brand] img");
    assert.equal(await logo.getAttribute("alt"), "", "the logo is decorative (the system name sits right beside it)");
    assert.equal(await logo.getAttribute("aria-hidden"), "true");
    assert.equal(await page.locator("main").getByRole("img").count(), 0, "no redundant accessible image on the card");
    assert.deepEqual([await logo.getAttribute("width"), await logo.getAttribute("height")], ["56", "56"], "explicit dimensions: no layout shift");
    const box = (await logo.boundingBox())!;
    assert.ok(Math.abs(box.width - 56) < 0.5 && Math.abs(box.height - 56) < 0.5, `56px on desktop (${box.width}x${box.height})`);
    assert.equal(await logo.evaluate((el) => { const s = getComputedStyle(el); return [s.filter, s.boxShadow, s.animationName].join("|"); }), "none|none|none", "no filter, shadow or animation");
    assert.equal(await page.locator("[data-stage-switch] [data-auth-brand]").count(), 0, "the branding is outside the transitioning stage");
    await shot(page, "auth-credentials-1366");
    assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), [], "credentials stage accessibility");

    // credentials -> OTP
    await page.waitForFunction(() => document.querySelector("[data-stage-phase]")?.getAttribute("data-stage-phase") === "idle");
    await record(page);
    await submitCredentials(page);
    await page.getByRole("heading", { level: 1, name: "Verify your login" }).waitFor();
    await settled(page);
    const forward = await frames(page);
    assert.deepEqual(phaseSequence(forward), ["credentials:idle", "credentials:exiting", "code:entering", "code:idle"], "the credentials form leaves before the OTP form is mounted");
    const leaving = forward.find((frame) => frame.phases[0] === "credentials:exiting")!;
    assert.deepEqual([leaving.inert, leaving.ariaHidden, leaving.direction], [true, "true", "forward"], "the leaving form is inert and hidden from assistive tech");
    assert.equal(Math.round(parseFloat(leaving.duration) * 1000), 160, "exit ~160ms");
    assert.equal(Math.round(parseFloat(forward.find((frame) => frame.phases[0] === "code:entering")!.duration) * 1000), 240, "enter ~240ms");
    assert.equal(Math.max(...forward.map((frame) => frame.phases.length)), 1, "never two stages in the DOM");
    assert.ok(forward.every((frame) => frame.interactiveForms <= 1), "never two interactive forms at once");
    assert.equal(forward.find((frame) => frame.phases[0] === "code:entering")!.active, "login-otp", "the code field has focus in the first frame it exists, not after the entrance");
    assert.ok(forward.every((frame) => frame.logo.join() === forward[0].logo.join()), "the logo never moves");
    assert.ok(forward.every((frame) => frame.cardWidth === forward[0].cardWidth && frame.cardLeft === forward[0].cardLeft), "the card keeps its width and position (no horizontal jump)");
    assert.ok(forward.every((frame) => frame.overflowX <= 0), "no horizontal overflow at any frame");
    assert.equal(await page.locator("[data-auth-brand] img").count(), 1, "the logo is present on the OTP stage too");
    assert.equal(await page.locator("main").getByRole("img").count(), 0);
    await shot(page, "auth-otp-1366");
    assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), [], "OTP stage accessibility");
    // typing works right away
    await page.keyboard.type("123456");
    assert.equal(await page.locator("#login-otp").inputValue(), "123456");

    // OTP -> credentials (Back): reverse transition, email kept, password and code cleared, email focused
    await record(page);
    await page.getByRole("button", { name: "Back to login" }).click();
    await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
    await settled(page);
    const back = await frames(page);
    assert.deepEqual(phaseSequence(back), ["code:idle", "code:exiting", "credentials:entering", "credentials:idle"]);
    const backLeaving = back.find((frame) => frame.phases[0] === "code:exiting")!;
    assert.deepEqual([backLeaving.inert, backLeaving.ariaHidden, backLeaving.direction], [true, "true", "back"], "the OTP form leaves with the reverse settle");
    assert.ok(back.every((frame) => frame.interactiveForms <= 1));
    assert.equal(back.find((frame) => frame.phases[0] === "credentials:entering")!.active, "email", "the email field takes focus in the first frame of the credentials stage");
    assert.ok(back.every((frame) => frame.logo.join() === forward[0].logo.join()), "the logo never moves on the way back either");
    assert.ok(back.every((frame) => frame.cardWidth === forward[0].cardWidth), "same card width");
    assert.equal(await page.getByLabel("Email Address").inputValue(), "staff@example.test", "the email is preserved");
    assert.equal(await page.getByLabel("Password", { exact: true }).inputValue(), "", "the password is cleared");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "email");
    // a second round trip works (the OTP field starts empty)
    await page.getByLabel("Password", { exact: true }).fill("secret-pass");
    await page.getByRole("button", { name: "Log in", exact: true }).click();
    await page.getByRole("heading", { level: 1, name: "Verify your login" }).waitFor();
    await settled(page);
    assert.equal(await page.locator("#login-otp").inputValue(), "", "an earlier code does not come back");
    await context.close();
  });
});

test("Auth: reduced motion swaps credentials <-> OTP immediately, focus still moves, the logo stays", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await openLogin(browser, base, { width: 1366, height: 768 }, true);
    await page.waitForFunction(() => document.querySelector("[data-stage-phase]")?.getAttribute("data-stage-phase") === "idle");
    await record(page);
    await submitCredentials(page);
    await page.waitForFunction(() => document.activeElement?.id === "login-otp");
    const forward = await frames(page);
    assert.equal(phaseSequence(forward).some((value) => value.endsWith(":exiting") || value.endsWith(":entering")), false, "no exit or enter phase");
    assert.equal(Math.max(...forward.map((frame) => frame.phases.length)), 1);
    assert.ok(forward.every((frame) => frame.logo.join() === forward[0].logo.join()), "the logo is unaffected");
    await record(page);
    await page.getByRole("button", { name: "Back to login" }).click();
    await page.waitForFunction(() => document.activeElement?.id === "email");
    const back = await frames(page);
    assert.equal(phaseSequence(back).some((value) => value.endsWith(":exiting") || value.endsWith(":entering")), false);
    assert.equal(await page.getByLabel("Email Address").inputValue(), "staff@example.test");
    await context.close();
  });
});

test("Auth: logo size, vertical balance, card width and fit at 1366, 1280, 390 and 360", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    for (const [width, height, logoSize] of [[1366, 768, 56], [1280, 800, 56], [390, 844, 48], [360, 740, 48]] as const) {
      const { page, context } = await openLogin(browser, base, { width, height });
      await page.waitForFunction(() => document.querySelector("[data-stage-phase]")?.getAttribute("data-stage-phase") === "idle");
      const measure = async () => page.evaluate(() => {
        const card = document.querySelector("[data-auth-brand]")!.parentElement!.getBoundingClientRect();
        const header = document.querySelector("#auth-main")!.getBoundingClientRect();
        return { cardWidth: card.width, top: card.top, bottom: card.bottom, mainTop: header.top, vh: window.innerHeight, scrollY: document.documentElement.scrollHeight - window.innerHeight, scrollX: document.documentElement.scrollWidth - window.innerWidth };
      });
      const hideLogo = (hidden: boolean) => page.evaluate((flag) => { (document.querySelector("[data-auth-brand] img") as HTMLElement).style.display = flag ? "none" : ""; }, hidden);
      const logoBox = (await page.locator("[data-auth-brand] img").boundingBox())!;
      assert.ok(Math.abs(logoBox.width - logoSize) < 0.5, `${width}: logo is ${logoSize}px (${logoBox.width})`);
      assert.ok(logoBox.width >= (width >= 640 ? 48 : 44) && logoBox.width <= (width >= 640 ? 64 : 56), `${width}: within the approved range`);
      const credentials = await measure();
      await hideLogo(true);
      const credentialsWithout = await measure();
      await hideLogo(false);
      assert.ok(credentials.scrollX <= 0, `${width}: no horizontal overflow`);
      assert.ok(credentials.scrollY <= 0 || credentialsWithout.scrollY > 0, `${width}: the logo does not make a card that fit start scrolling (credentials; scroll ${credentials.scrollY}px)`);
      if (width >= 1280) {
        const above = credentials.top - credentials.mainTop;
        const below = credentials.mainTop + (credentials.vh - credentials.mainTop) - credentials.bottom;
        assert.ok(Math.abs(above - below) <= 140 && above > 0 && below > 0, `${width}: the card is vertically balanced (${Math.round(above)}px above, ${Math.round(below)}px below)`);
      }
      await shot(page, `auth-credentials-${width}`);

      await submitCredentials(page);
      await page.getByRole("heading", { level: 1, name: "Verify your login" }).waitFor();
      await settled(page);
      const otp = await measure();
      await hideLogo(true);
      const otpWithout = await measure();
      await hideLogo(false);
      assert.equal(otp.cardWidth, credentials.cardWidth, `${width}: identical card width in both stages`);
      assert.ok(otp.scrollX <= 0, `${width}: OTP stage has no horizontal overflow`);
      assert.ok(otp.scrollY <= 0 || otpWithout.scrollY > 0, `${width}: the OTP stage fits comfortably (scroll ${otp.scrollY}px)`);
      assert.equal(await page.getByRole("button", { name: "Verify and Log In" }).isVisible(), true);
      await shot(page, `auth-otp-${width}`);
      await context.close();
    }
  });
});
