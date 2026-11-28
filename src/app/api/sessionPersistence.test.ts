import assert from "node:assert/strict";
import test from "node:test";

import { ApiClient, NO_LOCK_ROTATION_WAIT_MS, type ExclusiveRunner } from "./client.ts";
import { ApiError } from "./errors.ts";
import {
  AuthTokenStore,
  REFRESH_TOKEN_STORAGE_KEY,
  STORAGE_MIGRATED_KEY,
  WELCOME_SEEN_STORAGE_KEY,
  refreshTokenFamily,
  type TokenStorage,
} from "./tokenStore.ts";

/** Persistent refresh tokens shared by tabs (localStorage), cross-tab refresh coordination and cross-tab session end. */

function memoryStorage(): TokenStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
}

/** A JWT-shaped token whose payload carries `jti` (signature irrelevant: the client never verifies, the server does). */
function jwt(jti: string): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "HS256" })}.${part({ jti, token_type: "refresh" })}.sig`;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** A real mutual-exclusion lock, standing in for navigator.locks (shared by the "tabs" of one test). */
function sharedLock(): ExclusiveRunner {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>) => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}

test("refreshTokenFamily reads the login family of a refresh JWT and nothing else", () => {
  assert.equal(refreshTokenFamily(jwt("abc123")), "abc123");
  assert.equal(refreshTokenFamily(jwt("abc123.def456")), "abc123");
  for (const bad of [null, undefined, "", "refresh-one", "a.b.c", `x.${Buffer.from("{}").toString("base64url")}.y`]) {
    assert.equal(refreshTokenFamily(bad), null, String(bad));
  }
});

test("migration: the first tab adopts its old tab-scoped token once; stale tab tokens are discarded afterwards", () => {
  const shared = memoryStorage();
  const firstTab = memoryStorage();
  firstTab.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("old1"));
  const first = new AuthTokenStore(shared, firstTab);
  assert.equal(first.getRefreshToken(), jwt("old1"), "migrated into persistent storage");
  assert.equal(firstTab.getItem(REFRESH_TOKEN_STORAGE_KEY), null, "removed from the tab");
  assert.equal(shared.getItem(STORAGE_MIGRATED_KEY), "1");

  // a stale tab never overwrites the newer shared credentials
  const staleTab = memoryStorage();
  staleTab.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("stale"));
  assert.equal(new AuthTokenStore(shared, staleTab).getRefreshToken(), jwt("old1"));
  assert.equal(staleTab.getItem(REFRESH_TOKEN_STORAGE_KEY), null);

  // ...and never restores a session after logout (the shared token is gone, the marker stays)
  shared.removeItem(REFRESH_TOKEN_STORAGE_KEY);
  const lateTab = memoryStorage();
  lateTab.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("terminated"));
  assert.equal(new AuthTokenStore(shared, lateTab).getRefreshToken(), null);
  assert.equal(lateTab.getItem(REFRESH_TOKEN_STORAGE_KEY), null);

  // a pre-existing persistent token always wins over a tab token, even on the very first migration
  const shared2 = memoryStorage();
  shared2.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("persistent"));
  const tab2 = memoryStorage();
  tab2.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("tab"));
  assert.equal(new AuthTokenStore(shared2, tab2).getRefreshToken(), jwt("persistent"));
});

test("clearTokens removes the shared token only when it belongs to this tab's login (account switch safety)", () => {
  const shared = memoryStorage();
  const tabA = new AuthTokenStore(shared, memoryStorage());
  tabA.setTokens("access-x", jwt("loginX"));
  const tabB = new AuthTokenStore(shared, memoryStorage());
  tabB.setTokens("access-y", jwt("loginY")); // another account signs in in tab B

  tabA.clearTokens();
  assert.equal(shared.getItem(REFRESH_TOKEN_STORAGE_KEY), jwt("loginY"), "tab A cannot delete tab B's newer login");
  assert.equal(tabA.getAccessToken(), null);

  const idleTab = new AuthTokenStore(shared, memoryStorage());
  idleTab.clearTokens();
  assert.equal(shared.getItem(REFRESH_TOKEN_STORAGE_KEY), jwt("loginY"), "a tab without a session removes nothing");

  const welcomeTab = memoryStorage();
  const tabC = new AuthTokenStore(shared, welcomeTab);
  tabC.adoptFamily(jwt("loginY.r2"));
  welcomeTab.setItem(WELCOME_SEEN_STORAGE_KEY, "1");
  tabC.clearTokens();
  assert.equal(shared.getItem(REFRESH_TOKEN_STORAGE_KEY), null, "same login (any rotation): removed");
  assert.equal(welcomeTab.getItem(WELCOME_SEEN_STORAGE_KEY), null);
});

test("externalChange: a rotation is ignored; removal ends the tab; another login replaces it", () => {
  const shared = memoryStorage();
  const tab = new AuthTokenStore(shared, memoryStorage());
  assert.equal(tab.externalChange(), null, "no session: nothing to end");
  tab.setTokens("a", jwt("famA"));
  shared.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("famA.rot1"));
  assert.equal(tab.externalChange(), null, "same login rotated by another tab");
  shared.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("famB"));
  assert.equal(tab.externalChange(), "replaced");
  shared.removeItem(REFRESH_TOKEN_STORAGE_KEY);
  assert.equal(tab.externalChange(), "ended");
});

test("two tabs refreshing at once under the lock rotate one after the other, each with the newest token", async () => {
  const shared = memoryStorage();
  shared.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("fam"));
  const presented: string[] = [];
  let issued = 0;
  const server = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.ok(String(input).endsWith("/auth/refresh/"));
    const sent = JSON.parse(String(init?.body)).refresh as string;
    presented.push(sent);
    await new Promise((r) => setTimeout(r, 20));
    const current = issued === 0 ? jwt("fam") : jwt(`fam.r${issued}`);
    if (sent !== current) return json({ detail: "Invalid refresh token." }, 401); // a replayed (already rotated) token
    issued += 1;
    return json({ access: `access-${issued}`, refresh: jwt(`fam.r${issued}`) });
  }) as typeof fetch;
  const lock = sharedLock();
  const tabA = new ApiClient("http://api.test/api/v1", server, new AuthTokenStore(shared, memoryStorage()), lock);
  const tabB = new ApiClient("http://api.test/api/v1", server, new AuthTokenStore(shared, memoryStorage()), lock);

  const [a, b] = await Promise.all([tabA.refreshTokens(), tabB.refreshTokens()]);
  assert.deepEqual(presented, [jwt("fam"), jwt("fam.r1")], "the waiting tab re-read the rotated token inside the lock");
  assert.equal(a.access, "access-1");
  assert.equal(b.access, "access-2");
  assert.equal(shared.getItem(REFRESH_TOKEN_STORAGE_KEY), jwt("fam.r2"));
});

test("a tab never refreshes another account's login (SESSION_REPLACED) and leaves it untouched", async () => {
  const shared = memoryStorage();
  const store = new AuthTokenStore(shared, memoryStorage());
  store.setTokens("access-x", jwt("loginX"));
  shared.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("loginY")); // another tab signed in as someone else
  let calls = 0;
  const client = new ApiClient("http://api.test/api/v1", (async () => { calls += 1; return json({}, 500); }) as typeof fetch, store, sharedLock());
  await assert.rejects(client.refreshTokens(), (e: unknown) => e instanceof ApiError && e.code === "SESSION_REPLACED");
  assert.equal(calls, 0, "no request is made with the other login's token");
  assert.equal(shared.getItem(REFRESH_TOKEN_STORAGE_KEY), jwt("loginY"));
});

test("a refresh that completes after another tab logged out is discarded and its new session revoked", async () => {
  const shared = memoryStorage();
  shared.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("fam"));
  const store = new AuthTokenStore(shared, memoryStorage());
  const requests: Array<{ path: string; authorization: string | null; body: unknown }> = [];
  const server = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    requests.push({ path, authorization: new Headers(init?.headers).get("Authorization"), body: JSON.parse(String(init?.body)) });
    if (path.endsWith("/auth/refresh/")) {
      shared.removeItem(REFRESH_TOKEN_STORAGE_KEY); // logout in another tab while this refresh is in flight
      return json({ access: "late-access", refresh: jwt("fam.late") });
    }
    return new Response(null, { status: 205 });
  }) as typeof fetch;
  const client = new ApiClient("http://api.test/api/v1", server, store, sharedLock());
  await assert.rejects(client.refreshTokens(), (e: unknown) => e instanceof ApiError && e.code === "SESSION_REPLACED");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(shared.getItem(REFRESH_TOKEN_STORAGE_KEY), null, "the logged-out session is not resurrected");
  assert.equal(store.getAccessToken(), null);
  const revoke = requests.find((r) => r.path.endsWith("/auth/logout/"));
  assert.ok(revoke, "the discarded session is revoked");
  assert.equal(revoke.authorization, "Bearer late-access");
  assert.deepEqual(revoke.body, { refresh: jwt("fam.late") });
});

test("without Web Locks: a refused refresh waits for the other tab's rotated token and retries once with it", async () => {
  const shared = memoryStorage();
  shared.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("fam"));
  const presented: string[] = [];
  const server = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const sent = JSON.parse(String(init?.body)).refresh as string;
    presented.push(sent);
    if (sent === jwt("fam")) {
      // the other tab won the race: its rotated token lands in the shared store a moment later
      setTimeout(() => shared.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("fam.r1")), 250);
      return json({ detail: "Invalid refresh token." }, 401);
    }
    return json({ access: "access-2", refresh: jwt("fam.r2") });
  }) as typeof fetch;
  const store = new AuthTokenStore(shared, memoryStorage());
  const client = new ApiClient("http://api.test/api/v1", server, store, null);
  const pair = await client.refreshTokens();
  assert.deepEqual(presented, [jwt("fam"), jwt("fam.r1")], "only ever the newest stored token is presented");
  assert.equal(pair.access, "access-2");
  assert.equal(shared.getItem(REFRESH_TOKEN_STORAGE_KEY), jwt("fam.r2"));
});

test("without Web Locks: if no rotated token appears, only then does the refused refresh end the session", async () => {
  const shared = memoryStorage();
  shared.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("fam"));
  let calls = 0;
  const server = (async () => { calls += 1; return json({ detail: "Invalid refresh token." }, 401); }) as typeof fetch;
  const client = new ApiClient("http://api.test/api/v1", server, new AuthTokenStore(shared, memoryStorage()), null);
  const started = Date.now();
  await assert.rejects(client.refreshTokens(), (e: unknown) => e instanceof ApiError && e.status === 401);
  assert.ok(Date.now() - started >= NO_LOCK_ROTATION_WAIT_MS - 150, "waited for a rotation by another tab");
  assert.equal(calls, 1, "no second request with the same (refused) token");
  assert.equal(shared.getItem(REFRESH_TOKEN_STORAGE_KEY), null);
});

test("with the lock, a refused refresh is definitive at once (no waiting) and ends the session", async () => {
  const shared = memoryStorage();
  shared.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("fam"));
  const client = new ApiClient(
    "http://api.test/api/v1",
    (async () => json({ detail: "Invalid refresh token." }, 401)) as typeof fetch,
    new AuthTokenStore(shared, memoryStorage()),
    sharedLock(),
  );
  const started = Date.now();
  await assert.rejects(client.refreshTokens(), (e: unknown) => e instanceof ApiError && e.status === 401);
  assert.ok(Date.now() - started < 1_000);
  assert.equal(shared.getItem(REFRESH_TOKEN_STORAGE_KEY), null);
});

test("temporary refresh failures (Phase B) still keep the shared token", async () => {
  for (const failure of [503, 429, "network"] as const) {
    const shared = memoryStorage();
    shared.setItem(REFRESH_TOKEN_STORAGE_KEY, jwt("fam"));
    const server = (async () => {
      if (failure === "network") throw new TypeError("Failed to fetch");
      return json({ detail: "Try again later." }, failure);
    }) as typeof fetch;
    const client = new ApiClient("http://api.test/api/v1", server, new AuthTokenStore(shared, memoryStorage()), sharedLock());
    await assert.rejects(client.refreshTokens());
    assert.equal(shared.getItem(REFRESH_TOKEN_STORAGE_KEY), jwt("fam"), String(failure));
  }
});
