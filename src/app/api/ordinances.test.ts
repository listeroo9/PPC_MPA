import assert from "node:assert/strict";
import test from "node:test";
import {
  createOrdinance,
  getOrdinance,
  listOrdinanceRelationships,
  listOrdinanceRules,
  listOrdinances,
  updateOrdinance,
} from "./ordinances.ts";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function ordinance(id: string) {
  return {
    ordinance_id: id,
    ordinance_number: `ORD-${id}`,
    title: `Ordinance ${id}`,
    issuing_body: "Sangguniang Panlungsod",
    legal_status: "active",
    lifecycle_status: "active",
    date_enacted: null,
    effectivity_date: null,
  };
}

test("ordinance listing preserves the API base path, filters, and collects every page", async (t) => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    requestedUrls.push(url);
    const page = new URL(url).searchParams.get("page");
    return page === "1"
      ? jsonResponse({
        count: 2,
        next: "http://127.0.0.1:8000/api/v1/ordinances/?page=2",
        previous: null,
        results: [ordinance("1")],
      })
      : jsonResponse({
        count: 2,
        next: null,
        previous: "http://127.0.0.1:8000/api/v1/ordinances/?page=1",
        results: [ordinance("2")],
      });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await listOrdinances({ search: "reef", legal_status: "active" });

  assert.equal(result.count, 2);
  assert.deepEqual(result.results.map(({ id }) => id), ["1", "2"]);
  assert.equal(requestedUrls.length, 2);
  for (const [index, requestedUrl] of requestedUrls.entries()) {
    const url = new URL(requestedUrl);
    assert.equal(url.pathname, "/api/v1/ordinances/");
    assert.equal(url.searchParams.get("search"), "reef");
    assert.equal(url.searchParams.get("legal_status"), "active");
    assert.equal(url.searchParams.get("page"), String(index + 1));
  }
});

test("ordinance detail maps backend association and per-MPA resolution", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({
    ...ordinance("ordinance-1"),
    summary: null,
    retired_at: null,
    retirement_reason: null,
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-01-02T00:00:00Z",
    linked_mpas: [{
      mpa: {
        mpa_id: "mpa-1",
        name: "Lacson Reef Marine Sanctuary",
        status: "active",
        archived_at: null,
      },
      relationship_scope: "entire_mpa",
      is_primary: true,
    }],
    relationship_summary: { incoming: 0, outgoing: 1 },
    legal_resolution: {
      "mpa-1": {
        state: "amended",
        current_ordinance_id: "ordinance-1",
        latest_amendment_context: {
          ordinance_id: "amendment-1",
          relationship_id: "relationship-1",
        },
        candidate_ordinance_ids: [],
      },
    },
  });

  t.after(() => { globalThis.fetch = originalFetch; });

  const detail = await getOrdinance("ordinance-1");

  assert.equal(detail.linkedMpas[0].mpa.name, "Lacson Reef Marine Sanctuary");
  assert.equal(detail.legalResolution["mpa-1"].state, "amended");
  assert.equal(detail.legalResolution["mpa-1"].latestAmendmentContext?.ordinanceId, "amendment-1");
});

test("ordinance create and update send backend metadata and preserve legal/lifecycle separation", async (t) => {
  const originalFetch = globalThis.fetch;
  const requests: { url: string; method: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = async (input, init) => {
    requests.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    const legalStatus = requests.length === 1 ? "repealed" : "amended";
    return jsonResponse({
      ...ordinance("ordinance-write-1"),
      legal_status: legalStatus,
      lifecycle_status: "active",
      summary: "Declared protected area",
      source_reference: "Municipal archive, Book 3",
      retired_at: null,
      retirement_reason: null,
      created_at: "2025-01-01T00:00:00Z",
      updated_at: "2025-01-02T00:00:00Z",
      linked_mpas: [],
      relationship_summary: { incoming: 0, outgoing: 0 },
      legal_resolution: {},
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const created = await createOrdinance({
    number: "345",
    title: "Lacson Reef Marine Sanctuary",
    issuingBody: "Municipal Council",
    legalStatus: "repealed",
    summary: "Declared protected area",
    dateEnacted: "2025-01-01",
    effectivityDate: null,
    sourceReference: "Municipal archive, Book 3",
  });
  const updated = await updateOrdinance("ordinance-write-1", {
    legalStatus: "amended",
  });

  assert.equal(created.legalStatus, "repealed");
  assert.equal(created.lifecycleStatus, "active");
  assert.equal(created.sourceReference, "Municipal archive, Book 3");
  assert.equal(updated.legalStatus, "amended");
  assert.equal(updated.lifecycleStatus, "active");
  assert.deepEqual(requests.map(({ method, url }) => [method, new URL(url).pathname]), [
    ["POST", "/api/v1/ordinances/"],
    ["PATCH", "/api/v1/ordinances/ordinance-write-1/"],
  ]);
  assert.deepEqual(requests[0].body, {
    ordinance_number: "345",
    title: "Lacson Reef Marine Sanctuary",
    issuing_body: "Municipal Council",
    legal_status: "repealed",
    summary: "Declared protected area",
    date_enacted: "2025-01-01",
    effectivity_date: null,
    source_reference: "Municipal archive, Book 3",
  });
  assert.deepEqual(requests[1].body, { legal_status: "amended" });
});

test("relationship and rule reads preserve direction and exact component scope", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/relationships/")) {
      return jsonResponse({
        count: 1,
        next: null,
        previous: null,
        results: [{
          relationship_id: "relationship-1",
          direction: "outgoing",
          relationship_type: "amends",
          source_ordinance: {
            ordinance_id: "ordinance-1",
            ordinance_number: "ORD-1",
            title: "Ordinance 1",
          },
          target_ordinance: {
            ordinance_id: "ordinance-2",
            ordinance_number: "ORD-2",
            title: "Ordinance 2",
          },
          effective_date: null,
          note: null,
        }],
      });
    }
    return jsonResponse({
      count: 1,
      next: null,
      previous: null,
      results: [{
        rule_id: "rule-1",
        rule_type: "permitted",
        description: "Snorkeling",
        scope_type: "component",
        scope: null,
        spatial_component_id: "component-1",
        component: { component_id: "component-1", name: "Reef Zone", status: "active" },
        icon_key: "snorkeling",
        section_reference: null,
      }],
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const relationships = await listOrdinanceRelationships("ordinance-1");
  const rules = await listOrdinanceRules("ordinance-1", "component-1");

  assert.equal(relationships[0].direction, "outgoing");
  assert.equal(relationships[0].sourceOrdinance.id, "ordinance-1");
  assert.equal(relationships[0].targetOrdinance.id, "ordinance-2");
  assert.equal(rules[0].scopeType, "component");
  assert.equal(rules[0].spatialComponentId, "component-1");
  assert.equal(rules[0].component?.name, "Reef Zone");
});
