import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../api/errors.ts";
import {
  accountOperationMessage,
  adminTargetNeedsAuthority,
  createNeedsAuthority,
  emergencyRecoveryMessage,
  isAuthorityCode,
  updateNeedsAuthority,
  type AuthorityTarget,
} from "./adminAuthority.ts";

const admin: AuthorityTarget = { userId: "admin-2", email: "Other@Example.test", role: "admin", status: "active" };
const staff: AuthorityTarget = { userId: "staff-1", email: "staff@example.test", role: "staff", status: "active" };
const same = (target: AuthorityTarget) => ({ email: target.email, role: target.role, status: target.status });

test("creating an Admin needs authority; creating Staff does not", () => {
  assert.equal(createNeedsAuthority("admin"), true);
  assert.equal(createNeedsAuthority("staff"), false);
});

test("Staff management is unchanged: no authority for Staff edits except promotion", () => {
  assert.equal(updateNeedsAuthority(staff, same(staff), "me"), false);
  assert.equal(updateNeedsAuthority(staff, { ...same(staff), email: "new@example.test" }, "me"), false);
  assert.equal(updateNeedsAuthority(staff, { ...same(staff), status: "suspended" }, "me"), false);
  assert.equal(updateNeedsAuthority(staff, { ...same(staff), role: "admin" }, "me"), true, "promoting Staff to Admin");
  assert.equal(adminTargetNeedsAuthority(staff, "me"), false, "Staff reset / delete");
});

test("changing another Admin's email, role or status needs authority; unchanged or cosmetic edits do not", () => {
  assert.equal(updateNeedsAuthority(admin, same(admin), "me"), false, "nothing changed (display name only)");
  assert.equal(updateNeedsAuthority(admin, { ...same(admin), email: " other@example.test " }, "me"), false, "same email ignoring case and spaces");
  assert.equal(updateNeedsAuthority(admin, { ...same(admin), email: "changed@example.test" }, "me"), true);
  assert.equal(updateNeedsAuthority(admin, { ...same(admin), role: "staff" }, "me"), true, "demotion");
  assert.equal(updateNeedsAuthority(admin, { ...same(admin), status: "inactive" }, "me"), true);
});

test("your own account never asks for authority (the backend refuses or treats it as self-service)", () => {
  assert.equal(updateNeedsAuthority(admin, { ...same(admin), status: "inactive" }, "admin-2"), false);
  assert.equal(adminTargetNeedsAuthority(admin, "admin-2"), false);
});

test("resetting or deleting another Admin needs authority", () => {
  assert.equal(adminTargetNeedsAuthority(admin, "me"), true);
});

test("authority codes are exactly six digits", () => {
  assert.equal(isAuthorityCode("123456"), true);
  assert.equal(isAuthorityCode(" 123456 "), true);
  for (const bad of ["", "12345", "1234567", "12a456"]) assert.equal(isAuthorityCode(bad), false, bad);
});

test("403 authority refusals explain what to do; other errors keep their backend message", () => {
  const forbidden = (code: string) => new ApiError("x", { status: 403, code: "HTTP_403", details: { detail: "x", code } });
  assert.match(accountOperationMessage(forbidden("protected_authority_required")), /Ask a Protected Authority holder/);
  assert.match(accountOperationMessage(forbidden("protected_authority_verification_failed")), /password or authenticator code wasn't accepted/);
  assert.equal(accountOperationMessage(new ApiError("An account with this email already exists.", { status: 400, code: "HTTP_400" })), "An account with this email already exists.");
  assert.equal(accountOperationMessage(new ApiError("You do not have permission to perform this action.", { status: 403, code: "HTTP_403" })), "You do not have permission to perform this action.");
  assert.equal(accountOperationMessage(new Error("boom")), "Something went wrong. Please try again.");
});

test("emergency recovery explains a missing recovery key and otherwise reuses the normal messages", () => {
  const unavailable = new ApiError("Emergency recovery is unavailable.", { status: 400, code: "HTTP_400" });
  assert.match(emergencyRecoveryMessage(unavailable), /isn't set up on this system.*recovery key.*Contact the system owner/);
  const refused = new ApiError("x", { status: 403, code: "HTTP_403", details: { code: "protected_authority_required" } });
  assert.match(emergencyRecoveryMessage(refused), /Ask a Protected Authority holder/);
  const invalid = new ApiError("Emergency recovery credentials are invalid.", { status: 400, code: "HTTP_400" });
  assert.equal(emergencyRecoveryMessage(invalid), "Emergency recovery credentials are invalid.");
});
