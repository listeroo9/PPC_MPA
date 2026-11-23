import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";

/**
 * UI-6 public and login surfaces: landing, public map, login, verification code, access denied. The API is fully mocked
 * (no real session is ever created) and nothing is written.
 */

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

const SIZES = [
  { name: "1440", width: 1440, height: 900, touch: false },
  { name: "1366", width: 1366, height: 768, touch: false },
  { name: "768", width: 768, height: 1024, touch: true },
  { name: "390", width: 390, height: 844, touch: true },
  { name: "landscape", width: 844, height: 390, touch: true },
];

type LoginBehaviour = { login?: () => { status: number; body: unknown }; verify?: () => { status: number; body: unknown }; resend?: () => { status: number; body: unknown } };

const ring = (west: number) => [[west, 9.7], [west + 0.015, 9.7], [west + 0.015, 9.715], [west, 9.715], [west, 9.7]];
const publicMpa = (id: string, name: string, west: number, components: number) => ({
  id, name, mpa_type: "locally-managed", barangay: "Barangay 1", status: "active", date_established: "2001-02-03", public_description: null, public_history: null,
  area_ha: 12.34, geometry: { type: "Polygon", coordinates: [ring(west)] },
  spatial_components: Array.from({ length: components }, (_, index) => ({
    id: `${id}-c${index + 1}`, name: `${name} zone ${index + 1}`, component_type: "reserve", parent_component_id: null, display_order: index,
    geometry: { type: "Polygon", coordinates: [ring(west + index * 0.02)] },
  })),
});
const PUBLIC_MPAS = [publicMpa("p-a", "Alpha Reserve", 118.7, 2), publicMpa("p-b", "Bravo Single Zone", 118.9, 1)];

async function openPublic(browser: Browser, base: string, path: string, size: (typeof SIZES)[number], options: { reducedMotion?: boolean; behaviour?: LoginBehaviour; mpaFailure?: boolean } = {}) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, reducedMotion: options.reducedMotion ? "reduce" : "no-preference" });
  const page = await context.newPage();
  const requests: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    requests.push(`${method} ${url.pathname}`);
    let status = 200;
    let body: unknown = { detail: "Not found." };
    const behaviour = options.behaviour ?? {};
    if (url.pathname.endsWith("/auth/refresh/")) { status = 401; body = { detail: "No session." }; }
    else if (url.pathname.endsWith("/auth/me/")) { status = 401; body = { detail: "No session." }; }
    else if (url.pathname.endsWith("/system-settings/public/")) body = {};
    else if (url.pathname === "/api/v1/public/mpas/") { if (options.mpaFailure) { status = 503; body = { detail: "Service unavailable." }; } else body = PUBLIC_MPAS; }
    else if (url.pathname === "/api/v1/public/meat-effectiveness/" || url.pathname === "/api/v1/public/incidents/") body = [];
    else if (/\/public\/mpas\/[^/]+\/incidents\//.test(url.pathname)) body = { mpa_id: "x", active_count: 0, total_approved_count: 0, incidents: [] };
    else if (url.pathname.endsWith("/auth/login/") && behaviour.login) ({ status, body } = behaviour.login());
    else if (url.pathname.endsWith("/auth/login/verify/") && behaviour.verify) ({ status, body } = behaviour.verify());
    else if (url.pathname.endsWith("/auth/login/resend/") && behaviour.resend) ({ status, body } = behaviour.resend());
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", headers: status === 429 ? { "retry-after": "30" } : {}, body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  return { page, context, requests };
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const axeIds = async (page: Page, include?: string) => {
  await page.waitForTimeout(450); // let colour transitions settle: axe measures contrast mid-transition otherwise
  const found = (await scanAccessibility(page, include ? { include } : {})).map((finding) => `${finding.id}: ${finding.help}`);
  if (found.length > 0 && process.env.DEBUG_AXE) {
    const { default: AxeBuilder } = await import("@axe-core/playwright");
    let builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]);
    if (include) builder = builder.include(include);
    const { violations } = await builder.analyze();
    for (const violation of violations) console.log("AXE", violation.id, violation.nodes.map((node) => `${node.target.join(" ")} :: ${node.any[0]?.message ?? ""}`.slice(0, 300)).join(" | "));
  }
  return found;
};

