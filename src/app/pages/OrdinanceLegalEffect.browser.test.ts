import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * B8a with a mocked API: the Ordinances page shows the RECORDED legal status, the DERIVED legal effect, each linked MPA's standing
 * and the administrative lifecycle as separate facts; filters and counts follow the derived effect; the recorded-status filter keeps
 * its meaning. The mock returns a recorded "active" status for every ordinance, whatever the relationships say.
 */

const effect = (state: string, overrides: Record<string, unknown> = {}) => ({
  state, as_of: "2026-06-01", ambiguity_reason: null, scheduled_incoming_count: 0, next_transition_date: null,
  recorded_status: "active", recorded_status_consistent: state === "no_effect", ...overrides,
});
const ref = (id: string, number: string) => ({ ordinance_id: id, ordinance_number: number, title: `Title ${number}` });
const summary = (id: string, number: string, legalEffect: unknown, lifecycle = "active") => ({
  ordinance_id: id, ordinance_number: number, title: `Title ${number}`, issuing_body: "City Council", legal_status: "active",
  lifecycle_status: lifecycle, date_enacted: "2020-01-01", effectivity_date: null, legal_effect: legalEffect,
});

const LIST = [
  // Shared by two MPAs and amended in only one of them.
  summary("ord-a", "ORD-A", effect("amended", { mpa_scope: "some_linked_mpas", linked_mpa_count: 2 })),
  summary("ord-c", "ORD-C", effect("replaced", { mpa_scope: "unlinked", linked_mpa_count: 0 })),
  // Replaced by a relationship that is effective in none of its own MPAs: it is still the current ordinance there.
  summary("ord-m", "ORD-M", effect("replaced", { mpa_scope: "no_linked_mpa", linked_mpa_count: 1 })),
  summary("ord-e", "ORD-E", effect("no_effect", { scheduled_incoming_count: 1, next_transition_date: "2099-01-01" })),
  summary("ord-g", "ORD-G", effect("ambiguous", { ambiguity_reason: "conflicting_terminal_relationships", recorded_status_consistent: null })),
  summary("ord-r", "ORD-R", effect("no_effect"), "retired"),
];

