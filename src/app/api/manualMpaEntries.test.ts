import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import type { MPA } from "../data/mockData.ts";
import { createManualMpaEntry } from "./manualMpaEntries.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("manual MPA create sends legal dates, roles, ecosystem data, and no internal Ordinance UUID", async () => {
  let requestUrl = "";
  let request: RequestInit | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestUrl = String(input);
    request = init;
    return new Response(JSON.stringify({
      mpa_id: "mpa-1",
      ordinance_id: "ordinance-1",
      component_ids: { "component-client-key": "component-1" },
    }), { status: 201, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  const mpa: MPA = {
    id: "client-mpa",
    name: "Sanctuary",
    type: "marine sanctuary",
    ordinanceNumber: "345",
    dateEstablished: " 2007-04-16 ",
    area: Number.NaN,
    coordinates: [],
    barangay: "Tanabag",
    status: "active",
    ecosystems: { mangrove: Number.NaN, seagrass: Number.NaN, coralReef: 20 },
    ecosystemsProtected: ["Coral reef"],
    shortName: "Lacson Reef",
    sitio: "Tanabag",
    municipality: "Puerto Princesa City",
    province: "Palawan",
    declaredAreaHa: 500,
    spatialComponents: [{
      id: "component-client-key",
      mpaId: "client-mpa",
      name: "Lacson Reef I",
      componentType: "sanctuary",
      displayOrder: 0,
      geometry: {
        type: "MultiPolygon",
        polygons: [{
          exterior: [[118, 9], [118.01, 9], [118.01, 9.01], [118, 9.01], [118, 9]],
        }],
      },
    }],
    ordinanceDetails: {
      ordinanceNumber: "345",
      title: "Lacson Reef Marine Sanctuary",
      issuingBody: "City Council",
      relatedLegalBasis: "Ordinance 345",
      adoptionDate: "2007-04-16",
      approvalDate: "2007-05-21",
      permittedActivities: [{
        id: "permitted-1",
        name: "Subsistence fishing",
        description: "As provided by law.",
      }],
      prohibitedActivities: [],
      restrictions: [],
      penalties: [],
    },
  };

  const result = await createManualMpaEntry(mpa, ["component-client-key"]);
  const payload = JSON.parse(String(request?.body)) as Record<string, unknown>;
  const ordinance = payload.ordinance as Record<string, unknown>;
  const components = payload.components as Array<Record<string, unknown>>;
  const rules = payload.rules as Array<Record<string, unknown>>;

  assert.equal(new URL(requestUrl).pathname, "/api/v1/manual-mpa-entries/");
  assert.equal(request?.method, "POST");
  assert.equal(result.mpaId, "mpa-1");
  assert.equal(result.ordinanceId, "ordinance-1");
  assert.equal(payload.adoption_date, "2007-04-16");
  assert.equal(payload.approval_date, "2007-05-21");
  assert.equal((payload.mpa as Record<string, unknown>).date_established, "2007-04-16", "the documented establishment date is sent, trimmed");
  assert.equal(ordinance.ordinance_number, "345");
  assert.equal("ordinance_id" in ordinance, false);
  assert.equal(components[0].component_type, "sanctuary");
  assert.equal(components[0].geometry && typeof components[0].geometry, "object");
  assert.equal(components[0].apply_immediately, true);
  assert.equal(rules[0].rule_type, "permitted");
  assert.deepEqual(payload.ecosystems, [{
    ecosystem_type: "coral-reef",
    area_value: 20,
    area_unit: "hectares",
  }]);
});

test("manual MPA create permits optional blank areas, rules, dates, and boundary rows", async () => {
  let request: RequestInit | undefined;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    request = init;
    return new Response(JSON.stringify({
      mpa_id: "mpa-2",
      ordinance_id: "ordinance-2",
      component_ids: { "component-client-key": "component-2" },
    }), { status: 201, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  const mpa: MPA = {
    id: "client-mpa",
    name: "Minimum MPA",
    type: "locally-managed",
    ordinanceNumber: "MIN-1",
    dateEstablished: "",
    area: Number.NaN,
    coordinates: [],
    barangay: "Unknown",
    status: "active",
    ecosystems: { mangrove: Number.NaN, seagrass: Number.NaN, coralReef: Number.NaN },
    ecosystemsProtected: [],
    spatialComponents: [{
      id: "component-client-key",
      mpaId: "client-mpa",
      name: "Main reserve",
      componentType: "reserve",
      displayOrder: 0,
      geometry: { type: "MultiPolygon", polygons: [] },
    }],
    ordinanceDetails: {
      ordinanceNumber: "MIN-1",
      title: "Minimum Ordinance",
      issuingBody: "City Council",
      permittedActivities: [],
      prohibitedActivities: [],
      restrictions: [],
      penalties: [],
    },
  };
  await createManualMpaEntry(mpa);

  const payload = JSON.parse(String(request?.body)) as {
    mpa: Record<string, unknown>;
    adoption_date: string | null;
    approval_date: string | null;
    components: Array<{ geometry: unknown; coordinate_source: unknown; apply_immediately: boolean }>;
    ecosystems: unknown[];
    rules: unknown[];
  };
  assert.equal(payload.adoption_date, null);
  assert.equal(payload.approval_date, null);
  assert.equal("date_established" in payload.mpa, true, "the field is always present");
  assert.equal(payload.mpa.date_established, null, "a blank establishment date is sent as null, never as another date");
  assert.equal(payload.components[0].geometry, null);
  assert.equal(payload.components[0].coordinate_source, null);
  assert.equal(payload.components[0].apply_immediately, false);
  assert.deepEqual(payload.ecosystems, []);
  assert.deepEqual(payload.rules, []);
});

test("manual MPA create sends explicit existing-Ordinance selection without changing legal metadata", async () => {
  let request: RequestInit | undefined;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    request = init;
    return new Response(JSON.stringify({
      mpa_id: "mpa-3",
      ordinance_id: "registered-ordinance",
      component_ids: {},
    }), { status: 201, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const mpa: MPA = {
    id: "client-mpa",
    name: "Linked MPA",
    type: "locally-managed",
    ordinanceNumber: "345",
    dateEstablished: "",
    area: Number.NaN,
    coordinates: [],
    barangay: "Unknown",
    status: "active",
    ecosystems: { mangrove: Number.NaN, seagrass: Number.NaN, coralReef: Number.NaN },
    ecosystemsProtected: [],
    spatialComponents: [],
    ordinanceDetails: {
      ordinanceId: "registered-ordinance",
      ordinanceNumber: "345",
      title: "Existing legal title",
      issuingBody: "City Council",
      confirmDistinctInstrument: false,
      permittedActivities: [],
      prohibitedActivities: [],
      restrictions: [],
      penalties: [],
    },
  };

  await createManualMpaEntry(mpa);

  const payload = JSON.parse(String(request?.body)) as {
    ordinance: Record<string, unknown>;
  };
  assert.equal(payload.ordinance.existing_ordinance_id, "registered-ordinance");
  assert.equal(payload.ordinance.confirm_distinct_instrument, false);
});
