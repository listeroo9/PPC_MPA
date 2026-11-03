import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  changeMyPassword,
  changeUserRole,
  changeUserStatus,
  canEmergencyRecoverAdmin,
  createUser,
  emergencyRecoverAdmin,
  getMyProfile,
  getUser,
  listUsers,
  permanentlyDeleteUser,
  resetUserPassword,
  updateMyProfile,
  updateUser,
} from "./identity.ts";
import { authTokenStore } from "./tokenStore.ts";

const storageValues = new Map<string, string>();
const storage = {
  getItem: (key: string) => storageValues.get(key) ?? null,
  setItem: (key: string, value: string) => { storageValues.set(key, value); },
  removeItem: (key: string) => { storageValues.delete(key); },
};

Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: { sessionStorage: storage },
});

const defaultFetch = globalThis.fetch;

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  authTokenStore.clearTokens();
  storageValues.clear();
  globalThis.fetch = defaultFetch;
});

test("identity API uses the shared client with typed account and password operations", async () => {
  authTokenStore.setTokens("access-token", "refresh-token");
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({
      path: url.pathname,
      method: init?.method || "GET",
      body: init?.body ? JSON.parse(String(init.body)) as unknown : undefined,
    });
    if (url.pathname.endsWith("/auth/me/")) {
      return jsonResponse({
        id: "staff-id",
        email: "staff@example.invalid",
        name: "Backend Staff",
        role: "Staff",
        status: "active",
        mustChangePassword: false,
      });
    }
    if (url.pathname.endsWith("/auth/users/")) {
      return jsonResponse({ count: 0, next: null, previous: null, results: [] });
    }
    if (url.pathname.endsWith("/auth/change-password/")) {
      return jsonResponse({
        id: "staff-id",
        email: "staff@example.invalid",
        name: "Backend Staff",
        role: "Staff",
        status: "active",
        mustChangePassword: false,
      });
    }
    if (url.pathname.endsWith("/emergency-recover/")) {
      return jsonResponse({
        detail: "Emergency recovery completed.",
        target: {
          userId: "target-admin-id",
          email: "admin@example.invalid",
          displayName: "Target Admin",
          emailVerified: false,
          emailVerifiedAt: null,
          role: "admin",
          status: "suspended",
          lastLoginAt: null,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
        temporary_password: "generated-once",
      });
    }
    return jsonResponse({
      userId: "user-id",
      email: "user@example.invalid",
      displayName: "Example User",
      emailVerified: false,
      emailVerifiedAt: null,
      role: "staff",
      status: "active",
      lastLoginAt: null,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    });
  }) as typeof fetch;

  await getMyProfile();
  await updateMyProfile("Changed Name");
  await changeMyPassword({
    currentPassword: "old-password",
    newPassword: "new-password",
    confirmNewPassword: "new-password",
  });
  await listUsers();
  await getUser("user-id");
  await createUser({
    displayName: "Example User",
    email: "user@example.invalid",
    role: "staff",
    initialPassword: "initial-password",
  });
  await updateUser("user-id", {
    displayName: "Updated User",
    email: "new-user@example.invalid",
  });
  await permanentlyDeleteUser("user-id", {
    currentPassword: "acting-admin-password",
  });
  await changeUserRole("user-id", "admin");
  await changeUserStatus("user-id", "suspended");
  await resetUserPassword("user-id", {
    temporaryPassword: "temporary-password",
    confirmTemporaryPassword: "temporary-password",
  });
  await resetUserPassword("admin-id", {
    temporaryPassword: "admin-temporary-password",
    confirmTemporaryPassword: "admin-temporary-password",
    currentPassword: "acting-admin-password",
    recoveryKey: "admin-recovery-key",
  });
  const emergencyResult = await emergencyRecoverAdmin("target-admin-id", {
    currentPassword: "acting-admin-password",
    recoveryKey: "offline-recovery-key",
    confirmTarget: true,
  });

  assert.deepEqual(calls.map(({ path, method }) => [path, method]), [
    ["/api/v1/auth/me/", "GET"],
    ["/api/v1/auth/me/", "PATCH"],
    ["/api/v1/auth/change-password/", "POST"],
    ["/api/v1/auth/users/", "GET"],
    ["/api/v1/auth/users/user-id/", "GET"],
    ["/api/v1/auth/users/", "POST"],
    ["/api/v1/auth/users/user-id/", "PATCH"],
    ["/api/v1/auth/users/user-id/", "DELETE"],
    ["/api/v1/auth/users/user-id/", "PATCH"],
    ["/api/v1/auth/users/user-id/", "PATCH"],
    ["/api/v1/auth/users/user-id/reset-password/", "POST"],
    ["/api/v1/auth/users/admin-id/reset-password/", "POST"],
    ["/api/v1/auth/users/target-admin-id/emergency-recover/", "POST"],
  ]);
  assert.deepEqual(calls[1].body, { display_name: "Changed Name" });
  assert.deepEqual(calls[2].body, {
    current_password: "old-password",
    new_password: "new-password",
    confirm_new_password: "new-password",
  });
  assert.deepEqual(calls[5].body, {
    display_name: "Example User",
    email: "user@example.invalid",
    role: "staff",
    initial_password: "initial-password",
  });
  assert.deepEqual(calls[6].body, {
    display_name: "Updated User",
    email: "new-user@example.invalid",
  });
  assert.deepEqual(calls[7].body, {
    current_password: "acting-admin-password",
  });
  assert.deepEqual(calls[10].body, {
    temporary_password: "temporary-password",
    confirm_temporary_password: "temporary-password",
  });
  assert.deepEqual(calls[11].body, {
    temporary_password: "admin-temporary-password",
    confirm_temporary_password: "admin-temporary-password",
    current_password: "acting-admin-password",
    recovery_key: "admin-recovery-key",
  });
  assert.deepEqual(calls[12].body, {
    current_password: "acting-admin-password",
    recovery_key: "offline-recovery-key",
    confirm_target: true,
  });
  assert.equal(emergencyResult.temporary_password, "generated-once");
  assert.equal(storageValues.get("mpa_auth_refresh"), "refresh-token");
  assert.equal(
    [...storageValues.values()].some((value) =>
      value.includes("acting-admin-password")
      || value.includes("offline-recovery-key")
      || value.includes("admin-recovery-key")
    ),
    false,
  );
});

test("emergency recovery action is restricted to another Admin", () => {
  const admin = { id: "admin-1", role: "admin" };
  const targetAdmin = { userId: "admin-2", role: "admin" as const };

  assert.equal(canEmergencyRecoverAdmin(admin, targetAdmin), true);
  assert.equal(canEmergencyRecoverAdmin(admin, { userId: "admin-1", role: "admin" }), false);
  assert.equal(canEmergencyRecoverAdmin(admin, { userId: "staff-1", role: "staff" }), false);
  assert.equal(canEmergencyRecoverAdmin({ id: "staff-1", role: "staff" }, targetAdmin), false);
  assert.equal(canEmergencyRecoverAdmin(null, targetAdmin), false);
});
