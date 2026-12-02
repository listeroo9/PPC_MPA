import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * Authenticated application shell (UI-3): grouped navigation per role, active route, sidebar collapse, mobile drawer,
 * breadcrumbs, skip link / focus, account menu, badges, safe areas, overflow and accessibility of the shell regions.
 * The API is mocked; only sign-in (refresh + me), unread count and the approvals list carry data.
 */

async function startServer(): Promise<{ vite: ViteDevServer; base: string }> {
  const vite = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  return { vite, base: `http://127.0.0.1:${address.port}` };
}

const approval = (index: number) => ({
  approval_request_id: `ap-${index}`, request_type: "mpa", action: "update", status: "pending", requester_id: "u-2", requester_name: "Field Staff",
  reviewer_id: null, reviewer_name: null, target_mpa_id: null, target_mpa_name: "Reef MPA", target_spatial_component_id: null, target_component_name: null,
  target_boundary_version_id: null, target_boundary: null, target_ordinance_id: null, result_mpa_id: null, result_spatial_component_id: null, result_boundary_version_id: null,
  result_ordinance_id: null, reason: null, rejection_reason: null, decision_note: null, submitted_at: "2026-11-09T00:00:00Z", reviewed_at: null,
});

interface Options { role: "Admin" | "Staff"; width?: number; height?: number; unread?: number; pending?: number; collapsed?: boolean; hasTouch?: boolean }

async function openShell(browser: Browser, base: string, path: string, options: Options) {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1440, height: options.height ?? 900 }, hasTouch: options.hasTouch });
  await seedAuthenticatedSession(context, "shell-test-refresh");
  await context.addInitScript((collapsed) => {
    if (collapsed) localStorage.setItem("mpa_sidebar_collapsed", "true");
  }, options.collapsed ?? false);
  const page = await context.newPage();
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let status = 200;
    let body: unknown = { detail: "Not found." };
    if (url.pathname.endsWith("/auth/refresh/")) body = { access: "shell-test-access", refresh: "shell-test-refresh" };
    else if (url.pathname.endsWith("/auth/me/")) body = { id: "user-1", email: "shell.user@example.test", name: `Test ${options.role}`, role: options.role, status: "active", mustChangePassword: false };
    else if (url.pathname.endsWith("/notifications/")) body = { count: 0, next: null, previous: null, results: [], unread_count: options.unread ?? 0, unreadCount: options.unread ?? 0 };
    else if (url.pathname.endsWith("/approvals/")) { const results = Array.from({ length: options.pending ?? 0 }, (_, i) => approval(i)); body = { count: results.length, next: null, previous: null, results }; }
    else if (url.pathname.endsWith("/mpas/")) body = { count: 0, next: null, previous: null, results: [] };
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto(`${base}${path}`);
  await page.locator("header").first().waitFor();
  return { page, context };
}

const MAIN_NAV = 'nav[aria-label="Main navigation"]';
const hrefs = (page: Page) => page.locator(`${MAIN_NAV} a`).evaluateAll((links) => links.map((link) => link.getAttribute("href")));
const groupTitles = (page: Page) => page.locator(`${MAIN_NAV} [role="group"] > p`).allTextContents();

const ADMIN_PATHS = [
  "/dashboard", "/dashboard/notifications", "/dashboard/map", "/dashboard/field-incidents", "/dashboard/ordinances", "/dashboard/ecosystem",
  "/dashboard/effectiveness", "/dashboard/admin-approvals", "/dashboard/reports", "/dashboard/user-management", "/dashboard/system-settings",
  "/dashboard/audit-logs", "/dashboard/research-data-requests", "/dashboard/research-api-access",
];
const STAFF_PATHS = [
  "/dashboard", "/dashboard/notifications", "/dashboard/map", "/dashboard/field-incident-log", "/dashboard/field-incidents", "/dashboard/ordinances",
  "/dashboard/ecosystem", "/dashboard/effectiveness",
];

