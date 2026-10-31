import assert from "node:assert/strict";
import test from "node:test";
import type { MpaBoundaryRequest } from "../contexts/MpaContext";
import type { PendingRequest } from "../contexts/DataContext";
import { getStaffRequestsForUser } from "./staffRequestTracking.ts";

const pendingRequest = (overrides: Partial<PendingRequest> & Pick<PendingRequest, "id">): PendingRequest => {
  const { id, ...rest } = overrides;
  return {
    id,
    action: "create",
    data: { title: id, category: "data" },
    status: "pending",
    submittedBy: "staff-1",
    submittedByName: "Staff User",
    submittedAt: "2026-10-28T08:00:00.000Z",
    ...rest,
  };
};

const boundaryRequest = (overrides: Partial<MpaBoundaryRequest> & Pick<MpaBoundaryRequest, "id">): MpaBoundaryRequest => {
  const { id, ...rest } = overrides;
  return {
    id,
    action: "update",
    mpa: {
      id: `mpa-${id}`,
      name: "Test MPA",
      type: "core",
      ordinanceNumber: "",
      dateEstablished: "",
      area: 0,
      coordinates: [],
      barangay: "Test",
      status: "active",
      ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
    },
    status: "pending",
    submittedBy: "staff-1",
    submittedByName: "Staff User",
    submittedAt: "2026-10-28T09:00:00.000Z",
    ...rest,
  };
};

test("staff request tracking merges DataContext and MPA boundary requests across statuses", () => {
  const requests = getStaffRequestsForUser(
    [
      pendingRequest({ id: "data-pending", submittedAt: "2026-10-28T08:00:00.000Z" }),
      pendingRequest({ id: "data-rejected", status: "rejected", submittedAt: "2026-10-28T07:00:00.000Z" }),
    ],
    [
      boundaryRequest({ id: "mpa-pending", submittedAt: "2026-10-28T09:00:00.000Z" }),
      boundaryRequest({ id: "mpa-approved", status: "approved", submittedAt: "2026-10-28T08:30:00.000Z" }),
      boundaryRequest({ id: "mpa-rejected", status: "rejected", rejectionReason: "Needs correction", submittedAt: "2026-10-28T06:00:00.000Z" }),
      boundaryRequest({ id: "other-user", submittedBy: "staff-2" }),
    ],
    "staff-1",
  );

  assert.deepEqual(requests.map((request) => request.id), [
    "mpa-pending",
    "mpa-approved",
    "data-pending",
    "data-rejected",
    "mpa-rejected",
  ]);
  assert.equal(requests.find((request) => request.id === "mpa-rejected")?.rejectionReason, "Needs correction");
});

test("an overlapping request ID is presented once, using the boundary request projection", () => {
  const requests = getStaffRequestsForUser(
    [pendingRequest({ id: "shared-id" })],
    [boundaryRequest({ id: "shared-id", status: "approved" })],
    "staff-1",
  );

  assert.equal(requests.length, 1);
  assert.equal(requests[0].status, "approved");
  assert.equal("mpa" in requests[0], true);
});
