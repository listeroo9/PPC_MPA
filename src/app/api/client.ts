import { ApiError, apiErrorFromResponse } from "./errors.ts";
import { authTokenStore, refreshTokenFamily, type AuthTokenStore } from "./tokenStore.ts";
import type { TokenPairResponse } from "./types.ts";

const viteApiBaseUrl = typeof import.meta.env === "object"
  ? import.meta.env.VITE_API_BASE_URL
  : undefined;
const configuredApiBaseUrl = viteApiBaseUrl || "http://127.0.0.1:8000/api/v1";
const apiBaseUrl = configuredApiBaseUrl.replace(/\/+$/, "");

interface ApiRequestOptions extends RequestInit {
  authenticated?: boolean;
  retryAfterRefresh?: boolean;
}

type SessionExpiredHandler = () => void;

/** Runs `task` while holding a lock shared by every tab of this browser profile. */
export type ExclusiveRunner = <T>(task: () => Promise<T>) => Promise<T>;

export const REFRESH_LOCK_NAME = "mpa-auth-refresh";

/** How long a tab without Web Locks waits for another tab's rotated token after its own refresh was refused (see requestRefresh). */
export const NO_LOCK_ROTATION_WAIT_MS = 3_000;

/** The Web Locks API (all current browsers; Safari 15.4+), or null when it is missing. */
function browserRefreshLock(): ExclusiveRunner | null {
  const locks = typeof navigator === "object" && navigator !== null ? (navigator as { locks?: LockManager }).locks : undefined;
  if (!locks || typeof locks.request !== "function") return null;
  return <T>(task: () => Promise<T>) => locks.request(REFRESH_LOCK_NAME, { mode: "exclusive" }, () => task()) as Promise<T>;
}

function sessionReplaced(): ApiError {
  return new ApiError("Your session has ended in another tab. Please log in again.", {
    status: 401,
    code: "SESSION_REPLACED",
  });
}

/**
 * A failure that says nothing about the session: no connection, the server failing for now (5xx) or throttling (429).
 * Credentials must survive it. This is the one rule for "temporary"; the definitive rule below excludes exactly these.
 */
export function isTemporaryApiFailure(error: unknown): error is ApiError {
  return error instanceof ApiError && (
    error.code === "NETWORK_ERROR" ||
    error.status === 429 ||
    (error.status !== undefined && error.status >= 500)
  );
}

/** The server (or the stored state) has refused the session for good: the tokens are cleared. */
export function isDefinitiveRefreshFailure(error: unknown): error is ApiError {
  if (isTemporaryApiFailure(error) || !(error instanceof ApiError)) return false;
  return (
    error.code === "REFRESH_TOKEN_MISSING" ||
    error.code === "INVALID_TOKEN_RESPONSE" ||
    (error.status !== undefined && error.status >= 400 && error.status < 500)
  );
}

async function responseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    if (!response.ok) return undefined;
    throw new ApiError("The server returned an invalid response.", {
      status: response.status,
      code: "INVALID_RESPONSE",
    });
  }
}

export class ApiClient {
  private refreshPromise: Promise<string> | null = null;
  private sessionExpiredHandler?: SessionExpiredHandler;
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly tokens: AuthTokenStore;
  private readonly lock: ExclusiveRunner | null;

  /** `lock`: the cross-tab refresh lock; omitted = Web Locks when the browser has them, null = none (the documented fallback). */
  constructor(
    baseUrl: string,
    fetcher: typeof fetch = (...args) => fetch(...args),
    tokens: AuthTokenStore = authTokenStore,
    lock?: ExclusiveRunner | null,
  ) {
    this.baseUrl = baseUrl;
    this.fetcher = fetcher;
    this.tokens = tokens;
    this.lock = lock === undefined ? browserRefreshLock() : lock;
    this.tokens.watchExternalChanges(() => this.endLocally());
  }

  setSessionExpiredHandler(handler?: SessionExpiredHandler): void {
    this.sessionExpiredHandler = handler;
  }