async function withShell(fn: (ctx: { browser: Browser; base: string }) => Promise<void>) {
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

test("navigation is grouped functionally and each role sees exactly its own routes", { timeout: 120_000 }, async () => {
  await withShell(async ({ browser, base }) => {
    const admin = await openShell(browser, base, "/dashboard", { role: "Admin" });
    assert.deepEqual(await groupTitles(admin.page), ["Overview", "Field & Spatial", "Records & Assessment", "Review & Reports", "Administration", "Research Access"]);
    assert.deepEqual((await hrefs(admin.page)).sort(), [...ADMIN_PATHS].sort(), "Admin sees the same 14 destinations as before");
    assert.equal(await admin.page.getByText("Field Staff", { exact: true }).count(), 0, "the confusing 'Field Staff' group is gone");
    assert.equal(await admin.page.getByText("Quick Stats").count(), 0, "no Quick Stats block in the navigation");
    assert.equal(await admin.page.getByRole("link", { name: "Management Overview" }).count(), 1);
    await admin.context.close();

    const staff = await openShell(browser, base, "/dashboard", { role: "Staff" });
    assert.deepEqual(await groupTitles(staff.page), ["Overview", "Field & Spatial", "Records & Assessment"]);
    assert.deepEqual((await hrefs(staff.page)).sort(), [...STAFF_PATHS].sort(), "Staff sees the same 8 destinations as before");
    for (const adminOnly of ["admin-approvals", "reports", "user-management", "system-settings", "audit-logs", "research-data-requests", "research-api-access"]) {
      assert.equal(await staff.page.locator(`a[href="/dashboard/${adminOnly}"]`).count(), 0, `Staff never sees ${adminOnly}`);
    }
    assert.equal(await staff.page.getByRole("link", { name: "Staff Overview" }).count(), 1, "Staff keeps the 'Staff Overview' label");
    assert.equal(await staff.page.getByRole("link", { name: "Admin Approvals" }).count(), 0);
    await staff.context.close();
  });
});

test("the active item has aria-current=page, including nested routes, and nested routes get breadcrumbs only", { timeout: 120_000 }, async () => {
  await withShell(async ({ browser, base }) => {
    const current = (page: Page) => page.locator(`${MAIN_NAV} a[aria-current="page"]`).evaluateAll((links) => links.map((link) => link.getAttribute("href")));
    const { page, context } = await openShell(browser, base, "/dashboard/ordinances", { role: "Admin" });
    assert.deepEqual(await current(page), ["/dashboard/ordinances"]);
    assert.equal(await page.locator('nav[aria-label="Breadcrumb"]').count(), 0, "no breadcrumbs on a top-level page");
    await page.getByRole("link", { name: "Management Overview" }).click();
    await page.waitForFunction(() => document.querySelector('nav[aria-label="Main navigation"] a[aria-current="page"]')?.getAttribute("href") === "/dashboard");
    assert.deepEqual(await current(page), ["/dashboard"], "the Dashboard item is active only on /dashboard itself");

    await page.evaluate(() => { history.pushState({}, "", "/dashboard/research-data-requests/abc123"); window.dispatchEvent(new PopStateEvent("popstate")); });
    await page.locator('nav[aria-label="Breadcrumb"]').waitFor();
    assert.deepEqual(await current(page), ["/dashboard/research-data-requests"]);
    const crumbs = await page.locator('nav[aria-label="Breadcrumb"] li').allInnerTexts();
    assert.deepEqual(crumbs.map((text) => text.trim()), ["Research Data Requests", "Request Detail"]);
    assert.equal(await page.locator('nav[aria-label="Breadcrumb"] a').getAttribute("href"), "/dashboard/research-data-requests", "the parent crumb is a real route");
    assert.equal(await page.locator('nav[aria-label="Breadcrumb"] [aria-current="page"]').innerText(), "Request Detail");

    await page.evaluate(() => { history.pushState({}, "", "/dashboard/map/edit"); window.dispatchEvent(new PopStateEvent("popstate")); });
    await page.waitForFunction(() => document.querySelector('nav[aria-label="Breadcrumb"] a')?.getAttribute("href") === "/dashboard/map");
    assert.deepEqual((await page.locator('nav[aria-label="Breadcrumb"] li').allInnerTexts()).map((text) => text.trim()), ["View Map", "Map Editor"]);
    await context.close();
  });
});

test("sidebar collapses to an icon rail, keeps names/tooltips, and remembers the choice in the existing storage key", { timeout: 120_000 }, async () => {
  await withShell(async ({ browser, base }) => {
    const { page, context } = await openShell(browser, base, "/dashboard", { role: "Admin", pending: 3, unread: 5 });
    const sidebar = page.locator("div.lg\\:flex").first();
    const width = async () => Math.round((await sidebar.boundingBox())!.width);
    assert.equal(await width(), 248, "expanded sidebar is 248px");
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await page.waitForFunction(() => Math.round(document.querySelector("div.lg\\:flex")!.getBoundingClientRect().width) === 64);
    assert.equal(await page.evaluate(() => localStorage.getItem("mpa_sidebar_collapsed")), "true");
    assert.equal(await groupTitles(page).then((titles) => titles.length), 0, "section titles are hidden in the rail");
    assert.equal(await page.locator(`${MAIN_NAV} a[aria-label="Admin Approvals, 3"]`).count(), 1, "icon-only links keep an accessible name (with the count)");
    assert.equal(await page.locator(`${MAIN_NAV} a[aria-label="Audit Logs"]`).count(), 1);
    await page.locator(`${MAIN_NAV} a[aria-label="Audit Logs"]`).hover();
    await page.getByRole("tooltip", { name: "Audit Logs" }).waitFor();
    await page.reload();
    await page.locator(MAIN_NAV).waitFor();
    assert.equal(Math.round((await sidebar.boundingBox())!.width), 64, "the collapsed state survives a reload");
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await page.waitForFunction(() => Math.round(document.querySelector("div.lg\\:flex")!.getBoundingClientRect().width) === 248);
    assert.equal(await page.evaluate(() => localStorage.getItem("mpa_sidebar_collapsed")), "false");
    await context.close();

    const rail = await openShell(browser, base, "/dashboard", { role: "Admin", collapsed: true });
    assert.equal(Math.round((await rail.page.locator("div.lg\\:flex").first().boundingBox())!.width), 64, "a persisted collapsed choice is honoured on load");
    await rail.context.close();
  });
});

test("count badges: approvals (admin only) and unread notifications appear in the sidebar and on the header bell (a button that opens the preview)", { timeout: 120_000 }, async () => {
  await withShell(async ({ browser, base }) => {
    const admin = await openShell(browser, base, "/dashboard", { role: "Admin", pending: 3, unread: 5 });
    await admin.page.getByRole("link", { name: "Admin approvals: 3 pending" }).waitFor();
    await admin.page.getByRole("button", { name: "Notifications: 5 unread" }).waitFor();
    assert.equal(await admin.page.locator(`${MAIN_NAV} a[href="/dashboard/admin-approvals"]`).innerText().then((text) => text.replace(/\s+/g, " ").trim()), "Admin Approvals 3");
    assert.equal(await admin.page.locator(`${MAIN_NAV} a[href="/dashboard/notifications"]`).innerText().then((text) => text.replace(/\s+/g, " ").trim()), "Notifications 5");
    await admin.context.close();

    const none = await openShell(browser, base, "/dashboard", { role: "Admin", pending: 0, unread: 0 });
    await none.page.locator("header").getByRole("button", { name: "Notifications", exact: true }).waitFor();
    assert.equal(await none.page.getByRole("link", { name: /Admin approvals:/ }).count(), 0, "no chip when nothing is pending");
    await none.context.close();

    const staff = await openShell(browser, base, "/dashboard", { role: "Staff", pending: 3, unread: 2 });
    await staff.page.getByRole("button", { name: "Notifications: 2 unread" }).waitFor();
    assert.equal(await staff.page.getByRole("link", { name: /Admin approvals/ }).count(), 0, "Staff has no approvals indicator");
    await staff.context.close();
  });
});

test("account menu offers Profile and a separated Log out", { timeout: 120_000 }, async () => {
  await withShell(async ({ browser, base }) => {
    const { page, context } = await openShell(browser, base, "/dashboard", { role: "Admin" });
    await page.getByRole("button", { name: "Account: Test Admin" }).click();
    const menu = page.getByRole("menu");
    await menu.waitFor();
    assert.deepEqual((await menu.getByRole("menuitem").allInnerTexts()).map((text) => text.trim()), ["Profile", "Log out"]);
    assert.equal(await menu.getByRole("separator").count() >= 2, true, "Log out sits below a separator");
    if (process.env.UI6_SHOTS) await page.screenshot({ path: `${process.env.UI6_SHOTS}/account-menu-log-out.png` });
    await menu.getByRole("menuitem", { name: "Profile" }).click();
    await page.waitForURL("**/dashboard/profile");
    await page.waitForFunction(() => document.title.startsWith("Profile · "));
    await context.close();
  });
});

test("skip link and landmarks; route changes move focus to the page start, but not while typing", { timeout: 120_000 }, async () => {
  await withShell(async ({ browser, base }) => {
    const { page, context } = await openShell(browser, base, "/dashboard", { role: "Admin" });
    assert.equal(await page.locator("header").count() >= 1 && await page.locator("main").count() === 1, true);
    assert.equal(await page.locator('nav[aria-label="Main navigation"]').count(), 1, "one labelled main navigation");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to main content" });
    assert.equal(await skip.evaluate((element) => element === document.activeElement), true, "the skip link is the first tab stop");
    assert.ok((await skip.boundingBox())!.y >= 0, "and it becomes visible on focus");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => !!document.activeElement && document.querySelector("main")!.contains(document.activeElement) || document.activeElement === document.querySelector("main")), true, "Enter moves focus into <main>");

    await page.locator(`${MAIN_NAV} a[href="/dashboard/ordinances"]`).click();
    await page.waitForURL("**/dashboard/ordinances");
    await page.waitForFunction(() => { const main = document.querySelector("main")!; return main === document.activeElement || main.contains(document.activeElement); });

    // Not while typing: a focused field inside <main> keeps focus when the route changes.
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.id = "typing-probe";
      document.querySelector("main")!.appendChild(input);
      input.focus();
      history.pushState({}, "", "/dashboard/ecosystem");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "typing-probe", "focus is not stolen from a field");
    await context.close();
  });
});

