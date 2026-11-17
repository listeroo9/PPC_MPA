import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";
import { waitForOverlayArmed } from "../test-utils/overlay.ts";

/**
 * D5 refinement: (A) Research API Access fits its width instead of scrolling horizontally, with the 38-client stress data and every scope on
 * a row; (B) the marine-glass sidebar: one decorative sliding selection surface placed from real geometry, a centred collapsed rail, the logo
 * and header identity, a clean opaque fallback, in both themes.
 */
const SCOPES = ["mpas:read", "spatial:read", "ordinances:read", "ecosystems:read", "effectiveness:read", "incident-stats:read"];
const clientRow = (i: number) => ({
  id: `c${i}`,
  name: i % 3 === 0 ? `Palawan Marine Research Collaborative With A Very Long Name ${i}` : `Research Lab ${i}`,
  organization: "Western Philippines University – Institute of Marine Science",
  contact_email: "lab@example.invalid",
  purpose: "Reef study",
  status: "active",
  effective_status: "active",
  token_prefix: `abcdef${i}ghijkl`.slice(0, 12),
  scopes: i % 2 ? SCOPES : SCOPES.slice(0, 2),
  created_at: "2026-11-01T09:03:00Z",
  created_by: { id: "a", display_name: "Admin B" },
  expires_at: i % 4 ? "2027-03-13T17:03:00Z" : null,
  last_used_at: i % 3 ? "2026-11-13T17:03:00Z" : null,
  revoked_at: null,
  revoked_by: null,
  revocation_reason: null,
  rotated_from_client_id: null,
  rotated_to_client_id: null,
});

async function withServer(run: (ctx: { browser: Browser; base: string }) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
  try {
    await run({ browser, base: `http://127.0.0.1:${address.port}` });
  } finally {
    await browser.close();
    await vite.close();
  }
}

async function open(browser: Browser, base: string, path: string, options: { width: number; height?: number; theme?: "light" | "dark"; collapsed?: boolean; reducedMotion?: boolean; transparency?: boolean }): Promise<{ page: Page; context: BrowserContext }> {
  const phone = options.width < 500;
  const context = await browser.newContext({ viewport: { width: options.width, height: options.height ?? (phone ? 844 : 800) }, hasTouch: phone, isMobile: phone, reducedMotion: options.reducedMotion ? "reduce" : "no-preference" });
  await seedAuthenticatedSession(context, "marine-refresh");
  await context.addInitScript(([theme, collapsed]) => {
    try { localStorage.setItem("mpa-theme", theme as string); localStorage.setItem("mpa_sidebar_collapsed", collapsed ? "true" : "false"); } catch { /* ignore */ }
  }, [options.theme ?? "dark", options.collapsed ?? false]);
  const page = await context.newPage();
  if (options.transparency) {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "no-preference" }] });
  }
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let body: unknown = { count: 0, next: null, previous: null, results: [] };
    if (url.pathname.endsWith("/auth/refresh/")) body = { access: "a", refresh: "marine-refresh" };
    else if (url.pathname.endsWith("/auth/me/")) body = { id: "u", email: "a@b.test", name: "Test Admin", role: "Admin", status: "active", mustChangePassword: false };
    else if (url.pathname.includes("research-api-clients")) {
      const pageNumber = Number(url.searchParams.get("page") ?? 1);
      body = { count: 38, next: null, previous: null, results: Array.from({ length: pageNumber === 1 ? 25 : 13 }, (_, i) => clientRow(i + 1 + (pageNumber - 1) * 25)) };
    } else if (url.pathname.includes("system-settings")) body = {};
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  await page.locator("main#app-main").waitFor();
  await page.evaluate(() => document.fonts.ready);
  return { page, context };
}

const overflow = (page: Page) => page.evaluate(() => ({
  document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  regions: [...document.querySelectorAll<HTMLElement>('[role="region"]')].map((region) => region.scrollWidth - region.clientWidth),
}));

