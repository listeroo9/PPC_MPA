import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import "../test-utils/publicWelcomeOff.ts";
import { createServer, type ViteDevServer } from "vite";
import { scanAccessibility } from "../test-utils/axe.ts";
import { seedAuthenticatedSession } from "../test-utils/authSession.ts";

/**
 * UX-11, Ordinances side, with a mocked API: every linked MPA's own Date established is shown read-only in the ordinance dialog; the
 * Ordinance details offer a separate, role-specific MPA metadata action per linked MPA, which hands off to the existing MPA metadata
 * dialog and back. Admin saves send only the changed fields (PATCH, with the declared-area safeguard); Staff send one separate
 * `mpa/update` proposal. Every non-GET request is recorded so the tests prove what was, and was not, sent.
 */

interface Sent { method: string; path: string; body: Record<string, unknown> }

const mpa = (id: string, name: string, dateEstablished: string | null, extra: Record<string, unknown> = {}) => ({
  id, name, short_name: null, municipality: "Puerto Princesa City", province: "Palawan", mpa_type: "marine sanctuary", sitio: null, barangay: "Tagburos",
  declared_area_ha: "10.2500", status: "active", date_established: dateEstablished, archived: false, archived_at: null, component_count: 0,
  location_description: null, public_description: null, public_history: null, archive_reason: null, primary_ordinance_status: "available", primary_ordinance: null, ...extra,
});
const link = (id: string, name: string, scope: string, primary: boolean) => ({ mpa: { mpa_id: id, name, status: "active", archived_at: null }, relationship_scope: scope, is_primary: primary });
const SUMMARY = { ordinance_id: "ord-100", ordinance_number: "100", title: "Shared Reefs Ordinance", issuing_body: "City Council", legal_status: "active", lifecycle_status: "active", date_enacted: "2004-01-10", effectivity_date: null };
const approval = (requestType: string, action: string) => ({
  approval_request_id: "new-request", request_type: requestType, action, status: "pending", requester_id: "staff-1", requester_name: "Field Staff", reviewer_id: null,
  reviewer_name: null, target_mpa_id: null, target_mpa_name: null, target_spatial_component_id: null, target_component_name: null, target_boundary_version_id: null,
  target_boundary: null, target_ordinance_id: null, target_ordinance_number: null, proposal_label: null, result_mpa_id: null, result_spatial_component_id: null,
  result_boundary_version_id: null, result_ordinance_id: null, reason: null, rejection_reason: null, decision_note: null, submitted_at: "2026-12-02T00:00:00Z", reviewed_at: null,
});
const issue = (code: string, detail: string) => ({ code: "approval_request_conflict", detail, issues: [{ code, detail, context: {} }] });

interface Options {
  role: "Admin" | "Staff";
  width?: number;
  theme?: "dark" | "light";
  /** PATCH outcomes in order ("fail" = 500, "ok"); default ok. */
  patches?: Array<"fail" | "ok">;
  /** After the first successful write, MPA list reloads fail. */
  failReloadAfterWrite?: boolean;
  /** Approval POST outcomes in order; default ok. */
  proposals?: Array<"fail" | "ok">;
  /** Hold each PATCH until released (to observe the in-flight state). */
  holdPatch?: boolean;
}