const DETAIL: Record<string, Record<string, unknown>> = {
  "ord-a": {
    ...LIST[0], summary: "Base ordinance.", source_reference: null, retired_at: null, retirement_reason: null,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    linked_mpas: [
      { mpa: { mpa_id: "mpa-1", name: "Effect MPA One", status: "active", archived_at: null }, relationship_scope: "primary", is_primary: true },
      { mpa: { mpa_id: "mpa-2", name: "Effect MPA Two", status: "active", archived_at: null }, relationship_scope: "primary", is_primary: false },
    ],
    relationship_summary: { incoming: 1, outgoing: 0 },
    legal_resolution: {
      "mpa-1": { state: "amended", current_ordinance_id: "ord-a", latest_amendment_context: { ordinance_id: "ord-b", relationship_id: "rel-1" }, candidate_ordinance_ids: ["ord-a"] },
      "mpa-2": { state: "current", current_ordinance_id: "ord-a", latest_amendment_context: null, candidate_ordinance_ids: ["ord-a"] },
    },
    legal_effect: {
      ...effect("amended", { mpa_scope: null, linked_mpa_count: null }),
      effects: [{ relationship_id: "rel-1", relationship_type: "amends", direction: "incoming", status: "effective", effective_date: "2022-01-01", other_ordinance: ref("ord-b", "ORD-B") }],
    },
    mpa_legal_standing: [
      { mpa_id: "mpa-1", mpa_name: "Effect MPA One", relationship_scope: "primary", is_primary: true, state: "amended", is_current_ordinance: true, current_ordinance: ref("ord-a", "ORD-A"), ambiguity_reason: null, scheduled_count: 0 },
      { mpa_id: "mpa-2", mpa_name: "Effect MPA Two", relationship_scope: "primary", is_primary: false, state: "current", is_current_ordinance: true, current_ordinance: ref("ord-a", "ORD-A"), ambiguity_reason: null, scheduled_count: 0 },
    ],
  },
  "ord-m": {
    ...LIST[2], summary: "Replaced elsewhere.", source_reference: null, retired_at: null, retirement_reason: null,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    linked_mpas: [{ mpa: { mpa_id: "mpa-3", name: "Effect MPA Three", status: "active", archived_at: null }, relationship_scope: "primary", is_primary: true }],
    relationship_summary: { incoming: 1, outgoing: 0 },
    legal_resolution: { "mpa-3": { state: "current", current_ordinance_id: "ord-m", latest_amendment_context: null, candidate_ordinance_ids: ["ord-m"] } },
    legal_effect: {
      ...effect("replaced"),
      effects: [{ relationship_id: "rel-9", relationship_type: "replaces", direction: "incoming", status: "effective", effective_date: "2024-01-01", other_ordinance: ref("ord-n", "ORD-N") }],
    },
    mpa_legal_standing: [
      { mpa_id: "mpa-3", mpa_name: "Effect MPA Three", relationship_scope: "primary", is_primary: true, state: "current", is_current_ordinance: true, current_ordinance: ref("ord-m", "ORD-M"), ambiguity_reason: null, scheduled_count: 0 },
    ],
  },
  "ord-c": {
    ...LIST[1], summary: "Replaced ordinance.", source_reference: null, retired_at: null, retirement_reason: null,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", linked_mpas: [], relationship_summary: { incoming: 1, outgoing: 0 },
    legal_resolution: {},
    legal_effect: {
      ...effect("replaced"),
      effects: [
        { relationship_id: "rel-2", relationship_type: "replaces", direction: "incoming", status: "effective", effective_date: "2023-01-01", other_ordinance: ref("ord-d", "ORD-D") },
        { relationship_id: "rel-3", relationship_type: "amends", direction: "outgoing", status: "scheduled", effective_date: "2099-05-05", other_ordinance: ref("ord-z", "ORD-Z") },
      ],
    },
    mpa_legal_standing: [],
  },
};

async function withServer(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try {
    await fn(browser, `http://127.0.0.1:${address.port}`);
  } finally {
    await browser.close();
    await vite.close();
  }
}

async function open(browser: Browser, base: string, options: { width?: number; theme?: "dark" | "light"; role?: "Admin" | "Staff" } = {}) {
  const role = options.role ?? "Admin";
  const context = await browser.newContext({ viewport: { width: options.width ?? 1280, height: 900 }, hasTouch: (options.width ?? 1280) < 1024 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "ordinance-effect-refresh");
  const page = await context.newPage();
  const listQueries: string[] = [];
  const sent: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let status = 200;
    let response: unknown = { detail: "Not found." };
    if (p.endsWith("/auth/refresh/")) response = { access: "a", refresh: "ordinance-effect-refresh" };
    else if (p.endsWith("/auth/me/")) response = { id: "u-1", email: "user@example.test", name: `Test ${role}`, role, status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) response = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/approvals/" && route.request().method() === "POST") {
      const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
      sent.push({ method: "POST", path: p, body });
      status = 201;
      response = {
        approval_request_id: "new-request", request_type: "ordinance", action: body.action, status: "pending", requester_id: "u-1", requester_name: "Test",
        reviewer_id: null, reviewer_name: null, target_mpa_id: null, target_mpa_name: null, target_spatial_component_id: null, target_component_name: null,
        target_boundary_version_id: null, target_boundary: null, target_ordinance_id: body.target_ordinance_id ?? null, target_ordinance_number: null, proposal_label: null,
        result_mpa_id: null, result_spatial_component_id: null, result_boundary_version_id: null, result_ordinance_id: null, reason: null,
        rejection_reason: null, decision_note: null, submitted_at: "2026-11-10T00:00:00Z", reviewed_at: null,
      };
    } else if (p === "/api/v1/approvals/") response = list([]);
    else if (p === "/api/v1/ordinances/") {
      listQueries.push(url.search);
      const wanted = url.searchParams.get("legal_effect");
      const recorded = url.searchParams.get("legal_status");
      const rows = LIST.filter((row) => {
        const state = (row.legal_effect as { state: string; scheduled_incoming_count: number });
        if (wanted === "scheduled") return state.scheduled_incoming_count > 0;
        if (wanted && state.state !== wanted) return false;
        return !recorded || row.legal_status === recorded;
      });
      response = list(rows);
    } else if (/^\/api\/v1\/ordinances\/[^/]+\/$/.test(p)) {
      const id = p.split("/")[4];
      if (DETAIL[id]) response = DETAIL[id]; else status = 404;
    } else if (/^\/api\/v1\/ordinances\/[^/]+\/(rules|relationships|source-documents)\/$/.test(p)) response = list([]);
    else if (p === "/api/v1/mpas/") response = list([]);
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(response) });
  });
  await page.goto(`${base}/dashboard/ordinances`);
  await page.locator("main").waitFor();
  return { page, context, listQueries, sent };
}

