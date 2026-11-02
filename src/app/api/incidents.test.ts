import assert from "node:assert/strict";
import test from "node:test";
import {
  createFieldIncidentDraft,
  listFieldIncidents,
  listPublicIncidentSummaries,
  submitFieldIncident,
} from "./incidents.ts";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function incidentDto(overrides: Record<string, unknown> = {}) {
  return {
    incident_id: "incident-1",
    mpa_id: null,
    mpa_name: null,
    reported_by_id: "staff-1",
    reported_by_name: "Staff",
    violation_type: null,
    severity: null,
    priority: null,
    status: "Open",
    review_status: "draft",
    reviewed_by_id: null,
    reviewed_by_name: null,
    reviewed_at: null,
    review_feedback: null,
    suspects: null,
    evidence_description: null,
    location_description: null,
    raw_location_text: null,
    latitude: null,
    longitude: null,
    notes: null,
    occurred_at: null,
    report_source: null,
    source_description: null,
    location_certainty: null,
    incident_narrative: null,
    immediate_action: null,
    immediate_response_required: false,
    reported_at: "2026-10-31T10:00:00Z",
    created_at: "2026-10-31T10:00:00Z",
    updated_at: "2026-10-31T10:00:00Z",
    analysis: {
      summary: "Field incident recorded.",
      recommended_action: "Review field details and assign a coordinated patrol response.",
      suggested_severity: "Low",
      priority_level: "LOW",
      detected_risk_factors: [],
    },
    ...overrides,
  };
}

test("incomplete incident drafts are sent with only supplied reporting fields", async (t) => {
  const originalFetch = globalThis.fetch;
  let requestBody: unknown;
  globalThis.fetch = async (_input, init) => {
    requestBody = JSON.parse(String(init?.body));
    return response(incidentDto());
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const incident = await createFieldIncidentDraft({
    locationDescription: "Near the reef marker",
    rawLocationText: "At the second buoy",
  });

  assert.equal(incident.reviewStatus, "draft");
  assert.equal(incident.latitude, null);
  assert.deepEqual(requestBody, {
    location_description: "Near the reef marker",
    raw_location_text: "At the second buoy",
  });
});

test("submission returns backend validation details without fallback behavior", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response({
    code: "domain_validation_error",
    detail: "Incident narrative is required.",
  }, 400);
  t.after(() => { globalThis.fetch = originalFetch; });

  await assert.rejects(submitFieldIncident("incident-1"), (error: unknown) =>
    error instanceof Error && error.message.includes("Incident narrative is required."));
});

test("incident list sends retained server filters and parses pagination metadata", async (t) => {
  const originalFetch = globalThis.fetch;
  const requested = { url: null as URL | null };
  globalThis.fetch = async (input) => {
    requested.url = new URL(String(input));
    return response({ count: 53, next: "?page=3", previous: "?page=1", results: [] });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await listFieldIncidents({
    page: 2,
    pageSize: 25,
    search: "reef",
    status: "Open",
    reviewStatus: "pending_review",
    mpaId: "mpa-1",
  });

  assert.equal(result.count, 53);
  assert.equal(result.next, "?page=3");
  assert.equal(result.previous, "?page=1");
  assert.equal(requested.url?.searchParams.get("page"), "2");
  assert.equal(requested.url?.searchParams.get("page_size"), "25");
  assert.equal(requested.url?.searchParams.get("search"), "reef");
  assert.equal(requested.url?.searchParams.get("status"), "Open");
  assert.equal(requested.url?.searchParams.get("review_status"), "pending_review");
  assert.equal(requested.url?.searchParams.get("mpa_id"), "mpa-1");
});

test("incident list preserves API errors", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response({ detail: "Incident service unavailable." }, 503);
  t.after(() => { globalThis.fetch = originalFetch; });

  await assert.rejects(listFieldIncidents(), /Incident service unavailable/);
});

test("public incident summaries remain sanitized and use unauthenticated reads", async (t) => {
  const originalFetch = globalThis.fetch;
  let authorization: string | null = null;
  globalThis.fetch = async (_input, init) => {
    authorization = new Headers(init?.headers).get("Authorization");
    return response({
      mpas: [{
        mpa_id: "mpa-1",
        mpa_name: "Reef",
        active_count: 1,
        resolved_count: 0,
        total_approved_count: 1,
        incidents: [{
          incident_id: "opaque-1",
          mpa_id: "mpa-1",
          mpa_name: "Reef",
          violation_type: "Illegal fishing",
          severity: "High",
          status: "Open",
          occurred_on: null,
          reported_on: "2026-10-31",
          general_location: "General area within Reef",
        }],
      }],
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const summaries = await listPublicIncidentSummaries();

  assert.equal(authorization, null);
  assert.equal(summaries[0].activeCount, 1);
  assert.deepEqual(Object.keys(summaries[0].incidents[0]).sort(), [
    "generalLocation",
    "id",
    "mpaId",
    "mpaName",
    "occurredOn",
    "reportedOn",
    "severity",
    "status",
    "violationType",
  ]);
});
