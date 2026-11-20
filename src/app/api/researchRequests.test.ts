import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  CLAIM_LIFETIME_DEFAULT,
  CLAIM_LIFETIME_OPTIONS,
  TOKEN_LIFETIME_DEFAULT,
  TOKEN_LIFETIME_OPTIONS,
  approveResearchAccessRequest,
  getResearchAccessRequest,
  listResearchAccessRequests,
  mapResearchAccessRequest,
  redeemResearchClaim,
  reissueResearchClaim,
  rejectResearchAccessRequest,
  submitResearchAccessRequest,
  lookupResearchRequestStatus,
  ResearchStatusNotFoundError,
} from "./researchRequests.ts";
import { ApiError } from "./errors.ts";
import { authTokenStore } from "./tokenStore.ts";

const storageValues = new Map<string, string>();
const storage = {
  getItem: (key: string) => storageValues.get(key) ?? null,
  setItem: (key: string, value: string) => { storageValues.set(key, value); },
  removeItem: (key: string) => { storageValues.delete(key); },
};
Object.defineProperty(globalThis, "window", { configurable: true, value: { sessionStorage: storage } });

const defaultFetch = globalThis.fetch;
afterEach(() => {
  authTokenStore.clearTokens();
  storageValues.clear();
  globalThis.fetch = defaultFetch;
});

const CLAIM = `ppcc_0123456789ab_${"C".repeat(43)}`;
const TOKEN = `ppcr_ba9876543210_${"T".repeat(43)}`;

export function requestDto(overrides: Record<string, unknown> = {}) {
  return {
    id: "request-1",
    requester_name: "Dr. Maria Reef",
    requester_email: "maria@example.invalid",
    organization: null,
    purpose: "Reef study",
    requested_scopes: ["mpas:read", "spatial:read"],
    status: "pending",
    submitted_at: "2026-11-09T00:00:00Z",
    reviewed_at: null,
    reviewed_by: null,
    granted_scopes: null,
    claim_lifetime_days: null,
    token_lifetime_days: null,
    admin_note: null,
    claim: { state: "none", expires_at: null, claimed_at: null, invalidated_at: null, claims_issued: 0 },
    credential: null,
    claim_email: "none",
    rejection_email: "none",
    ...overrides,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("lifetime presets match the short-lived Researcher Access model", () => {
  assert.deepEqual([...CLAIM_LIFETIME_OPTIONS], [1, 3, 7]);
  assert.equal(CLAIM_LIFETIME_DEFAULT, 1);
  assert.deepEqual([...TOKEN_LIFETIME_OPTIONS], [1, 3, 7, 14, 30]);
  assert.equal(TOKEN_LIFETIME_DEFAULT, 3);
});

test("admin calls use the admin namespace and bodies; public calls send no Authorization header", async () => {
  authTokenStore.setTokens("access-token", "refresh-token");
  const calls: Array<{ path: string; method: string; body?: unknown; auth: string | null }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    calls.push({
      path: url.pathname + url.search,
      method: init?.method || "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: headers.get("Authorization"),
    });
    if (url.pathname.endsWith("/claims/redeem/")) {
      return json({ credential: TOKEN, client: { name: "Dr. Maria Reef", organization: "Independent researcher", scopes: ["mpas:read"], token_prefix: "ba9876543210", expires_at: "2026-11-12T00:00:00Z" } });
    }
    if (url.pathname.endsWith("/requests/") && url.pathname.includes("/public/")) {
      return json({ status: "received", reference: "4f9c2b1e-0000-4000-8000-000000000001", status_code: `ppcs_0123456789ab_${"Q".repeat(43)}` }, 201);
    }
    if (/\/(approve|reject|reissue-claim)\/$/.test(url.pathname)) {
      return json({ request: requestDto({ status: "approved" }), email_sent: true });
    }
    if (url.pathname.endsWith("/request-1/")) return json(requestDto());
    return json({ count: 1, next: null, previous: null, results: [requestDto()] });
  }) as typeof fetch;

  const list = await listResearchAccessRequests({ page: 2, pageSize: 10, status: "pending", search: "maria" });
  assert.equal(list.results[0].claim.state, "none");
  assert.equal((await getResearchAccessRequest("request-1")).organization, null);
  const approved = await approveResearchAccessRequest("request-1", {
    grantedScopes: ["mpas:read"], claimLifetimeDays: 3, tokenLifetimeDays: 7, adminNote: "  fine  ",
  });
  assert.equal(approved.emailSent, true);
  await approveResearchAccessRequest("request-1", { grantedScopes: ["mpas:read"], claimLifetimeDays: 1, tokenLifetimeDays: 3, adminNote: "   " });
  await rejectResearchAccessRequest("request-1", "Out of scope");
  await reissueResearchClaim("request-1");
  const submitted = await submitResearchAccessRequest({ requesterName: "Dr. Maria Reef", requesterEmail: "maria@example.invalid", organization: "  ", purpose: "Reef study", requestedScopes: ["mpas:read"] });
  assert.equal(submitted.reference, "4f9c2b1e-0000-4000-8000-000000000001");
  assert.match(submitted.statusCode, /^ppcs_0123456789ab_/);
  const redeemed = await redeemResearchClaim(CLAIM);
  assert.equal(redeemed.credential, TOKEN);

  assert.deepEqual(calls.map(({ path, method }) => [path, method]), [
    ["/api/v1/admin/research-access-requests/?page=2&page_size=10&status=pending&search=maria", "GET"],
    ["/api/v1/admin/research-access-requests/request-1/", "GET"],
    ["/api/v1/admin/research-access-requests/request-1/approve/", "POST"],
    ["/api/v1/admin/research-access-requests/request-1/approve/", "POST"],
    ["/api/v1/admin/research-access-requests/request-1/reject/", "POST"],
    ["/api/v1/admin/research-access-requests/request-1/reissue-claim/", "POST"],
    ["/api/v1/public/research-access/requests/", "POST"],
    ["/api/v1/public/research-access/claims/redeem/", "POST"],
  ]);
  assert.deepEqual(calls[2].body, { granted_scopes: ["mpas:read"], claim_lifetime_days: 3, token_lifetime_days: 7, admin_note: "fine" });
  assert.deepEqual(calls[3].body, { granted_scopes: ["mpas:read"], claim_lifetime_days: 1, token_lifetime_days: 3 }, "blank note is omitted");
  assert.deepEqual(calls[4].body, { admin_note: "Out of scope" });
  assert.equal((calls[6].body as { organization: unknown }).organization, null, "blank organization is sent as null");
  assert.deepEqual(calls[7].body, { claim: CLAIM });
  // Anonymous endpoints never send the Admin token; admin endpoints do.
  assert.equal(calls[6].auth, null);
  assert.equal(calls[7].auth, null);
  assert.ok(calls.slice(0, 6).every((call) => call.auth === "Bearer access-token"));
  // The claim secret and API token are never in a URL and never persisted.
  assert.ok(calls.every(({ path }) => !path.includes("ppcc_") && !path.includes("ppcr_")));
  assert.equal([...storageValues.values()].some((value) => value.includes("ppc")), false);
});

