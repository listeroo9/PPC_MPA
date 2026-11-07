import assert from "node:assert/strict";
import test from "node:test";
import type { ApprovalRequestSummary } from "../api/approvals.ts";
import {
  canDecideApprovalRequest,
  filterApprovalRequests,
  getPendingApprovalCount,
  getPendingApprovalCountByType,
  getPendingApprovalRequests,
} from "./approvalSelectors.ts";

test("Admin decision controls do not depend on whether the Admin submitted the request", () => {
  const pendingBoundary = {
    requestType: "mpa_boundary",
    action: "update",
    status: "pending",
  } as const;

  assert.equal(canDecideApprovalRequest(pendingBoundary, true), true);
  assert.equal(canDecideApprovalRequest(pendingBoundary, false), false);
  assert.equal(canDecideApprovalRequest({ ...pendingBoundary, status: "approved" }, true), false);
  assert.equal(canDecideApprovalRequest({ ...pendingBoundary, action: "delete" }, true), false);
});

function request(
  id: string,
  requestType: ApprovalRequestSummary["requestType"],
  status: ApprovalRequestSummary["status"] = "pending",
): ApprovalRequestSummary {
  return {
    id,
    requestType,
    action: requestType === "mpa_boundary" ? "update" : requestType === "mpa" ? "archive" : "retire",
    status,
    requesterId: `staff-${id}`,
    requesterName: `Staff ${id}`,
    reviewerId: null,
    reviewerName: null,
    targetMpaId: `mpa-${id}`,
    targetMpaName: `MPA ${id}`,
    targetSpatialComponentId: requestType === "mpa_boundary" ? `component-${id}` : null,
    targetComponentName: requestType === "mpa_boundary" ? `Component ${id}` : null,
    targetBoundaryVersionId: requestType === "mpa_boundary" ? `boundary-${id}` : null,
    targetBoundary: null,
    targetOrdinanceId: requestType === "ordinance" ? `ordinance-${id}` : null,
    resultMpaId: null,
    resultSpatialComponentId: null,
    resultBoundaryVersionId: null,
    resultOrdinanceId: null,
    reason: null,
    rejectionReason: null,
    decisionNote: null,
    submittedAt: "2026-10-29T08:00:00Z",
    reviewedAt: null,
  };
}

test("pending totals and workflow KPIs use the same pending request set", () => {
  const requests = [
    request("boundary-1", "mpa_boundary"),
    request("ordinance-1", "ordinance"),
    request("archive-1", "mpa", "approved"),
  ];

  assert.equal(getPendingApprovalCount(requests), 2);
  assert.equal(getPendingApprovalCountByType(requests, "mpa_boundary"), 1);
  assert.equal(getPendingApprovalCountByType(requests, "ordinance"), 1);
  assert.deepEqual(getPendingApprovalRequests(requests).map((item) => item.id), ["boundary-1", "ordinance-1"]);
});

test("default pending filter shows all pending workflow types; type filters narrow and restore the list", () => {
  const requests = [
    request("boundary-1", "mpa_boundary"),
    request("archive-1", "mpa"),
    request("retire-1", "mpa_component"),
    request("ordinance-1", "ordinance"),
    request("done-1", "mpa", "rejected"),
  ];

  assert.deepEqual(filterApprovalRequests(requests, "pending", "all", "").map((item) => item.id), [
    "boundary-1", "archive-1", "retire-1", "ordinance-1",
  ]);
  assert.deepEqual(filterApprovalRequests(requests, "pending", "mpa", "").map((item) => item.id), ["archive-1"]);
  assert.deepEqual(filterApprovalRequests(requests, "pending", "all", "").map((item) => item.id), [
    "boundary-1", "archive-1", "retire-1", "ordinance-1",
  ]);
});

test("decision status changes immediately remove requests from pending KPIs and views", () => {
  const requests = [
    request("boundary-1", "mpa_boundary", "approved"),
    request("archive-1", "mpa"),
    request("retire-1", "mpa_component", "rejected"),
  ];

  assert.equal(getPendingApprovalCount(requests), 1);
  assert.equal(getPendingApprovalCountByType(requests, "mpa_boundary"), 0);
  assert.deepEqual(filterApprovalRequests(requests, "pending", "all", "").map((item) => item.id), ["archive-1"]);
});

test("an empty pending collection produces zero counts and an empty pending list", () => {
  assert.equal(getPendingApprovalCount([]), 0);
  assert.equal(getPendingApprovalCountByType([], "mpa_boundary"), 0);
  assert.deepEqual(filterApprovalRequests([], "pending", "all", ""), []);
});
