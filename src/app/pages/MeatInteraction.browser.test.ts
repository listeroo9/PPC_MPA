import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";

import { MEAT_ITEMS } from "../lib/meatAssessment.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * The MEAT assessment interaction: it drops in from above and lifts away upward (layer motion, this dialog only), its stages slide by index
 * order inside a stationary frame, and the stage selector is a segmented control with ONE travelling pill. The API is mocked; the writes
 * (Save Draft) are captured so the business flow can be checked unchanged. UI8_SHOTS=<dir> writes screenshots for review.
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

const catalogDto = MEAT_ITEMS.map((item, index) => ({
  meat_item_id: `item-${item.id}`, item_code: item.id, level_number: item.level, section_code: item.section, title: item.criterion,
  guide_question: item.guideQuestion, verification_guidance: item.verification, max_points: item.allowablePoints, is_threshold: item.threshold, sequence_number: index + 1,
}));
const mpaDto = {
  id: "mpa-1", name: "Reef Sanctuary MPA", mpa_type: "locally-managed", sitio: null, barangay: "Test Barangay", status: "active", date_established: "2012-05-04", archived: false, archived_at: null,
  component_count: 1, location_description: null, public_description: null, public_history: null, archive_reason: null,
};
const draftDto = (body: Record<string, unknown> = {}) => ({
  assessment_id: "as-draft", mpa_id: "mpa-1", mpa_name: "Reef Sanctuary MPA", assessment_date: String(body.assessment_date ?? "2026-11-01"), submitted_by_id: "user-1", submitted_by_name: "Test Staff", status: "draft",
  evaluator_name: String(body.evaluator_name ?? ""), evaluator_organization: String(body.evaluator_organization ?? ""), evaluator_role: String(body.evaluator_role ?? ""), notes: String(body.notes ?? ""), admin_feedback: null,
  reviewed_by_id: null, reviewed_by_name: null, reviewed_at: null, returned_by_id: null, returned_by_name: null, returned_at: null, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", lifecycle_status: "active", lifecycle_changed_at: null, lifecycle_changed_by_id: null, lifecycle_changed_by_name: null, lifecycle_reason: null, responses: [],
});

interface Writes { method: string; path: string; body: Record<string, unknown> }