test("mobile drawer: opens, groups like the desktop, has 44px targets, closes after navigation and hands focus to the page", { timeout: 150_000 }, async () => {
  await withShell(async ({ browser, base }) => {
    const { page, context } = await openShell(browser, base, "/dashboard", { role: "Admin", width: 390, height: 844, pending: 3, unread: 5, hasTouch: true });
    assert.equal(await page.locator("div.lg\\:flex").first().isVisible(), false, "no permanent sidebar on a phone");
    const trigger = page.getByRole("button", { name: "Open navigation menu" });
    assert.ok((await trigger.boundingBox())!.width >= 44, "the menu button is a 44px target");
    await trigger.click();
    const drawer = page.getByRole("dialog", { name: "Navigation menu" });
    await drawer.waitFor();
    assert.deepEqual((await drawer.locator('[role="group"] > p').allTextContents()), ["Overview", "Field & Spatial", "Records & Assessment", "Review & Reports", "Administration", "Research Access"]);
    assert.equal(await drawer.getByText("Quick Stats").count(), 0, "Quick Stats are gone from the drawer");
    const heights = await drawer.locator('nav a').evaluateAll((links) => links.map((link) => link.getBoundingClientRect().height));
    assert.ok(heights.every((height) => height >= 44), `drawer links are at least 44px tall (min ${Math.min(...heights)})`);
    assert.equal(await drawer.locator('a[aria-current="page"]').count(), 1, "the current route is marked");
    assert.equal(await drawer.getByTestId("mobile-signout-button").count(), 1, "Log out is pinned in the drawer");

    // Focus stays inside the open drawer.
    for (let i = 0; i < 25; i += 1) await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), true, "focus is trapped in the drawer");

    await drawer.getByRole("link", { name: "Ordinances" }).click();
    await page.waitForURL("**/dashboard/ordinances");
    await drawer.waitFor({ state: "detached" });
    await page.waitForFunction(() => { const main = document.querySelector("main")!; return main === document.activeElement || main.contains(document.activeElement); });

    // Escape closes and returns focus to the menu button.
    await trigger.click();
    await drawer.waitFor();
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    assert.equal(await trigger.evaluate((element) => element === document.activeElement), true, "focus returns to the menu button");
    await context.close();
  });
});