async function withServer(fn: (browser: Browser, base: string) => Promise<void>) {
  const vite: ViteDevServer = await createServer({ configFile: resolve(process.cwd(), "vite.config.ts"), logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  await vite.listen();
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");
  const browser = await chromium.launch({ headless: true });
  try { await fn(browser, `http://127.0.0.1:${address.port}`); } finally { await browser.close(); await vite.close(); }
}

async function open(browser: Browser, base: string, options: Options) {
  const width = options.width ?? 1440;
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 1024 });
  await context.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, options.theme ?? "dark");
  await seedAuthenticatedSession(context, "ord-establishment-refresh");
  const page = await context.newPage();
  const sent: Sent[] = [];
  const stored: Record<string, ReturnType<typeof mpa>> = {
    "mpa-one": mpa("mpa-one", "Reef One Sanctuary", "2004-06-15"),
    "mpa-two": mpa("mpa-two", "Reef Two Reserve", null),
  };
  let wrote = false;
  let release: (() => void) | null = null;
  await page.route("https://*tile.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("") }));
  await page.route("**/api/v1/**", async (route) => {
    const p = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const body = (method === "GET" ? {} : route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    if (method !== "GET" && !p.includes("/auth/")) sent.push({ method, path: p, body });
    const list = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });
    let status = 200;
    let response: unknown = { detail: "Not found." };
    const patchMatch = p.match(/^\/api\/v1\/mpas\/([^/]+)\/$/);
    if (p.endsWith("/auth/refresh/")) response = { access: "a", refresh: "ord-establishment-refresh" };
    else if (p.endsWith("/auth/me/")) response = { id: options.role === "Admin" ? "admin-1" : "staff-1", email: "user@example.test", name: `Test ${options.role}`, role: options.role, status: "active", mustChangePassword: false };
    else if (p.endsWith("/notifications/")) response = { ...list([]), unread_count: 0, unreadCount: 0 };
    else if (p === "/api/v1/approvals/" && method === "POST") {
      const outcome = options.proposals?.shift() ?? "ok";
      if (outcome === "fail") { status = 400; response = issue("approval_payload_invalid", "The proposed payload is invalid."); }
      else { status = 201; response = approval(String(body.request_type), String(body.action)); wrote = true; }
    } else if (p === "/api/v1/approvals/") {
      if (wrote && options.failReloadAfterWrite) { status = 500; response = { detail: "down" }; } else response = list([]);
    } else if (p === "/api/v1/mpas/") {
      if (wrote && options.failReloadAfterWrite) { status = 500; response = { detail: "down" }; } else response = list(Object.values(stored));
    } else if (patchMatch && method === "PATCH") {
      if (options.holdPatch) await new Promise<void>((done) => { release = done; });
      const outcome = options.patches?.shift() ?? "ok";
      if (outcome === "fail") { status = 500; response = { detail: "internal failure: database timeout at node-7" }; }
      else if ("declared_area_ha" in body && !body.declared_area_source) { status = 400; response = issue("declared_area_source_required", "Changing the declared legal area requires a justification and a supporting source."); }
      else {
        const { declared_area_source: _source, ...fields } = body;
        stored[patchMatch[1]] = { ...stored[patchMatch[1]], ...fields } as ReturnType<typeof mpa>;
        response = stored[patchMatch[1]];
        wrote = true;
      }
    } else if (patchMatch && stored[patchMatch[1]]) response = stored[patchMatch[1]];
    else if (p === "/api/v1/ordinances/") response = list([SUMMARY]);
    else if (p === "/api/v1/ordinances/ord-100/") {
      response = {
        ...SUMMARY, summary: "Two reefs and a retired site.", source_reference: null, retired_at: null, retirement_reason: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
        date_roles: [{ date_role: "adoption", date_value: "2004-01-05" }],
        // The third MPA is linked but its record is not in the MPA list (it cannot be resolved).
        linked_mpas: [link("mpa-one", "Reef One Sanctuary", "primary", true), link("mpa-two", "Reef Two Reserve", "primary", false), link("mpa-gone", "Old Site", "partial", false)],
        relationship_summary: { incoming: 0, outgoing: 0 },
        legal_resolution: { "mpa-one": { state: "current", current_ordinance_id: "ord-100", latest_amendment_context: null, candidate_ordinance_ids: ["ord-100"] } },
      };
    } else if (p === "/api/v1/ordinances/ord-100/rules/") response = list([]);
    else if (p === "/api/v1/ordinances/ord-100/relationships/") response = list([]);
    else if (p === "/api/v1/ordinances/ord-100/source-documents/") response = { results: [] };
    else if (p.endsWith("/components/")) response = list([]);
    else if (p === "/api/v1/ecosystems/") response = list([]);
    else status = 404;
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(response) });
  });
  await page.goto(`${base}/dashboard/ordinances`);
  await page.locator("main").waitFor();
  await page.getByRole("heading", { name: "100", exact: true }).waitFor();
  return { page, context, sent, release: () => { const done = release; release = null; done?.(); } };
}

const details = (page: Page) => page.getByRole("dialog", { name: "Ordinance details" });
const row = (page: Page, name: string) => details(page).getByTestId("linked-mpa-row").filter({ hasText: name });
const mpaWrites = (sent: Sent[]) => sent.filter((item) => item.path.startsWith("/api/v1/mpas/"));
const openDialogs = (page: Page) => page.evaluate(() => document.querySelectorAll('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]').length);

async function openDetails(page: Page) {
  await page.getByRole("button", { name: "View Details" }).first().click();
  await details(page).waitFor();
  await row(page, "Reef One Sanctuary").waitFor();
}

