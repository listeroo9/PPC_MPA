import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { beginEnrollment, confirmEnrollment, getEnrollmentStatus, requestEnrollmentCode } from "./authority.ts";
import { ApiError } from "./errors.ts";
import { authTokenStore } from "./tokenStore.ts";

const storageValues = new Map<string, string>();
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: {
    sessionStorage: {
      getItem: (key: string) => storageValues.get(key) ?? null,
      setItem: (key: string, value: string) => { storageValues.set(key, value); },
      removeItem: (key: string) => { storageValues.delete(key); },
    },
  },
});

const defaultFetch = globalThis.fetch;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

interface Seen { url: string; method: string; body: unknown }
function mockFetch(respond: () => Response): Seen[] {
  const seen: Seen[] = [];
  authTokenStore.setTokens("access", "refresh");
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return respond();
  }) as typeof fetch;
  return seen;
}

afterEach(() => {
  authTokenStore.clearTokens();
  storageValues.clear();
  globalThis.fetch = defaultFetch;
});

test("enrollment status is read from the status endpoint and validated", async () => {
  const seen = mockFetch(() => json({ pending: true, deadline: "2030-01-01T00:00:00Z" }));
  assert.deepEqual(await getEnrollmentStatus(), { pending: true, deadline: "2030-01-01T00:00:00Z" });
  assert.ok(seen[0].url.endsWith("/auth/authority/enrollment/"));
  assert.equal(seen[0].method, "GET");

  mockFetch(() => json({ pending: false, deadline: null }));
  assert.deepEqual(await getEnrollmentStatus(), { pending: false, deadline: null });

  mockFetch(() => json({ nope: 1 }));
  await assert.rejects(getEnrollmentStatus(), (error: unknown) => error instanceof ApiError && error.code === "INVALID_ENROLLMENT_STATUS");
});

test("the three enrollment steps send the documented bodies and map the responses", async () => {
  let seen = mockFetch(() => json({ challengeId: "c-1", expiresAt: "2030-01-01T00:10:00Z", resendAvailableAt: "2030-01-01T00:01:00Z" }, 201));
  assert.deepEqual(await requestEnrollmentCode("pw"), { challengeId: "c-1", expiresAt: "2030-01-01T00:10:00Z", resendAvailableAt: "2030-01-01T00:01:00Z" });
  assert.ok(seen[0].url.endsWith("/auth/authority/enrollment/challenge/"));
  assert.deepEqual(seen[0].body, { current_password: "pw" });

  seen = mockFetch(() => json({ secret: "ABCDEFGH", otpauthUri: "otpauth://totp/x?secret=ABCDEFGH" }));
  assert.deepEqual(await beginEnrollment({ currentPassword: "pw", challengeId: "c-1", emailCode: "123456" }), { secret: "ABCDEFGH", otpauthUri: "otpauth://totp/x?secret=ABCDEFGH" });
  assert.ok(seen[0].url.endsWith("/auth/authority/enrollment/begin/"));
  assert.deepEqual(seen[0].body, { current_password: "pw", challenge_id: "c-1", email_code: "123456" });

  seen = mockFetch(() => json({ active: true }));
  await confirmEnrollment({ currentPassword: "pw", authenticatorCode: "654321" });
  assert.ok(seen[0].url.endsWith("/auth/authority/enrollment/confirm/"));
  assert.deepEqual(seen[0].body, { current_password: "pw", authenticator_code: "654321" });
});

test("malformed enrollment responses are rejected with a specific code", async () => {
  mockFetch(() => json({ challengeId: "c" }));
  await assert.rejects(requestEnrollmentCode("pw"), (e: unknown) => e instanceof ApiError && e.code === "INVALID_ENROLLMENT_CHALLENGE");
  mockFetch(() => json({ secret: "x" }));
  await assert.rejects(beginEnrollment({ currentPassword: "pw", challengeId: "c", emailCode: "1" }), (e: unknown) => e instanceof ApiError && e.code === "INVALID_ENROLLMENT_PROVISIONING");
  mockFetch(() => json({ active: false }));
  await assert.rejects(confirmEnrollment({ currentPassword: "pw", authenticatorCode: "1" }), (e: unknown) => e instanceof ApiError && e.code === "INVALID_ENROLLMENT_CONFIRMATION");
});

test("backend failures surface their status and retry hint; nothing is written to storage", async () => {
  mockFetch(() => json({ detail: "Enrollment could not be completed." }, 400));
  await assert.rejects(requestEnrollmentCode("bad"), (e: unknown) => e instanceof ApiError && e.status === 400);
  mockFetch(() => json({ detail: "Too many attempts." }, 429, { "Retry-After": "120" }));
  await assert.rejects(requestEnrollmentCode("pw"), (e: unknown) => e instanceof ApiError && e.status === 429 && e.retryAfterSeconds === 120);
  mockFetch(() => json({ detail: "unavailable" }, 503));
  await assert.rejects(confirmEnrollment({ currentPassword: "pw", authenticatorCode: "1" }), (e: unknown) => e instanceof ApiError && e.status === 503);
  assert.deepEqual([...storageValues.values()].filter((v) => /pw|bad|123456|ABCDEFGH/.test(v)), []);
});
