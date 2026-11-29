import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { ApiClient } from "./client.ts";
import {
  getCurrentUser,
  loginWithPassword,
  logoutFromServer,
  refreshAuthSession,
  resendEmailVerification,
  resendLoginMfa,
  verifyEmailOwnership,
  verifyLoginMfa,
} from "./auth.ts";
import { ApiError } from "./errors.ts";
import { AuthTokenStore, authTokenStore, REFRESH_TOKEN_STORAGE_KEY } from "./tokenStore.ts";

const storageValues = new Map<string, string>();
const storage = {
  getItem: (key: string) => storageValues.get(key) ?? null,
  setItem: (key: string, value: string) => { storageValues.set(key, value); },
  removeItem: (key: string) => { storageValues.delete(key); },
};

const tabStorageValues = new Map<string, string>();
const tabStorage = {
  getItem: (key: string) => tabStorageValues.get(key) ?? null,
  setItem: (key: string, value: string) => { tabStorageValues.set(key, value); },
  removeItem: (key: string) => { tabStorageValues.delete(key); },
};

Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: { localStorage: storage, sessionStorage: tabStorage },
});

const defaultFetch = globalThis.fetch;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function emptyResponse(status: number): Response {
  return new Response(null, { status });
}

function userResponse(role: "Admin" | "Staff", status = "active") {
  return {
    id: role === "Admin" ? "admin-id" : "staff-id",
    email: role === "Admin" ? "admin@example.invalid" : "staff@example.invalid",
    name: role === "Admin" ? "Backend Admin" : "Backend Staff",
    role,
    status,
    mustChangePassword: false,
  };
}

afterEach(() => {
  authTokenStore.clearTokens();
  storageValues.clear();
  tabStorageValues.clear();
  globalThis.fetch = defaultFetch;
});

test("token store keeps access in memory and the refresh token in persistent storage shared by tabs", () => {
  const firstTabStore = new AuthTokenStore(storage);
  firstTabStore.setTokens("access-one", "refresh-one");

  assert.equal(firstTabStore.getAccessToken(), "access-one");
  assert.equal(storage.getItem(REFRESH_TOKEN_STORAGE_KEY), "refresh-one");
  assert.equal(new AuthTokenStore(storage).getAccessToken(), null);
  assert.equal(new AuthTokenStore(storage).getRefreshToken(), "refresh-one");

  firstTabStore.clearTokens();
  assert.equal(firstTabStore.getAccessToken(), null);
  assert.equal(storage.getItem(REFRESH_TOKEN_STORAGE_KEY), null);
});

test("password login returns an MFA challenge without tokens or authenticated navigation", async () => {
  const calls: Array<{ url: string; method: string; authorization: string | null; body?: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method || "GET",
      authorization: new Headers(init?.headers).get("Authorization"),
      body: init?.body ? JSON.parse(String(init.body)) as unknown : undefined,
    });
    if (url.endsWith("/auth/login/")) {
      return jsonResponse({
        challenge_id: "11111111-1111-4111-8111-111111111111",
        purpose: "login_mfa",
        expires_at: "2030-01-01T00:05:00Z",
        resend_available_at: "2030-01-01T00:01:00Z",
        message: "MFA challenge sent.",
      });
    }
    throw new Error("Unexpected request");
  }) as typeof fetch;

  const challenge = await loginWithPassword("admin@example.invalid", "plain-password");

  assert.deepEqual(calls.map(({ url }) => new URL(url).pathname), ["/api/v1/auth/login/"]);
  assert.deepEqual(calls[0], {
    url: calls[0].url,
    method: "POST",
    authorization: null,
    body: { email: "admin@example.invalid", password: "plain-password" },
  });
  assert.deepEqual(challenge, {
    mfaRequired: true,
    challengeId: "11111111-1111-4111-8111-111111111111",
    expiresAt: "2030-01-01T00:05:00Z",
    resendAvailableAt: "2030-01-01T00:01:00Z",
  });
  assert.equal(authTokenStore.getAccessToken(), null);
  assert.equal(authTokenStore.getRefreshToken(), null);
});

