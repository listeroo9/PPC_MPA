import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";

/**
 * The Terms and Conditions and Privacy Policy dialogs on the Login page: structured headings, long content that scrolls INSIDE the dialog,
 * a stable size, comfortable reading at phone widths, Escape / X close with focus returned to the link that opened them, and axe. The text
 * itself is not snapshotted: only the headings, the statute reference and the structure. UI8_SHOTS=<dir> writes screenshots.
 */

const SHOTS = process.env.UI8_SHOTS;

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

const TERMS = ["Purpose and acceptance", "Authorized access", "Account responsibility", "Appropriate use", "Accuracy of records and submissions", "Audit and accountability", "Roles and approvals", "System availability", "Privacy", "Changes to these Terms"];
const PRIVACY = ["Scope", "Information processed", "Purpose of processing", "Privacy framework", "Access and disclosure", "Security", "Retention", "Your rights", "Contact", "Changes to this policy"];

async function openLogin(browser: Browser, base: string, size: { width: number; height: number }) {
  const context = await browser.newContext({ viewport: size, hasTouch: size.width < 800 });
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/system-settings/public/")) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) });
    return route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ detail: "No session." }) });
  });
  await page.goto(`${base}/login`);
  await page.getByRole("heading", { level: 1, name: "Management Login" }).waitFor();
  await page.waitForFunction(() => document.getAnimations().length === 0);
  return { page, context };
}

const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }); } };