test("Research API Access never needs a horizontal scrollbar: wrapping scopes, two-line dates, a constrained token prefix, cards below lg", { timeout: 240_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["light", "dark"] as const) {
      for (const width of [1366, 1280, 1024, 768, 390, 360]) {
        const { page, context } = await open(browser, base, "/dashboard/research-api-access", { width, theme, reducedMotion: true });
        await page.getByRole("heading", { name: "Research clients (38)" }).waitFor();
        const desktop = width >= 1024;
        const rowSelector = desktop ? "[data-research-client]" : "[data-research-card]";
        await page.locator(rowSelector).first().waitFor();
        assert.equal(await page.locator(rowSelector).count(), 25, `${theme} ${width}: the 25 clients of the first page render`);
        const measured = await overflow(page);
        assert.equal(measured.document, 0, `${theme} ${width}: no horizontal overflow of the document`);
        assert.ok(measured.regions.every((extra) => extra <= 0), `${theme} ${width}: no scrollable table region (${measured.regions})`);
        if (desktop) {
          const table = page.locator('table[aria-label="Research API clients"]');
          assert.equal(await table.getAttribute("data-fit"), "true", "fixed-layout table");
          assert.equal(await table.evaluate((element) => getComputedStyle(element).tableLayout), "fixed");
          const first = page.locator('[data-research-client="c1"]');
          const chips = await first.locator("td").nth(2).locator("span").evaluateAll((items) => items.map((item) => { const r = item.getBoundingClientRect(); return { top: Math.round(r.top), right: r.right }; }));
          assert.equal(chips.length, 6, "all six scopes are present");
          assert.ok(new Set(chips.map((chip) => chip.top)).size >= 2, `${width}: the scope badges wrap onto several lines`);
          const cell = await first.locator("td").nth(2).boundingBox();
          assert.ok(cell && chips.every((chip) => chip.right <= cell.x + cell.width + 0.5), `${width}: no scope badge spills out of its column`);
          const dates = first.locator("td").nth(3).locator("time span");
          assert.equal(await dates.count(), 2, "date over time");
          const token = first.locator("td").nth(5).locator("code");
          assert.ok(await token.getAttribute("title"), "the full prefix stays available as the title");
          const actions = await first.locator("td").nth(7).boundingBox();
          const viewport = page.viewportSize()!;
          assert.ok(actions && actions.x + actions.width <= viewport.width, `${width}: the actions stay reachable`);
        } else {
          assert.equal(await page.locator('table[aria-label="Research API clients"]').isVisible(), false, `${width}: the table gives way to cards`);
          const card = page.locator('[data-research-card="c1"]');
          for (const term of ["Token prefix", "Expires", "Last used", "Created"]) assert.equal(await card.locator("dt", { hasText: term }).count(), 1, `${width}: card labels ${term}`);
        }
        const pager = page.getByRole("navigation", { name: "Pagination" });
        await pager.scrollIntoViewIfNeeded();
        const pagerBox = await pager.boundingBox();
        assert.ok(pagerBox && pagerBox.x >= 0 && pagerBox.x + pagerBox.width <= page.viewportSize()!.width, `${theme} ${width}: the pager stays in view horizontally`);
        await context.close();
      }
    }
  });
});

