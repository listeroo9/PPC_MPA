import assert from "node:assert/strict";
import test from "node:test";
import {
  correctOrdinance,
  createOrdinanceAggregate,
  createOrdinanceLegalLayer,
  deleteOrdinance,
  forceDeleteOrdinance,
  getOrdinance,
  listOrdinanceRelationships,
  listOrdinanceRules,
  listOrdinances,
} from "./ordinances.ts";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function summary(id: string) {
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

function detail(id: string) {
  return {
    ...summary(id),
    summary: null,
    source_reference: null,
    retired_at: null,
    retirement_reason: null,
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-01-02T00:00:00Z",
    linked_mpas: [],
    relationship_summary: { incoming: 0, outgoing: 0 },
    legal_resolution: {},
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
        results: [summary("1")],
      })
      : jsonResponse({
        count: 2,
        next: null,
        previous: "http://127.0.0.1:8000/api/v1/ordinances/?page=1",
        results: [summary("2")],
      });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await listOrdinances({ search: "reef", legal_status: "active" });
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
    ...detail("ordinance-1"),
    date_roles: [
      { date_role: "adoption", date_value: "2007-04-16" },
      { date_role: "approval", date_value: "2007-05-21" },
    ],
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

  const result = await getOrdinance("ordinance-1");
  assert.equal(result.linkedMpas[0].mpa.name, "Lacson Reef Marine Sanctuary");
  assert.deepEqual(result.dateRoles, [
    { role: "adoption", value: "2007-04-16" },
    { role: "approval", value: "2007-05-21" },
  ]);
  assert.equal(result.legalResolution["mpa-1"].state, "amended");
  assert.equal(result.legalResolution["mpa-1"].latestAmendmentContext?.ordinanceId, "amendment-1");
});