test("header controls fit and stay 44px on a phone; the title is visible", { timeout: 120_000 }, async () => {
  await withShell(async ({ browser, base }) => {
    const { page, context } = await openShell(browser, base, "/dashboard/ordinances", { role: "Admin", width: 390, height: 844, pending: 3, unread: 120, hasTouch: true });
    await page.getByRole("button", { name: "Notifications: 120 unread" }).waitFor();
    await page.getByRole("button", { name: "Account: Test Admin" }).waitFor();
    const header = page.locator("header").first();
    // the pending-approvals indicator pops in (a short scale animation): measure the PRESSABLE target once it has settled (mid-pop it measured 43x40; settled it is 47x44)
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const boxes = await header.locator("a, button").evaluateAll((items) => items.filter((item) => (item as HTMLElement).offsetParent).map((item) => { const r = item.getBoundingClientRect(); return { name: item.getAttribute("aria-label"), w: r.width, h: r.height, right: r.right }; }));
    for (const box of boxes) assert.ok(box.w >= 44 && box.h >= 44 && box.right <= 390, `${box.name}: ${box.w}x${box.h} right=${box.right}`);
    assert.equal(await page.locator("header p", { hasText: "Ordinances" }).first().isVisible(), true, "the page title stays visible");
    assert.equal(await page.getByText("99+").count(), 1, "large counts are clamped in the badge");
    await context.close();
  });
});