async function withServer(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const { vite, base } = await startServer();
  const browser = await chromium.launch({ headless: true });
  try { await fn({ browser, base }); } finally { await browser.close(); await vite.close(); }
}

/**
 * Leaflet tile readiness, observed instead of guessed: no tile is still loading, no zoom/pan animation is running, and every
 * tile in the visible layer has decoded pixels. Returns the tile host so a test can tell Street from Satellite.
 */
async function tilesSettled(page: Page): Promise<{ host: string | null; tiles: number }> {
  await page.waitForFunction(() => {
    const container = document.querySelector(".leaflet-container");
    if (!container || container.querySelector(".leaflet-zoom-anim")) return false;
    const layers = [...container.querySelectorAll<HTMLElement>(".leaflet-tile-pane .leaflet-layer")].filter((layer) => Number(getComputedStyle(layer).opacity) > 0.99);
    if (layers.length === 0) return false;
    const tiles = layers.flatMap((layer) => [...layer.querySelectorAll<HTMLImageElement>("img.leaflet-tile")]);
    return tiles.length > 0 && tiles.every((tile) => tile.complete && tile.naturalWidth > 0 && !tile.classList.contains("leaflet-tile-loading")) && !container.querySelector(".leaflet-tile-loading");
  }, undefined, { timeout: 30_000 });
  return page.evaluate(() => {
    const tile = document.querySelector<HTMLImageElement>(".leaflet-tile-pane img.leaflet-tile.leaflet-tile-loaded");
    return { host: tile ? new URL(tile.src).hostname : null, tiles: document.querySelectorAll(".leaflet-tile-pane img.leaflet-tile-loaded").length };
  });
}

const future = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

test("landing: no overflow at any size, axe-clean, one h1, working navigation, poster-first media", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const size of SIZES) {
      const { page, context } = await openPublic(browser, base, "/", size);
      await page.getByRole("heading", { level: 1, name: /Marine Protected Areas/ }).waitFor();
      assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1, `${size.name}: one h1`);
      assert.ok((await overflow(page)) <= 0, `${size.name}: no horizontal overflow`);
      assert.deepEqual(await axeIds(page), [], `${size.name}: accessibility`);
      if (process.env.UI6_SHOTS) await page.screenshot({ path: `${process.env.UI6_SHOTS}/landing-${size.name}.png` });
      // header = supplemental navigation only; the body carries each primary action exactly once
      const banner = page.getByRole("banner");
      assert.equal(await banner.getByRole("link", { name: /^(Home|Explore MPAs|Researcher Portal|Log in|Dashboard)$/ }).count(), 0, `${size.name}: no destination links in the header`);
      assert.equal(await banner.getByRole("button", { name: "Open menu" }).count(), 0, `${size.name}: no menu that would only hold About`);
      assert.equal(await banner.getByRole("link", { name: "About" }).isVisible(), true, `${size.name}: About stays in the header, as a link to the #about section`);
      // the hero carries each primary action once (the closing band repeats the three choices once more, further down)
      const hero = page.locator("section[aria-labelledby=landing-title]");
      assert.equal(await hero.getByRole("link", { name: "Explore the map" }).count(), 1);
      assert.equal(await hero.getByRole("link", { name: "Researcher Portal" }).count(), 1);
      assert.equal(await page.getByRole("button", { name: "Log in", exact: true }).count(), 1);
      assert.equal(await hero.getByRole("link", { name: "Explore the map" }).isVisible(), true);
      assert.equal(await page.getByRole("button", { name: "Log in", exact: true }).isVisible(), true);
      assert.equal(await hero.getByRole("link", { name: "Researcher Portal" }).isVisible(), true);
      await context.close();
    }

    // poster is always present; the video is only attached when motion is allowed
    const reduced = await openPublic(browser, base, "/", SIZES[0], { reducedMotion: true });
    await reduced.page.getByRole("heading", { level: 1 }).waitFor();
    await reduced.page.waitForTimeout(3500);
    assert.equal(await reduced.page.locator("video").count(), 0, "reduced motion: no video element at all");
    assert.equal(await reduced.page.locator("[data-hero-media]").getAttribute("data-hero-media"), "poster");
    assert.equal(await reduced.page.locator("[data-hero-media] img").isVisible(), true, "the poster is the stable background");
    await reduced.page.screenshot({ path: process.env.UI6_SHOTS ? `${process.env.UI6_SHOTS}/landing-reduced-motion-poster.png` : undefined });
    await reduced.context.close();

    const motion = await openPublic(browser, base, "/", SIZES[0]);
    await motion.page.getByRole("heading", { level: 1 }).waitFor();
    assert.equal(await motion.page.locator("video").count(), 0, "the video is deferred until after load and idle");
    await motion.page.waitForFunction(() => document.querySelector("video") !== null, undefined, { timeout: 8000 });
    assert.equal(await motion.page.locator("video").getAttribute("preload"), "none");
    await motion.context.close();

    // main calls to action
    for (const [control, target] of [
      [(page: Page) => page.locator("section[aria-labelledby=landing-title]").getByRole("link", { name: "Explore the map" }), "**/view-map"],
      [(page: Page) => page.locator("section[aria-labelledby=landing-title]").getByRole("link", { name: "Researcher Portal" }), "**/researchers"],
      [(page: Page) => page.getByRole("button", { name: "Log in", exact: true }), "**/login"],
    ] as const) {
      const cta = await openPublic(browser, base, "/", SIZES[0]);
      await control(cta.page).click();
      await cta.page.waitForURL(target);
      await cta.context.close();
    }

    // About is a section now (the dialog is gone): the header link scrolls to it, see Landing.browser.test.ts
    const about = await openPublic(browser, base, "/", SIZES[0]);
    assert.equal(await about.page.getByRole("dialog").count(), 0);
    await about.page.getByRole("banner").getByRole("link", { name: "About" }).click();
    await about.page.locator("#about").waitFor();
    await about.context.close();
  });
});