const card = (page: Page, number: string) => page.locator("article").filter({ has: page.getByRole("heading", { name: number, exact: true }) });

test("the Ordinances list separates recorded status, derived legal effect, scheduled changes and lifecycle", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, listQueries } = await open(browser, base);
    await page.getByRole("heading", { name: "ORD-A", exact: true }).waitFor();

    // The stored value is shown as RECORDED, next to the derived effect; "Active" alone is never the whole story.
    const amended = card(page, "ORD-A");
    await amended.getByText("Recorded: Active", { exact: true }).waitFor();
    assert.equal(await amended.locator("[data-legal-effect='amended']").innerText(), "Relationship effect: Amended in some of its MPAs");
    assert.match(await amended.getByTestId("recorded-status-notice").innerText(), /recorded status "Active" does not match .*amended/);
    assert.equal(await card(page, "ORD-C").locator("[data-legal-effect='replaced']").innerText(), "Relationship effect: Replaced (no MPA linked)");
    // A replacement that is effective in none of the ordinance's own MPAs is stated as such, not as a plain "Replaced".
    assert.equal(await card(page, "ORD-M").locator("[data-legal-effect='replaced']").innerText(), "Relationship effect: Replaced but not through its linked MPAs");
    assert.match(await card(page, "ORD-G").locator("[data-legal-effect='ambiguous']").innerText(), /Ambiguous/);
    // A consistent ordinance with no events says "No legal event recorded", not "in force".
    const none = card(page, "ORD-E");
    assert.equal(await none.locator("[data-legal-effect='no_effect']").innerText(), "Relationship effect: No legal event recorded");
    assert.equal(await none.getByText("Change scheduled 2099-01-01").count(), 1, "a future-dated event is announced, not applied");
    assert.equal(await none.getByTestId("recorded-status-notice").count(), 0);
    // Administrative lifecycle is its own badge. ORD-R is the sixth matching record, so it is on page 2 (five per page).
    assert.equal(await amended.getByText("Retired from the system").count(), 0);
    await page.getByRole("button", { name: "Next" }).click();
    await card(page, "ORD-R").waitFor();
    assert.equal(await card(page, "ORD-R").getByText("Retired from the system", { exact: true }).count(), 1);
    await page.getByRole("button", { name: "Previous" }).click();
    await card(page, "ORD-A").waitFor();

    // Counts follow the derived effect and say so.
    const strip = await page.getByLabel("Ordinance totals").innerText();
    const value = (label: string) => Number(new RegExp(`${label}\\s+(\\d+)`).exec(strip)?.[1]);
    assert.deepEqual(
      ["Amended", "Replaced", "Repealed", "Change scheduled", "Ambiguous"].map(value),
      [1, 2, 0, 1, 1],
    );
    assert.match(await page.getByTestId("legal-effect-counts-note").innerText(), /derived from its recorded amendment, replacement and repeal relationships/);
    assert.match(await page.getByTestId("legal-effect-counts-note").innerText(), /not a universal status: an ordinance can be amended or replaced in one MPA and current in another/);
    assert.match(await page.getByTestId("legal-effect-counts-note").innerText(), /differs from the relationships for 3 ordinances/);

    // Legal-effect filter: an explicit new parameter; the recorded-status filter keeps sending legal_status. Two separate labelled dropdowns.
    const choose = async (filter: string, option: string) => {
      await page.getByRole("combobox", { name: filter }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    let requested = page.waitForRequest((request) => request.url().includes("legal_effect=replaced"));
    await choose("Relationship effect", "Replaced");
    const replacedUrl = (await requested).url();
    assert.ok(!replacedUrl.includes("legal_status"), replacedUrl);
    await page.getByRole("heading", { name: "ORD-C", exact: true }).waitFor();
    await page.getByRole("heading", { name: "ORD-M", exact: true }).waitFor();
    await page.getByRole("heading", { name: "ORD-A", exact: true }).waitFor({ state: "detached" });
    requested = page.waitForRequest((request) => request.url().includes("legal_effect=scheduled"));
    await choose("Relationship effect", "Change scheduled");
    await requested;
    await page.getByRole("heading", { name: "ORD-E", exact: true }).waitFor();

    await choose("Relationship effect", "Any effect");
    requested = page.waitForRequest((request) => request.url().includes("legal_status=active"));
    await choose("Recorded status", "Active");
    const recordedUrl = (await requested).url();
    assert.ok(!recordedUrl.includes("legal_effect"), `the recorded filter is unchanged: ${recordedUrl}`);
    await page.getByRole("heading", { name: "ORD-A", exact: true }).waitFor();
    await context.close();
  });
});

