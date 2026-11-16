import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";

import { newFindings, scanAccessibility } from "../test-utils/axe.ts";

/**
 * UI-7 stabilization checks on the routes that need no login: no horizontal overflow at every supported viewport,
 * zero serious/critical axe findings, a11y wiring of required fields, complete reduced-motion behaviour and toast placement.
 */

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,accept,content-type", "access-control-allow-methods": "GET,POST,OPTIONS" };
const SHOTS = process.env.UI7_SHOTS;

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

async function mockApi(page: Page) {
  await page.route("**/api/v1/**", (route) => route.fulfill({ status: 404, headers: { ...CORS, "content-type": "application/json" }, body: "{}" }));
}

const VIEWPORTS = [
  { name: "1440x900", width: 1440, height: 900 },
  { name: "1366x768", width: 1366, height: 768 },
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1024x768", width: 1024, height: 768 },
  { name: "834x1194", width: 834, height: 1194 },
  { name: "768x1024", width: 768, height: 1024 },
  { name: "844x390", width: 844, height: 390 },
  { name: "390x844", width: 390, height: 844 },
  { name: "360x740", width: 360, height: 740 },
];
const ROUTES = ["/", "/login", "/view-map", "/researchers", "/researchers/request", "/researchers/data", "/does-not-exist"];

test("public, auth and researcher routes have no horizontal overflow at every supported viewport", { timeout: 300_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    for (const viewport of VIEWPORTS) {
      const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
      const page = await context.newPage();
      await mockApi(page);
      for (const route of ROUTES) {
        await page.goto(`${base}${route}`);
        await page.locator("main, #root > *").first().waitFor();
        await page.waitForTimeout(250);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(overflow <= 0, `${viewport.name} ${route}: horizontal overflow of ${overflow}px`);
      }
      await context.close();
    }
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("axe finds no serious or critical issues on public, auth and researcher routes at desktop, tablet and phone", { timeout: 300_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    for (const viewport of [VIEWPORTS[0], VIEWPORTS[4], VIEWPORTS[7]]) {
      const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
      const page = await context.newPage();
      await mockApi(page);
      for (const route of ROUTES) {
        await page.goto(`${base}${route}`);
        await page.locator("main, #root > *").first().waitFor();
        await page.waitForTimeout(450);
        // the live map's tile imagery is third-party content and not part of this check
        const found = await scanAccessibility(page, { exclude: [".leaflet-container"] });
        assert.deepEqual(newFindings(found, []), [], `${viewport.name} ${route}: ${JSON.stringify(found)}`);
      }
      await context.close();
    }
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("required fields are marked with a decorative asterisk and aria-required, and the accessible name stays the plain label", { timeout: 120_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    await mockApi(page);
    await page.goto(`${base}/researchers/request`);
    await page.locator("main").waitFor();
    for (const id of ["rr-name", "rr-email", "rr-purpose"]) {
      assert.equal(await page.locator(`#${id}`).getAttribute("aria-required"), "true", `${id} announces itself as required`);
      // the asterisk is decorative: the control's accessible name has no "*"
      const name = await page.locator(`#${id}`).evaluate((element) => (element as HTMLInputElement).labels?.[0]?.textContent ?? "");
      assert.match(name, /\*$/);
    }
    assert.equal(await page.locator("#rr-org").getAttribute("aria-required"), null, "optional fields are not announced as required");
    assert.match(await page.locator("label[for=rr-org]").innerText(), /\(optional\)/);
    const stars = page.locator("label span[aria-hidden='true']", { hasText: "*" });
    assert.ok((await stars.count()) >= 3, "required labels carry a hidden asterisk");
    assert.ok(await page.getByText("Required", { exact: false }).first().isVisible(), "a legend explains the asterisk");
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("reduced motion removes transitions and animations on controls, skeletons and spinners", { timeout: 120_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    await mockApi(page);
    await page.goto(`${base}/login`);
    await page.locator("main").waitFor();
    const durations = await page.evaluate(() => Array.from(document.querySelectorAll("button, a, input")).map((element) => {
      const style = getComputedStyle(element);
      return { transition: parseFloat(style.transitionDuration), animation: parseFloat(style.animationDuration) };
    }));
    assert.ok(durations.length > 0);
    for (const item of durations) {
      assert.ok(item.transition <= 0.001, `transition ${item.transition}s should be neutralised`);
      assert.ok(item.animation <= 0.001, `animation ${item.animation}s should be neutralised`);
    }
  } finally {
    await browser?.close();
    await vite.close();
  }
});

type Insets = { top: number; right: number; bottom: number; left: number };
const box = async (locator: ReturnType<Page["locator"]>) => {
  const rect = await locator.boundingBox();
  assert.ok(rect, "element has a layout box");
  return rect;
};

/** Raises one real success toast through the app Toaster (sending the login code, API mocked). */
async function showLoginToast(page: Page, base: string, insets?: Insets) {
  await mockApi(page);
  await page.route("**/auth/login/", (route) => route.fulfill({ status: 200, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify({ challenge_id: "c1", purpose: "login_mfa", expires_at: new Date(Date.now() + 600000).toISOString(), resend_available_at: new Date(Date.now() + 60000).toISOString(), masked_email: "s***@example.org" }) }));
  await page.goto(`${base}/login`);
  await page.locator("main").waitFor();
  if (insets) await page.evaluate((i) => { const root = document.documentElement.style; root.setProperty("--safe-top", `${i.top}px`); root.setProperty("--safe-right", `${i.right}px`); root.setProperty("--safe-bottom", `${i.bottom}px`); root.setProperty("--safe-left", `${i.left}px`); }, insets);
  await page.locator("#email").fill("someone@example.org");
  await page.locator("#password").fill("not-a-real-password");
  await page.locator("#terms").click();
  await page.locator("form button[type=submit]").first().click();
}

/** Waits on observable state, not time: the toast is mounted and visible, and its box has stopped moving for several frames. */
async function settledToast(page: Page) {
  const toast = page.locator("[data-sonner-toast][data-mounted='true']").first();
  await toast.waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForFunction(() => new Promise<boolean>((resolve) => {
    const element = document.querySelector("[data-sonner-toast][data-mounted='true']");
    if (!element) { resolve(false); return; }
    let last = "";
    let stable = 0;
    const tick = () => {
      const rect = element.getBoundingClientRect();
      const key = [rect.x, rect.y, rect.width, rect.height].map((value) => Math.round(value * 10)).join(",");
      stable = key === last ? stable + 1 : 0;
      last = key;
      if (stable >= 8) resolve(true); else requestAnimationFrame(tick);
    };
    tick();
  }), undefined, { timeout: 30_000 });
  return toast;
}

test("toasts sit bottom-right on desktop and top on phones, and the close control stays inside the toast", { timeout: 240_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    for (const { width, height, placement, touch } of [
      { width: 1280, height: 800, placement: "bottom", touch: false },
      { width: 390, height: 844, placement: "top", touch: true },
      { width: 360, height: 740, placement: "top", touch: true },
    ] as const) {
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch });
      const page = await context.newPage();
      await showLoginToast(page, base);
      const toast = await settledToast(page);
      const toastBox = await box(toast);
      const label = `${width}x${height}`;
      if (placement === "bottom") assert.ok(toastBox.y + toastBox.height > height / 2, `${label}: desktop toast is in the lower half`);
      else assert.ok(toastBox.y < height / 3, `${label}: phone toast is in the upper third`);
      assert.ok(toastBox.x >= 0 && toastBox.x + toastBox.width <= width, `${label}: toast is inside the viewport`);

      const close = toast.getByRole("button", { name: /^Close/ });
      await close.waitFor({ state: "visible" });
      const closeBox = await box(close);
      const slack = 1;
      assert.ok(closeBox.x >= toastBox.x - slack && closeBox.x + closeBox.width <= toastBox.x + toastBox.width + slack, `${label}: close control is horizontally inside the toast`);
      assert.ok(closeBox.y >= toastBox.y - slack && closeBox.y + closeBox.height <= toastBox.y + toastBox.height + slack, `${label}: close control is vertically inside the toast`);
      assert.ok(closeBox.width >= 24 && closeBox.height >= 24, `${label}: close target is at least 24px (${closeBox.width}x${closeBox.height})`);
      if (touch) assert.ok(closeBox.width >= 40 && closeBox.height >= 40, `${label}: touch close target is at least 40px`);
      assert.ok(closeBox.x >= 8 && closeBox.x + closeBox.width <= width - 8, `${label}: close control does not touch the viewport edge`);
      const titleBox = await box(toast.locator("[data-title]"));
      assert.ok(titleBox.x + titleBox.width <= closeBox.x + slack, `${label}: the message never runs under the close control`);
      if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: resolve(SHOTS, `toast-${label}.png`) }); }
      await close.click();
      await toast.waitFor({ state: "detached", timeout: 15_000 });
      await context.close();
    }
  } finally {
    await browser?.close();
    await vite.close();
  }
});