test("marine sidebar: one decorative selection surface placed from real geometry, sliding on navigation, jumping on load, collapse and reduced motion", { timeout: 240_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["light", "dark"] as const) {
      const { page, context } = await open(browser, base, "/dashboard/ordinances", { width: 1366, theme, transparency: true });
      const indicator = page.locator("aside [data-nav-indicator], [data-shell=app-sidebar] [data-nav-indicator]");
      assert.equal(await indicator.count(), 1, "exactly one selection surface");
      assert.equal(await indicator.getAttribute("aria-hidden"), "true", "decorative");
      const aligned = async (label: string) => {
        const gap = await page.evaluate(() => {
          const el = document.querySelector<HTMLElement>('[data-shell="app-sidebar"] [data-nav-indicator]')!;
          const link = document.querySelector<HTMLElement>('[data-shell="app-sidebar"] a[aria-current="page"]')!;
          const a = el.getBoundingClientRect();
          const b = link.getBoundingClientRect();
          return { dx: Math.abs(a.left - b.left), dy: Math.abs(a.top - b.top), dw: Math.abs(a.width - b.width), dh: Math.abs(a.height - b.height) };
        });
        assert.ok(gap.dx <= 1 && gap.dy <= 1 && gap.dw <= 1 && gap.dh <= 1, `${theme} ${label}: the surface sits on the selected link ${JSON.stringify(gap)}`);
      };
      await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-shell="app-sidebar"] [data-nav-indicator]')!).opacity === "1");
      await aligned("on direct load (no travel from the top)");
      assert.equal(await page.locator('[data-shell="app-sidebar"] a[aria-current="page"]').count(), 1, "the current-page semantics are unchanged");

      // a route change slides the one surface to the new item, across group headings
      const before = await indicator.evaluate((element) => element.getBoundingClientRect().top);
      await page.locator('[data-shell="app-sidebar"] a[href="/dashboard/reports"]').click();
      await page.waitForFunction(() => document.querySelector('[data-shell="app-sidebar"] a[aria-current="page"]')?.getAttribute("href") === "/dashboard/reports");
      await page.waitForFunction(() => document.getAnimations().filter((animation) => animation.effect && (animation.effect as KeyframeEffect).target?.matches?.("[data-nav-indicator]")).length === 0);
      await aligned("after navigating to another group");
      const after = await indicator.evaluate((element) => element.getBoundingClientRect().top);
      assert.ok(after !== before, "it moved");

      // the sidebar surface: a gradient, a cool border, the opaque fallback is a gradient of opaque colours
      const surface = await page.evaluate(() => { const s = getComputedStyle(document.querySelector('[data-shell="app-sidebar"]')!); return { image: s.backgroundImage, border: s.borderRightColor, filter: s.backdropFilter }; });
      assert.match(surface.image, /linear-gradient/, `${theme}: a marine gradient`);
      assert.match(surface.image, /rgba\(/, `${theme}: translucent stops when transparency is allowed`);
      // the sidebar is glass over the marine wallpaper (restrained blur, within the glass caps); under reduced transparency it is the opaque gradient (tested below)
      assert.match(surface.filter, /^blur\((?:[4-8])px\)$/, `${theme}: restrained blur over the wallpaper (${surface.filter})`);

      // brand: the logo is decorative beside the visible system name
      const logo = page.locator('[data-shell="app-sidebar"] [data-shell-brand] img');
      assert.equal(await logo.getAttribute("alt"), "");
      assert.equal(await logo.getAttribute("aria-hidden"), "true");
      assert.ok((await logo.boundingBox())!.width >= 30, "a deliberate logo, not a tiny icon");
      // header identity on the left, quieter than the page title
      const name = page.getByTestId("header-system-name");
      assert.ok(await name.isVisible(), "header system name at desktop");
      assert.ok((await name.boundingBox())!.x < 80, "on the left of the bar");
      await context.close();
    }

    const opaque = await open(browser, base, "/dashboard", { width: 1366, theme: "light" }); // this Chromium reports reduced transparency by default
    const solid = await opaque.page.evaluate(() => getComputedStyle(document.querySelector('[data-shell="app-sidebar"]')!).backgroundImage);
    assert.doesNotMatch(solid, /rgba\(/, "reduced transparency: the gradient is built from opaque stops");
    await opaque.context.close();

    // reduced motion: the surface updates immediately, with no travel
    const reduced = await open(browser, base, "/dashboard/ordinances", { width: 1366, theme: "dark", reducedMotion: true });
    await reduced.page.locator('[data-shell="app-sidebar"] a[href="/dashboard/reports"]').click();
    await reduced.page.waitForFunction(() => document.querySelector('[data-shell="app-sidebar"] a[aria-current="page"]')?.getAttribute("href") === "/dashboard/reports");
    const transition = await reduced.page.locator('[data-shell="app-sidebar"] [data-nav-indicator]').evaluate((element) => getComputedStyle(element).transitionDuration);
    assert.ok(parseFloat(transition) <= 0.001, `no travel under reduced motion (${transition})`);
    await reduced.context.close();
  });
});

