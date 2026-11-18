import assert from "node:assert/strict";
import test from "node:test";
import { approvalNotificationTarget, isApprovalDecision } from "./notificationNavigation.ts";

test("Staff decision notifications open that request in their own request tracking", () => {
  assert.deepEqual(approvalNotificationTarget({ type: "approval_approved", requestId: "r-1" }, "staff"), { kind: "request", requestId: "r-1" });
  assert.deepEqual(approvalNotificationTarget({ type: "approval_rejected", requestId: "r-2" }, "staff"), { kind: "request", requestId: "r-2" });
});

test("a decision notification without a request link is reported as unavailable, never as opened", () => {
  const target = approvalNotificationTarget({ type: "approval_approved", requestId: null }, "staff");
  assert.equal(target?.kind, "unavailable");
});

test("Admins go to Admin Approvals, and Staff are never sent to the Administrator queue", () => {
  assert.deepEqual(approvalNotificationTarget({ type: "approval_submitted", requestId: "r-1" }, "admin"), { kind: "route", path: "/dashboard/admin-approvals" });
  assert.deepEqual(approvalNotificationTarget({ type: "approval_approved", requestId: "r-1" }, "admin"), { kind: "route", path: "/dashboard/admin-approvals" });
  assert.equal(approvalNotificationTarget({ type: "approval_submitted", requestId: "r-1" }, "staff")?.kind, "unavailable");
});

test("non-approval notifications are left to their existing destinations", () => {
  assert.equal(approvalNotificationTarget({ type: "field_incident_submitted", requestId: null }, "staff"), null);
  assert.equal(approvalNotificationTarget({ type: "meat_assessment_returned", requestId: null }, "staff"), null);
  assert.equal(isApprovalDecision({ type: "approval_approved" }), true);
  assert.equal(isApprovalDecision({ type: "approval_submitted" }), false);
});