test("pagination: five cards per page over the complete result; counts, filters and Refresh keep their scope; page changes never refetch", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, listQueries } = await open(browser, base);
    await card(page, "ORD-A").waitFor();
    const shown = async () => (await page.locator("main ul > li article").count());
    // page 1: records 1-5 of 6; the counts describe all six (two replaced: ORD-C on page 1 and ORD-M)
    assert.equal(await shown(), 5, "five cards on page 1");
    assert.match(await page.getByRole("navigation", { name: "Pagination" }).innerText(), /Showing 1–5 of 6/);
    const strip = async () => page.getByLabel("Ordinance totals").innerText();
    const value = async (label: string) => Number(new RegExp(`${label}\\s+(\\d+)`).exec(await strip())?.[1]);
    assert.equal(await value("Matching ordinances"), 6, "the server total, not the page");
    assert.equal(await value("Replaced"), 2, "counted over the complete matching result, not the five cards");
    assert.equal(await page.getByRole("button", { name: "Previous" }).isDisabled(), true);
    const before = listQueries.length;
    // page 2: the remaining record; no new request for a page change
    await page.getByRole("button", { name: "Next" }).click();
    await card(page, "ORD-R").waitFor();
    assert.equal(await shown(), 1, "the last page shows the remainder");
    assert.match(await page.getByRole("navigation", { name: "Pagination" }).innerText(), /Showing 6–6 of 6/);
    assert.equal(await page.getByRole("button", { name: "Next" }).isDisabled(), true);
    assert.equal(listQueries.length, before, "a page change never refetches the ordinances");
    assert.equal(await value("Replaced"), 2, "the counts do not follow the visible page");
    // Refresh (now in the page header) reloads the same filtered result and keeps the valid page
    const refreshed = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/v1/ordinances/");
    await page.locator("[data-glass-depth]").getByRole("button", { name: "Refresh" }).click();
    await refreshed;
    await page.waitForFunction(() => !document.querySelector('[aria-label="Loading ordinances from the backend"]'));
    await card(page, "ORD-R").waitFor();
    assert.match(await page.getByRole("navigation", { name: "Pagination" }).innerText(), /Showing 6–6 of 6/, "still page 2 after Refresh");
    assert.equal(await page.getByRole("search").getByRole("button", { name: "Refresh" }).count(), 0, "no second Refresh in the filter bar");
    // a filter change returns to page 1 and the result fits on it: no pagination controls are needed
    await page.getByRole("combobox", { name: "Relationship effect" }).click();
    await page.getByRole("option", { name: "Replaced", exact: true }).click();
    await card(page, "ORD-M").waitFor();
    assert.equal(await shown(), 2);
    // one page: the shared control still states the range (as on Audit Logs) and neither direction is available
    assert.match(await page.getByRole("navigation", { name: "Pagination" }).innerText(), /Showing 1–2 of 2/);
    assert.equal(await page.getByRole("button", { name: "Previous" }).isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "Next" }).isDisabled(), true);
    // back to everything: page 1 again
    await page.getByRole("combobox", { name: "Relationship effect" }).click();
    await page.getByRole("option", { name: "Any effect", exact: true }).click();
    await card(page, "ORD-A").waitFor();
    assert.match(await page.getByRole("navigation", { name: "Pagination" }).innerText(), /Showing 1–5 of 6/);
    assert.deepEqual((await scanAccessibility(page, { include: "main" })).map((finding) => finding.id), []);
    await context.close();
  });
});