const VIEWPORTS = [[1440, 900], [1366, 768], [1280, 720], [1024, 768], [768, 1024], [390, 844], [844, 390], [667, 375]] as const;

test("no horizontal overflow at desktop, laptop, tablet, phone and landscape sizes (sidebar expanded and collapsed)", { timeout: 240_000 }, async () => {
  await withShell(async ({ browser, base }) => {
    for (const [width, height] of VIEWPORTS) {
      for (const collapsed of [false, true]) {
        if (collapsed && width < 1024) continue;
        const { page, context } = await openShell(browser, base, "/dashboard/research-data-requests/abc", { role: "Admin", width, height, collapsed, pending: 3, unread: 5 });
        await page.waitForTimeout(200);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(overflow <= 0, `${width}x${height}${collapsed ? " collapsed" : ""}: overflow ${overflow}px`);
        const bodyOverflow = await page.evaluate(() => { const main = document.querySelector("main")!; return main.scrollWidth - main.clientWidth; });
        assert.ok(bodyOverflow <= 0, `${width}x${height}: <main> overflows horizontally by ${bodyOverflow}px`);
        await context.close();
      }
    }
  });
});

test("shell uses the safe-area tokens: header, drawer and page bottom clear simulated insets, and nothing changes without them", { timeout: 120_000 }, async () => {
  await withShell(async ({ browser, base }) => {
    const { page, context } = await openShell(browser, base, "/dashboard", { role: "Admin", width: 844, height: 390, hasTouch: true });
    const measure = () => page.evaluate(() => {
      const header = document.querySelector("header")!.getBoundingClientRect();
      const menu = document.querySelector('[data-testid="mobile-menu-trigger"]')!.getBoundingClientRect();
      const container = document.querySelector("main > [data-route-stage] > div") as HTMLElement;
      return { headerHeight: header.height, headerLeft: header.left, headerRight: header.right, menuLeft: menu.left, menuTop: menu.top, bottomPad: parseFloat(getComputedStyle(container).paddingBottom), width: window.innerWidth };
    });
    const before = await measure();
    await page.evaluate(() => {
      const root = document.documentElement.style;
      root.setProperty("--safe-top", "47px"); root.setProperty("--safe-right", "44px"); root.setProperty("--safe-bottom", "34px"); root.setProperty("--safe-left", "44px");
    });
    const after = await measure();
    assert.equal(after.headerLeft, 0, "header bleeds to the left edge");
    assert.equal(after.headerRight, after.width, "and the right edge");
    assert.equal(Math.round(after.headerHeight - before.headerHeight), 47, "header grows by the top inset");
    assert.ok(after.menuLeft >= 44, `menu button clears the left inset (${after.menuLeft})`);
    assert.ok(after.menuTop >= 47, "and the top inset");
    assert.equal(Math.round(after.bottomPad - before.bottomPad), 34, "page bottom padding grows by the bottom inset");
    await page.getByRole("button", { name: "Open navigation menu" }).click();
    const drawer = page.getByRole("dialog", { name: "Navigation menu" });
    await drawer.waitFor();
    const drawerPad = await drawer.locator("> div").evaluate((element) => { const style = getComputedStyle(element); return { top: parseFloat(style.paddingTop), left: parseFloat(style.paddingLeft), bottom: parseFloat(style.paddingBottom) }; });
    assert.deepEqual(drawerPad, { top: 47, left: 44, bottom: 34 }, "the drawer clears the cutouts");
    await context.close();
  });
});