test("password login maps email ownership verification as a separate unauthenticated challenge", async () => {
  globalThis.fetch = (async () => jsonResponse({
    challenge_id: "33333333-3333-4333-8333-333333333333",
    purpose: "email_verification",
    expires_at: "2030-01-01T00:05:00Z",
    resend_available_at: "2030-01-01T00:01:00Z",
    masked_email: "a***@example.gov",
  })) as typeof fetch;

  const challenge = await loginWithPassword("admin@example.gov", "plain-password");

  assert.deepEqual(challenge, {
    emailVerificationRequired: true,
    challengeId: "33333333-3333-4333-8333-333333333333",
    expiresAt: "2030-01-01T00:05:00Z",
    resendAvailableAt: "2030-01-01T00:01:00Z",
    maskedEmail: "a***@example.gov",
  });
  assert.equal(authTokenStore.getAccessToken(), null);
  assert.equal(authTokenStore.getRefreshToken(), null);
});

test("email ownership verification resend and verify never store or return an authenticated session", async () => {
  const calls: Array<{ path: string; authorization: string | null; body?: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({
      path: url.pathname,
      authorization: new Headers(init?.headers).get("Authorization"),
      body: init?.body ? JSON.parse(String(init.body)) as unknown : undefined,
    });
    if (url.pathname.endsWith("/auth/email-verification/resend/")) {
      return jsonResponse({
        challenge_id: "verification-id",
        purpose: "email_verification",
        expires_at: "2030-01-01T00:05:00Z",
        resend_available_at: "2030-01-01T00:06:00Z",
        masked_email: "a***@example.gov",
      });
    }
    if (url.pathname.endsWith("/auth/email-verification/verify/")) {
      return jsonResponse({ verified: true });
    }
    throw new Error("Unexpected request");
  }) as typeof fetch;

  await resendEmailVerification("verification-id");
  await verifyEmailOwnership("verification-id", "123456");

  assert.deepEqual(calls.map(({ path }) => path), [
    "/api/v1/auth/email-verification/resend/",
    "/api/v1/auth/email-verification/verify/",
  ]);
  assert.deepEqual(calls[0].body, { challenge_id: "verification-id" });
  assert.deepEqual(calls[1].body, {
    challenge_id: "verification-id",
    otp: "123456",
  });
  assert.deepEqual(calls.map(({ authorization }) => authorization), [null, null]);
  assert.equal(authTokenStore.getAccessToken(), null);
  assert.equal(authTokenStore.getRefreshToken(), null);
});

test("password login does not clear unrelated session state on a 429 response", async () => {
  authTokenStore.setTokens("existing-access", "existing-refresh");
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    assert.equal(String(input).endsWith("/auth/login/"), true);
    return jsonResponse({ detail: "Try again later." }, 429);
  }) as typeof fetch;

  await assert.rejects(loginWithPassword("staff@example.invalid", "secret"), (error: unknown) =>
    error instanceof ApiError && error.status === 429,
  );
  assert.equal(authTokenStore.getAccessToken(), "existing-access");
  assert.equal(authTokenStore.getRefreshToken(), "existing-refresh");
});

test("MFA verification uses backend field names and stores tokens after success", async () => {
  const calls: Array<{ path: string; authorization: string | null; body?: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      path: new URL(url).pathname,
      authorization: new Headers(init?.headers).get("Authorization"),
      body: init?.body ? JSON.parse(String(init.body)) as unknown : undefined,
    });
    if (url.endsWith("/auth/login/verify/")) {
      assert.equal(authTokenStore.getAccessToken(), null);
      assert.equal(authTokenStore.getRefreshToken(), null);
      return jsonResponse({
        access: "access-admin",
        refresh: "refresh-admin",
        user: userResponse("Admin"),
      });
    }
    if (url.endsWith("/auth/me/")) return jsonResponse(userResponse("Admin"));
    throw new Error("Unexpected request");
  }) as typeof fetch;

  const user = await verifyLoginMfa("challenge-id", "123456");

  assert.deepEqual(calls.map(({ path }) => path), [
    "/api/v1/auth/login/verify/",
    "/api/v1/auth/me/",
  ]);
  assert.deepEqual(calls[0].body, { challenge_id: "challenge-id", otp: "123456" });
  assert.equal(calls[0].authorization, null);
  assert.equal(user.role, "admin");
  assert.equal(authTokenStore.getAccessToken(), "access-admin");
  assert.equal(authTokenStore.getRefreshToken(), "refresh-admin");
});