test("login: validation, inline errors, show/hide password, then verification code entry, resend timing and errors", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    let verifyAttempts = 0;
    let resendAvailableAt = future(60);
    const behaviour: LoginBehaviour = {
      login: () => ({ status: 200, body: { challenge_id: "chal-1", purpose: "login_mfa", expires_at: future(600), resend_available_at: resendAvailableAt } }),
      verify: () => { verifyAttempts += 1; return { status: 401, body: { detail: "Invalid code." } }; },
      resend: () => ({ status: 200, body: { challenge_id: "chal-1", purpose: "login_mfa", expires_at: future(600), resend_available_at: future(60) } }),
    };
    for (const size of [SIZES[0], SIZES[3], SIZES[4]]) {
      verifyAttempts = 0;
      resendAvailableAt = future(60);
      const { page, context, requests } = await openPublic(browser, base, "/login", size, { behaviour });
      await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
      assert.equal(await page.getByRole("link", { name: "Back to Home" }).count(), 1, `${size.name}: Back to Home remains`);
      assert.equal(await page.getByRole("link", { name: /Explore MPAs|Researcher Portal|Log in/ }).count(), 0, `${size.name}: no extra navigation on the login page`);
      assert.ok((await overflow(page)) <= 0, `${size.name}: no overflow`);
      assert.deepEqual(await axeIds(page), [], `${size.name}: login accessibility`);
      if (process.env.UI6_SHOTS) await page.screenshot({ path: `${process.env.UI6_SHOTS}/login-${size.name}.png` });

      const signIn = page.getByRole("button", { name: "Log in", exact: true });
      assert.equal(await signIn.isDisabled(), true, "log in stays disabled until the terms are accepted (unchanged rule)");
      assert.ok(((await signIn.boundingBox())!).height >= 44, `${size.name}: primary action is at least 44px`);

      // show/hide password
      const password = page.getByLabel("Password", { exact: true });
      await password.fill("secret-pass");
      assert.equal(await password.getAttribute("type"), "password");
      await page.getByRole("button", { name: "Show password" }).click();
      assert.equal(await password.getAttribute("type"), "text");
      await page.getByRole("button", { name: "Hide password" }).click();
      assert.equal(await password.getAttribute("type"), "password");
      await password.fill("");

      // client-side validation: field-level state, persistent alert, focus on the first invalid control
      await page.getByLabel(/I agree to the/).check();
      await signIn.click();
      const alert = page.getByRole("alert").filter({ hasText: "Enter your email address and password." });
      await alert.waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.id), "email", "focus moves to the first invalid field");
      assert.equal(await page.locator("#email").getAttribute("aria-invalid"), "true");
      if (process.env.UI6_SHOTS) await page.screenshot({ path: `${process.env.UI6_SHOTS}/login-validation-${size.name}.png` });
      assert.deepEqual(await axeIds(page), [], `${size.name}: validation state accessibility`);

      // continue to the verification stage
      await page.getByLabel("Email Address").fill("staff@example.test");
      await password.fill("secret-pass");
      await signIn.click();
      await page.getByRole("heading", { level: 1, name: "Verify your login" }).waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.id), "login-otp", "the code field is focused");
      const otp = page.getByLabel("6-digit login verification code");
      assert.equal(await otp.getAttribute("inputmode"), "numeric");
      assert.equal(await otp.getAttribute("autocomplete"), "one-time-code");
      await otp.fill("123 456");
      assert.equal(await otp.inputValue(), "123456", "a pasted code with a space is cleaned to digits");
      assert.ok(await page.getByText(/Code expires in \d+:\d\d\./).isVisible());
      const resend = page.getByRole("button", { name: /Resend code in \d+s/ });
      assert.equal(await resend.isDisabled(), true, "resend is locked until the server's resend time");
      assert.ok(((await resend.boundingBox())!).height >= 44);
      assert.ok((await overflow(page)) <= 0, `${size.name}: no overflow on the code screen`);
      if (process.env.UI6_SHOTS) await page.screenshot({ path: `${process.env.UI6_SHOTS}/otp-${size.name}.png` });
      assert.deepEqual(await axeIds(page), [], `${size.name}: code screen accessibility`);

      // wrong code: persistent inline error, field cleared, attempts counted
      await page.getByRole("button", { name: "Verify and Log In" }).click();
      const wrong = page.getByRole("alert").filter({ hasText: /verification code is incorrect or expired/ });
      await wrong.waitFor();
      assert.equal(verifyAttempts, 1);
      assert.equal(await otp.inputValue(), "", "an incorrect code is cleared");
      assert.equal(await otp.getAttribute("aria-invalid"), "true");
      if (process.env.UI6_SHOTS) await page.screenshot({ path: `${process.env.UI6_SHOTS}/otp-error-${size.name}.png` });
      assert.deepEqual(await axeIds(page), [], `${size.name}: code error accessibility`);

      // an incomplete code is caught before any request
      await otp.fill("12");
      await page.getByRole("button", { name: "Verify and Log In" }).click();
      await page.getByRole("alert").filter({ hasText: "Enter the 6-digit verification code." }).waitFor();
      assert.equal(verifyAttempts, 1, "no request for an invalid length");
      assert.equal(await page.evaluate(() => document.activeElement?.id), "login-otp");

      // back to login works
      await page.getByRole("button", { name: "Back to login" }).click();
      await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
      assert.ok(requests.filter((entry) => entry === "POST /api/v1/auth/login/").length >= 1);
      await context.close();
    }

    // resend: enabled once the server time has passed, then a fresh code and a new countdown
    resendAvailableAt = future(1);
    const resendRun = await openPublic(browser, base, "/login", SIZES[0], { behaviour });
    await resendRun.page.getByLabel("Email Address").fill("staff@example.test");
    await resendRun.page.getByLabel("Password", { exact: true }).fill("secret-pass");
    await resendRun.page.getByLabel(/I agree to the/).check();
    await resendRun.page.getByRole("button", { name: "Log in", exact: true }).click();
    await resendRun.page.getByRole("heading", { level: 1, name: "Verify your login" }).waitFor();
    const resendButton = resendRun.page.getByRole("button", { name: "Resend code", exact: true });
    await resendButton.waitFor({ timeout: 8000 });
    await resendButton.click();
    await resendRun.page.getByRole("button", { name: /Resend code in \d+s/ }).waitFor();
    await resendRun.context.close();

    // credential failure and rate limit: persistent inline alerts, never toast-only
    for (const failure of [
      { status: 400, body: { detail: "bad" }, expected: /Check your email address and password/ },
      { status: 429, body: { detail: "slow down" }, expected: /Too many login attempts/ },
      { status: 503, body: { detail: "down" }, expected: /temporarily unavailable/ },
    ]) {
      const run = await openPublic(browser, base, "/login", SIZES[0], { behaviour: { login: () => failure } });
      await run.page.getByLabel("Email Address").fill("staff@example.test");
      await run.page.getByLabel("Password", { exact: true }).fill("secret-pass");
      await run.page.getByLabel(/I agree to the/).check();
      await run.page.getByRole("button", { name: "Log in", exact: true }).click();
      const inline = run.page.getByRole("alert").filter({ hasText: failure.expected });
      await inline.waitFor();
      assert.equal(await run.page.evaluate(() => Boolean(document.activeElement?.closest("[role=alert]") || document.activeElement?.querySelector("[role=alert]"))), true, "focus moves to the error");
      assert.equal(await run.page.getByRole("button", { name: "Log in", exact: true }).isEnabled(), true, "the form is usable again after a failure");
      await run.context.close();
    }
  });
});

