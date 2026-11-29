import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { getPublicMpaOrdinance, mapPublicMpaOrdinance } from "./publicOrdinance.ts";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const rule = (extra: Record<string, unknown> = {}) => ({
  id: "r1", type: "prohibited", label: "Fishing", description: "No fishing.", icon_key: "no_fishing.png", scope_type: "entire_mpa",
  component_id: null, component_name: null, penalty_amount: null, penalty_currency: null, ...extra,
});
const instrument = (extra: Record<string, unknown> = {}) => ({
  number: "1", title: "T", issuing_body: "City Council", legal_status: "active", date_enacted: null, effectivity_date: null, dates: [{ role: "adoption", date: "2020-01-01" }], rules: [rule()], ...extra,
});
const current = { state: "current", ordinance: instrument(), amendment: null };

test("reads the anonymous endpoint without a session token and maps the projection", async () => {
  let url = "";
  let authorization: string | null = "unset";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    url = String(input);
    authorization = new Headers(init?.headers).get("Authorization");
    return new Response(JSON.stringify(current), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const result = await getPublicMpaOrdinance("mpa-1");
  assert.equal(new URL(url).pathname, "/api/v1/public/mpas/mpa-1/ordinance/");
  assert.equal(authorization, null);
  assert.equal(result.ordinance!.rules[0].iconKey, "no_fishing.png");
  assert.deepEqual(result.ordinance!.dates, [{ role: "adoption", date: "2020-01-01" }]);
});

test("withheld states carry no instrument; amended carries both", () => {
  for (const state of ["none", "repealed", "replaced", "undetermined", "not_disclosed"]) {
    assert.equal(mapPublicMpaOrdinance({ state, ordinance: null, amendment: null }).state, state);
  }
  assert.equal(mapPublicMpaOrdinance({ state: "amended", ordinance: instrument(), amendment: instrument({ number: "2" }) }).amendment!.number, "2");
});

test("a malformed or inconsistent response is refused, never shown as 'no ordinance'", () => {
  const broken: unknown[] = [
    null, [], {}, { ...current, state: "active" }, { state: "current", ordinance: null, amendment: null }, { ...current, state: "none" },
    { ...current, state: "amended" }, { ...current, amendment: instrument() }, { ...current, ordinance: instrument({ rules: null }) },
    { ...current, ordinance: instrument({ rules: [rule({ type: "management" })] }) }, { ...current, ordinance: instrument({ rules: [rule({ scope_type: "component" })] }) },
    { ...current, ordinance: instrument({ rules: [rule({ penalty_amount: 500 })] }) },
  ];
  for (const value of broken) assert.throws(() => mapPublicMpaOrdinance(value), { code: "INVALID_PUBLIC_ORDINANCE" }, JSON.stringify(value));
});