async function openMetadata(page: Page, label: string, name: string) {
  await row(page, name).getByRole("button", { name: `${label}: ${name}` }).click();
  const dialog = page.getByRole("dialog", { name: label });
  await dialog.waitFor();
  await details(page).waitFor({ state: "detached" });
  return dialog;
}

/** Back on the same ordinance's details, with focus on the action that was used. */
async function backOnDetails(page: Page, label: string, name: string) {
  await details(page).waitFor();
  const expected = `${label}: ${name}`;
  await page.waitForFunction((value) => document.activeElement?.getAttribute("aria-label") === value, expected, { timeout: 5_000 }).catch(async () => {
    const actual = await page.evaluate(() => {
      const element = document.activeElement;
      return `${element?.tagName} "${element?.getAttribute("aria-label") ?? element?.textContent?.slice(0, 40)}" in ${element?.closest("[role=dialog]")?.getAttribute("aria-labelledby") ?? "no dialog"}`;
    });
    assert.fail(`focus returns to "${expected}", but it is on ${actual}`);
  });
  assert.equal(await openDialogs(page), 1, "only the details dialog is open");
}

const dateOf = async (page: Page, name: string) => (await row(page, name).innerText()).match(/Date established:\s*(.+)/)?.[1]?.trim();

test("details list every linked MPA with its own date, and only resolvable MPAs get the role's action", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const role of ["Admin", "Staff"] as const) {
      const { page, context, sent } = await open(browser, base, { role });
      await openDetails(page);
      const label = role === "Admin" ? "Edit MPA metadata" : "Propose MPA metadata change";
      assert.equal(await details(page).getByTestId("linked-mpa-row").count(), 3);
      assert.equal(await dateOf(page, "Reef One Sanctuary"), "2004-06-15");
      assert.equal(await dateOf(page, "Reef Two Reserve"), "Not recorded");
      assert.equal(await dateOf(page, "Old Site"), "Unavailable — the MPA record could not be loaded", "an unresolved record is not shown as a missing date");
      // The primary link reads once as "Primary MPA"; a non-primary link keeps its own scope.
      assert.match(await row(page, "Reef One Sanctuary").innerText(), /^Primary MPA$/m);
      assert.doesNotMatch(await details(page).getByTestId("linked-mpa-establishment").innerText(), /primary · primary/i);
      assert.match(await row(page, "Reef Two Reserve").innerText(), /^primary$/m);
      assert.match(await row(page, "Old Site").innerText(), /partial/);
      assert.equal(await row(page, "Reef One Sanctuary").getByRole("button", { name: `${label}: Reef One Sanctuary` }).count(), 1);
      assert.equal(await row(page, "Reef Two Reserve").getByRole("button", { name: `${label}: Reef Two Reserve` }).count(), 1);
      assert.equal(await row(page, "Old Site").getByRole("button").count(), 0, "no action for an unresolved MPA");
      const other = role === "Admin" ? "Propose MPA metadata change" : "Edit MPA metadata";
      assert.equal(await details(page).getByRole("button", { name: new RegExp(`^${other}`) }).count(), 0, "no action of the other role");
      assert.match(await details(page).getByTestId("linked-mpa-establishment").innerText(), /Used to determine MPA age eligibility for MEAT assessments\./);
      // The ordinance's own dates are unchanged and separate.
      assert.match(await details(page).innerText(), /Adoption Date[\s\S]*2004-01-05/);
      assert.deepEqual(sent, [], `${role}: viewing sends nothing`);
      await context.close();
    }
  });
});

