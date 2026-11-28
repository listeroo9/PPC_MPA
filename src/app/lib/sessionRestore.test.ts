import assert from "node:assert/strict";
import test from "node:test";

import { isDefinitiveRefreshFailure, isTemporaryApiFailure } from "../api/client.ts";
import { ApiError } from "../api/errors.ts";
import {
  SESSION_RESTORE_MAX_SERVER_WAIT_MS,
  SESSION_RESTORE_RETRY_DELAYS_MS,
  nextSessionRestoreDelayMs,
  serverRequestedWaitMs,
} from "./sessionRestore.ts";

test("automatic restore retries follow a short bounded schedule and then stop", () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map((failures) => nextSessionRestoreDelayMs(failures)),
    [5_000, 15_000, 30_000, 60_000, null, null],
  );
  assert.equal(SESSION_RESTORE_RETRY_DELAYS_MS.length, 4);
  for (const invalid of [0, -1, 1.5, Number.NaN]) assert.equal(nextSessionRestoreDelayMs(invalid), null);
});

test("a server-requested wait (Retry-After) is never shortened and is capped", () => {
  assert.equal(nextSessionRestoreDelayMs(1, 30), 30_000);
  assert.equal(nextSessionRestoreDelayMs(3, 2), 30_000);
  assert.equal(nextSessionRestoreDelayMs(1, 86_400), SESSION_RESTORE_MAX_SERVER_WAIT_MS);
  assert.equal(nextSessionRestoreDelayMs(5, 30), null);
  assert.equal(serverRequestedWaitMs(undefined), 0);
  assert.equal(serverRequestedWaitMs(0), 0);
  assert.equal(serverRequestedWaitMs(-5), 0);
  assert.equal(serverRequestedWaitMs(12), 12_000);
});

test("temporary and definitive failures never overlap, and temporary covers network, 5xx and 429 only", () => {
  const cases: Array<[ApiError | Error, boolean, boolean]> = [
    [new ApiError("down", { code: "NETWORK_ERROR" }), true, false],
    [new ApiError("busy", { status: 429, code: "HTTP_429", retryAfterSeconds: 30 }), true, false],
    [new ApiError("bad gateway", { status: 502, code: "HTTP_502" }), true, false],
    [new ApiError("unavailable", { status: 503, code: "HTTP_503" }), true, false],
    [new ApiError("invalid", { status: 401, code: "HTTP_401" }), false, true],
    [new ApiError("bad", { status: 400, code: "HTTP_400" }), false, true],
    [new ApiError("forbidden", { status: 403, code: "HTTP_403" }), false, true],
    [new ApiError("expired", { status: 401, code: "SESSION_EXPIRED" }), false, true],
    [new ApiError("missing", { status: 401, code: "REFRESH_TOKEN_MISSING" }), false, true],
    [new ApiError("malformed", { code: "INVALID_TOKEN_RESPONSE" }), false, true],
    // identity checks after /auth/me/: not temporary (the session ends), and not a refresh-endpoint verdict
    [new ApiError("inactive", { code: "ACCOUNT_INACTIVE" }), false, false],
    [new ApiError("role", { code: "INVALID_AUTH_ROLE" }), false, false],
    [new Error("not an API error"), false, false],
  ];
  for (const [error, temporary, definitive] of cases) {
    assert.equal(isTemporaryApiFailure(error), temporary, `${error.message}: temporary`);
    assert.equal(isDefinitiveRefreshFailure(error), definitive, `${error.message}: definitive`);
  }
});