test("admin payloads carrying secrets, hashes or unknown values are rejected", () => {
  assert.throws(() => mapResearchAccessRequest(requestDto({ claim_hash: "a".repeat(64) })));
  assert.throws(() => mapResearchAccessRequest(requestDto({ claim_prefix: "0123456789ab" })));
  // Forbidden keys are rejected at ANY depth, and secret-shaped values in STRUCTURAL fields.
  assert.throws(() => mapResearchAccessRequest(requestDto({ status_hash: "a".repeat(64) })));
  assert.throws(() => mapResearchAccessRequest(requestDto({ claim: { state: "none", expires_at: null, claimed_at: null, invalidated_at: null, claims_issued: 0, secret: "x" } })));
  assert.throws(() => mapResearchAccessRequest(requestDto({ credential: { client_id: CLAIM, token_prefix: "ba9876543210", scopes: ["mpas:read"], effective_status: "active", expires_at: null, last_used_at: null } })));
  assert.throws(() => mapResearchAccessRequest(requestDto({ status: "approved", granted_scopes: ["mpas:read"], submitted_at: TOKEN })));
  assert.throws(() => mapResearchAccessRequest(requestDto({ items: [{ id: "i1", scope: "mpas:read", target_kind: "mpa", target_mode: "all", assisted_description: null, decision: "pending", resolution_note: null, targets: [], status_code: "x" }] })));
  assert.throws(() => mapResearchAccessRequest(requestDto({ requested_scopes: ["mpas:write"] })));
  assert.throws(() => mapResearchAccessRequest(requestDto({ status: "maybe" })));
  assert.throws(() => mapResearchAccessRequest(requestDto({ claim: { state: "weird", expires_at: null, claimed_at: null, invalidated_at: null, claims_issued: 0 } })));
  const claimed = mapResearchAccessRequest(requestDto({
    status: "approved",
    granted_scopes: ["mpas:read"],
    claim: { state: "claimed", expires_at: "2026-11-10T00:00:00Z", claimed_at: "2026-11-09T01:00:00Z", invalidated_at: null, claims_issued: 2 },
    credential: { client_id: "c1", token_prefix: "ba9876543210", scopes: ["mpas:read"], effective_status: "active", expires_at: null, last_used_at: null },
  }));
  assert.equal(claimed.claim.state, "claimed");
  assert.equal(claimed.credential?.tokenPrefix, "ba9876543210");
});