test("Admin: hand-off to the metadata dialog and back; cancel, Escape and an unchanged save send nothing", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, { role: "Admin" });
    const search = page.getByLabel("Search ordinances").first();
    // Let the debounced search reload finish first, so it cannot land in the middle of the dialog hand-off.
    const searched = page.waitForResponse((response) => response.url().includes("/ordinances/?") && response.url().includes("search=100"));
    await search.fill("100");
    await searched;
    await page.getByRole("heading", { name: "100", exact: true }).waitFor();
    await openDetails(page);

    let dialog = await openMetadata(page, "Edit MPA metadata", "Reef Two Reserve");
    assert.equal(await openDialogs(page), 1, "one dialog at a time");
    assert.equal(await dialog.getByLabel("MPA name").inputValue(), "Reef Two Reserve", "the dialog is for the chosen MPA");
    assert.equal(await dialog.getByLabel("Date established").inputValue(), "");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await backOnDetails(page, "Edit MPA metadata", "Reef Two Reserve");

    dialog = await openMetadata(page, "Edit MPA metadata", "Reef One Sanctuary");
    assert.equal(await dialog.getByLabel("Date established").inputValue(), "2004-06-15", "the stored date is loaded");
    await dialog.getByLabel("Date established").fill("2001-01-01");
    await page.keyboard.press("Escape");
    const discard = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
    await discard.waitFor();
    await discard.getByRole("button", { name: "Keep Editing" }).click();
    assert.equal(await dialog.getByLabel("Date established").inputValue(), "2001-01-01", "Keep Editing keeps the edit");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("alertdialog", { name: "Discard unsaved changes?" }).getByRole("button", { name: "Discard and Exit" }).click();
    await backOnDetails(page, "Edit MPA metadata", "Reef One Sanctuary");
    assert.equal(await dateOf(page, "Reef One Sanctuary"), "2004-06-15");

    dialog = await openMetadata(page, "Edit MPA metadata", "Reef One Sanctuary");
    await dialog.getByRole("button", { name: "Save metadata" }).click();
    assert.match(await dialog.getByRole("alert").innerText(), /No MPA metadata changes to save\./);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await backOnDetails(page, "Edit MPA metadata", "Reef One Sanctuary");
    assert.deepEqual(mpaWrites(sent), [], "no MPA write for cancel, Escape or an unchanged save");
    assert.equal(await search.inputValue(), "100", "the page search is kept");
    await context.close();
  });
});

test("Admin: changed-only saves (date, cleared date, unrelated field) reach the chosen MPA and show in the details", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, { role: "Admin" });
    await openDetails(page);
    const save = async (name: string, change: (dialog: Locator) => Promise<void>) => {
      const dialog = await openMetadata(page, "Edit MPA metadata", name);
      await change(dialog);
      await dialog.getByRole("button", { name: "Save metadata" }).click();
      await backOnDetails(page, "Edit MPA metadata", name);
      return mpaWrites(sent).at(-1)!;
    };

    let write = await save("Reef One Sanctuary", (dialog) => dialog.getByLabel("Date established").fill("2005-01-31"));
    assert.deepEqual(write, { method: "PATCH", path: "/api/v1/mpas/mpa-one/", body: { date_established: "2005-01-31" } });
    await page.getByText("MPA metadata updated.", { exact: true }).waitFor();
    assert.equal(await dateOf(page, "Reef One Sanctuary"), "2005-01-31");
    assert.equal(await dateOf(page, "Reef Two Reserve"), "Not recorded", "the other MPA keeps its own date");

    write = await save("Reef Two Reserve", (dialog) => dialog.getByLabel("Date established").fill("2010-03-01"));
    assert.deepEqual(write, { method: "PATCH", path: "/api/v1/mpas/mpa-two/", body: { date_established: "2010-03-01" } }, "a newly supplied date");

    write = await save("Reef One Sanctuary", (dialog) => dialog.getByLabel("Date established").fill(""));
    assert.deepEqual(write.body, { date_established: null }, "clearing sends null");
    assert.equal(await dateOf(page, "Reef One Sanctuary"), "Not recorded");

    write = await save("Reef Two Reserve", (dialog) => dialog.getByLabel("Short name").fill("RTR"));
    assert.deepEqual(write.body, { short_name: "RTR" }, "an unrelated edit leaves the date out");
    assert.equal(await dateOf(page, "Reef Two Reserve"), "2010-03-01");

    assert.equal(mpaWrites(sent).length, 4);
    assert.equal(sent.filter((item) => item.path.startsWith("/api/v1/ordinances") || item.path === "/api/v1/approvals/").length, 0, "no ordinance write or proposal");
    // The ordinance's own legal dates are untouched.
    assert.match(await details(page).innerText(), /Adoption Date[\s\S]*2004-01-05/);
    await context.close();
  });
});