test("an accepted code followed by a refused account request is not reported as a wrong code", async () => {
  for (const refusal of [401, 429, 503]) {
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      String(input).endsWith("/auth/me/")
        ? jsonResponse({ detail: "Refused." }, refusal)
        : jsonResponse({ access: "access-a", refresh: "refresh-a" })) as typeof fetch;

    await assert.rejects(verifyLoginMfa("challenge-id", "123456"), (error: unknown) =>
      error instanceof ApiError && error.code === "ACCOUNT_CHECK_FAILED" && error.status === undefined
      && error.message.startsWith("Your code was accepted"),
    );
    assert.equal(authTokenStore.getAccessToken(), null);
    assert.equal(authTokenStore.getRefreshToken(), null);
  }
});

test("a refused code keeps its own error, so the login screen still reports the code", async () => {
  globalThis.fetch = (async () => jsonResponse({ detail: "Invalid or expired OTP challenge." }, 401)) as typeof fetch;

  await assert.rejects(verifyLoginMfa("challenge-id", "123456"), (error: unknown) =>
    error instanceof ApiError && error.status === 401 && error.code === "HTTP_401",
  );
});

test("MFA verify throttling preserves the unauthenticated challenge flow", async () => {
  globalThis.fetch = (async () =>
    jsonResponse({ detail: "Try again later." }, 429)) as typeof fetch;

  await assert.rejects(verifyLoginMfa("challenge-id", "123456"), (error: unknown) =>
    error instanceof ApiError && error.status === 429,
  );
  assert.equal(authTokenStore.getAccessToken(), null);
  assert.equal(authTokenStore.getRefreshToken(), null);
});

test("MFA resend uses the unauthenticated challenge endpoint without storing tokens", async () => {
  authTokenStore.setTokens("existing-access", "existing-refresh");
  let requestUrl = "";
  let requestBody: unknown;
  let authorization: string | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestUrl = String(input);
    requestBody = init?.body ? JSON.parse(String(init.body)) as unknown : undefined;
    authorization = new Headers(init?.headers).get("Authorization");
    return jsonResponse({
      challenge_id: "challenge-id",
      purpose: "login_mfa",
      expires_at: "2030-01-01T00:05:00Z",
      resend_available_at: "2030-01-01T00:06:00Z",
      message: "A new verification code was sent.",
    });
  }) as typeof fetch;

  const challenge = await resendLoginMfa("challenge-id");

  assert.equal(requestUrl.endsWith("/auth/login/resend/"), true);
  assert.deepEqual(requestBody, { challenge_id: "challenge-id" });
  assert.equal(authorization, null);
  assert.deepEqual(challenge, {
    mfaRequired: true,
    challengeId: "challenge-id",
    expiresAt: "2030-01-01T00:05:00Z",
    resendAvailableAt: "2030-01-01T00:06:00Z",
  });
  assert.equal(authTokenStore.getAccessToken(), "existing-access");
  assert.equal(authTokenStore.getRefreshToken(), "existing-refresh");
});

test("MFA resend preserves the challenge and parses Retry-After on 429", async () => {
  globalThis.fetch = (async () => new Response(
    JSON.stringify({ detail: "You can request another code after the cooldown." }),
    {
      status: 429,
      headers: { "Content-Type": "application/json", "Retry-After": "17" },
    },
  )) as typeof fetch;

  await assert.rejects(resendLoginMfa("challenge-id"), (error: unknown) =>
    error instanceof ApiError
    && error.status === 429
    && error.retryAfterSeconds === 17,
  );
  assert.equal(authTokenStore.getAccessToken(), null);
  assert.equal(authTokenStore.getRefreshToken(), null);
});

test("MFA resend surfaces temporary email delivery errors without storing tokens", async () => {
  globalThis.fetch = (async () =>
    jsonResponse({ detail: "We couldn't send a new code right now. Please try again." }, 503)
  ) as typeof fetch;

  await assert.rejects(resendLoginMfa("challenge-id"), (error: unknown) =>
    error instanceof ApiError && error.status === 503,
  );
  assert.equal(authTokenStore.getAccessToken(), null);
  assert.equal(authTokenStore.getRefreshToken(), null);
});

test("current-user mapping preserves the mandatory password-change state", async () => {
  authTokenStore.setTokens("access", "refresh");
  globalThis.fetch = (async () => jsonResponse({
    ...userResponse("Staff"),
    mustChangePassword: true,
  })) as typeof fetch;
  assert.equal((await getCurrentUser()).mustChangePassword, true);
});