test("access denied and not found: clear language, safe ways out, axe-clean at phone and desktop", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const size of [SIZES[0], SIZES[3]]) {
      const denied = await openPublic(browser, base, "/access-denied", size);
      await denied.page.getByRole("heading", { level: 1, name: "Access denied" }).waitFor();
      assert.ok(await denied.page.getByText("You need to log in to open this page.").isVisible());
      assert.equal(await denied.page.getByRole("button", { name: "Log in", exact: true }).count(), 1, "one Log in action");
      assert.equal(await denied.page.getByRole("link", { name: /Log in|Explore MPAs|Researcher Portal/ }).count(), 0, "a minimal header with no second Log in");
      assert.doesNotMatch(await denied.page.locator("main").innerText(), /administrator privileges|role|permission internals/i);
      assert.ok((await overflow(denied.page)) <= 0);
      assert.deepEqual(await axeIds(denied.page), [], `${size.name}: access denied accessibility`);
      if (process.env.UI6_SHOTS) await denied.page.screenshot({ path: `${process.env.UI6_SHOTS}/access-denied-${size.name}.png` });
      await denied.page.getByRole("button", { name: "Log in", exact: true }).click();
      await denied.page.waitForURL("**/login");
      await denied.context.close();

      const missing = await openPublic(browser, base, "/definitely-not-a-page", size);
      await missing.page.getByRole("heading", { level: 1, name: "Page not found" }).waitFor();
      assert.deepEqual(await axeIds(missing.page), [], `${size.name}: not found accessibility`);
      await missing.page.getByRole("link", { name: "Go to Public Map" }).click();
      await missing.page.waitForURL("**/view-map");
      await missing.context.close();
    }
  });
});