test("shell regions have no serious/critical accessibility issues (desktop, rail, tablet and phone drawer)", { timeout: 240_000 }, async () => {
  await withShell(async ({ browser, base }) => {
    const scan = async (page: Page, label: string, include: string) => {
      const found = await scanAccessibility(page, { include });
      assert.deepEqual(found.map((finding) => `${finding.id}: ${finding.help}`), [], `${label}: ${include}`);
    };
    for (const role of ["Admin", "Staff"] as const) {
      for (const [width, height] of [[1440, 900], [768, 1024], [390, 844]] as const) {
        const { page, context } = await openShell(browser, base, "/dashboard/ordinances", { role, width, height, pending: 3, unread: 5 });
        await page.waitForTimeout(300);
        await scan(page, `${role} ${width}`, "header");
        if (width >= 1024) await scan(page, `${role} ${width}`, MAIN_NAV);
        await context.close();
      }
    }
    const rail = await openShell(browser, base, "/dashboard", { role: "Admin", collapsed: true, pending: 3, unread: 5 });
    await rail.page.waitForTimeout(300);
    await scan(rail.page, "collapsed rail", MAIN_NAV);
    await rail.context.close();
    const phone = await openShell(browser, base, "/dashboard", { role: "Admin", width: 390, height: 844, pending: 3, unread: 5, hasTouch: true });
    await phone.page.getByRole("button", { name: "Open navigation menu" }).click();
    await phone.page.getByRole("dialog", { name: "Navigation menu" }).waitFor();
    await phone.page.waitForTimeout(600);
    await scan(phone.page, "drawer", '[role="dialog"]');
    await phone.context.close();
  });
});

test("the shell bar does not repeat the page title on desktop, but keeps it (and breadcrumbs) where the sidebar is hidden", { timeout: 150_000 }, async () => {
  await withShell(async ({ browser, base }) => {
    const barTitle = (page: Page) => page.locator("header p", { hasText: /^Management Overview$/ });
    for (const [width, height, visible] of [[1440, 900, false], [1280, 720, false], [1024, 768, false], [1023, 768, true], [768, 1024, true], [390, 844, true]] as const) {
      const { page, context } = await openShell(browser, base, "/dashboard", { role: "Admin", width, height });
      assert.equal(await barTitle(page).first().isVisible(), visible, `${width}px: bar title visible = ${visible}`);
      await context.close();
    }
    // Nested routes keep their breadcrumbs at every width (that is orientation, not a repeated title).
    for (const [width, height] of [[1440, 900], [768, 1024], [390, 844]] as const) {
      const { page, context } = await openShell(browser, base, "/dashboard/map/edit", { role: "Admin", width, height });
      await page.locator('nav[aria-label="Breadcrumb"]').waitFor();
      assert.equal(await page.locator('nav[aria-label="Breadcrumb"]').isVisible(), true, `${width}px: breadcrumbs visible`);
      await context.close();
    }
  });
});