test("current-user mapping carries the Protected Authority state and defaults to none", async () => {
  authTokenStore.setTokens("access", "refresh");
  for (const [sent, expected] of [["pending", "pending"], ["active", "active"], ["none", "none"], [undefined, "none"], ["weird", "none"]] as const) {
    globalThis.fetch = (async () => jsonResponse({ ...userResponse("Admin"), ...(sent === undefined ? {} : { authority: sent }) })) as typeof fetch;
    assert.equal((await getCurrentUser()).authority, expected);
  }
});

test("password login requires an MFA challenge and rejects invalid credentials", async (t) => {
  await t.test("Staff challenge", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      String(input).endsWith("/auth/login/")
        ? jsonResponse({
          challenge_id: "22222222-2222-4222-8222-222222222222",
          purpose: "login_mfa",
          expires_at: "2030-01-01T00:05:00Z",
          resend_available_at: "2030-01-01T00:01:00Z",
        })
        : jsonResponse(userResponse("Staff"))) as typeof fetch;
    assert.deepEqual(await loginWithPassword("staff@example.invalid", "secret"), {
      mfaRequired: true,
      challengeId: "22222222-2222-4222-8222-222222222222",
      expiresAt: "2030-01-01T00:05:00Z",
      resendAvailableAt: "2030-01-01T00:01:00Z",
    });
    assert.equal(authTokenStore.getAccessToken(), null);
    assert.equal(authTokenStore.getRefreshToken(), null);
  });

  await t.test("invalid credentials", async () => {
    globalThis.fetch = (async () => jsonResponse({ detail: "Invalid credentials." }, 401)) as typeof fetch;
    await assert.rejects(loginWithPassword("unknown@example.invalid", "secret"), (error: unknown) =>
      error instanceof ApiError && error.status === 401 && error.message === "Invalid credentials.",
    );
    assert.equal(authTokenStore.getAccessToken(), null);
    assert.equal(authTokenStore.getRefreshToken(), null);
  });
});

test("/me bootstrap refreshes tokens and restores current backend role", async () => {
  storage.setItem(REFRESH_TOKEN_STORAGE_KEY, "refresh-old");
  let refreshPayload: Record<string, unknown> | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/auth/refresh/")) {
      refreshPayload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({ access: "access-fresh", refresh: "refresh-fresh" });
    }
    if (url.endsWith("/auth/me/")) {
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer access-fresh");
      return jsonResponse(userResponse("Staff"));
    }
    throw new Error("Unexpected request");
  }) as typeof fetch;

  const user = await refreshAuthSession();
  assert.deepEqual(refreshPayload, { refresh: "refresh-old" });
  assert.equal(user.role, "staff");
  assert.equal(authTokenStore.getAccessToken(), "access-fresh");
  assert.equal(authTokenStore.getRefreshToken(), "refresh-fresh");
});

test("current-user endpoint rejects inactive or unsupported backend identity state", async (t) => {
  await t.test("inactive account", async () => {
    authTokenStore.setTokens("access", "refresh");
    globalThis.fetch = (async () => jsonResponse(userResponse("Admin", "inactive"))) as typeof fetch;
    await assert.rejects(getCurrentUser(), /account is not active/i);
  });

  await t.test("unknown role", async () => {
    authTokenStore.setTokens("access", "refresh");
    globalThis.fetch = (async () => jsonResponse({ ...userResponse("Admin"), role: "Auditor" })) as typeof fetch;
    await assert.rejects(getCurrentUser(), /unsupported account role/i);
  });

  await t.test("malformed identity payload", async () => {
    authTokenStore.setTokens("access", "refresh");
    globalThis.fetch = (async () => jsonResponse(null)) as typeof fetch;
    await assert.rejects(getCurrentUser(), /invalid account response/i);
  });
});

test("logout rotates then revokes refresh token with bearer authentication", async () => {
  authTokenStore.setTokens("access-old", "refresh-old");
  const logoutRequest: { authorization: string | null; refresh: string } = {
    authorization: null,
    refresh: "",
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/auth/refresh/")) return jsonResponse({ access: "access-new", refresh: "refresh-new" });
    if (url.endsWith("/auth/logout/")) {
      logoutRequest.authorization = new Headers(init?.headers).get("Authorization");
      logoutRequest.refresh = (JSON.parse(String(init?.body)) as { refresh: string }).refresh;
      return emptyResponse(205);
    }
    throw new Error("Unexpected request");
  }) as typeof fetch;

  await logoutFromServer();
  assert.deepEqual(logoutRequest, { authorization: "Bearer access-new", refresh: "refresh-new" });
});

