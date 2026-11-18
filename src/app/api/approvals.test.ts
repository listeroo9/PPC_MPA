import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "./errors.ts";
import {
  approveApprovalRequest,
  getApprovalRequest,
  listApprovalRequests,
  rejectApprovalRequest,
  submitApprovalRequest,
} from "./approvals.ts";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function requestDto(overrides: Record<string, unknown> = {}) {
  return {
    approval_request_id: "request-1",
    request_type: "mpa_boundary",
    action: "update",
    status: "pending",
    requester_id: "staff-1",
    requester_name: "Staff Member",
    reviewer_id: null,
    reviewer_name: null,
    target_mpa_id: "mpa-1",
    target_mpa_name: "Lacson Reef Marine Sanctuary",
    target_spatial_component_id: "component-1",
    target_component_name: "Reef component",
    target_boundary_version_id: "boundary-1",
    target_boundary: {
      status: "pending",
      verification_status: "unreviewed",
      effective_date: null,
      declared_area_ha: "12.5",
      coordinate_source: {
        coordinateSourceType: "geographic-ddm",
        epsgCode: "4326",
        datum: "WGS84",
        verification: "verified",
      },
      calculated_area_ha: 12.75,
    },
    target_ordinance_id: null,
    result_mpa_id: null,
    result_spatial_component_id: null,
    result_boundary_version_id: null,
    result_ordinance_id: null,
    reason: "Updated boundary survey",
    rejection_reason: null,
    decision_note: null,
    submitted_at: "2026-10-29T08:00:00Z",
    reviewed_at: null,
    ...overrides,
  };
}