test("Admin: the declared-area safeguard still applies and cancelling it sends nothing more", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, { role: "Admin" });
    await openDetails(page);
    const dialog = await openMetadata(page, "Edit MPA metadata", "Reef One Sanctuary");
    await dialog.getByLabel("Declared Total MPA Area (hectares)").fill("12");
    await dialog.getByRole("button", { name: "Save metadata" }).click();
    const source = page.getByRole("dialog", { name: "Declared legal area source" });
    await source.waitFor();
    await source.getByRole("button", { name: "Cancel" }).click();
    await dialog.getByRole("alert").waitFor();
    assert.equal(mpaWrites(sent).length, 1, "only the refused attempt; cancelling the prompt sends nothing");
    assert.equal(await dialog.getByLabel("Declared Total MPA Area (hectares)").inputValue(), "12", "the edit is kept");

    await dialog.getByRole("button", { name: "Save metadata" }).click();
    await source.waitFor();
    await source.getByRole("button", { name: "Continue" }).click();
    await source.getByLabel("Justification").fill("Gazette correction");
    await source.getByLabel("Written source reference").fill("City Gazette 2026, p. 4");
    await source.getByRole("button", { name: "Continue" }).click();
    await backOnDetails(page, "Edit MPA metadata", "Reef One Sanctuary");
    const last = mpaWrites(sent).at(-1)!;
    assert.deepEqual(Object.keys(last.body).sort(), ["declared_area_ha", "declared_area_source"], "only the area and its source");
    await context.close();
  });
});

test("Admin: a failed save keeps the dialog and the edit; a duplicate press sends one request", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent, release } = await open(browser, base, { role: "Admin", patches: ["fail", "ok"], holdPatch: true });
    await openDetails(page);
    const dialog = await openMetadata(page, "Edit MPA metadata", "Reef One Sanctuary");
    await dialog.getByLabel("Date established").fill("2005-01-31");
    const saveButton = dialog.getByRole("button", { name: /Save metadata|Saving…/ });
    await saveButton.click();
    await dialog.getByRole("button", { name: "Saving…" }).waitFor();
    assert.equal(await dialog.getByRole("button", { name: "Saving…" }).isDisabled(), true);
    await dialog.getByRole("button", { name: "Saving…" }).click({ force: true }).catch(() => undefined);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    assert.equal(mpaWrites(sent).length, 1, "one request while saving");
    assert.equal(await openDialogs(page), 1, "Escape does not close a save in flight");
    release();
    const alert = dialog.getByRole("alert");
    await alert.waitFor();
    assert.equal(/node-7|database/.test(await alert.innerText()), false, "no internal detail is shown");
    assert.equal(await dialog.getByLabel("Date established").inputValue(), "2005-01-31", "the edit is kept");
    assert.equal(await page.getByText("MPA metadata updated.", { exact: true }).count(), 0, "no success is claimed");
    assert.equal(await saveButton.isEnabled(), true, "Save is usable again");
    await saveButton.click();
    // POL-03: the save first reads the current record (conflict check), so release the held PATCH only once it has been sent.
    for (let attempt = 0; attempt < 50 && mpaWrites(sent).length < 2; attempt += 1) await page.waitForTimeout(100);
    release();
    await backOnDetails(page, "Edit MPA metadata", "Reef One Sanctuary");
    assert.equal(await dateOf(page, "Reef One Sanctuary"), "2005-01-31");
    assert.equal(mpaWrites(sent).length, 2);
    await context.close();
  });
});

test("Admin: when the reload fails after a successful save, the save is reported as done, the saved date is shown, and nothing is repeated", { timeout: 180_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, { role: "Admin", failReloadAfterWrite: true });
    await openDetails(page);
    const dialog = await openMetadata(page, "Edit MPA metadata", "Reef One Sanctuary");
    await dialog.getByLabel("Date established").fill("2005-01-31");
    await dialog.getByRole("button", { name: "Save metadata" }).click();
    await page.getByText("MPA metadata updated, but the displayed information could not be refreshed.").waitFor();
    await backOnDetails(page, "Edit MPA metadata", "Reef One Sanctuary");
    assert.equal(await dateOf(page, "Reef One Sanctuary"), "2005-01-31", "the saved record is shown");
    assert.equal(await dateOf(page, "Reef Two Reserve"), "Unavailable — the MPA record could not be loaded", "not shown as a missing date");
    assert.equal(await page.getByText("MPA metadata updated.", { exact: true }).count(), 0);
    await page.getByRole("button", { name: "Retry refresh" }).waitFor();
    await page.waitForTimeout(500);
    assert.equal(mpaWrites(sent).length, 1, "the save is not repeated");
    await context.close();
  });
});

