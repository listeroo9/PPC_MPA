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
} from "./researchRequests.ts";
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
    if (url.pathname.endsWith("/requests/") && url.pathname.includes("/public/")) return json({ status: "received" }, 201);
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
  await submitResearchAccessRequest({ requesterName: "Dr. Maria Reef", requesterEmail: "maria@example.invalid", organization: "  ", purpose: "Reef study", requestedScopes: ["mpas:read"] });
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
  assert.throws(() => mapResearchAccessRequest(requestDto({ admin_note: `leak ${CLAIM}` })));
  assert.throws(() => mapResearchAccessRequest(requestDto({ purpose: TOKEN })));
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

test("claim redemption failures surface the generic server message only", async () => {
  globalThis.fetch = (async () => json({ detail: "Invalid or expired claim.", code: "claim_invalid" }, 400)) as typeof fetch;
  await assert.rejects(redeemResearchClaim(CLAIM), /Invalid or expired claim\./);
  globalThis.fetch = (async () => json({ credential: "not-a-token", client: {} })) as typeof fetch;
  await assert.rejects(redeemResearchClaim(CLAIM), /invalid response/);
});