test("header stays uncrowded at tablet and landscape-phone widths: nothing clipped or overlapping, approvals chip compact but named", { timeout: 200_000 }, async () => {
  await withShell(async ({ browser, base }) => {
    for (const [width, height] of [[1024, 768], [844, 390], [768, 1024], [667, 375], [390, 844]] as const) {
      for (const path of ["/dashboard/ordinances", "/dashboard/research-data-requests/abc"]) {
        const { page, context } = await openShell(browser, base, path, { role: "Admin", width, height, pending: 12, unread: 120, hasTouch: width < 1024 });
        const chip = page.locator('header a[href="/dashboard/admin-approvals"]');
        await chip.waitFor();
        assert.equal(await chip.locator("span:not(.sr-only):not(.hidden)").first().innerText(), "12", `${width}: the count is always shown`);
        assert.equal(await chip.locator("span.hidden").isVisible(), width >= 1280, `${width}: the word "pending" appears only from xl up (compact below)`);
        assert.match(await chip.evaluate((element) => (element as HTMLElement).textContent!.replace(/\s+/g, " ").trim()), /^Admin approvals: 12/, `${width}: accessible name`);
        const boxes = await page.locator("header").first().locator("a, button").evaluateAll((items) => items.filter((item) => (item as HTMLElement).offsetParent).map((item) => { const r = item.getBoundingClientRect(); return { crumb: !!item.closest('nav[aria-label="Breadcrumb"]'), label: (item.textContent || item.getAttribute("aria-label") || "").trim().slice(0, 30), left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width, h: r.height }; }));
        for (const box of boxes) assert.ok(box.left >= 0 && box.right <= width && (box.crumb ? box.h >= 24 : box.w >= 40 && box.h >= 36), `${width} ${path}: "${box.label}" clipped or tiny (${JSON.stringify(box)})`);
        const sorted = [...boxes].sort((a, b) => a.left - b.left);
        for (let i = 1; i < sorted.length; i += 1) assert.ok(sorted[i].left >= sorted[i - 1].right - 1, `${width} ${path}: "${sorted[i - 1].label}" overlaps "${sorted[i].label}"`);
        // Priority: the title/breadcrumb keeps room (it is what truncates first, never the controls).
        const titleBox = await page.locator("header").locator(path.includes("abc") ? 'nav[aria-label="Breadcrumb"]' : 'p:not([data-testid="header-system-name"])').first().boundingBox();
        if (path.includes("abc") || width < 1024) assert.ok(titleBox && titleBox.width >= (width <= 400 ? 40 : 100), `${width} ${path}: title/breadcrumb has room (${titleBox?.width})`);
        else assert.equal(titleBox, null, `${width}: the page's own <h1> is the title on desktop`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) <= 0, true, `${width}: no horizontal overflow`);
        await context.close();
      }
    }
  });
});

test("collapsed rail: every icon-only entry has a name, a tooltip with its label, the right active state and badge dots", { timeout: 240_000 }, async () => {
  await withShell(async ({ browser, base }) => {
    for (const role of ["Admin", "Staff"] as const) {
      const { page, context } = await openShell(browser, base, "/dashboard/ordinances", { role, collapsed: true, pending: 3, unread: 5 });
      await page.locator(`${MAIN_NAV} a`).first().waitFor();
      const entries = await page.locator(`${MAIN_NAV} a`).evaluateAll((links) => links.map((link) => ({
        href: link.getAttribute("href"), name: link.getAttribute("aria-label"), current: link.getAttribute("aria-current"), text: (link.textContent || "").trim(), dot: !!link.querySelector("span[aria-hidden='true'].rounded-full"),
      })));
      assert.equal(entries.length, role === "Admin" ? 14 : 8);
      for (const entry of entries) {
        assert.ok(entry.name && entry.name.length > 2, `${entry.href} has an accessible name`);
        assert.equal(entry.text, "", `${entry.href} shows no text in the rail (icon only)`);
        assert.equal(entry.current, entry.href === "/dashboard/ordinances" ? "page" : null, `${entry.href} active state`);
      }
      const named = Object.fromEntries(entries.map((entry) => [entry.href, entry.name]));
      assert.equal(named["/dashboard/notifications"], "Notifications, 5", "unread count is part of the name");
      assert.equal(entries.find((entry) => entry.href === "/dashboard/notifications")!.dot, true, "and shown as a dot");
      if (role === "Admin") {
        assert.equal(named["/dashboard/admin-approvals"], "Admin Approvals, 3");
        assert.equal(entries.find((entry) => entry.href === "/dashboard/admin-approvals")!.dot, true);
      }
      assert.equal(entries.filter((entry) => entry.dot).length, role === "Admin" ? 2 : 1, "only badge items get a dot");
      // Every entry shows a tooltip with its visible navigation label on hover.
      for (const entry of entries) {
        const link = page.locator(`${MAIN_NAV} a[href="${entry.href}"]`);
        await link.hover();
        const label = entry.name!.replace(/, .*$/, "");
        await page.getByRole("tooltip").filter({ hasText: label }).first().waitFor({ timeout: 5000 });
        await page.mouse.move(700, 500);
      }
      // ...and on keyboard focus.
      await page.locator(`${MAIN_NAV} a[href="/dashboard/map"]`).focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await page.getByRole("tooltip").filter({ hasText: "View Map" }).first().waitFor({ timeout: 5000 });
      await context.close();
    }
  });
});
