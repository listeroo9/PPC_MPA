import assert from "node:assert/strict";
import test from "node:test";
import { hasRolePermission } from "./authorization.ts";

test("backend Admin role grants both Admin and Staff frontend route access", () => {
  assert.equal(hasRolePermission("admin", "admin"), true);
  assert.equal(hasRolePermission("admin", "staff"), true);
});

test("backend Staff role is barred from Admin-only routes but can use Staff routes", () => {
  assert.equal(hasRolePermission("staff", "admin"), false);
  assert.equal(hasRolePermission("staff", "staff"), true);
});

test("unauthenticated users have no protected route permissions", () => {
  assert.equal(hasRolePermission(undefined, "admin"), false);
  assert.equal(hasRolePermission(undefined, "staff"), false);
});