  get<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
    return this.request<T>(path, { ...options, method: "GET" });
  }

  post<T>(path: string, body?: unknown, options: ApiRequestOptions = {}): Promise<T> {
    return this.request<T>(path, {
      ...options,
      method: "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  patch<T>(path: string, body: unknown, options: ApiRequestOptions = {}): Promise<T> {
    return this.request<T>(path, {
      ...options,
      method: "PATCH",
      body: JSON.stringify(body),
    });
  }

  put<T>(path: string, body: unknown, options: ApiRequestOptions = {}): Promise<T> {
    return this.request<T>(path, {
      ...options,
      method: "PUT",
      body: JSON.stringify(body),
    });
  }

  delete<T>(path: string, body?: unknown, options: ApiRequestOptions = {}): Promise<T> {
    return this.request<T>(path, {
      ...options,
      method: "DELETE",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async refreshTokens(): Promise<TokenPairResponse> {
    if (!this.refreshPromise) {
      // One refresh per tab at a time (shared promise) and one per browser profile at a time (the cross-tab lock).
      const refresh = this.lock ? this.lock(() => this.requestRefresh()) : this.requestRefresh();
      this.refreshPromise = refresh.finally(() => {
        this.refreshPromise = null;
      });
    }
    const access = await this.refreshPromise;
    return {
      access,
      refresh: this.tokens.getRefreshToken() || "",
    };
  }

  private async request<T>(path: string, options: ApiRequestOptions): Promise<T> {
    const { authenticated = true, retryAfterRefresh = true, ...init } = options;
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const accessToken = authenticated ? this.tokens.getAccessToken() : null;
    if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);

    let response: Response;
    try {
      response = await this.fetcher(this.url(path), { ...init, headers });
    } catch {
      throw new ApiError("Unable to connect to the server. Check your connection and try again.", {
        code: "NETWORK_ERROR",
      });
    }

    if (response.status === 401 && accessToken && retryAfterRefresh) {
      let refreshed: TokenPairResponse;
      const currentAccess = this.tokens.getAccessToken();
      if (currentAccess && currentAccess !== accessToken) {
        // Another request already refreshed the session while this one was in flight. Retry with the new token instead of
        // rotating the refresh token a second time.
        refreshed = { access: currentAccess, refresh: this.tokens.getRefreshToken() || "" };
      } else {
        try {
          refreshed = await this.refreshTokens();
        } catch (error) {
          if (!isDefinitiveRefreshFailure(error)) throw error;
          this.expireSession();
          throw new ApiError("Your session has expired. Please log in again.", {
            status: 401,
            code: "SESSION_EXPIRED",
          });
        }
      }
      const retryHeaders = new Headers(headers);
      retryHeaders.set("Authorization", `Bearer ${refreshed.access}`);
      try {
        response = await this.fetcher(this.url(path), { ...init, headers: retryHeaders });
      } catch {
        throw new ApiError("Unable to connect to the server. Check your connection and try again.", {
          code: "NETWORK_ERROR",
        });
      }
    }

    const body = await responseBody(response);
    if (!response.ok) {
      const error = apiErrorFromResponse(
        response.status,
        body,
        response.headers.get("Retry-After"),
      );
      if (response.status === 401 && accessToken) this.expireSession();
      throw error;
    }
    return body as T;
  }

  /**
   * One refresh of the SHARED session (all tabs of this browser profile use the one refresh token in localStorage).
   *
   * - It runs under the cross-tab lock and reads the token INSIDE it, so a tab that waited for another tab's rotation uses the
   *   rotated token instead of presenting the old one (which the server would refuse, and after its grace window treat as replay).
   * - It never uses a token of a different login than this tab's (another account signed in elsewhere): SESSION_REPLACED.
   * - If the shared token changed while the request was in flight (a logout or a new login in another tab), the response is
   *   discarded and the session it created is revoked: it can neither overwrite newer credentials nor revive a logged-out session.
   *
   * Browsers without Web Locks (documented fallback): there is no cross-tab lock, so two tabs can present the same token at once.
   * The server rotates one and refuses the other inside its replay grace window, which does NOT revoke the login. The refused tab
   * waits up to NO_LOCK_ROTATION_WAIT_MS for the other tab's rotated token to appear and retries once with it. Only if none appears
   * does it end the session (the user signs in again). It only ever presents the newest stored token, so it never triggers replay
   * revocation itself.
   */
  private async requestRefresh(): Promise<string> {
    const refresh = this.tokens.getRefreshToken();
    if (!refresh) {
      throw new ApiError("Your session has expired. Please log in again.", {
        status: 401,
        code: "REFRESH_TOKEN_MISSING",
      });
    }
    if (!this.tokens.ownsSession()) this.tokens.adoptFamily(refresh);
    else if (!this.tokens.isOwnLogin(refresh)) throw sessionReplaced();

    let sent = refresh;
    let outcome = await this.postRefresh(sent);
    if (!outcome.ok && outcome.error.status === 401) {
      const newer = await this.newerTokenOfSameLogin(sent, this.lock ? 0 : NO_LOCK_ROTATION_WAIT_MS);
      if (newer) {
        sent = newer;
        outcome = await this.postRefresh(sent);
      }
    }
    if (!outcome.ok) {
      if (isDefinitiveRefreshFailure(outcome.error)) this.tokens.clearTokens();
      throw outcome.error;
    }
    if (this.tokens.getRefreshToken() !== sent) {
      void this.revokeDiscardedSession(outcome.pair);
      throw sessionReplaced();
    }
    this.tokens.setTokens(outcome.pair.access, outcome.pair.refresh);
    return outcome.pair.access;
  }

  private async postRefresh(refresh: string): Promise<{ ok: true; pair: TokenPairResponse } | { ok: false; error: ApiError }> {
    let response: Response;
    try {
      response = await this.fetcher(this.url("/auth/refresh/"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh }),
      });
    } catch {
      throw new ApiError("Unable to connect to the server. Check your connection and try again.", {
        code: "NETWORK_ERROR",
      });
    }
    const body = await responseBody(response);
    if (!response.ok || !body || typeof body !== "object" || !("access" in body) || !("refresh" in body)) {
      return { ok: false, error: apiErrorFromResponse(response.status, body, response.headers.get("Retry-After")) };
    }
    const pair = body as TokenPairResponse;
    if (typeof pair.access !== "string" || typeof pair.refresh !== "string") {
      return {
        ok: false,
        error: new ApiError("The server returned an invalid session response.", {
          status: response.status,
          code: "INVALID_TOKEN_RESPONSE",
        }),
      };
    }
    return { ok: true, pair };
  }

  /** A newer token of the same login in the shared store (another tab rotated `sent`), waiting up to `waitMs` for it. */
  private async newerTokenOfSameLogin(sent: string, waitMs: number): Promise<string | null> {
    const family = refreshTokenFamily(sent);
    const deadline = Date.now() + waitMs;
    for (;;) {
      const current = this.tokens.getRefreshToken();
      if (current && current !== sent && family !== null && refreshTokenFamily(current) === family) return current;
      if (Date.now() >= deadline) return null;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /** Best effort: revoke a session this tab obtained but must not keep (the shared token changed meanwhile). Never retried. */
  private async revokeDiscardedSession(pair: TokenPairResponse): Promise<void> {
    try {
      await this.fetcher(this.url("/auth/logout/"), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${pair.access}` },
        body: JSON.stringify({ refresh: pair.refresh }),
      });
    } catch {
      /* unreachable: the discarded session simply expires */
    }
  }

  private expireSession(): void {
    this.tokens.clearTokens();
    this.sessionExpiredHandler?.();
  }

  /** Another tab ended or replaced this tab's login: stop using it here, leave the shared store alone. */
  private endLocally(): void {
    this.tokens.forgetLocal();
    this.sessionExpiredHandler?.();
  }

  private url(path: string): string {
    return `${this.baseUrl}/${path.replace(/^\/+/, "")}`;
  }
}

export const api = new ApiClient(apiBaseUrl);
export { apiBaseUrl };