test("Staff: one separate mpa/update proposal for the chosen MPA, never a PATCH; the recorded date stays until approval", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    const { page, context, sent } = await open(browser, base, { role: "Staff", proposals: ["fail", "ok"], failReloadAfterWrite: true });
    await openDetails(page);
    const dialog = await openMetadata(page, "Propose MPA metadata change", "Reef Two Reserve");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    assert.match(await dialog.getByRole("alert").innerText(), /No metadata changes to propose\./);
    assert.equal(sent.length, 0, "an unchanged proposal sends nothing");

    await dialog.getByLabel("Date established").fill("2010-03-01");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await dialog.getByRole("alert").filter({ hasText: /invalid/ }).waitFor();
    assert.equal(await dialog.getByLabel("Date established").inputValue(), "2010-03-01", "a refused proposal keeps the entry");
    assert.equal(await page.getByText("MPA metadata change proposed.", { exact: true }).count(), 0);

    // POL-03: the optional reason is sent as the request reason, never inside the metadata payload.
    await dialog.getByLabel(/Reason for change/).fill("Date from the 2010 council minutes.");
    await dialog.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("MPA metadata change proposed.", { exact: true }).waitFor();
    assert.ok(await page.getByText(/It is separate from any ordinance proposal and requires Admin approval\./).isVisible());
    await backOnDetails(page, "Propose MPA metadata change", "Reef Two Reserve");
    assert.equal(await dateOf(page, "Reef Two Reserve"), "Not recorded", "the proposed date is not shown as recorded");
    await page.waitForTimeout(500);
    const posts = sent.filter((item) => item.path === "/api/v1/approvals/");
    assert.equal(posts.length, 2, "the refused attempt and one successful proposal; nothing repeated after the reload failure");
    assert.deepEqual(posts[1].body, {
      request_type: "mpa", action: "update", target_mpa_id: "mpa-two", proposed_payload: { date_established: "2010-03-01" }, reason: "Date from the 2010 council minutes.",
    });
    assert.deepEqual(mpaWrites(sent), [], "Staff never write the MPA directly");
    await context.close();
  });
});