for (const [kind, label, headings, mustMention] of [
  ["terms", "Terms and Conditions", TERMS, [] as string[]],
  ["privacy", "Privacy Policy", PRIVACY, ["Republic Act No. 10173", "Data Privacy Act of 2012"]],
] as const) {
  test(`${label}: structured sections, internal scrolling, stable size, focus restoration and axe at desktop and phone sizes`, { timeout: 480_000 }, async () => {
    await withBrowser(async ({ browser, base }) => {
      for (const [width, height] of [[1280, 800], [390, 844], [360, 740]] as const) {
        const { page, context } = await openLogin(browser, base, { width, height });
        const opener = page.getByRole("button", { name: new RegExp(label) }).first();
        await opener.click();
        const dialog = page.getByRole("dialog", { name: label });
        await dialog.waitFor();
        await page.waitForFunction(() => document.getAnimations().length === 0);
        // structure: a real heading per section, numbered, in order
        // layout: the text fills the dialog body (no accidental empty column), lines stay at a readable measure, and on a phone it uses the full width
        const layout = await page.evaluate(() => {
          const body = document.querySelector("[data-slot=dialog-body][role=region]") as HTMLElement;
          const wrap = body.firstElementChild as HTMLElement;
          const title = document.querySelector("[data-slot=dialog-content] [data-slot=dialog-title]") as HTMLElement;
          const paragraph = wrap.querySelector("p") as HTMLElement;
          const padding = parseFloat(getComputedStyle(body).paddingLeft) + parseFloat(getComputedStyle(body).paddingRight);
          const available = body.clientWidth - padding;
          const fontSize = parseFloat(getComputedStyle(paragraph).fontSize);
          return { share: wrap.getBoundingClientRect().width / available, leftOfTitle: Math.round(wrap.getBoundingClientRect().left - title.getBoundingClientRect().left), charsPerLine: wrap.getBoundingClientRect().width / (fontSize * 0.5), overflowX: body.scrollWidth - body.clientWidth };
        });
        assert.ok(layout.share >= 0.9, `${width}: the policy text uses ${Math.round(layout.share * 100)}% of the dialog body, not a narrow column`);
        assert.ok(Math.abs(layout.leftOfTitle) <= 1, `${width}: the text is left-aligned with the dialog title`);
        assert.ok(layout.charsPerLine <= 90, `${width}: about ${Math.round(layout.charsPerLine)} characters per line is a readable measure`);
        assert.equal(layout.overflowX, 0, `${width}: no horizontal overflow inside the dialog`);
        const found = await dialog.getByRole("heading", { level: 3 }).allInnerTexts();
        assert.deepEqual(found.map((text) => text.replace(/^\d+\.\s*/, "")), headings, `${width}: the major sections are present, in order`);
        assert.ok(found.every((text, index) => text.startsWith(`${index + 1}. `)), "numbered headings");
        const body = dialog.locator("[data-slot=dialog-body]");
        const text = await body.innerText();
        for (const needle of mustMention) assert.ok(text.includes(needle), `${width}: mentions ${needle}`);
        // the content is long, so it scrolls inside the dialog, which keeps its size and its title
        const before = await dialog.evaluate((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
        const titleBefore = await dialog.locator("[data-slot=dialog-title]").evaluate((el) => el.getBoundingClientRect().top);
        const scrolls = await body.evaluate((el) => ({ over: el.scrollHeight > el.clientHeight + 40, gutter: getComputedStyle(el).scrollbarGutter }));
        assert.equal(scrolls.over, true, `${width}: long content scrolls inside the dialog`);
        assert.match(scrolls.gutter, /stable/, "the scroll area reserves its scrollbar");
        await body.evaluate((el) => { el.scrollTop = el.scrollHeight; });
        await page.waitForTimeout(100);
        const after = await dialog.evaluate((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
        assert.deepEqual(after, before, `${width}: the dialog never changes size or position while scrolling`);
        assert.equal(await dialog.locator("[data-slot=dialog-title]").evaluate((el) => el.getBoundingClientRect().top), titleBefore, `${width}: the title stays put`);
        assert.equal(await page.evaluate(() => window.scrollY), 0, "the page behind did not scroll");
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `${width}: no horizontal overflow`);
        // reading comfort: a bounded line length and real paragraph spacing
        const measure = await body.evaluate((el) => { const p = el.querySelector("p") as HTMLElement; const column = el.firstElementChild as HTMLElement; return { column: column.getBoundingClientRect().width, font: parseFloat(getComputedStyle(p).fontSize), line: parseFloat(getComputedStyle(p).lineHeight) }; });
        assert.ok(measure.font >= 14 && measure.line / measure.font >= 1.5, `${width}: readable text (${measure.font}px / ${measure.line}px)`);
        if (width >= 1280) assert.ok(measure.column <= 68 * measure.font * 0.62 + 40 || measure.column <= 700, `${width}: the reading column is bounded (${Math.round(measure.column)}px)`);
        if (width < 800) {
          assert.ok(before[0] <= 1 && Math.abs(before[2] - width) <= 1 && Math.abs(before[3] - height) <= 1, `${width}: a full-screen sheet on phones (${before.join(", ")})`);
          const close = (await dialog.getByRole("button", { name: "Close" }).boundingBox())!;
          // (the shared dialog X is 40px on touch; raising touch targets for every dialog is the separate U stage)
          assert.ok(close.width >= 40 && close.height >= 40 && close.y >= 0 && close.y + close.height <= height, `${width}: the close control is reachable (${close.width}x${close.height})`);
        }
        await body.evaluate((el) => { el.scrollTop = 0; });
        await shot(page, `policy-${kind}-${width}`);
        assert.deepEqual((await new AxeBuilder({ page }).include("[role=dialog]").analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), [], `${width}: accessibility`);
        // closing: Escape returns focus to the link; so does the X
        await page.waitForFunction(() => Boolean(document.activeElement?.closest("[role=dialog]")));
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        await page.waitForFunction((name) => document.activeElement?.textContent?.includes(name), label);
        await opener.click();
        await dialog.waitFor();
        await dialog.getByRole("button", { name: "Close" }).click();
        await dialog.waitFor({ state: "detached" });
        await page.waitForFunction((name) => document.activeElement?.textContent?.includes(name), label);
        // opening a policy changes nothing on the Login page: no checkbox, the notice is still described by the Log in button
        assert.equal(await page.getByRole("checkbox").count(), 0, "no agreement checkbox");
        assert.equal(await page.locator("form button[type=submit]").getAttribute("aria-describedby"), "login-agreement");
        await context.close();
      }
    });
  });
}