test("public map: read-only workspace, letters only for a selected multi-component MPA, every control works, states are inline", { timeout: 400_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const size of SIZES) {
      const { page, context } = await openPublic(browser, base, "/view-map", size);
      await page.getByRole("region", { name: "Map workspace" }).waitFor();
      const list = page.getByRole("list", { name: "Marine protected areas" });
      const desktop = size.width >= 1280;
      // Phase 2F-I-D: phones (the 390 portrait and the landscape phone) use the bottom sheet instead of the peek bar and modal sheet
      const phone = size.name === "390" || size.name === "landscape";
      const phoneSheet = page.locator("[data-phone-sheet]");
      if (desktop) await list.waitFor();
      // phones and tablets: the list lives in the peek panel, so open it on demand
      const choose = async (name: RegExp) => {
        if (phone) {
          const back = phoneSheet.getByRole("button", { name: "Back to list" });
          if (await back.count()) await back.click();
          else if ((await phoneSheet.getAttribute("data-position")) === "collapsed") await phoneSheet.getByRole("button").first().click();
        } else if (!desktop) {
          const peek = page.locator('div.absolute.inset-x-0.bottom-0 button[aria-expanded]').first();
          if ((await peek.getAttribute("aria-expanded")) !== "true") await peek.click();
        }
        await list.getByRole("button", { name }).click();
      };
      const street = await tilesSettled(page);
      assert.match(street.host ?? "", /openstreetmap/, `${size.name}: Street tiles load and settle`);
      assert.ok((await overflow(page)) <= 0, `${size.name}: no overflow`);
      assert.deepEqual(await axeIds(page), [], `${size.name}: public map accessibility`);
      assert.equal(await page.locator(".spatial-component-map-label").count(), 0, `${size.name}: no letters without a selection`);
      if (process.env.UI6_SHOTS && ["1440", "390", "landscape"].includes(size.name)) await page.screenshot({ path: `${process.env.UI6_SHOTS}/public-map-no-selection-${size.name}.png` });
      assert.equal(await page.getByRole("button", { name: /Add MPA|bEdit|bApproveb|Apply/ }).count(), 0, `${size.name}: nothing operational is offered`);
      assert.equal(await page.getByRole("link", { name: /Edit map/ }).count(), 0);
      // page-specific navigation: Home and the Researcher Portal are useful here; a link to this same page is not; Log in appears once
      const banner = page.getByRole("banner");
      if (desktop || size.width >= 768) {
        assert.equal(await banner.getByRole("link", { name: "Home", exact: true }).count(), 1);
        assert.equal(await banner.getByRole("link", { name: "Researcher Portal" }).count(), 1);
        assert.equal(await banner.getByRole("link", { name: "Log in", exact: true }).count(), 1);
        assert.equal(await banner.getByRole("button", { name: "Reporting Info" }).count(), 1, "Reporting Info is the supplemental public action");
      } else {
        await banner.getByRole("button", { name: "Open menu" }).click();
        const menu = page.getByRole("dialog");
        assert.deepEqual((await menu.getByRole("link").allInnerTexts()).map((text) => text.trim()), ["Home", "Researcher Portal", "About", "Log in"]);
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "detached" });
      }
      assert.equal(await page.getByRole("link", { name: "Explore MPAs" }).count(), 0, `${size.name}: no link to the page you are on`);
      const attribution = await page.locator(".leaflet-control-attribution").boundingBox();
      assert.ok(attribution && attribution.width > 0, `${size.name}: attribution is visible`);

      if (desktop) {
        assert.equal(await page.getByRole("complementary", { name: "MPA list and selection details" }).isVisible(), true);
        await page.getByLabel("Search public MPAs").fill("zzz-nothing");
        await page.getByText("No public MPAs match that search.").waitFor();
        await page.getByLabel("Search public MPAs").fill("alpha");
        await list.getByRole("button", { name: /Alpha Reserve/ }).waitFor();
        assert.equal(await list.getByRole("button").count(), 1);
        await page.getByLabel("Search public MPAs").fill("");
      } else if (phone) {
        const strip = phoneSheet.getByRole("button").first();
        await strip.click();
        assert.equal(await strip.getAttribute("aria-expanded"), "true");
        assert.equal(await page.getByRole("dialog").count(), 0, `${size.name}: the sheet's list is non-modal`);
        await strip.click();
      } else {
        const peek = page.locator('div.absolute.inset-x-0.bottom-0 button[aria-expanded]').first();
        await peek.click();
        assert.equal(await peek.getAttribute("aria-expanded"), "true");
        assert.equal(await page.getByRole("dialog").count(), 0, `${size.name}: the list is non-modal`);
        if (size.name === "390" && process.env.UI6_SHOTS) await page.screenshot({ path: `${process.env.UI6_SHOTS}/public-map-list-390.png` });
        await peek.click();
      }

      await choose(/Alpha Reserve/);
      await page.waitForTimeout(1500);
      // real names are drawn where they fit; a component whose name has no room keeps its letter: each one is identified exactly once
      assert.equal((await page.locator(".spatial-component-map-label").count()) + (await page.locator(".spatial-name-label--component").count()), 2, `${size.name}: both components of the two-component MPA are identified on the map, by name or by letter`);
      await choose(/Bravo Single Zone/);
      await page.waitForTimeout(1500);
      assert.equal((await page.locator(".spatial-component-map-label").count()) + (await page.locator(".spatial-name-label--component").count()), 0, `${size.name}: a single-component MPA shows no component marker`);

      // controls
      await page.getByRole("button", { name: "Fit all public MPAs" }).click();
      // Phase 2F-I-G: phones have no Street/Satellite switch
      if (phone) assert.equal(await page.getByRole("button", { name: "Satellite" }).count(), 0, `${size.name}: no basemap switch on phones`);
      else {
      await page.getByRole("button", { name: "Satellite" }).click();
      assert.equal(await page.getByRole("button", { name: "Satellite" }).getAttribute("aria-pressed"), "true");
      }
      if (size.name === "1440") {
        const satellite = await tilesSettled(page);
        assert.match(satellite.host ?? "", /arcgisonline/, "Satellite tiles load and settle once");
      }
      if (!phone) await page.getByRole("button", { name: "Street" }).click();
      if (size.name === "1440") assert.match((await tilesSettled(page)).host ?? "", /openstreetmap/, "Street settles again after switching back");
      // one map-colour selector (the old independent Effectiveness toggle is gone)
      const colourMode = page.getByRole("group", { name: "Map colours" });
      const effectiveness = colourMode.getByRole("button", { name: "Management Effectiveness" });
      await effectiveness.click();
      assert.equal(await effectiveness.getAttribute("aria-pressed"), "true");
      await colourMode.getByRole("button", { name: "MPA Classification" }).click();
      assert.equal(await colourMode.getByRole("button", { name: "MPA Classification" }).getAttribute("aria-pressed"), "true");
      const incidents = page.getByRole("button", { name: "Approved incidents", exact: true });
      await incidents.click();
      assert.equal(await incidents.getAttribute("aria-pressed"), "true");
      await incidents.click();
      const legend = page.getByRole("button", { name: "Legend" });
      await legend.click();
      assert.equal(await legend.getAttribute("aria-expanded"), "true");
      await tilesSettled(page);
      if (size.name === "1440" && process.env.UI6_SHOTS) await page.screenshot({ path: `${process.env.UI6_SHOTS}/public-map-legend-open-1440.png` });
      await legend.click();

      // selected details: separate areas, no operational data
      if (size.width >= 1280) {
        const detail = page.getByRole("complementary", { name: "MPA list and selection details" });
        await choose(/Alpha Reserve/);
        await page.waitForTimeout(800);
        await detail.getByText("Calculated GIS area", { exact: true }).first().waitFor();
        assert.doesNotMatch(await detail.innerText(), /approval|Draft|Pending|Verified|internal/i);
        await tilesSettled(page);
        if (process.env.UI6_SHOTS) await page.screenshot({ path: `${process.env.UI6_SHOTS}/public-map-selected-1440.png` });
        assert.deepEqual(await axeIds(page), [], `${size.name}: selected state accessibility`);
        if (process.env.UI6_SHOTS) { await detail.getByLabel("Search public MPAs").fill("").catch(() => undefined); }
      } else {
        await choose(/Alpha Reserve/);
        await page.getByRole("button", { name: phone ? "Full details" : "Details" }).click();
        const sheet = page.getByRole("dialog");
        await sheet.waitFor();
        await sheet.getByText("Calculated GIS area", { exact: true }).first().waitFor();
        assert.deepEqual(await axeIds(page, '[role="dialog"]'), [], `${size.name}: details sheet accessibility`);
        if (size.name === "390" && process.env.UI6_SHOTS) await page.screenshot({ path: `${process.env.UI6_SHOTS}/public-map-details-sheet-390.png` });
        await page.keyboard.press("Escape");
        await sheet.waitFor({ state: "detached" });
      }

      // reporting info sheet
      await page.getByRole("button", { name: "Reporting Info" }).click();
      const reporting = page.getByRole("dialog");
      await reporting.getByText("This map does not submit reports.").waitFor();
      await page.keyboard.press("Escape");
      await reporting.waitFor({ state: "detached" });
      await context.close();
    }

    // empty and failure states stay inline and readable
    const failed = await openPublic(browser, base, "/view-map", SIZES[0], { mpaFailure: true });
    const failure = failed.page.getByRole("alert").filter({ hasText: "Public MPA data is unavailable" });
    await failure.waitFor();
    await failure.getByRole("button", { name: "Retry" }).click();
    assert.equal(await failed.page.getByRole("button", { name: "Fit all public MPAs" }).isDisabled(), true, "no data, nothing to fit");
    await failed.context.close();
  });
});