test("collapsed rail: logo and navigation icons centred, the selection capsule centred and at least 44px, names on every icon, keyboard usable", { timeout: 240_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["light", "dark"] as const) {
      const { page, context } = await open(browser, base, "/dashboard/ordinances", { width: 1366, theme, collapsed: true, reducedMotion: true });
      const rail = page.locator('[data-shell="app-sidebar"]');
      const railBox = (await rail.boundingBox())!;
      assert.equal(Math.round(railBox.width), 64, "a 64px rail");
      const centre = (box: { x: number; width: number }) => box.x + box.width / 2;
      const indicator = page.locator('[data-shell="app-sidebar"] [data-nav-indicator]');
      await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-shell="app-sidebar"] [data-nav-indicator]')!).opacity === "1");
      const capsule = (await indicator.boundingBox())!;
      assert.ok(Math.abs(centre(capsule) - centre(railBox)) <= 1, `${theme}: the selection capsule is centred in the rail`);
      assert.ok(capsule.width >= 44 && capsule.height >= 44, `${theme}: the capsule is at least 44px`);
      const brand = (await rail.locator("[data-shell-brand]").boundingBox())!;
      assert.ok(Math.abs(centre(brand) - centre(railBox)) <= 1, `${theme}: the logo is centred`);
      const links = await rail.locator("nav a").evaluateAll((items) => items.map((item) => { const r = item.getBoundingClientRect(); return { x: r.x, w: r.width, h: r.height, name: item.getAttribute("aria-label") }; }));
      for (const link of links) {
        assert.ok(link.name, "every icon link has an accessible name");
        assert.ok(Math.abs(link.x + link.w / 2 - centre(railBox)) <= 1.5 && link.w >= 44 && link.h >= 44, `${theme}: ${link.name} is a centred 44px target`);
      }
      assert.equal(await rail.locator("[data-shell-label]").count(), 0, "no group labels or leftover text in the rail");
      await rail.locator("nav a").nth(1).focus();
      assert.equal(await page.evaluate(() => document.activeElement?.closest("nav")?.getAttribute("aria-label")), "Main navigation", "the rail takes keyboard focus");
      // expanding recalculates cleanly: the surface sits on the selected link again
      await page.getByRole("button", { name: "Expand sidebar" }).click();
      await page.waitForFunction(() => Math.round(document.querySelector('[data-shell="app-sidebar"]')!.getBoundingClientRect().width) === 248);
      await page.waitForFunction(() => {
        const a = document.querySelector('[data-shell="app-sidebar"] [data-nav-indicator]')!.getBoundingClientRect();
        const b = document.querySelector('[data-shell="app-sidebar"] a[aria-current="page"]')!.getBoundingClientRect();
        return Math.abs(a.left - b.left) <= 1 && Math.abs(a.top - b.top) <= 1 && Math.abs(a.width - b.width) <= 1;
      });
      await context.close();
    }
  });
});

test("mobile drawer carries the marine treatment and the decorative selection surface; no overflow at 390 and 360", { timeout: 180_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const width of [390, 360]) {
      const { page, context } = await open(browser, base, "/dashboard/ordinances", { width, theme: "light", reducedMotion: true });
      assert.equal(await page.getByTestId("header-system-name").isVisible(), false, "the header system name is hidden on phones");
      await page.getByTestId("mobile-menu-trigger").click();
      const drawer = page.locator('[data-slot="sheet-content"]');
      await drawer.waitFor();
      assert.match(await drawer.evaluate((element) => getComputedStyle(element).backgroundImage), /linear-gradient/, `${width}: the drawer uses the marine gradient`);
      assert.equal(await drawer.locator("[data-nav-indicator]").getAttribute("aria-hidden"), "true");
      assert.equal(await drawer.locator('a[aria-current="page"]').count(), 1);
      assert.equal((await overflow(page)).document, 0, `${width}: no horizontal overflow`);
      await context.close();
    }
  });
});

