import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  RESEARCH_SCOPES,
  RESEARCH_SCOPE_DETAILS,
  createResearchApiClient,
  getResearchApiClient,
  listResearchApiAccessLogs,
  listResearchApiClients,
  mapResearchApiClient,
  revokeResearchApiClient,
  rotateResearchApiClient,
} from "./researchClients.ts";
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

const CREDENTIAL = `ppcr_0123456789ab_${"A".repeat(43)}`;

export function clientDto(overrides: Record<string, unknown> = {}) {
  return {
    id: "client-1",
    name: "PSU Marine Biology Research Team",
    organization: "Palawan State University",
    contact_email: "lab@example.invalid",
    purpose: "Reef study",
    status: "active",
    effective_status: "active",
    token_prefix: "0123456789ab",
    scopes: ["mpas:read", "spatial:read"],
    created_at: "2026-11-01T00:00:00Z",
    created_by: { id: "admin-1", display_name: "Admin One" },
    expires_at: null,
    last_used_at: null,
    revoked_at: null,
    revoked_by: null,
    revocation_reason: null,
    rotated_from_client_id: null,
    rotated_to_client_id: null,
    ...overrides,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("scope catalogue is read-only and has human labels", () => {
  assert.deepEqual([...RESEARCH_SCOPES], ["mpas:read", "spatial:read", "ordinances:read", "ecosystems:read", "effectiveness:read", "incident-stats:read"]);
  assert.ok(RESEARCH_SCOPES.every((scope) => scope.endsWith(":read")));
  assert.equal(RESEARCH_SCOPE_DETAILS["mpas:read"].label, "MPA records");
  assert.equal(RESEARCH_SCOPE_DETAILS["effectiveness:read"].label, "Effectiveness assessments");
  assert.match(RESEARCH_SCOPE_DETAILS["ecosystems:read"].availability, /Available: verified ecosystem records only/);
  assert.equal(RESEARCH_SCOPE_DETAILS["incident-stats:read"].label, "Incident statistics");
  assert.equal(RESEARCH_SCOPE_DETAILS["incident-stats:read"].description, "Aggregated yearly MPA incident statistics only. Does not grant access to individual field incident reports.");
  assert.match(RESEARCH_SCOPE_DETAILS["incident-stats:read"].availability, /aggregated statistics endpoint only/);
  for (const scope of RESEARCH_SCOPES) assert.match(RESEARCH_SCOPE_DETAILS[scope].availability, /^Available:/, scope);
});

test("management API uses the Admin namespace, never /research/", async () => {
  authTokenStore.setTokens("access-token", "refresh-token");
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method || "GET";
    calls.push({ path: url.pathname + url.search, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.pathname.endsWith("/access-logs/")) {
      return json({ count: 1, next: null, previous: null, results: [{
        id: "log-1", requested_at: "2026-11-02T00:00:00Z", method: "GET", path: "/api/v1/research/x/",
        status_code: 200, scope: "mpas:read", result_count: 3, ip_address: "10.0.0.1", user_agent: "QGIS",
      }] });
    }
    if (url.pathname.endsWith("/rotate/")) {
      return json({ client: clientDto({ id: "client-2", rotated_from_client_id: "client-1" }), previous_client: clientDto({ status: "revoked", effective_status: "revoked" }), credential: CREDENTIAL }, 201);
    }
    if (url.pathname.endsWith("/revoke/")) return json(clientDto({ status: "revoked", effective_status: "revoked" }));
    if (method === "POST") return json({ client: clientDto(), credential: CREDENTIAL }, 201);
    if (url.pathname.endsWith("/client-1/")) return json(clientDto());
    return json({ count: 1, next: null, previous: null, results: [clientDto()] });
  }) as typeof fetch;

  const list = await listResearchApiClients({ page: 2, pageSize: 10 });
  assert.equal(list.results[0].effectiveStatus, "active");
  assert.equal((await getResearchApiClient("client-1")).name, "PSU Marine Biology Research Team");
  const created = await createResearchApiClient({
    name: "Lab", organization: "Uni", contactEmail: "lab@example.invalid", purpose: "Study",
    scopes: ["mpas:read"], expiresAt: null,
  });
  assert.equal(created.credential, CREDENTIAL);
  assert.equal((await revokeResearchApiClient("client-1", "Done")).effectiveStatus, "revoked");
  const rotated = await rotateResearchApiClient("client-1");
  assert.equal(rotated.previousClient?.status, "revoked");
  assert.equal(rotated.client.rotatedFromClientId, "client-1");
  const logs = await listResearchApiAccessLogs("client-1");
  assert.equal(logs.results[0].statusCode, 200);

  assert.deepEqual(calls.map(({ path, method }) => [path, method]), [
    ["/api/v1/admin/research-api-clients/?page=2&page_size=10", "GET"],
    ["/api/v1/admin/research-api-clients/client-1/", "GET"],
    ["/api/v1/admin/research-api-clients/", "POST"],
    ["/api/v1/admin/research-api-clients/client-1/revoke/", "POST"],
    ["/api/v1/admin/research-api-clients/client-1/rotate/", "POST"],
    ["/api/v1/admin/research-api-clients/client-1/access-logs/", "GET"],
  ]);
  assert.deepEqual(calls[2].body, {
    name: "Lab", organization: "Uni", contact_email: "lab@example.invalid", purpose: "Study",
    scopes: ["mpas:read"], expires_at: null,
  });
  assert.deepEqual(calls[3].body, { reason: "Done" });
  assert.ok(calls.every(({ path }) => !path.includes("/research/") && !path.includes("ppcr_")));
  // The API layer never stores the credential anywhere.
  assert.equal([...storageValues.values()].some((value) => value.includes("ppcr_")), false);
});

test("list/detail data carrying secret material or unknown scopes is rejected", () => {
  assert.throws(() => mapResearchApiClient(clientDto({ token_hash: "a".repeat(64) })));
  assert.throws(() => mapResearchApiClient(clientDto({ credential: CREDENTIAL })));
  assert.throws(() => mapResearchApiClient(clientDto({ scopes: ["mpas:write"] })));
  assert.throws(() => mapResearchApiClient(clientDto({ effective_status: "suspended" })));
  assert.equal(mapResearchApiClient(clientDto({ effective_status: "expired" })).effectiveStatus, "expired");
});

test("API errors surface the server detail without leaking internals", async () => {
  authTokenStore.setTokens("access-token", "refresh-token");
  globalThis.fetch = (async () => json({ detail: "This Research API credential is already revoked.", code: "research_client_state_conflict" }, 409)) as typeof fetch;
  await assert.rejects(revokeResearchApiClient("client-1", "again"), /already revoked/);
  globalThis.fetch = (async () => json({ client: clientDto(), credential: "not-a-credential" }, 201)) as typeof fetch;
  await assert.rejects(rotateResearchApiClient("client-1"), /invalid Research API client data/);
});
