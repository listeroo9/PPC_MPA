import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Scroll ownership: on ordinary authenticated screens `main#app-main` is the ONLY page-level vertical scroller. The document never
 * scrolls (no second scrollbar, nothing out of bounds), no page wrapper adds another vertical scroll region, and the page ends cleanly.
 * Intentional internal scrollers (sheet and dialog bodies, MEAT tabs, the sidebar nav) are kept.
 */

async function withServer(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn({ browser, base: `http://127.0.0.1:${address.port}` }); } finally { await browser.close(); await vite.close(); }
}

const list = (results: unknown[], extra = {}) => ({ count: results.length, next: null, previous: null, results, ...extra });
const notification = (n: number) => ({ id: `n-${n}`, userId: "user-1", type: "approval_submitted", title: `Approval request ${n}`, message: "A Staff member submitted a request for review.", rejectionReason: null, read: n % 2 === 0, createdAt: "2026-11-09T01:00:00Z", readAt: null, requestId: null, mpaId: null, mpaName: null, ordinanceId: null, ordinanceNumber: null, spatialComponentId: null, boundaryVersionId: null, entityId: `ap-${n}` });
const audit = (n: number) => ({ id: `log-${n}`, timestamp: "2026-11-01T10:00:00Z", user: "admin@example.test", role: "admin", action: `Updated MPA record ${n}`, target: `Reef ${n}`, mpaId: null, mpaName: null, details: "Changed the lifecycle status.", status: "success", ipAddress: "10.0.0.9", device: "Desktop", browser: "Chrome", severity: "info", module: "MPA System" });