test("pagination recovers when the result shrinks below the current page (Refresh after records disappear)", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base);
    await card(page, "ORD-A").waitFor();
    await page.getByRole("button", { name: "Next" }).click();
    await card(page, "ORD-R").waitFor();
    // the next list response has only three records
    await page.route((url) => url.pathname === "/api/v1/ordinances/", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ count: 3, next: null, previous: null, results: LIST.slice(0, 3) }) }));
    await page.locator("[data-glass-depth]").getByRole("button", { name: "Refresh" }).click();
    await card(page, "ORD-M").waitFor();
    assert.equal(await page.locator("main ul > li article").count(), 3, "back on the last valid page (page 1)");
    assert.equal(await card(page, "ORD-R").count(), 0);
    await context.close();
  });
});

test("the ordinance details show four separate facts and the standing in each linked MPA", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base);
    await card(page, "ORD-A").getByRole("button", { name: "View Details" }).click();
    const panel = page.getByTestId("legal-standing-panel");
    await panel.waitFor();

    assert.match(await panel.getByTestId("legal-standing-recorded").innerText(), /Active\s+as stored on the ordinance; not updated from amendments/);
    assert.match(await panel.getByTestId("legal-standing-mismatch").innerText(), /does not match its recorded legal relationships \(amended\).*kept unchanged for audit/);
    const effectText = await panel.getByTestId("legal-standing-effect").innerText();
    assert.match(effectText, /as of 2026-06-01/i);
    assert.match(effectText, /Amended by Ordinance ORD-B \(effective 2022-01-01\)\./);
    assert.match(await panel.getByTestId("legal-standing-scope-note").innerText(), /Whether it applies in a given MPA depends on which of those ordinances are linked to that MPA/);
    // The same ordinance, different standing per MPA.
    const mpas = await panel.getByTestId("legal-standing-mpas").innerText();
    assert.match(mpas, /Effect MPA One[\s\S]*Current, as amended[\s\S]*This is the current ordinance for this MPA, as amended\./);
    assert.match(mpas, /Effect MPA Two[\s\S]*Current[\s\S]*This is the current ordinance for this MPA\./);
    assert.match(await panel.getByTestId("legal-standing-lifecycle").innerText(), /Active in the system[\s\S]*separate from its legal status/);
    assert.equal(await page.getByText("Recorded Legal Status", { exact: true }).count() >= 1, true);
    await context.close();
  });
});

