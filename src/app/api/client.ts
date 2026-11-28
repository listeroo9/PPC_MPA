import { ApiError, apiErrorFromResponse } from "./errors.ts";
import { authTokenStore, type AuthTokenStore } from "./tokenStore.ts";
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

  constructor(baseUrl: string, fetcher: typeof fetch = (...args) => fetch(...args), tokens: AuthTokenStore = authTokenStore) {
    this.baseUrl = baseUrl;
    this.fetcher = fetcher;
    this.tokens = tokens;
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
    const refresh = this.tokens.getRefreshToken();
    if (!refresh) {
      throw new ApiError("Your session has expired. Please log in again.", {
        status: 401,
        code: "REFRESH_TOKEN_MISSING",
      });
    }
    if (!this.refreshPromise) {
      this.refreshPromise = this.requestRefresh(refresh).finally(() => {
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
        // Another request already refreshed the session while this one was in flight (the old access token stops working at the
        // rotation). Retry with the new token instead of rotating the refresh token a second time.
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

  private async requestRefresh(refresh: string): Promise<string> {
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
      const error = apiErrorFromResponse(
        response.status,
        body,
        response.headers.get("Retry-After"),
      );
      if (isDefinitiveRefreshFailure(error)) this.tokens.clearTokens();
      throw error;
    }
    const pair = body as TokenPairResponse;
    if (typeof pair.access !== "string" || typeof pair.refresh !== "string") {
      this.tokens.clearTokens();
      throw new ApiError("The server returned an invalid session response.", {
        status: response.status,
        code: "INVALID_TOKEN_RESPONSE",
      });
    }
    this.tokens.setTokens(pair.access, pair.refresh);
    return pair.access;
  }

  private expireSession(): void {
    this.tokens.clearTokens();
    this.sessionExpiredHandler?.();
  }

  private url(path: string): string {
    return `${this.baseUrl}/${path.replace(/^\/+/, "")}`;
  }
}

export const api = new ApiClient(apiBaseUrl);
export { apiBaseUrl };