test("axe: the marine shell (expanded, collapsed, drawer) and the Research API page are clean in Light and Dark, with real glass transparency", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    const scan = async (page: Page) => {
      await page.waitForFunction(() => document.getAnimations().length === 0);
      return (await scanAccessibility(page)).map((finding) => `${finding.id}: ${finding.help}`);
    };
    for (const theme of ["light", "dark"] as const) {
      for (const [label, path, collapsed] of [["expanded", "/dashboard/ordinances", false], ["collapsed", "/dashboard/ordinances", true], ["research api", "/dashboard/research-api-access", false]] as const) {
        const { page, context } = await open(browser, base, path, { width: 1366, theme, collapsed, reducedMotion: true, transparency: true });
        if (path.includes("research")) await page.locator("[data-research-client]").first().waitFor();
        assert.deepEqual(await scan(page), [], `${theme} ${label}`);
        await context.close();
      }
      const phone = await open(browser, base, "/dashboard/ordinances", { width: 390, theme, reducedMotion: true, transparency: true });
      await phone.page.getByTestId("mobile-menu-trigger").click();
      await phone.page.locator('[data-slot="sheet-content"]').waitFor();
      assert.deepEqual(await scan(phone.page), [], `${theme} drawer`);
      await phone.context.close();
    }
  });
});

test("dashboard metrics: one shared layout, values on a common baseline per row (even beside a two-line label), flush with the section, no hanging item, no overflow", { timeout: 300_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["light", "dark"] as const) {
      for (const width of [1366, 1280, 768, 390, 360]) {
        const { page, context } = await open(browser, base, "/dashboard", { width, theme, reducedMotion: true });
        await page.getByRole("group", { name: "MPA records" }).waitFor();
        assert.equal((await overflow(page)).document, 0, `${theme} ${width}: no horizontal overflow`);
        for (const name of ["MPA records", "Field incidents"]) {
          const group = page.getByRole("group", { name });
          await group.scrollIntoViewIfNeeded();
          const items = await group.evaluate((element) => [...element.children].map((child) => {
            const label = child.children[0].getBoundingClientRect();
            const value = child.children[1].getBoundingClientRect();
            const box = child.getBoundingClientRect();
            return { left: Math.round(box.left), top: Math.round(box.top), labelBottom: label.bottom, valueTop: Math.round(value.top), valueBottom: Math.round(value.bottom), gap: Math.round(value.top - label.bottom) };
          }));
          const heading = await group.evaluate((element) => element.closest("section")?.querySelector("h2, h3")?.getBoundingClientRect().left ?? 0);
          assert.ok(Math.abs(items[0].left - Math.round(heading)) <= 1, `${theme} ${width} ${name}: the metrics start flush with the section heading (${items[0].left} vs ${Math.round(heading)})`);
          const rows = new Map<number, typeof items>();
          for (const item of items) rows.set(item.top, [...(rows.get(item.top) ?? []), item]);
          for (const [, rowItems] of rows) assert.equal(new Set(rowItems.map((item) => item.valueBottom)).size, 1, `${theme} ${width} ${name}: values in a row share a baseline ${JSON.stringify(rowItems)}`);
          if (items.length === 3 && width >= 480) assert.equal(rows.size, 1, `${theme} ${width} ${name}: three metrics sit in one row, none hangs alone`);
          if (items.length === 4) assert.ok([...rows.values()].every((rowItems) => rowItems.length === rows.values().next().value!.length), `${theme} ${width} ${name}: balanced rows`);
        }
        await context.close();
      }
    }
  });
});