test("expired access retries once after a coordinated refresh", async () => {
  const tokenStore = new AuthTokenStore(storage);
  tokenStore.setTokens("expired-access", "refresh-one");
  const requests: Array<{ url: string; authorization: string | null }> = [];
  const client = new ApiClient("http://api.test/api/v1", async (input, init) => {
    const url = String(input);
    const authorization = new Headers(init?.headers).get("Authorization");
    requests.push({ url, authorization });
    if (url.endsWith("/auth/refresh/")) return jsonResponse({ access: "access-two", refresh: "refresh-two" });
    if (authorization === "Bearer expired-access") return jsonResponse({ detail: "expired" }, 401);
    return jsonResponse({ ok: true });
  }, tokenStore);

  assert.deepEqual(await client.get("/private/"), { ok: true });
  assert.equal(requests.filter((request) => request.url.endsWith("/private/")).length, 2);
  assert.deepEqual(requests.map((request) => request.authorization), [
    "Bearer expired-access",
    null,
    "Bearer access-two",
  ]);
  assert.equal(tokenStore.getRefreshToken(), "refresh-two");
});

test("parallel expired requests share one refresh operation", async () => {
  const tokenStore = new AuthTokenStore(storage);
  tokenStore.setTokens("expired-access", "refresh-one");
  let refreshCalls = 0;
  const client = new ApiClient("http://api.test/api/v1", async (input, init) => {
    const url = String(input);
    const authorization = new Headers(init?.headers).get("Authorization");
    if (url.endsWith("/auth/refresh/")) {
      refreshCalls += 1;
      return jsonResponse({ access: "access-two", refresh: "refresh-two" });
    }
    if (authorization === "Bearer expired-access") return jsonResponse({ detail: "expired" }, 401);
    return jsonResponse({ ok: true });
  }, tokenStore);

  const results = await Promise.all([client.get("/first/"), client.get("/second/")]);
  assert.deepEqual(results, [{ ok: true }, { ok: true }]);
  assert.equal(refreshCalls, 1);
});

test("failed refresh clears the session and calls expiry handler once", async () => {
  const tokenStore = new AuthTokenStore(storage);
  tokenStore.setTokens("expired-access", "expired-refresh");
  let expirations = 0;
  let refreshCalls = 0;
  const client = new ApiClient("http://api.test/api/v1", async (input) => {
    if (String(input).endsWith("/auth/refresh/")) {
      refreshCalls += 1;
      return jsonResponse({ detail: "Invalid refresh token." }, 401);
    }
    return jsonResponse({ detail: "Expired access." }, 401);
  }, tokenStore);
  client.setSessionExpiredHandler(() => { expirations += 1; });

  await assert.rejects(client.get("/private/"), (error: unknown) =>
    error instanceof ApiError && error.code === "SESSION_EXPIRED",
  );
  assert.equal(refreshCalls, 1);
  assert.equal(expirations, 1);
  assert.equal(tokenStore.getAccessToken(), null);
  assert.equal(tokenStore.getRefreshToken(), null);
});

test("ordinary API throttling does not expire or corrupt the authenticated session", async () => {
  const tokenStore = new AuthTokenStore(storage);
  tokenStore.setTokens("valid-access", "valid-refresh");
  let calls = 0;
  let expirations = 0;
  const client = new ApiClient("http://api.test/api/v1", async () => {
    calls += 1;
    return calls === 1
      ? jsonResponse({ detail: "Try again later." }, 429)
      : jsonResponse({ ok: true });
  }, tokenStore);
  client.setSessionExpiredHandler(() => { expirations += 1; });

  await assert.rejects(client.get("/ordinary/"), (error: unknown) =>
    error instanceof ApiError && error.status === 429,
  );
  assert.deepEqual(await client.get("/ordinary/"), { ok: true });
  assert.equal(calls, 2);
  assert.equal(tokenStore.getAccessToken(), "valid-access");
  assert.equal(tokenStore.getRefreshToken(), "valid-refresh");
  assert.equal(expirations, 0);
});