test("ordinary researcher or Admin text that merely looks like a token is accepted as text (Phase 2C-E)", () => {
  // People can type anything: a pasted example token, an id-like string, unusual characters, very long text.
  const tokenLike = `Please compare with dataset ppcr_0123456789ab_${"x".repeat(43)} from our earlier study <b>bold</b> & "quotes"`;
  const mapped = mapResearchAccessRequest(requestDto({
    purpose: tokenLike,
    requester_name: `ppcs_0123456789ab_ name`,
    organization: `ppcc_0123456789ab_ institute`,
    admin_note: `note ${CLAIM}`,
    items: [{
      id: "i1", scope: "ordinances:read", target_kind: "ordinance", target_mode: "assisted",
      assisted_description: `${"Very long description ".repeat(40)} ${TOKEN}`, decision: "pending", resolution_note: null,
      targets: [{ id: "t1", label: `ppcr_0123456789ab_ named reef`, origin: "researcher", currently_available: true }],
    }],
  }));
  assert.equal(mapped.purpose, tokenLike);
  assert.equal(mapped.items?.[0].assistedDescription?.includes(TOKEN), true);
  assert.equal(mapped.items?.[0].targets[0].label, "ppcr_0123456789ab_ named reef");
});

test("claim redemption failures surface the generic server message only", async () => {
  globalThis.fetch = (async () => json({ detail: "Invalid or expired claim.", code: "claim_invalid" }, 400)) as typeof fetch;
  await assert.rejects(redeemResearchClaim(CLAIM), /Invalid or expired claim\./);
  globalThis.fetch = (async () => json({ credential: "not-a-token", client: {} })) as typeof fetch;
  await assert.rejects(redeemResearchClaim(CLAIM), /invalid response/);
});

test("status lookup (Phase 2C-F): anonymous POST body only, strict mapping, one generic not-found", async () => {
  authTokenStore.setTokens("access-token", "refresh-token");
  const CODE = `ppcs_0123456789ab_${"Q".repeat(43)}`;
  const REF = "4f9c2b1e-0000-4000-8000-000000000001";
  const calls: Array<{ path: string; body: unknown; auth: string | null }> = [];
  let answer: Response = json({});
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: new Headers(init?.headers).get("Authorization") });
    return answer.clone();
  }) as typeof fetch;

  answer = json({
    status: "approved", submitted_at: "2026-11-19T00:00:00Z", reviewed_at: "2026-11-19T02:00:00Z",
    items: [{ scope: "mpas:read", target_mode: "assisted", decision: "approved" }, { scope: "ordinances:read", target_mode: "all", decision: "rejected" }],
    confirmation: "pending", claimed: false, access: "awaiting_confirmation", next_step: "Approved. Open the claim link.",
  });
  const result = await lookupResearchRequestStatus(`  ${REF} `, ` ${CODE}\n`);
  assert.deepEqual(result, {
    status: "approved", submittedAt: "2026-11-19T00:00:00Z", reviewedAt: "2026-11-19T02:00:00Z",
    items: [{ scope: "mpas:read", targetMode: "assisted", decision: "approved" }, { scope: "ordinances:read", targetMode: "all", decision: "rejected" }],
    confirmation: "pending", claimed: false, access: "awaiting_confirmation", nextStep: "Approved. Open the claim link.",
  });
  assert.deepEqual(calls[0], { path: "/api/v1/public/research-access/requests/status/", body: { reference: REF, status_code: CODE }, auth: null });

  answer = json({ detail: "Not found." }, 404);
  await assert.rejects(lookupResearchRequestStatus(REF, CODE), (error: unknown) => error instanceof ResearchStatusNotFoundError && !error.message.includes(CODE));
  answer = json({ detail: "Request was throttled." }, 429);
  await assert.rejects(lookupResearchRequestStatus(REF, CODE), (error: unknown) => error instanceof ApiError && error.status === 429);
  for (const bad of [
    { status: "approved" },
    { status: "pending", submitted_at: "x", reviewed_at: null, items: [], confirmation: null, claimed: false, next_step: "" },
    { status: "pending", submitted_at: "x", reviewed_at: null, items: [], confirmation: null, claimed: false, access: "usable-forever", next_step: "" },
    { status: "weird", submitted_at: "x", reviewed_at: null, items: [], confirmation: null, claimed: false, next_step: "" },
    { status: "pending", submitted_at: "x", reviewed_at: null, items: [{ scope: "raw-incidents:read", target_mode: "all", decision: "pending" }], confirmation: null, claimed: false, next_step: "" },
    { status: "pending", submitted_at: "x", reviewed_at: null, items: [], confirmation: null, claimed: false, next_step: "", admin_note: "x", status_hash: "y" },
  ]) {
    answer = json(bad);
    await assert.rejects(lookupResearchRequestStatus(REF, CODE), (error: unknown) => error instanceof ApiError && error.code === "INVALID_RESEARCH_STATUS_RESPONSE", JSON.stringify(bad));
  }
  assert.ok(calls.every(({ path, auth }) => !path.includes("ppcs_") && auth === null), "never in a URL, never with the Admin token");
  assert.equal([...storageValues.values()].some((value) => value.includes("ppcs_")), false);
});