test("Create Research Client dialog: padded body, the body scrolls inside the dialog and the footer stays pinned and visible (phone and desktop, both themes)", { timeout: 240_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const theme of ["light", "dark"] as const) {
      for (const [width, height] of [[1366, 800], [390, 844], [360, 740]] as const) {
        const { page, context } = await open(browser, base, "/dashboard/research-api-access", { width, height, theme, reducedMotion: true });
        await page.getByRole("button", { name: "Create Research Client" }).click();
        const dialog = page.getByRole("dialog", { name: "Create Research Client" });
        await dialog.waitFor();
        await waitForOverlayArmed(page);
        const layout = await dialog.evaluate((element) => {
          const body = element.querySelector<HTMLElement>("[data-slot=dialog-body]")!;
          const footer = element.querySelector<HTMLElement>("[data-slot=dialog-footer]")!;
          const field = element.querySelector<HTMLElement>("#research-client-name")!.getBoundingClientRect();
          const box = element.getBoundingClientRect();
          const bodyStyle = getComputedStyle(body);
          return { padLeft: parseFloat(bodyStyle.paddingLeft), overflowY: bodyStyle.overflowY, scrollable: body.scrollHeight > body.clientHeight, fieldInset: field.left - box.left, footerBottom: footer.getBoundingClientRect().bottom, dialogBottom: box.bottom, viewport: innerHeight, footerBorder: getComputedStyle(footer).borderTopWidth };
        });
        assert.ok(layout.padLeft >= 16 && layout.fieldInset >= 16, `${theme} ${width}: the fields are inset from the dialog edge (${JSON.stringify(layout)})`);
        assert.equal(layout.overflowY, "auto", `${theme} ${width}: the body scrolls inside the dialog`);
        assert.ok(layout.scrollable, `${theme} ${width}: the long form is scrollable, not clipped`);
        assert.ok(layout.footerBottom <= layout.viewport + 0.5 && layout.footerBottom <= layout.dialogBottom + 0.5, `${theme} ${width}: the footer is visible inside the viewport`);
        assert.equal(layout.footerBorder, "1px", "a divider above the footer");
        await page.getByRole("button", { name: "Generate Key" }).waitFor();
        await context.close();
      }
    }
  });
});

test("scroll ownership: main#app-main is the page scroller, the sidebar scrolls on its own (also when collapsed, where its scrollbar is hidden), the document never scrolls", { timeout: 240_000 }, async () => {
  await withServer(async ({ browser, base }) => {
    for (const collapsed of [false, true]) {
      const { page, context } = await open(browser, base, "/dashboard/research-api-access", { width: 1366, height: 520, theme: "light", collapsed, reducedMotion: true });
      await page.locator("[data-research-client]").first().waitFor();
      const state = await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>('[data-shell="app-sidebar"] .overflow-y-auto')!;
        const before = scroller.scrollTop;
        scroller.scrollTop = 120;
        const main = document.querySelector<HTMLElement>("main#app-main")!;
        main.scrollTop = 80;
        const style = getComputedStyle(scroller);
        return {
          sidebarScrollable: scroller.scrollHeight > scroller.clientHeight, before, after: scroller.scrollTop,
          scrollbarWidth: scroller.offsetWidth - scroller.clientWidth, hidden: style.scrollbarWidth,
          mainScrolled: main.scrollTop, mainOverflow: getComputedStyle(main).overflowY,
          docScrolls: document.documentElement.scrollHeight > document.documentElement.clientHeight || window.scrollY !== 0, bodyOverflow: getComputedStyle(document.body).overflowY,
        };
      });
      assert.ok(state.sidebarScrollable, `collapsed=${collapsed}: the rail/sidebar has more items than fit`);
      assert.equal(state.after, 120, `collapsed=${collapsed}: the sidebar scrolls independently`);
      if (collapsed) assert.equal(state.scrollbarWidth, 0, "the collapsed rail's scrollbar is hidden, so nothing shifts off-centre");
      assert.equal(state.mainScrolled, 80, "main is a scroller of its own");
      assert.equal(state.mainOverflow, "auto");
      assert.equal(state.docScrolls, false, `collapsed=${collapsed}: the document is never the page scroller`);
      await context.close();
    }
  });
});