test("an ordinance replaced elsewhere is still shown as current in its own MPA, so the effect is not read as a universal status", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base);
    await card(page, "ORD-M").getByRole("button", { name: "View Details" }).click();
    const panel = page.getByTestId("legal-standing-panel");
    await panel.waitFor();
    assert.match(await panel.getByTestId("legal-standing-effect").innerText(), /Relationship effect: Replaced[\s\S]*Replaced by Ordinance ORD-N/);
    const mpas = await panel.getByTestId("legal-standing-mpas").innerText();
    assert.match(mpas, /Effect MPA Three[\s\S]*Current[\s\S]*This is the current ordinance for this MPA\./);
    await context.close();
  });
});

test("an ordinance with no MPA links still shows its effect, scheduled events and what it does to others, without an MPA standing", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context } = await open(browser, base);
    await card(page, "ORD-C").getByRole("button", { name: "View Details" }).click();
    const panel = page.getByTestId("legal-standing-panel");
    await panel.waitFor();
    assert.match(await panel.getByTestId("legal-standing-effect").innerText(), /Replaced by Ordinance ORD-D \(effective 2023-01-01\)\./);
    assert.match(await panel.getByTestId("legal-standing-effect").innerText(), /Amends Ordinance ORD-Z \(effective 2099-05-05\), not yet in effect\./);
    assert.match(await panel.getByTestId("legal-standing-mpas").innerText(), /No MPA is linked to this ordinance, so no MPA standing can be derived\./);
    await context.close();
  });
});

