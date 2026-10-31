import assert from "node:assert/strict";
import test from "node:test";
import type { MPA } from "../data/mockData";
import type { MpaBoundaryRequest } from "../contexts/MpaContext";
import type { PendingRequest } from "../contexts/DataContext";
import {
  filterApprovalRequests,
  getApprovalRequests,
  getPendingApprovalCount,
  getPendingApprovalRequests,
  getPendingBoundaryRequests,
  getPendingOrdinanceRequests,
} from "./approvalRequests.ts";

function pendingRequest(
  id: string,
  category?: string,
  status: PendingRequest["status"] = "pending",
): PendingRequest {
  return {
    id,
    action: "create",
    data: { title: id, ...(category ? { category } : {}) },
    status,
    submittedBy: "staff-1",
    submittedByName: "Staff User",
    submittedAt: "2026-10-29T10:00:00.000Z",
  };
}

function boundaryRequest(
  id: string,
  status: MpaBoundaryRequest["status"] = "pending",
): MpaBoundaryRequest {
  return {
    id,
    action: "update",
    mpa: {
      id: "mpa-1",
      name: "Test MPA",
      type: "core",
      ordinanceNumber: "Ordinance 1",
      dateEstablished: "2020-01-01",
      area: 10,
      coordinates: [],
      barangay: "Test Barangay",
      status: "active",
      ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
    } satisfies MPA,
    status,
    submittedBy: "staff-1",
    submittedByName: "Staff User",
    submittedAt: "2026-10-29T11:00:00.000Z",
  };
}

test("sidebar, Quick Stats, Admin KPI, and list share two pending requests", () => {
  const pendingRequests = [
    pendingRequest("req-1", "Wildlife Protection"),
    pendingRequest("req-2"),
  ];
  const boundaryRequests: MpaBoundaryRequest[] = [];
  const canonicalPending = getPendingApprovalRequests(
    pendingRequests,
    boundaryRequests,
  );
  const sidebarCount = getPendingApprovalCount(pendingRequests, boundaryRequests);
  const quickStatsCount = getPendingApprovalCount(pendingRequests, boundaryRequests);
  const adminTotal = canonicalPending.length;
  const visibleRequests = filterApprovalRequests(canonicalPending, "pending", "all", "");

  assert.equal(sidebarCount, 2);
  assert.equal(quickStatsCount, 2);
  assert.equal(adminTotal, 2);
  assert.equal(visibleRequests.length, 2);
  assert.equal(getPendingBoundaryRequests(pendingRequests, boundaryRequests).length, 0);
  assert.equal(getPendingOrdinanceRequests(pendingRequests, boundaryRequests).length, 0);
  assert.deepEqual(
    canonicalPending.map((item) => item.request.id).sort(),
    ["req-1", "req-2"],
  );
});

test("boundary and ordinance KPIs are subsets of the total pending request list", () => {
  const pendingRequests = [pendingRequest("ordinance-1", "ordinance")];
  const boundaryRequests = [boundaryRequest("boundary-1")];
  const list = getPendingApprovalRequests(pendingRequests, boundaryRequests);

  assert.equal(getPendingApprovalCount(pendingRequests, boundaryRequests), 2);
  assert.equal(list.length, 2);
  assert.equal(getPendingBoundaryRequests(pendingRequests, boundaryRequests).length, 1);
  assert.equal(getPendingOrdinanceRequests(pendingRequests, boundaryRequests).length, 1);
});

test("other pending request types remain in the total and the all-types list", () => {
  const items = getPendingApprovalRequests(
    [pendingRequest("general-1", "staff-data"), pendingRequest("ordinance-1", "ordinance")],
    [boundaryRequest("boundary-1")],
  );

  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map((item) => item.kind).sort(),
    ["data", "mpa", "ordinance"],
  );
});

test("status and type filtering operate on the canonical collection", () => {
  const pendingRequests = [
    pendingRequest("ordinance-1", "ordinance"),
    pendingRequest("general-1", "staff-data"),
    pendingRequest("ordinance-done", "ordinance", "approved"),
  ];
  const boundaryRequests = [boundaryRequest("boundary-1")];
  const allPending = getPendingApprovalRequests(pendingRequests, boundaryRequests);

  assert.equal(allPending.length, 3);
  assert.equal(filterApprovalRequests(allPending, "pending", "all", "").length, 3);
  assert.equal(filterApprovalRequests(allPending, "pending", "ordinance", "").length, 1);
  assert.equal(filterApprovalRequests(allPending, "pending", "data", "").length, 1);
  assert.equal(filterApprovalRequests(allPending, "pending", "all", "general").length, 1);
  assert.equal(filterApprovalRequests(allPending, "pending", "all", "").length, 3);
  assert.equal(
    getPendingApprovalRequests(
      pendingRequests.map((item) =>
        item.id === "ordinance-1" ? { ...item, status: "rejected" } : item,
      ),
      boundaryRequests,
    ).length,
    2,
  );
});

test("decision updates reduce the sidebar count, Admin list, and category KPI", () => {
  const pendingRequests = [pendingRequest("ordinance-1", "ordinance")];
  const boundaryRequests = [boundaryRequest("boundary-1")];
  assert.equal(getPendingApprovalCount(pendingRequests, boundaryRequests), 2);

  const approvedBoundary = boundaryRequests.map((item) => ({
    ...item,
    status: "approved" as const,
  }));
  const afterDecision = getPendingApprovalRequests(
    pendingRequests,
    approvedBoundary,
  );

  assert.equal(getPendingApprovalCount(pendingRequests, approvedBoundary), 1);
  assert.equal(afterDecision.length, 1);
  assert.equal(getPendingBoundaryRequests(pendingRequests, approvedBoundary).length, 0);
  assert.equal(getPendingOrdinanceRequests(pendingRequests, approvedBoundary).length, 1);
});

test("completed requests are excluded and empty pending state stays empty", () => {
  const pendingRequests = [
    pendingRequest("approved-1", "ordinance", "approved"),
    pendingRequest("rejected-1", "staff-data", "rejected"),
  ];

  assert.equal(getPendingApprovalCount(pendingRequests, []), 0);
  assert.deepEqual(getPendingApprovalRequests(pendingRequests, []), []);
  assert.deepEqual(getApprovalRequests([], []), []);
});

test("overlapping sources with the same request ID are shown once", () => {
  const id = "shared-request-id";
  const items = getApprovalRequests(
    [pendingRequest(id, "staff-data")],
    [boundaryRequest(id)],
  );

  assert.equal(items.length, 1);
});