async function openMeat(browser: Browser, base: string, options: { width?: number; height?: number; reducedMotion?: boolean } = {}) {
  const width = options.width ?? 1366;
  const context: BrowserContext = await browser.newContext({ viewport: { width, height: options.height ?? 768 }, hasTouch: width < 800, reducedMotion: options.reducedMotion ? "reduce" : "no-preference" });
  await seedAuthenticatedSession(context, "meat-refresh");
  const page = await context.newPage();
  const writes: Writes[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    let status = 200;
    let body: unknown = { detail: "Not found." };
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    const payload = method === "GET" ? {} : (route.request().postDataJSON() ?? {});
    if (method !== "GET" && !url.pathname.endsWith("/auth/refresh/")) writes.push({ method, path: url.pathname, body: payload });
    if (url.pathname.endsWith("/auth/refresh/")) body = { access: "a", refresh: "meat-refresh" };
    else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "staff@example.test", name: "Test Staff", role: "Staff", status: "active", mustChangePassword: false };
    else if (url.pathname.endsWith("/notifications/")) body = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (url.pathname.endsWith("/mpas/")) body = list([mpaDto]);
    else if (url.pathname.endsWith("/meat-items/")) body = catalogDto;
    else if (url.pathname.endsWith("/meat-assessments/") && method === "GET") body = list([]);
    else if (url.pathname.endsWith("/meat-assessments/") && method === "POST") body = draftDto(payload);
    else if (/\/meat-assessments\/as-draft\/$/.test(url.pathname) && method === "PATCH") body = draftDto(payload);
    else if (/\/meat-assessments\/as-draft\/responses\/$/.test(url.pathname)) body = draftDto();
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/dashboard/effectiveness`);
  await page.locator("main").waitFor();
  await page.getByRole("button", { name: "New Assessment" }).first().waitFor();
  await page.waitForFunction(() => document.getAnimations().length === 0);
  return { page, context, writes };
}

const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: resolve(SHOTS, `${name}.png`) }); } };
const openAssessment = async (page: Page) => {
  await page.getByRole("button", { name: "New Assessment" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("New MPA MEAT Assessment").waitFor();
  await page.waitForFunction(() => document.getAnimations().length === 0);
  return dialog;
};
const settled = (page: Page) => page.waitForFunction(() => { const stages = document.querySelectorAll("[role=dialog] [data-page-key]"); return stages.length === 1 && stages[0].getAttribute("data-stage-phase") === "idle"; });
const tab = (page: Page, name: RegExp | string) => page.getByRole("dialog").getByRole("tab", { name });

test("MEAT open/close: the assessment drops in from above and lifts away upward (no scale), the backdrop only fades, and the content never changes while it leaves", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await openMeat(browser, base);
    await page.evaluate(() => {
      const w = window as unknown as { __layer: unknown[] };
      w.__layer = [];
      const take = () => {
        const content = document.querySelector("[data-slot=dialog-content]") as HTMLElement | null;
        const overlay = document.querySelector("[data-slot=dialog-overlay]") as HTMLElement | null;
        if (!content) return;
        const animation = content.getAnimations()[0] as CSSAnimation | undefined;
        const frames = animation ? (animation.effect as KeyframeEffect).getKeyframes().map((frame) => `${String(frame.transform ?? "")}|${String(frame.scale ?? "")}`) : [];
        w.__layer.push({ state: content.getAttribute("data-state"), name: getComputedStyle(content).animationName, duration: animation ? Number((animation.effect as KeyframeEffect).getComputedTiming().duration) : 0, frames, overlayName: overlay ? getComputedStyle(overlay).animationName : "", width: content.offsetWidth, height: content.offsetHeight, title: content.querySelector("[data-slot=dialog-title]")?.textContent ?? "", text: content.innerText });
      };
      new MutationObserver(take).observe(document.documentElement, { subtree: true, childList: true, attributes: true });
    });
    await page.getByRole("button", { name: "New Assessment" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("New MPA MEAT Assessment").waitFor();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    await shot(page, "meat-open-1366");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "detached" });
    const all = await page.evaluate(() => (window as unknown as { __layer: Array<{ state: string; name: string; duration: number; frames: string[]; overlayName: string; width: number; height: number; title: string; text: string }> }).__layer);
    const opening = all.find((frame) => frame.state === "open" && frame.name === "motion-layer-in")!;
    assert.ok(opening, "the assessment opens with the layer animation");
    assert.equal(Math.round(opening.duration), 380, "open uses --motion-layer-open (about 380ms)");
    assert.match(opening.frames[0], /translateY\(-36px\)/, "it starts 36px ABOVE its resting place and moves DOWN");
    assert.equal(opening.frames.some((frame) => /scale/.test(frame)), false, "no scale: fade and a vertical settle only");
    assert.notEqual(opening.overlayName, "motion-layer-in", "the backdrop keeps its normal fade");
    const closing = all.filter((frame) => frame.state === "closed" && frame.name === "motion-layer-out");
    assert.ok(closing.length > 0, "closing lifts it away");
    assert.equal(Math.round(closing[0].duration), 230, "close uses --motion-layer-close");
    assert.match(closing[0].frames.at(-1) ?? "", /translateY\(-28px\)/, "it lifts UP and fades out");
    const resting = all.filter((frame) => frame.state === "open").at(-1)!;
    for (const frame of closing) {
      assert.equal(frame.title, resting.title, "the title does not change while it leaves");
      assert.equal(frame.text, resting.text, "no content is cleared before the exit finishes");
      assert.ok(Math.abs(frame.width - resting.width) <= 1 && Math.abs(frame.height - resting.height) <= 1, "no shrinking intermediate dialog");
    }
    await page.waitForFunction(() => document.activeElement?.textContent?.includes("New Assessment"));
    await context.close();
  });
});

test("MEAT open/close under reduced motion: no vertical travel, immediate", { timeout: 240_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await openMeat(browser, base, { reducedMotion: true });
    await page.getByRole("button", { name: "New Assessment" }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("New MPA MEAT Assessment").waitFor();
    assert.equal(await dialog.evaluate((el) => getComputedStyle(el).animationName), "none", "no opening animation");
    assert.equal(await dialog.evaluate((el) => getComputedStyle(el).transform), "none");
    const elapsed = await page.evaluate(() => new Promise<number>((resolveClose) => {
      const started = performance.now();
      const mo = new MutationObserver(() => { if (!document.querySelector("[role=dialog]")) { mo.disconnect(); resolveClose(performance.now() - started); } });
      mo.observe(document.body, { subtree: true, childList: true });
      (Array.from(document.querySelectorAll("[role=dialog] button")).find((button) => button.textContent?.trim() === "Cancel") as HTMLElement).click();
    }));
    assert.ok(elapsed < 150, `closing is immediate under reduced motion (${Math.round(elapsed)}ms from the click)`);
    await context.close();
  });
});

test("MEAT stages: forward leaves left and arrives from the right, backward mirrors it; the frame, header, progress, selector and footer never move; one interactive panel", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await openMeat(browser, base);
    const dialog = await openAssessment(page);
    await page.evaluate(() => {
      const w = window as unknown as { __st: unknown[]; __mo?: MutationObserver };
      w.__st = [];
      w.__mo?.disconnect();
      const rect = (selector: string) => { const el = document.querySelector(selector) as HTMLElement | null; const r = el?.getBoundingClientRect(); return r ? [r.x, r.y, r.width, r.height] : [0, 0, 0, 0]; };
      const take = () => {
        const stages = [...document.querySelectorAll("[role=dialog] [data-page-key]")] as HTMLElement[];
        w.__st.push({
          phases: stages.map((el) => `${el.getAttribute("data-page-key")}|${el.getAttribute("data-stage-phase")}`),
          directions: stages.map((el) => el.getAttribute("data-paged-direction")),
          inert: stages.map((el) => el.hasAttribute("inert")),
          panels: document.querySelectorAll("[role=dialog] [role=tabpanel]").length,
          exitX: stages[0] ? getComputedStyle(stages[0]).getPropertyValue("--stage-exit-x").trim() : "",
          enterX: stages[0] ? getComputedStyle(stages[0]).getPropertyValue("--stage-enter-x").trim() : "",
          frame: rect("[data-slot=dialog-content]"), title: rect("[data-slot=dialog-title]"), progress: rect("[role=progressbar]"), selector: rect("[role=tablist]"), footer: rect("[data-slot=dialog-footer]"),
          interactiveRadios: [...document.querySelectorAll("[role=dialog] input[type=radio], [role=dialog] [role=radio]")].filter((el) => !el.closest("[inert]")).length,
        });
      };
      const mo = new MutationObserver(take);
      mo.observe(document.body, { subtree: true, childList: true, attributes: true }); // the dialog renders in a portal outside #root
      document.body.addEventListener("transitionrun", take, true);
      w.__mo = mo;
      take();
    });
    type Snap = { phases: string[]; directions: Array<string | null>; inert: boolean[]; panels: number; exitX: string; enterX: string; frame: number[]; title: number[]; progress: number[]; selector: number[]; footer: number[]; interactiveRadios: number };
    const all = () => page.evaluate(() => (window as unknown as { __st: unknown[] }).__st) as Promise<Snap[]>;
    const cases: Array<[RegExp, string, string, string, string]> = [
      [/^Level 1/, "level-1", "next", "-16px", "24px"],
      [/^Level 2/, "level-2", "next", "-16px", "24px"],
      [/^Level 3/, "level-3", "next", "-16px", "24px"],
      [/^Level 1/, "level-1", "previous", "16px", "-24px"],
      [/^Level 4/, "level-4", "next", "-16px", "24px"],
      [/^Assessment Information/, "info", "previous", "16px", "-24px"],
    ];
    for (const [name, key, direction, exitX, enterX] of cases) {
      const before = (await all()).length;
      await tab(page, name).click();
      await page.waitForFunction((target) => document.querySelector("[role=dialog] [data-page-key]")?.getAttribute("data-page-key") === target, key);
      await settled(page);
      const frames = (await all()).slice(before);
      const leaving = frames.find((snap) => snap.phases[0]?.endsWith("|exiting"));
      const arriving = frames.find((snap) => snap.phases[0]?.endsWith("|entering"));
      assert.ok(leaving && arriving, `${key}: the content leaves, then the next arrives`);
      assert.deepEqual([leaving!.directions[0], leaving!.exitX, arriving!.enterX], [direction, exitX, enterX], `${key}: ${direction === "next" ? "forward leaves LEFT, arrives from the RIGHT" : "backward leaves RIGHT, arrives from the LEFT"}`);
      assert.equal(leaving!.inert[0], true, `${key}: the leaving content is inert`);
      assert.ok(frames.every((snap) => snap.panels <= 1 && snap.phases.length <= 1), `${key}: never two panels`);
      assert.ok(frames.filter((snap) => snap.phases[0]?.endsWith("|exiting")).every((snap) => snap.interactiveRadios === 0), `${key}: while a stage leaves, none of its controls are interactive`);
    }
    const everything = await all();
    const first = everything[0];
    for (const part of ["frame", "title", "progress", "selector", "footer"] as const) {
      assert.ok(everything.every((snap) => snap[part].every((value, index) => Math.abs(value - first[part][index]) <= 0.5)), `${part} stays exactly where it is while the stages change`);
    }
    await shot(page, "meat-stage-1366");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await context.close();
  });
});

test("MEAT segmented control: one pill that travels (directly from Level 1 to Level 4), aligned with the selected segment, still under reduced motion, hidden from assistive tech", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await openMeat(browser, base);
    await openAssessment(page);
    assert.equal(await page.locator("[data-segmented-pill]").count(), 1, "exactly one pill");
    assert.equal(await page.locator("[data-segmented-pill]").getAttribute("aria-hidden"), "true", "the indicator is decorative");
    const aligned = async (label: string) => {
      const m = await page.evaluate(() => {
        const pill = document.querySelector("[data-segmented-pill]") as HTMLElement;
        const active = document.querySelector("[role=tab][aria-selected=true]") as HTMLElement;
        const p = pill.getBoundingClientRect(); const a = active.getBoundingClientRect();
        return { dx: Math.abs(p.left - a.left), dw: Math.abs(p.width - a.width), text: active.textContent ?? "" };
      });
      assert.ok(m.dx <= 1 && m.dw <= 1, `${label}: the pill sits exactly behind the selected segment (${m.dx}px, ${m.dw}px)`);
    };
    await aligned("Assessment Information");
    await tab(page, /^Level 1/).click();
    await settled(page);
    await page.waitForFunction(() => document.getAnimations().length === 0);
    await aligned("Level 1");
    // direct move Level 1 -> Level 4, sampled every frame: it only ever travels forward, straight to Level 4, within the pill duration
    await page.evaluate(() => {
      const w = window as unknown as { __pill: number[]; __run: boolean; __t0: number };
      w.__pill = []; w.__run = true; w.__t0 = performance.now();
      const tick = () => { const pill = document.querySelector("[data-segmented-pill]") as HTMLElement; w.__pill.push(pill.getBoundingClientRect().left); if (w.__run) requestAnimationFrame(tick); };
      tick();
    });
    const duration = await page.locator("[data-segmented-pill]").evaluate((el) => getComputedStyle(el).transitionDuration);
    assert.equal(Math.round(parseFloat(duration) * 1000), 220, "the pill travels over --motion-pill");
    assert.equal(await page.locator("[data-segmented-pill]").evaluate((el) => getComputedStyle(el).transitionTimingFunction.includes("cubic-bezier(0.4, 0, 0.2, 1)")), true, "standard easing: no spring, no overshoot");
    await tab(page, /^Level 4/).click();
    await page.waitForTimeout(700);
    const xs = await page.evaluate(() => { (window as unknown as { __run: boolean }).__run = false; return (window as unknown as { __pill: number[] }).__pill; });
    const start = xs[0];
    const end = xs[xs.length - 1];
    assert.ok(end > start + 100, "the pill really translated");
    assert.ok(xs.every((x, index) => index === 0 || x >= xs[index - 1] - 0.5), "it only moves forward (no stepping back or through the previous levels)");
    assert.ok(xs.every((x) => x <= end + 1), "and never overshoots Level 4");
    assert.ok(new Set(xs.map((x) => Math.round(x))).size > 4, "it is a continuous slide, not a jump");
    await aligned("Level 4");
    await shot(page, "meat-pill-level4-1366");
    await context.close();

    // reduced motion: the pill jumps
    const reduced = await openMeat(browser, base, { reducedMotion: true });
    await openAssessment(reduced.page);
    await reduced.page.evaluate(() => { const w = window as unknown as { __p2: number[] }; w.__p2 = []; });
    await tab(reduced.page, /^Level 4/).click();
    await reduced.page.waitForFunction(() => document.querySelector("[role=dialog] [data-page-key]")?.getAttribute("data-page-key") === "level-4");
    const jump = await reduced.page.evaluate(() => { const pill = document.querySelector("[data-segmented-pill]") as HTMLElement; const active = document.querySelector("[role=tab][aria-selected=true]") as HTMLElement; return { dx: Math.abs(pill.getBoundingClientRect().left - active.getBoundingClientRect().left), duration: getComputedStyle(pill).transitionDuration }; });
    assert.ok(jump.dx <= 1, "under reduced motion the pill is already on Level 4");
    assert.ok(jump.duration === "0s" || parseFloat(jump.duration) <= 0.001, "with no travel time");
    await reduced.context.close();
  });
});

test("MEAT segmented control: tablist/tab/tabpanel, arrow keys, Home/End, focus stays on the active tab, axe clean", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context } = await openMeat(browser, base);
    const dialog = await openAssessment(page);
    assert.equal(await dialog.getByRole("tablist", { name: "MEAT assessment sections" }).count(), 1);
    assert.equal(await dialog.getByRole("tab").count(), 5);
    assert.equal(await dialog.getByRole("tab", { selected: true }).count(), 1);
    const names = await dialog.getByRole("tab").allInnerTexts();
    assert.deepEqual(names.map((name) => name.replace(/\s+/g, " ").trim()), ["Assessment Information", "Level 1 0/17", "Level 2 0/9", "Level 3 0/11", "Level 4 0/11"], "labels and completion counts are preserved");
    const panel = dialog.getByRole("tabpanel");
    assert.equal(await panel.count(), 1);
    assert.equal(await panel.getAttribute("aria-labelledby"), "meat-tab-info", "the panel is labelled by the selected tab");
    await tab(page, /^Assessment Information/).focus();
    const active = () => page.evaluate(() => ({ focusedIsSelected: document.activeElement?.getAttribute("aria-selected") === "true", id: document.activeElement?.id, role: document.activeElement?.getAttribute("role") }));
    const pressAndCheck = async (key: string, expected: string) => {
      await page.keyboard.press(key);
      await page.waitForFunction((id) => document.querySelector("[role=tab][aria-selected=true]")?.id === id, expected);
      await settled(page);
      assert.deepEqual(await active(), { focusedIsSelected: true, id: expected, role: "tab" }, `${key}: the stage changes and focus stays on the selected tab`);
      assert.equal(await dialog.getByRole("tabpanel").getAttribute("aria-labelledby"), expected, `${key}: the panel follows`);
    };
    await pressAndCheck("ArrowRight", "meat-tab-level-1");
    await pressAndCheck("ArrowRight", "meat-tab-level-2");
    await pressAndCheck("ArrowLeft", "meat-tab-level-1");
    await pressAndCheck("End", "meat-tab-level-4");
    await page.keyboard.press("ArrowRight"); // the end of an ordered flow: no wrap
    assert.equal((await active()).id, "meat-tab-level-4");
    await pressAndCheck("Home", "meat-tab-info");
    await page.keyboard.press("ArrowLeft");
    assert.equal((await active()).id, "meat-tab-info", "no wrap at the start either");
    // a roving tabindex: only the selected tab is in the tab order
    assert.equal(await dialog.locator("[role=tab][tabindex='0']").count(), 1);
    assert.deepEqual((await new AxeBuilder({ page }).include("[role=dialog]").analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id), [], "accessibility");
    await context.close();
  });
});

test("MEAT responsive: the selector scrolls on narrow screens with the pill still aligned, 44px targets, no overflow, readable labels", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    for (const [width, height] of [[1280, 800], [390, 844], [360, 740]] as const) {
      const { page, context } = await openMeat(browser, base, { width, height });
      await openAssessment(page);
      const measure = () => page.evaluate(() => {
        const track = document.querySelector("[role=tablist]") as HTMLElement;
        const pill = document.querySelector("[data-segmented-pill]") as HTMLElement;
        const active = document.querySelector("[role=tab][aria-selected=true]") as HTMLElement;
        const t = track.getBoundingClientRect(); const a = active.getBoundingClientRect(); const p = pill.getBoundingClientRect();
        return { scrolls: track.scrollWidth > track.clientWidth + 1, dx: Math.abs(p.left - a.left), dw: Math.abs(p.width - a.width), activeVisible: a.left >= t.left - 1 && a.right <= t.right + 1, tabHeight: a.height, font: parseFloat(getComputedStyle(active).fontSize), docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, trackLeft: t.left, trackRight: t.right, windowWidth: window.innerWidth };
      });
      const first = await measure();
      assert.ok(first.dx <= 1 && first.dw <= 1, `${width}: pill aligned on the first segment`);
      assert.ok(first.font >= 14, `${width}: labels are not shrunk (${first.font}px)`);
      assert.ok(first.docOverflow <= 0, `${width}: no page overflow`);
      if (width < 800) assert.ok(first.tabHeight >= 44, `${width}: touch target ${first.tabHeight}px`);
      await tab(page, /^Level 4/).click();
      await settled(page);
      await page.waitForTimeout(400);
      const last = await measure();
      assert.ok(last.dx <= 1 && last.dw <= 1, `${width}: pill aligned on Level 4 (${last.dx}px)`);
      assert.ok(last.activeVisible, `${width}: the selected segment is brought into view`);
      if (width < 800) {
        assert.equal(first.scrolls, true, `${width}: the narrow selector scrolls sideways instead of squeezing its labels`);
        // scroll the track by hand: the pill is inside the scrolling content, so it stays aligned
        await page.evaluate(() => { (document.querySelector("[role=tablist]") as HTMLElement).scrollLeft = 0; });
        await page.waitForTimeout(100);
        const scrolled = await measure();
        assert.ok(scrolled.dx <= 1 && scrolled.dw <= 1, `${width}: still aligned after the track scrolls`);
      }
      assert.ok(last.docOverflow <= 0);
      await shot(page, `meat-selector-${width}`);
      await context.close();
    }
  });
});

test("MEAT data and business flow are unchanged: answers, remarks and assessment information survive stage changes; Save Draft sends the same writes; Cancel writes nothing; only the content region scrolls", { timeout: 300_000 }, async () => {
  await withBrowser(async ({ browser, base }) => {
    const { page, context, writes } = await openMeat(browser, base);
    const dialog = await openAssessment(page);
    // assessment information
    await dialog.getByLabel(/Evaluator Name/).fill("Dr. Reef");
    await dialog.getByLabel(/Organization/).fill("City Office");
    await dialog.getByLabel(/Assessment Remarks/).fill("Annual review notes");
    const modalHeight = await dialog.evaluate((el) => (el as HTMLElement).offsetHeight);
    // answer one item in Level 1 with a remark
    await tab(page, /^Level 1/).click();
    await settled(page);
    await dialog.getByRole("radio").nth(1).check();
    await dialog.getByLabel(/Remarks \/ Means of Verification/).first().fill("Verified on site");
    assert.equal(await dialog.getByText("1 / 48 items answered").count(), 1);
    // move through the other stages and come back
    for (const name of [/^Level 3/, /^Level 4/, /^Level 2/, /^Level 1/]) { await tab(page, name).click(); await settled(page); }
    assert.equal(await dialog.getByRole("radio", { checked: true }).count(), 1, "the answer is still selected");
    assert.equal(await dialog.getByLabel(/Remarks \/ Means of Verification/).first().inputValue(), "Verified on site", "the remark is still there");
    assert.equal(await dialog.getByText("1 / 48 items answered").count(), 1, "progress is intact");
    assert.equal((await dialog.getByRole("tab", { name: /^Level 1/ }).innerText()).replace(/\s+/g, " "), "Level 1 1/17", "the level count follows the answers");
    assert.equal(await dialog.evaluate((el) => (el as HTMLElement).offsetHeight), modalHeight, "the modal never resizes between stages");
    await tab(page, /^Assessment Information/).click();
    await settled(page);
    assert.equal(await dialog.getByLabel(/Evaluator Name/).inputValue(), "Dr. Reef");
    assert.equal(await dialog.getByLabel(/Organization/).inputValue(), "City Office");
    assert.equal(await dialog.getByLabel(/Assessment Remarks/).inputValue(), "Annual review notes");

    // scroll: only the assessment content region is reset, never the page behind the modal
    await tab(page, /^Level 2/).click();
    await settled(page);
    const body = dialog.locator("[data-slot=dialog-body]");
    await body.evaluate((el) => { el.scrollTop = 400; });
    const mainTop = await page.evaluate(() => (document.querySelector("#app-main") as HTMLElement).scrollTop);
    await tab(page, /^Level 3/).click();
    await settled(page);
    assert.equal(await body.evaluate((el) => el.scrollTop), 0, "the content region starts at the top of the new stage");
    assert.equal(await page.evaluate(() => (document.querySelector("#app-main") as HTMLElement).scrollTop), mainTop, "the page behind the modal did not scroll");

    // Save Draft: the same writes as before (create the draft, then the 48 responses)
    await dialog.getByRole("button", { name: "Save Draft" }).click();
    await dialog.waitFor({ state: "detached" });
    const create = writes.find((entry) => entry.method === "POST" && entry.path.endsWith("/meat-assessments/"))!;
    assert.ok(create, "the draft was created");
    assert.equal(create.body.mpa_id, "mpa-1");
    assert.equal(create.body.evaluator_name, "Dr. Reef");
    assert.equal(create.body.evaluator_organization, "City Office");
    assert.equal(create.body.notes, "Annual review notes");
    const responses = writes.find((entry) => entry.method === "PUT" && entry.path.endsWith("/responses/"))!;
    const rows = responses.body.responses as Array<{ item_code: string; actual_points: number | null; remarks: string }>;
    assert.equal(rows.length, 48, "all 48 items are sent");
    assert.equal(rows.filter((row) => row.actual_points !== null).length, 1, "only the answered item has points");
    assert.equal(rows.find((row) => row.actual_points !== null)!.remarks, "Verified on site");
    assert.equal(writes.some((entry) => entry.path.endsWith("/submit/")), false, "saving a draft does not submit");

    // Cancel: nothing is written
    const before = writes.length;
    const again = await openAssessment(page);
    await again.getByLabel(/Evaluator Name/).fill("Will not be saved");
    await again.getByRole("button", { name: "Cancel" }).click();
    await again.waitFor({ state: "detached" });
    assert.equal(writes.length, before, "Cancel writes nothing");
    await context.close();
  });
});

/** Real (classic) scrollbars: headless Chromium hides them by default, which would make a scrollbar-width test meaningless. */
async function withRealScrollbars(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const { vite, base } = await startServer();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
    await fn({ browser, base });
  } finally {
    await browser?.close();
    await vite.close();
  }
}

for (const reducedMotion of [false, true]) {
  test(`MEAT scrollbar stability${reducedMotion ? " (reduced motion)" : ""}: the content width is identical whether or not the stage needs a scrollbar, so Information <-> Level never stretches or snaps`, { timeout: 480_000 }, async () => {
    await withRealScrollbars(async ({ browser, base }) => {
      for (const [width, height] of [[1366, 1400], [1280, 1300], [390, 844], [360, 740]] as const) {
        const { page, context } = await openMeat(browser, base, { width, height, reducedMotion });
        await openAssessment(page);
        await page.evaluate(() => {
          const w = window as unknown as { __sb: unknown[]; __mo?: MutationObserver };
          w.__sb = [];
          w.__mo?.disconnect();
          const take = () => {
            const body = document.querySelector("[role=dialog] [data-slot=dialog-body]") as HTMLElement | null;
            const stage = document.querySelector("[role=dialog] [data-page-key]") as HTMLElement | null;
            const pill = document.querySelector("[data-segmented-pill]") as HTMLElement | null;
            const active = document.querySelector("[role=tab][aria-selected=true]") as HTMLElement | null;
            const track = document.querySelector("[role=tablist]") as HTMLElement | null;
            const dialog = document.querySelector("[role=dialog]") as HTMLElement | null;
            if (!body || !stage || !dialog) return;
            w.__sb.push({
              stageWidth: stage.offsetWidth, contentWidth: (stage.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0,
              scrollbar: body.offsetWidth - body.clientWidth, overflowing: body.scrollHeight > body.clientHeight + 1, gutter: getComputedStyle(body).scrollbarGutter,
              pillDx: pill && active ? Math.abs(pill.getBoundingClientRect().left - active.getBoundingClientRect().left) : 0,
              trackWidth: track?.offsetWidth ?? 0, dialogWidth: dialog.offsetWidth, docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, bodyOverflowX: body.scrollWidth - body.clientWidth,
            });
          };
          const mo = new MutationObserver(take);
          mo.observe(document.body, { subtree: true, childList: true, attributes: true });
          document.body.addEventListener("transitionrun", take, true);
          w.__mo = mo;
          take();
        });
        type Sb = { stageWidth: number; contentWidth: number; scrollbar: number; overflowing: boolean; gutter: string; pillDx: number; trackWidth: number; dialogWidth: number; docOverflow: number; bodyOverflowX: number };
        const frames = () => page.evaluate(() => (window as unknown as { __sb: unknown[] }).__sb) as Promise<Sb[]>;
        const round = async (name: RegExp) => { await tab(page, name).click(); await page.waitForFunction(() => document.querySelectorAll("[role=dialog] [data-page-key]").length === 1 && document.querySelector("[role=dialog] [data-page-key]")?.getAttribute("data-stage-phase") === "idle"); await page.waitForTimeout(120); };
        // Information -> Level 1 -> Information -> Level 3 -> Information, with the stage content widths and scrollbar sampled at every change
        for (const name of [/^Level 1/, /^Assessment Information/, /^Level 3/, /^Assessment Information/]) await round(name);
        const all = await frames();
        const label = `${width}${reducedMotion ? " reduced" : ""}`;
        assert.ok(all.length > 6, `${label}: frames were recorded`);
        assert.ok(all.every((frame) => frame.gutter.includes("stable")), `${label}: the scroll viewport reserves its scrollbar (scrollbar-gutter: stable)`);
        assert.ok(all.some((frame) => frame.scrollbar > 0), `${label}: the browser really draws a scrollbar here, so the test means something`);
        assert.ok(all.every((frame) => frame.scrollbar === all[0].scrollbar || frame.scrollbar > 0), `${label}: the scrollbar space is always reserved`);
        const widths = new Set(all.map((frame) => frame.stageWidth));
        assert.equal(widths.size, 1, `${label}: the stage is ${[...widths].join("/")}px wide in every frame, with or without overflow`);
        assert.equal(new Set(all.map((frame) => frame.contentWidth)).size, 1, `${label}: the content inside the stage never changes width`);
        if (width >= 1280) {
          assert.ok(all.some((frame) => frame.overflowing) && all.some((frame) => !frame.overflowing), `${label}: both states were exercised (a stage that scrolls and one that does not)`);
        }
        assert.equal(new Set(all.map((frame) => frame.scrollbar)).size, 1, `${label}: the reserved scrollbar width never changes`);
        assert.equal(new Set(all.map((frame) => frame.trackWidth)).size, 1, `${label}: the segmented control never changes width`);
        assert.ok(all.every((frame) => frame.pillDx <= 1 || reducedMotion === false), `${label}: pill alignment`);
        assert.equal(new Set(all.map((frame) => frame.dialogWidth)).size, 1, `${label}: the modal never changes width`);
        assert.ok(all.every((frame) => frame.docOverflow <= 0 && frame.bodyOverflowX <= 0), `${label}: no horizontal scrollbar anywhere`);
        // Assessment Information stays fully usable
        await tab(page, /^Assessment Information/).click();
        await settled(page);
        for (const field of [/Evaluator Name/, /Organization/, /Assessment Remarks/]) {
          const box = await page.getByRole("dialog").getByLabel(field).boundingBox();
          assert.ok(box && box.width > 100, `${label}: ${field} is usable (${box?.width}px)`);
        }
        await shot(page, `meat-scrollbar-${width}${reducedMotion ? "-reduced" : ""}`);
        await context.close();
      }
    });
  });
}