test("relationship and rule reads preserve direction, component scope, and Phase 1 fields", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    if (String(input).includes("/relationships/")) {
      return jsonResponse({
        count: 1,
        next: null,
        previous: null,
        results: [{
          relationship_id: "relationship-1",
          direction: "outgoing",
          relationship_type: "amends",
          source_ordinance: { ordinance_id: "ordinance-1", ordinance_number: "ORD-1", title: "Ordinance 1" },
          target_ordinance: { ordinance_id: "ordinance-2", ordinance_number: "ORD-2", title: "Ordinance 2" },
          effective_date: null,
          note: null,
        }],
      });
    }
    return jsonResponse({
      count: 3,
      next: null,
      previous: null,
      results: [{
        rule_id: "rule-1",
        rule_type: "permitted",
        rule_label: "Snorkeling",
        description: "Snorkeling is allowed.",
        scope_type: "component",
        scope: null,
        spatial_component_id: "component-1",
        component: { component_id: "component-1", name: "Reef Zone", status: "active" },
        icon_key: "snorkeling",
        penalty_amount: null,
        penalty_currency: null,
        section_reference: null,
      }, {
        rule_id: "rule-2",
        rule_type: "penalty",
        rule_label: "First offense",
        description: "Fine applies.",
        scope_type: "entire_mpa",
        scope: null,
        spatial_component_id: null,
        component: null,
        icon_key: null,
        penalty_amount: "1000.00",
        penalty_currency: "PHP",
        section_reference: null,
      }, {
        rule_id: "rule-3",
        rule_type: "prohibited",
        rule_label: null,
        description: "Anchoring is prohibited.",
        scope_type: "entire_mpa",
        scope: null,
        spatial_component_id: null,
        component: null,
        icon_key: null,
        penalty_amount: null,
        penalty_currency: null,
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
  assert.equal(rules[0].label, "Snorkeling");
  assert.equal(rules[0].spatialComponentId, "component-1");
  assert.equal(rules[1].label, "First offense");
  assert.equal(rules[1].penaltyAmount, "1000.00");
  assert.equal(rules[1].penaltyCurrency, "PHP");
  assert.equal(rules[2].label, null);
  assert.equal(rules[2].penaltyAmount, null);
  assert.equal(rules[2].penaltyCurrency, null);
});

test("aggregate create and legal-layer operations use their dedicated endpoint contracts", async (t) => {
  const originalFetch = globalThis.fetch;
  const requests: { url: string; method: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = async (input, init) => {
    requests.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });

    return jsonResponse(detail(`saved-${requests.length}`));
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await createOrdinanceAggregate({
    metadata: {
      number: "12-2025",
      title: "Fishing rules",
      issuingBody: "Council",
      dateEnacted: null,
      effectivityDate: null,
    },
    dateRoles: [
      { role: "adoption", value: "2025-01-01" },
      { role: "approval", value: "2025-02-01" },
    ],
    mpaAssociations: [{ mpaId: "mpa-1", relationshipScope: "primary", isPrimary: true }],
    rules: [{
      type: "penalty",
      label: "First offense",
      description: "Fine applies.",
      scopeType: "entire_mpa",
      penaltyAmount: "1000.00",
      penaltyCurrency: "PHP",
    }],
  });
  await createOrdinanceLegalLayer("old-1", "amendments", {
    metadata: { number: "13-2025", title: "Amendment", issuingBody: "Council" },
    dateRoles: [{ role: "adoption", value: "2025-02-01" }],
    effectiveDate: "2025-02-01",
    relationshipNote: "Updates permitted activity.",
  });

  assert.deepEqual(requests.map(({ method, url }) => [method, new URL(url).pathname]), [
    ["POST", "/api/v1/ordinances/"],
    ["POST", "/api/v1/ordinances/old-1/amendments/"],
  ]);
  assert.deepEqual(requests[0].body, {
    metadata: {
      ordinance_number: "12-2025",
      title: "Fishing rules",
      issuing_body: "Council",
      summary: null,
      date_enacted: null,
      effectivity_date: null,
      source_reference: null,
    },
    date_roles: [
      { date_role: "adoption", date_value: "2025-01-01" },
      { date_role: "approval", date_value: "2025-02-01" },
    ],
    mpa_associations: [{ mpa_id: "mpa-1", relationship_scope: "primary", is_primary: true }],
    rules: [{
      rule_type: "penalty",
      rule_label: "First offense",
      description: "Fine applies.",
      scope_type: "entire_mpa",
      scope: null,
      spatial_component_id: null,
      icon_key: null,
      penalty_amount: "1000.00",
      penalty_currency: "PHP",
    }],
  });
  assert.equal(requests[1].body.effective_date, "2025-02-01");
  assert.equal(requests[1].body.relationship_note, "Updates permitted activity.");
  assert.equal(
    (requests[1].body.metadata as Record<string, unknown>).effectivity_date,
    null,
  );
  assert.deepEqual(requests[1].body.date_roles, [
    { date_role: "adoption", date_value: "2025-02-01" },
  ]);
  assert.equal("legal_status" in requests[0].body, false);
});

test("Ordinance deletion sends the current password and administrative reason", async (t) => {
  const originalFetch = globalThis.fetch;
  let requestUrl = "";
  let request: RequestInit | undefined;
  globalThis.fetch = async (input, init) => {
    requestUrl = String(input);
    request = init;
    return new Response(null, { status: 204 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await deleteOrdinance("ordinance-1", "current-secret", "duplicate", "canonical-1");

  assert.equal(new URL(requestUrl).pathname, "/api/v1/ordinances/ordinance-1/delete/");
  assert.equal(request?.method, "DELETE");
  assert.deepEqual(JSON.parse(String(request?.body)), {
    current_password: "current-secret",
    reason: "duplicate",
    merge_into_ordinance_id: "canonical-1",
  });
});

test("force deletion sends the dedicated Admin-only endpoint and confirmation payload", async (t) => {
  const originalFetch = globalThis.fetch;
  const requests: { method: string; url: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = async (input, init) => {
    requests.push({
      method: init?.method ?? "GET",
      url: String(input),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    return new Response(null, { status: 204 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await forceDeleteOrdinance("ordinance-1", "current-secret", "test");

  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "DELETE");
  assert.equal(new URL(requests[0].url).pathname, "/api/v1/ordinances/ordinance-1/force-delete/");
  assert.deepEqual(requests[0].body, {
    current_password: "current-secret",
    reason: "test",
    confirm_force_delete: true,
  });
});

test("same-instrument correction sends reason, source, and changed fields only", async (t) => {
  const originalFetch = globalThis.fetch;
  let request: { url: string; method: string; body: Record<string, unknown> } | undefined;
  globalThis.fetch = async (input, init) => {
    request = {
      url: String(input),
      method: init?.method ?? "GET",
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    };
    return jsonResponse(detail("ordinance-1"));
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await correctOrdinance("ordinance-1", {
    correctionReason: "Corrected transcription.",
    sourceReference: "Certified council copy",
    metadata: { title: "Corrected title" },
    rules: [{ ruleId: "rule-1", label: "New label" }],
  });
  assert.equal(new URL(request!.url).pathname, "/api/v1/ordinances/ordinance-1/corrections/");
  assert.equal(request!.method, "PATCH");
  assert.deepEqual(request!.body, {
    correction_reason: "Corrected transcription.",
    source_reference: "Certified council copy",
    metadata: { title: "Corrected title" },
    rules: [{ rule_id: "rule-1", rule_label: "New label" }],
  });
});