for (const theme of ["dark", "light"] as const) {
  test(`legal standing fits phone width and passes axe (${theme})`, { timeout: 240_000 }, async () => {
    await withServer(async (browser, base) => {
      const { page, context } = await open(browser, base, { width: 390, theme });
      await page.getByRole("heading", { name: "ORD-A", exact: true }).waitFor();
      let found = await scanAccessibility(page, { include: "main" });
      assert.deepEqual(found.map((finding) => `${finding.id}: ${finding.help}`), [], `${theme}: list accessibility`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${theme}: no horizontal overflow in the list`);
      await card(page, "ORD-A").getByRole("button", { name: "View Details" }).click();
      await page.getByTestId("legal-standing-panel").waitFor();
      found = await scanAccessibility(page, { include: '[role="dialog"]' });
      assert.deepEqual(found.map((finding) => `${finding.id}: ${finding.help}`), [], `${theme}: details accessibility`);
      await context.close();
    });
  });
}

test("Staff choose the affected MPAs explicitly: every link is shown ticked, only the ticked ones are sent, and at least one is required", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, { role: "Staff" });
    await card(page, "ORD-A").getByRole("button", { name: "More actions for Ordinance ORD-A" }).click();
    await page.getByRole("menuitem", { name: "Propose replacement" }).click();
    const editor = page.getByRole("dialog", { name: "Propose ordinance replacement" });
    await editor.waitFor();

    // Both of the target's MPAs are listed and ticked (nothing is silently dropped), with their own scope; the locked primary-only select is gone.
    const scope = editor.getByTestId("legal-scope");
    assert.equal(await scope.getByRole("checkbox").count(), 2);
    assert.equal(await scope.getByRole("checkbox", { name: /Effect MPA One/ }).isChecked(), true);
    assert.equal(await scope.getByRole("checkbox", { name: /Effect MPA Two/ }).isChecked(), true);
    assert.match(await scope.innerText(), /Effect MPA One · primary · primary[\s\S]*Effect MPA Two · primary/);
    assert.match(await scope.innerText(), /An MPA you leave unticked keeps its current legal standing/);
    assert.equal(await editor.getByRole("combobox", { name: "Related MPA" }).count(), 0);

    const fill = async (number: string) => {
      await editor.getByRole("textbox", { name: "Ordinance Number" }).fill(number);
      await editor.getByLabel(/Ordinance Title/).fill(`Instrument ${number}`);
      await editor.getByLabel("Issuing Body").fill("City Council");
      await editor.getByLabel(/Written legal citation/).fill("Ordinance No. 101, Series of 2023, Section 4");
      await editor.getByLabel(/Legal relationship effective date/).fill("2024-01-01");
    };
    await fill("NEW-1");

    // Nothing ticked: refused locally, entries kept, nothing sent.
    await scope.getByRole("checkbox", { name: /Effect MPA One/ }).uncheck();
    await scope.getByRole("checkbox", { name: /Effect MPA Two/ }).uncheck();
    await editor.getByRole("button", { name: "Submit proposal" }).click();
    await editor.getByText(/Choose at least one affected MPA/).waitFor();
    assert.equal(await editor.getByLabel(/Ordinance Title/).inputValue(), "Instrument NEW-1");
    assert.equal(sent.length, 0, "nothing is sent while the scope is empty");

    // Only MPA One: exactly that association is sent, with the target link's own scope and primary flag.
    await scope.getByRole("checkbox", { name: /Effect MPA One/ }).check();
    await editor.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("Ordinance replacement proposed.").waitFor();
    assert.equal(sent.length, 1);
    assert.deepEqual((sent[0].body.proposed_payload as Record<string, unknown>).mpa_associations, [{ mpa_id: "mpa-1", relationship_scope: "primary", is_primary: true }]);
    assert.equal(sent[0].body.target_ordinance_id, "ord-a");

    // Both ticked: both associations are sent.
    await card(page, "ORD-A").getByRole("button", { name: "More actions for Ordinance ORD-A" }).click();
    await page.getByRole("menuitem", { name: "Propose amendment" }).click();
    const second = page.getByRole("dialog", { name: "Propose ordinance amendment" });
    await second.waitFor();
    await second.getByRole("textbox", { name: "Ordinance Number" }).fill("NEW-2");
    await second.getByLabel(/Ordinance Title/).fill("Instrument NEW-2");
    await second.getByLabel("Issuing Body").fill("City Council");
    await second.getByLabel(/Written legal citation/).fill("Ordinance No. 102, Series of 2023, Section 1");
    await second.getByLabel(/Legal relationship effective date/).fill("2024-02-01");
    await second.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("Ordinance amendment proposed.").waitFor();
    assert.deepEqual((sent[1].body.proposed_payload as Record<string, unknown>).mpa_associations, [
      { mpa_id: "mpa-1", relationship_scope: "primary", is_primary: true },
      { mpa_id: "mpa-2", relationship_scope: "primary", is_primary: false },
    ]);
    await context.close();
  });
});

test("a Staff legal proposal for an ordinance with no MPA link says so and sends no MPA association", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, { role: "Staff" });
    await card(page, "ORD-C").getByRole("button", { name: "More actions for Ordinance ORD-C" }).click();
    await page.getByRole("menuitem", { name: "Propose repeal" }).click();
    const editor = page.getByRole("dialog", { name: "Propose ordinance repeal" });
    await editor.waitFor();
    assert.match(await editor.getByTestId("legal-scope-empty").innerText(), /not linked to any MPA/);
    await editor.getByRole("textbox", { name: "Ordinance Number" }).fill("NEW-3");
    await editor.getByLabel(/Ordinance Title/).fill("Instrument NEW-3");
    await editor.getByLabel("Issuing Body").fill("City Council");
    await editor.getByLabel(/Written legal citation/).fill("Ordinance No. 103, Series of 2023");
    await editor.getByLabel(/Legal relationship effective date/).fill("2099-01-01");
    await editor.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("Ordinance repeal proposed.").waitFor();
    assert.deepEqual((sent[0].body.proposed_payload as Record<string, unknown>).mpa_associations ?? [], []);
    await context.close();
  });
});