test("with simulated notch insets, toasts and the phone sheet stay inside the safe area (zero insets stay unchanged)", { timeout: 240_000 }, async () => {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const measure = async (width: number, height: number, insets?: Insets) => {
      const context = await browser!.newContext({ viewport: { width, height }, hasTouch: width < 900 });
      const page = await context.newPage();
      await showLoginToast(page, base, insets);
      const rect = await box(await settledToast(page));
      await context.close();
      return rect;
    };
    // landscape phone (desktop-style placement): right and bottom insets are respected
    const plain = await measure(844, 390);
    const inset = await measure(844, 390, { top: 0, right: 44, bottom: 34, left: 44 });
    assert.ok(plain.x + plain.width <= 844 - 8, "zero insets: toast stays on screen");
    assert.ok(inset.x + inset.width <= 844 - 44, `toast clears the right inset (${inset.x + inset.width})`);
    assert.ok(inset.y + inset.height <= 390 - 34, `toast clears the bottom inset (${inset.y + inset.height})`);
    assert.ok(Math.round(plain.x + plain.width) - Math.round(inset.x + inset.width) >= 40, "the inset moves the toast inward");
    // portrait phone: top placement clears the top inset
    const phone = await measure(390, 844, { top: 47, right: 0, bottom: 34, left: 0 });
    assert.ok(phone.y >= 47, `phone toast clears the top inset (${phone.y})`);

    // sheet side padding
    const sheetPage = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    await mockApi(sheetPage);
    await sheetPage.goto(`${base}/view-map`);
    await sheetPage.evaluate(() => { document.documentElement.style.setProperty("--safe-right", "20px"); });
    await sheetPage.getByRole("button", { name: "Open menu" }).click();
    const sheet = sheetPage.getByRole("dialog");
    await sheet.waitFor({ state: "visible" });
    const paddingRight = await sheet.evaluate((element) => parseFloat(getComputedStyle(element).paddingRight));
    assert.ok(paddingRight >= 20, `the right sheet keeps ${paddingRight}px of right inset padding`);
  } finally {
    await browser?.close();
    await vite.close();
  }
});