test("approval list follows backend pages and preserves backend order without frontend identity filters", async (t) => {
  const originalFetch = globalThis.fetch;
  const urls: URL[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    urls.push(url);
    if (url.searchParams.get("page") === "1") {
      return response({
        count: 2,
        next: "http://127.0.0.1:8000/api/v1/approvals/?page=2",
        previous: null,
        results: [requestDto()],
      });
    }
    return response({
      count: 2,
      next: null,
      previous: "http://127.0.0.1:8000/api/v1/approvals/?page=1",
      results: [requestDto({
        approval_request_id: "request-2",
        request_type: "mpa",
        action: "archive",
        target_spatial_component_id: null,
        target_component_name: null,
        target_boundary_version_id: null,
        target_boundary: null,
      })],
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await listApprovalRequests();

  assert.deepEqual(result.results.map((item) => item.id), ["request-1", "request-2"]);
  assert.equal(urls.length, 2);
  for (const url of urls) assert.equal(url.pathname, "/api/v1/approvals/");
  assert.equal(urls[0].searchParams.has("requester_id"), false);
  assert.equal(result.results[0].requesterName, "Staff Member");
  assert.equal(result.results[1].requestType, "mpa");
});

test("approval detail exposes backend payload, previous snapshot, and boundary geometry", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response({
    ...requestDto({
      target_boundary: {
        status: "pending",
        verification_status: "unreviewed",
        effective_date: "2026-10-01",
        declared_area_ha: "12.5000",
        coordinate_source: {
          coordinateSourceType: "geographic-ddm",
          epsgCode: "4326",
          datum: "WGS84",
          verification: "verified",
        },
        calculated_area_ha: 12.75,
        geometry: { type: "MultiPolygon", coordinates: [] },
      },
    }),
    proposed_payload: {},
    previous_snapshot: { status: "current", declared_area_ha: "10.0000" },
    approved_snapshot: null,
  });
  t.after(() => { globalThis.fetch = originalFetch; });

  const detail = await getApprovalRequest("request-1");

  assert.deepEqual(detail.proposedPayload, {});
  assert.deepEqual(detail.previousSnapshot, { status: "current", declared_area_ha: "10.0000" });
  assert.equal((detail.targetBoundary?.geometry as { type: string }).type, "MultiPolygon");
  assert.equal(detail.targetBoundary?.calculatedAreaHa, 12.75);
  assert.equal(
    (detail.targetBoundary?.coordinateSource as { coordinateSourceType: string }).coordinateSourceType,
    "geographic-ddm",
  );
});

test("supported submissions send only typed target metadata and unsupported actions fail before network access", async (t) => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; body: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({
      url: String(input),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return response(requestDto());
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await submitApprovalRequest({
    request_type: "mpa_boundary",
    action: "update",
    target_mpa_id: "mpa-1",
    target_spatial_component_id: "component-1",
    target_boundary_version_id: "boundary-1",
    reason: "Survey update",
  });
  await assert.rejects(
    submitApprovalRequest({
      request_type: "mpa",
      action: "update",
      target_mpa_id: "mpa-1",
    } as never),
    (error: unknown) => error instanceof ApiError && error.code === "UNSUPPORTED_APPROVAL_OPERATION",
  );

  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.endsWith("/api/v1/approvals/"));
  assert.deepEqual(calls[0].body, {
    request_type: "mpa_boundary",
    action: "update",
    target_mpa_id: "mpa-1",
    target_spatial_component_id: "component-1",
    target_boundary_version_id: "boundary-1",
    reason: "Survey update",
  });
});

test("approve and reject use backend decision endpoints and surface stale conflicts", async (t) => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = async (input, init) => {
    urls.push(String(input));
    if (String(input).endsWith("/reject/")) {
      return response({ code: "approval_request_finalized", detail: "Only a pending request can be decided." }, 409);
    }
    return response(requestDto({ status: "approved", reviewer_id: "admin-1", reviewer_name: "Admin" }));
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await approveApprovalRequest("request-1", { source_checked: true });
  assert.equal(result.status, "approved");
  await assert.rejects(
    rejectApprovalRequest("request-1", "Duplicate decision"),
    (error: unknown) => error instanceof ApiError && error.status === 409,
  );
  assert.ok(urls[0].endsWith("/approvals/request-1/approve/"));
  assert.ok(urls[1].endsWith("/approvals/request-1/reject/"));
});

test("a pending ordinance legal lifecycle request (amend, replace, repeal) does not make the approvals list fail validation", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response({
    count: 3, next: null, previous: null,
    results: ["amend", "replace", "repeal"].map((action, index) => requestDto({
      approval_request_id: `legal-${index}`, request_type: "ordinance", action, target_ordinance_id: "ord-1",
      target_mpa_id: null, target_spatial_component_id: null, target_boundary_version_id: null, target_boundary: null,
    })),
  });
  t.after(() => { globalThis.fetch = originalFetch; });

  const result = await listApprovalRequests();
  assert.deepEqual(result.results.map((item) => item.action), ["amend", "replace", "repeal"]);
  assert.equal(result.results[0].targetOrdinanceId, "ord-1");
});

test("legal lifecycle proposals go to /approvals/ with the target ordinance, and a missing target is refused before any request", async (t) => {
  const originalFetch = globalThis.fetch;
  const sent: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = async (input, init) => {
    sent.push({ url: new URL(String(input)).pathname, method: String(init?.method ?? "GET"), body: JSON.parse(String(init?.body ?? "{}")) });
    return response(requestDto({ approval_request_id: "legal-1", request_type: "ordinance", action: "replace", target_ordinance_id: "ord-1" }), 201);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const payload = { metadata: { ordinance_number: "N-1", title: "New", issuing_body: "Council", source_reference: "Ord. 12-2024" }, effective_date: "2024-01-01" };
  for (const action of ["amend", "replace", "repeal"] as const) {
    await submitApprovalRequest({ request_type: "ordinance", action, target_ordinance_id: "ord-1", proposed_payload: payload });
  }
  assert.deepEqual(sent.map((item) => [item.method, item.url, item.body.action, item.body.target_ordinance_id]), [
    ["POST", "/api/v1/approvals/", "amend", "ord-1"],
    ["POST", "/api/v1/approvals/", "replace", "ord-1"],
    ["POST", "/api/v1/approvals/", "repeal", "ord-1"],
  ]);
  const before = sent.length;
  await assert.rejects(
    () => submitApprovalRequest({ request_type: "ordinance", action: "repeal", target_ordinance_id: "", proposed_payload: payload }),
    (error: unknown) => error instanceof ApiError && error.code === "INVALID_APPROVAL_TARGET",
  );
  assert.equal(sent.length, before, "nothing is sent without a target");
});