test("ordinance forms show the selected or affected MPAs' dates read-only, with no date input or metadata action, and send no MPA write", { timeout: 240_000 }, async () => {
  await withServer(async (browser, base) => {
    // Admin: Register (the date follows the selected MPA), Edit (correction), Amend.
    let { page, context, sent } = await open(browser, base, { role: "Admin" });
    await page.getByRole("button", { name: "Register Ordinance", exact: true }).click();
    let editor = page.getByRole("dialog", { name: "Register Ordinance" });
    await editor.waitFor();
    assert.equal(await editor.getByTestId("mpa-establishment").count(), 0, "nothing is shown before an MPA is selected");
    for (const [name, expected] of [["Reef Two Reserve", "Not recorded"], ["Reef One Sanctuary", "2004-06-15"]] as const) {
      await editor.getByRole("combobox", { name: "Related MPA" }).click();
      await page.getByRole("option", { name: new RegExp(`^${name}`) }).click();
      assert.match(await editor.getByTestId("mpa-establishment").innerText(), new RegExp(`Date established:\\s*${expected}`));
    }
    assert.match(await editor.getByTestId("mpa-establishment").innerText(), /MEAT assessments\.[\s\S]*not changed by this form/);
    const noEditing = async (dialog: Locator, label: string) => {
      assert.equal(await dialog.locator('input[type="date"]').evaluateAll((inputs) => inputs.filter((input) => /establish/i.test(input.id + (input.getAttribute("aria-label") ?? ""))).length), 0, `${label}: no date-established input`);
      assert.equal(await dialog.getByRole("button", { name: /^(Edit MPA metadata|Propose MPA metadata change)/ }).count(), 0, `${label}: no metadata action`);
    };
    await noEditing(editor, "register");
    await editor.getByRole("button", { name: "Cancel" }).click();
    const discard = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
    if (await discard.waitFor({ timeout: 3_000 }).then(() => true, () => false)) await discard.getByRole("button", { name: "Discard and Exit" }).click();
    await editor.waitFor({ state: "detached" });

    for (const [action, title] of [["Edit", "Correct Ordinance record"], ["Amend Ordinance", "Amend Ordinance"]] as const) {
      await page.getByRole("button", { name: "More actions for Ordinance 100" }).click();
      await page.getByRole("menuitem", { name: action }).click();
      editor = page.getByRole("dialog", { name: title });
      await editor.waitFor();
      assert.match(await editor.getByTestId("mpa-establishment").innerText(), /Date established:\s*2004-06-15/, `${title}: the primary MPA's own date`);
      await noEditing(editor, title);
      await editor.getByRole("button", { name: "Cancel" }).click();
      await editor.waitFor({ state: "detached" });
      if (action === "Edit") {
        // Cancelling a correction returns to the details, as before; close them.
        await details(page).waitFor();
        await page.keyboard.press("Escape");
        await details(page).waitFor({ state: "detached" });
      }
    }
    assert.deepEqual(sent, [], "opening and cancelling ordinance forms sends nothing");
    await context.close();

    // Staff amendment proposal: each affected MPA's own date; submitting sends only the ordinance proposal.
    ({ page, context, sent } = await open(browser, base, { role: "Staff" }));
    await page.getByRole("button", { name: "More actions for Ordinance 100" }).click();
    await page.getByRole("menuitem", { name: "Propose amendment" }).click();
    editor = page.getByRole("dialog", { name: "Propose ordinance amendment" });
    await editor.waitFor();
    const scope = editor.getByTestId("legal-scope");
    const describedDate = async (name: string) => {
      const box = scope.getByRole("checkbox", { name: new RegExp(name) });
      return page.locator(`#${await box.getAttribute("aria-describedby")}`).innerText();
    };
    assert.equal(await describedDate("Reef One Sanctuary"), "Date established: 2004-06-15");
    assert.equal(await describedDate("Reef Two Reserve"), "Date established: Not recorded");
    assert.equal(await describedDate("Old Site"), "Date established: Unavailable — the MPA record could not be loaded");
    await noEditing(editor, "staff amendment");
    await editor.getByRole("textbox", { name: "Ordinance Number" }).fill("NEW-1");
    await editor.getByLabel(/Ordinance Title/).fill("Instrument NEW-1");
    await editor.getByLabel("Issuing Body").fill("City Council");
    await editor.getByLabel(/Written legal citation/).fill("Ordinance No. 101, Series of 2026");
    await editor.getByLabel(/Legal relationship effective date/).fill("2026-12-01");
    await editor.getByRole("button", { name: "Submit proposal" }).click();
    await page.getByText("Ordinance amendment proposed.").waitFor();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.request_type, "ordinance", "only the ordinance proposal");
    assert.equal(JSON.stringify(sent[0].body).includes("date_established"), false, "no establishment date travels with an ordinance proposal");
    assert.deepEqual(mpaWrites(sent), []);
    await context.close();
  });
});

test("phone and desktop, Dark and Light: details and the metadata dialog fit, keep their scrolling and pass axe", { timeout: 300_000 }, async () => {
  await withServer(async (browser, base) => {
    for (const [width, theme, role] of [[390, "dark", "Admin"], [390, "light", "Staff"], [1440, "dark", "Staff"], [1440, "light", "Admin"]] as const) {
      const { page, context } = await open(browser, base, { role, width, theme });
      const label = `${width}px ${theme} ${role}`;
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await openDetails(page);
      await details(page).getByTestId("linked-mpa-establishment").scrollIntoViewIfNeeded();
      assert.ok(await overflow() <= 0, `${label} details: no horizontal overflow`);
      const rowsFit = await details(page).getByTestId("linked-mpa-row").evaluateAll((rows) => rows.every((element) => element.scrollWidth <= element.clientWidth + 1));
      assert.equal(rowsFit, true, `${label}: linked-MPA rows are not clipped`);
      assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], `${label} details: accessibility`);
      const action = role === "Admin" ? "Edit MPA metadata" : "Propose MPA metadata change";
      const dialog = await openMetadata(page, action, "Reef One Sanctuary");
      assert.ok(await overflow() <= 0, `${label} metadata dialog: no horizontal overflow`);
      // POL-03: the large-dialog structure scrolls its body between a fixed header and footer (the dialog itself clips).
      const scrolls = await dialog.locator('[data-slot="dialog-body"]').evaluate((element) => getComputedStyle(element).overflowY);
      assert.equal(scrolls, "auto", `${label}: the metadata dialog keeps its own scrolling`);
      assert.deepEqual((await scanAccessibility(page, { include: '[role="dialog"]' })).map((finding) => `${finding.id}: ${finding.help}`), [], `${label} metadata dialog: accessibility`);
      await page.keyboard.press("Escape");
      await backOnDetails(page, action, "Reef One Sanctuary");
      await context.close();
    }
  });
});