async function open(browser: Browser, base: string, route: string, size: { width: number; height: number }, options: { role?: "Admin" | "Staff"; theme?: "dark" | "light" } = {}) {
  const context = await browser.newContext({ viewport: size, hasTouch: size.width < 1000 });
  if (options.theme) await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme);
  await seedAuthenticatedSession(context, "scroll-refresh");
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (r) => {
    const url = new URL(r.request().url());
    let body: unknown = list([]);
    if (url.pathname.endsWith("/auth/refresh/")) body = { access: "a", refresh: "scroll-refresh" };
    else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "admin@example.test", name: "Test Admin", role: options.role ?? "Admin", status: "active", mustChangePassword: false };
    else if (url.pathname.endsWith("/notifications/")) body = list(Array.from({ length: 25 }, (_, i) => notification(i + 1)), { unread_count: 12 });
    else if (url.pathname.endsWith("/audit-logs/")) body = list(Array.from({ length: 25 }, (_, i) => audit(i + 1)));
    else if (url.pathname.includes("system-settings")) body = {};
    await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}/dashboard/${route}`);
  await page.locator("main#app-main").waitFor();
  await page.locator("[data-route-content]").first().waitFor();
  await page.waitForTimeout(1500);
  return { page, context };
}

const ROUTES = [
  "notifications", "audit-logs", "user-management", "effectiveness", "research-data-requests", "research-api-access", "system-settings", "",
  "ordinances", "field-incidents", "admin-approvals", "ecosystem", "reports", "profile", "field-incident-log", "map",
];
const SIZES = [{ width: 1366, height: 768 }, { width: 390, height: 844 }];

/** Vertical scrollers that are really overflowing INSIDE the page (main's descendants), other than dialog and sheet bodies. The sidebar nav is outside main and keeps its own scroll. */
const extraScrollers = (page: Page) => page.evaluate(() => {
  const found: string[] = [];
  for (const element of document.querySelectorAll<HTMLElement>("#app-main *")) {
    if (element.closest("[data-slot=sheet-content], [data-slot=dialog-content], [role=dialog]")) continue;
    const style = getComputedStyle(element);
    if (/(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1 && element.clientHeight > 0 && style.display !== "none") found.push(`${element.tagName.toLowerCase()}.${String(element.getAttribute("class") ?? "").slice(0, 60)} ${element.clientHeight}/${element.scrollHeight}`);
  }
  return found;
});

test("every authenticated screen: the document never scrolls, main is the only vertical scroller, and the page ends cleanly", { timeout: 900_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const size of SIZES) {
      for (const route of ROUTES) {
        const { page, context } = await open(browser, base, route, size);
        const label = `/${route} @ ${size.width}`;
        const doc = await page.evaluate(() => ({ scroll: document.documentElement.scrollHeight, inner: window.innerHeight }));
        assert.ok(doc.scroll <= doc.inner + 1, `${label}: the document is ${doc.scroll}px in a ${doc.inner}px window (a second page scrollbar)`);
        await page.evaluate(() => window.scrollTo(0, 99_999));
        assert.equal(await page.evaluate(() => window.scrollY), 0, `${label}: the window cannot be scrolled out of bounds`);
        assert.deepEqual(await extraScrollers(page), [], `${label}: no other vertical scroll region`);
        const main = await page.evaluate(() => { const m = document.querySelector<HTMLElement>("#app-main")!; m.scrollTop = m.scrollHeight; return { top: m.scrollTop, client: m.clientHeight, height: m.scrollHeight }; });
        assert.ok(Math.abs(main.top + main.client - main.height) <= 1, `${label}: main reaches its real bottom`);
        const stageBottom = await page.evaluate(() => { const stage = document.querySelector<HTMLElement>(".route-stage")!; return stage.getBoundingClientRect().bottom - document.querySelector<HTMLElement>("#app-main")!.getBoundingClientRect().bottom; });
        assert.ok(stageBottom <= 1, `${label}: nothing hangs below the bottom of the scroll area (${stageBottom}px)`);
        await context.close();
      }
    }
  });
});

/** Every page that renders the shared PageHeader. The incident form is Staff only; the Overview has one variant per role. */
const HEADER_PAGES: Array<[string, "Admin" | "Staff"]> = [
  ...ROUTES.filter((route) => !["map", "field-incident-log"].includes(route)).map((route): [string, "Admin"] => [route, "Admin"]),
  ["", "Staff"], ["field-incident-log", "Staff"], ["ordinances", "Staff"], ["effectiveness", "Staff"], ["field-incidents", "Staff"],
];

for (const theme of ["dark", "light"] as const) {
  test(`page header (${theme}): clear of the content below it, as wide as that content, and nothing overflows or overlaps inside it`, { timeout: 500_000 }, async () => {
    await withServer(async ({ browser, base }) => {
      for (const [route, role] of HEADER_PAGES) {
        const { page, context } = await open(browser, base, route, { width: 1440, height: 900 }, { role, theme });
        const check = async (label: string) => {
          const box = await page.evaluate(() => {
            const band = [...document.querySelectorAll<HTMLElement>("#app-main [data-glass-depth]")].find((element) => element.querySelector("h1"));
            if (!band) return null;
            let next = band.nextElementSibling;
            while (next && next.getBoundingClientRect().height <= 1) next = next.nextElementSibling;
            if (!next) return null;
            const a = band.getBoundingClientRect(), b = next.getBoundingClientRect();
            const main = document.querySelector<HTMLElement>("#app-main")!;
            const parts = [...band.querySelectorAll("h1, p, button, a")].map((element) => element.getBoundingClientRect()).filter((rect) => rect.width > 0);
            const overlaps = parts.some((x, i) => parts.slice(i + 1).some((y) => Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1));
            const spills = parts.some((rect) => rect.left < a.left - 1 || rect.right > a.right + 1 || rect.top < a.top - 1 || rect.bottom > a.bottom + 1);
            return { gap: b.top - a.bottom, left: a.left - b.left, right: a.right - b.right, overlaps, spills, overflow: main.scrollWidth - main.clientWidth };
          });
          assert.ok(box, `${label}: a page header followed by content`);
          assert.ok(box.gap >= 16, `${label}: ${box.gap}px between the header and the content`);
          assert.ok(Math.abs(box.left) <= 1 && Math.abs(box.right) <= 1, `${label}: edges differ from the content by ${box.left} / ${box.right}px`);
          assert.equal(box.overlaps, false, `${label}: title, description and actions do not overlap`);
          assert.equal(box.spills, false, `${label}: everything stays inside the band`);
          assert.ok(box.overflow <= 0, `${label}: ${box.overflow}px of horizontal overflow`);
        };
        for (const width of [1440, 1024, 768, 390]) {
          await page.setViewportSize({ width, height: 900 });
          await page.waitForTimeout(300);
          await check(`/${route} ${role} ${theme} @ ${width}`);
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByRole("button", { name: "Collapse sidebar" }).click();
        await page.waitForTimeout(400);
        await check(`/${route} ${role} ${theme} @ 1440, sidebar collapsed`);
        await context.close();
      }
    });
  });
}

for (const theme of ["dark", "light"] as const) {
  test(`keyboard (${theme}): main is a visible Tab stop that scrolls a page with nothing focusable in it, and Tab / Shift+Tab pass through every screen type without a trap`, { timeout: 300_000 }, async () => {
    await withServer(async ({ browser, base }) => {
      for (const [route, size] of [["effectiveness", { width: 844, height: 390 }], ["", { width: 1366, height: 768 }], ["map", { width: 1366, height: 768 }], ["system-settings", { width: 390, height: 844 }]] as const) {
        const label = `/${route} ${theme} @ ${size.width}`;
        const { page, context } = await open(browser, base, route, size, { theme });
        if (route === "effectiveness") {
          // the error state: no control in the page, and taller than a phone held sideways
          await page.route("**/api/v1/meat-*/**", (r) => r.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: "Not found." }) }));
          await page.reload();
          await page.getByText(/Backend MEAT data is unavailable/).first().waitFor();
          await page.waitForTimeout(1000);
        }
        const current = () => page.evaluate(() => {
          const element = document.activeElement as HTMLElement | null;
          if (!element || element === document.body) return null;
          const w = window as unknown as { __ids?: Map<Element, number> };
          w.__ids ??= new Map();
          if (!w.__ids.has(element)) w.__ids.set(element, w.__ids.size);
          return `${w.__ids.get(element)}:${element.id || element.tagName.toLowerCase()}`;
        });
        const forward: string[] = [];
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        for (let step = 0; step < 150; step += 1) {
          await page.keyboard.press("Tab");
          const at = await current();
          if (at === null || at === forward[0]) break;
          assert.ok(!forward.includes(at), `${label}: ${at} is reached twice (a trap)`);
          forward.push(at);
          if (at.endsWith(":app-main")) {
            const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement!); return [s.outlineStyle, s.outlineWidth, s.outlineOffset]; });
            assert.deepEqual(ring, ["solid", "2px", "-2px"], `${label}: main shows its focus ring inside its own box`);
            if (route === "effectiveness") {
              assert.ok(await page.evaluate(() => { const m = document.querySelector("#app-main")!; return m.scrollHeight > m.clientHeight; }), `${label}: the page is taller than the screen`);
              await page.keyboard.press("ArrowDown");
              await page.waitForFunction(() => document.querySelector("#app-main")!.scrollTop > 0);
              await page.keyboard.press("End");
              await page.waitForFunction(() => { const m = document.querySelector("#app-main")!; return m.scrollTop + m.clientHeight >= m.scrollHeight - 1; });
            }
          }
        }
        assert.equal(forward.filter((at) => at.endsWith(":app-main")).length, 1, `${label}: main is one stop`);
        assert.ok(forward.length < 150, `${label}: the tab order ends`);
        // back from the last stop: the same stops in reverse
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        const last = forward[forward.length - 1]!;
        await page.evaluate((id) => { const w = window as unknown as { __ids: Map<HTMLElement, number> }; for (const [element, n] of w.__ids) if (n === id) element.focus(); }, Number(last.split(":")[0]));
        const back = [last];
        while (back.length < forward.length) { await page.keyboard.press("Shift+Tab"); back.push((await current()) ?? "body"); }
        assert.deepEqual(back, [...forward].reverse(), `${label}: Shift+Tab walks the same stops backwards`);
        await context.close();
      }
    });
  });
}

/** The computed cursor of the first element matching `selector` (optionally after an action that reveals it). */
const cursorOf = (page: Page, selector: string) => page.locator(selector).first().evaluate((element) => getComputedStyle(element).cursor);

test("cursor policy: enabled controls show the pointer, disabled and static ones do not, text fields and the map keep their own cursors", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const size = { width: 1366, height: 768 };
    // Overview: a clickable figure (a button) points; the sidebar link and the header controls point
    let { page, context } = await open(browser, base, "", size);
    assert.equal(await cursorOf(page, "[data-glass-depth] [role=group] button"), "pointer", "clickable figure");
    assert.equal(await cursorOf(page, '[data-shell="app-sidebar"] a[href="/dashboard/audit-logs"]'), "pointer", "sidebar link");
    assert.equal(await cursorOf(page, 'button[aria-label="Collapse sidebar"]'), "pointer", "icon-only button");
    // policy on states that a screen may not show right now: native disabled, aria-disabled and Radix data-disabled keep the arrow
    const probes = await page.evaluate(() => {
      const host = document.createElement("div");
      host.innerHTML = '<button id="c-on">On</button><button id="c-native" disabled>Off</button><button id="c-aria" aria-disabled="true">Off</button><div id="c-option" role="option">Option</div><div id="c-option-off" role="option" data-disabled="">Off</div><div id="c-static" class="rounded-lg border">Static card</div>';
      document.querySelector("#app-main")!.appendChild(host);
      const read = (id: string) => getComputedStyle(document.getElementById(id)!).cursor;
      const result = Object.fromEntries(["c-on", "c-native", "c-aria", "c-option", "c-option-off", "c-static"].map((id) => [id, read(id)]));
      host.remove();
      return result;
    });
    assert.deepEqual(probes, { "c-on": "pointer", "c-native": "default", "c-aria": "default", "c-option": "pointer", "c-option-off": "default", "c-static": "auto" });
    await context.close();

    // Admin Approvals: its figures are not buttons, so they keep the default cursor
    ({ page, context } = await open(browser, base, "admin-approvals", size));
    assert.equal(await cursorOf(page, "[data-glass-depth] [role=group] > div"), "auto", "a static figure does not look clickable");
    await page.getByRole("combobox", { name: "Filter by request type" }).click();
    await page.getByRole("option").first().waitFor();
    assert.equal(await cursorOf(page, "[role=listbox] [role=option]"), "pointer", "select option");
    await page.keyboard.press("Escape");
    await context.close();

    // Audit Logs: a row that opens details points; the text field keeps the text cursor; the native select points
    ({ page, context } = await open(browser, base, "audit-logs", size));
    assert.equal(await cursorOf(page, "main tbody tr"), "pointer", "clickable row");
    assert.ok(["auto", "text"].includes(await cursorOf(page, "main input[type=search], main input[type=text], main input:not([type])")), "text field");
    assert.equal(await cursorOf(page, "main select"), "pointer", "native select");
    assert.equal(await cursorOf(page, 'nav[aria-label="Pagination"] button:disabled'), "default", "a disabled Previous");
    await context.close();

    // System Settings: switches point; Save keeps its own not-allowed while there is nothing to save
    ({ page, context } = await open(browser, base, "system-settings", size));
    assert.equal(await cursorOf(page, "main [role=switch]"), "pointer", "switch");
    assert.equal(await cursorOf(page, "main button.system-settings-save"), "not-allowed", "a component's own disabled cursor wins");
    await context.close();

    // Reports: tabs point
    ({ page, context } = await open(browser, base, "reports", size));
    assert.equal(await cursorOf(page, "main [role=tab]"), "pointer", "tab");
    await context.close();

    // View Map: Leaflet keeps its grab cursor on the map; its own controls still point
    ({ page, context } = await open(browser, base, "map", size));
    await page.locator(".leaflet-container").waitFor();
    assert.equal(await cursorOf(page, ".leaflet-container"), "grab", "the map keeps its grab cursor");
    assert.equal(await cursorOf(page, ".leaflet-control-zoom-in"), "pointer", "a map control");
    await context.close();
  });
});

test("page-wide Refresh lives in the page header (never a second one below); Ecosystem Refresh reloads the records and keeps the filters", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const size = { width: 1366, height: 768 };
    for (const [route, role] of [["ordinances", "Admin"], ["ordinances", "Staff"], ["ecosystem", "Admin"], ["admin-approvals", "Admin"], ["field-incidents", "Admin"], ["notifications", "Admin"]] as const) {
      const { page, context } = await open(browser, base, route, size, { role });
      const label = `/${route} ${role}`;
      assert.equal(await page.locator("[data-glass-depth]").getByRole("button", { name: "Refresh", exact: true }).count(), 1, `${label}: one Refresh in the header`);
      assert.equal(await page.locator("main").getByRole("button", { name: "Refresh", exact: true }).count(), 1, `${label}: and none elsewhere on the page`);
      await context.close();
    }
    const { page, context } = await open(browser, base, "ecosystem", size);
    await page.getByPlaceholder("Search MPA or location").fill("Reef");
    const reloaded = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/v1/ecosystems/");
    await page.locator("[data-glass-depth]").getByRole("button", { name: "Refresh", exact: true }).click();
    await reloaded;
    assert.equal(await page.getByPlaceholder("Search MPA or location").inputValue(), "Reef", "the search is kept");
    assert.equal(await page.getByRole("heading", { name: "Baseline coverage totals" }).count(), 1, "the coverage section is still there");
    await context.close();
  });
});

test("audit logs with many rows: the per-row sr-only text no longer makes the page scroll twice; the detail sheet keeps its own scroll", { timeout: 200_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const size of SIZES) {
      const { page, context } = await open(browser, base, "audit-logs", size);
      const m = await page.evaluate(() => { const el = document.querySelector<HTMLElement>("#app-main")!; return { client: el.clientHeight, height: el.scrollHeight }; });
      assert.ok(m.height > m.client, `${size.width}: the table is taller than the viewport, so main scrolls`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1), `${size.width}: and only main does`);
      await page.getByRole("button", { name: /View audit entry: Updated MPA record 1$/ }).first().click();
      const sheetBody = page.locator("[data-slot=sheet-content] .overflow-y-auto").first();
      await sheetBody.waitFor();
      assert.equal(await sheetBody.evaluate((element) => getComputedStyle(element).overflowY), "auto", `${size.width}: the sheet body is an intentional internal scroller`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1), `${size.width}: opening the sheet does not make the document scroll`);
      await context.close();
    }
  });
});

test("the shell is the containing block for absolute content (the root cause), and intentional internal scrollers are still declared", () => {
  const layout = readFileSync(new URL("../layouts/RootLayout.tsx", import.meta.url), "utf8");
  assert.match(layout, /className="mpa-shell relative flex h-dvh/, "the shell is positioned: its overflow-hidden clips absolutely positioned children (sr-only text) instead of letting them extend the document");
  assert.match(layout, /<main id="app-main"[^>]*className="(?:shell-main )?relative [^"]*overflow-y-auto/, "main is the positioned scroll container, so such children scroll with it");
  assert.match(readFileSync(new URL("./ManagementEffectiveness.tsx", import.meta.url), "utf8"), /TabsContent value="results" className="min-h-0 flex-1 overflow-y-auto/, "MEAT keeps its internal scroll");
  assert.match(readFileSync(new URL("../components/ui/dialog.tsx", import.meta.url), "utf8"), /overflow-y-auto/, "dialogs keep their internal scroll");
});