test("temporary refresh failures keep the session available for a later retry", async (t) => {
  for (const failure of ["network", "server", "throttled"] as const) {
    await t.test(failure, async () => {
      const tokenStore = new AuthTokenStore(storage);
      tokenStore.setTokens("expired-access", "refresh-one");
      let refreshCalls = 0;
      let expirations = 0;
      const client = new ApiClient("http://api.test/api/v1", async (input, init) => {
        const url = String(input);
        if (url.endsWith("/auth/refresh/")) {
          refreshCalls += 1;
          if (refreshCalls === 1) {
            if (failure === "network") throw new TypeError("Failed to fetch");
            return jsonResponse({ detail: "Try again later." }, failure === "server" ? 503 : 429);
          }
          return jsonResponse({ access: "access-two", refresh: "refresh-two" });
        }

        const authorization = new Headers(init?.headers).get("Authorization");
        return authorization?.endsWith("expired-access")
          ? jsonResponse({ detail: "Expired access." }, 401)
          : jsonResponse({ ok: true });
      }, tokenStore);
      client.setSessionExpiredHandler(() => { expirations += 1; });

      await assert.rejects(client.get("/private/"), (error: unknown) =>
        failure === "network"
          ? error instanceof ApiError && error.code === "NETWORK_ERROR"
          : error instanceof ApiError && error.status === (failure === "server" ? 503 : 429),
      );
      assert.equal(tokenStore.getAccessToken(), "expired-access");
      assert.equal(tokenStore.getRefreshToken(), "refresh-one");
      assert.equal(expirations, 0);

      assert.deepEqual(await client.get("/private/"), { ok: true });
      assert.equal(tokenStore.getAccessToken(), "access-two");
      assert.equal(tokenStore.getRefreshToken(), "refresh-two");
      assert.equal(expirations, 0);
    });
  }
});

test("403 is not treated as an expired token and does not refresh", async () => {
  const tokenStore = new AuthTokenStore(storage);
  tokenStore.setTokens("valid-access", "valid-refresh");
  let calls = 0;
  const client = new ApiClient("http://api.test/api/v1", async () => {
    calls += 1;
    return jsonResponse({ detail: "Forbidden." }, 403);
  }, tokenStore);

  await assert.rejects(client.get("/admin-only/"), (error: unknown) =>
    error instanceof ApiError && error.status === 403,
  );
  assert.equal(calls, 1);
  assert.equal(tokenStore.getRefreshToken(), "valid-refresh");
});

test("non-JSON server responses surface a typed API error", async () => {
  const client = new ApiClient("http://api.test/api/v1", async () =>
    new Response("not-json", { status: 200 }),
  );
  await assert.rejects(client.get("/health/"), (error: unknown) =>
    error instanceof ApiError && error.code === "INVALID_RESPONSE",
  );
});

test("a request that was in flight while another one refreshed the session retries with the new token and does not rotate again", async () => {
  const tokenStore = new AuthTokenStore(storage);
  tokenStore.setTokens("access-one", "refresh-one");
  let refreshCalls = 0;
  const seenTokens: string[] = [];
  let releaseSlow: (() => void) | undefined;
  const slowGate = new Promise<void>((resolve) => { releaseSlow = resolve; });
  const client = new ApiClient("http://api.test/api/v1", async (input, init) => {
    const url = String(input);
    const authorization = new Headers(init?.headers).get("Authorization") ?? "";
    if (url.endsWith("/auth/refresh/")) {
      refreshCalls += 1;
      return jsonResponse({ access: "access-two", refresh: "refresh-two" });
    }
    seenTokens.push(`${url.split("/").filter(Boolean).pop()}:${authorization.replace("Bearer ", "")}`);
    if (url.endsWith("/slow/")) await slowGate; // answered only after the refresh below has finished
    // the old access token stops working at the rotation, exactly as on the real backend
    return authorization === "Bearer access-one" ? jsonResponse({ detail: "expired" }, 401) : jsonResponse({ ok: true });
  }, tokenStore);

  const slow = client.get("/slow/");              // sent with access-one, will answer 401 late
  await Promise.resolve();
  await client.get("/fast/");                      // gets a 401, refreshes once (refresh-one -> refresh-two)
  releaseSlow?.();
  assert.deepEqual(await slow, { ok: true });
  assert.equal(refreshCalls, 1, "the late 401 must not trigger a second rotation");
  assert.equal(tokenStore.getRefreshToken(), "refresh-two");
  assert.ok(seenTokens.includes("slow:access-two"), "the late request was retried with the already-refreshed token");
});
