import { ApiError } from "./errors.ts";

export interface TokenStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const REFRESH_TOKEN_STORAGE_KEY = "mpa_auth_refresh";
/**
 * The authenticated Welcome has been shown in this session. It lives in the same sessionStorage as the refresh token (same tab, same
 * lifetime) and is removed whenever the tokens are cleared, so logout, session expiry and any local sign-out start the next login afresh.
 */
export const WELCOME_SEEN_STORAGE_KEY = "mpa_welcome_seen";

export class AuthTokenStore {
  private accessToken: string | null = null;
  private readonly storage?: TokenStorage;

  constructor(storage?: TokenStorage) {
    this.storage = storage;
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  setAccessToken(token: string): void {
    this.accessToken = token;
  }

  getRefreshToken(): string | null {
    return this.getStorage()?.getItem(REFRESH_TOKEN_STORAGE_KEY) ?? null;
  }

  setRefreshToken(token: string): void {
    const storage = this.getStorage();
    if (!storage) {
      throw new ApiError("This browser cannot securely preserve the session for page reloads.", {
        code: "TOKEN_STORAGE_UNAVAILABLE",
      });
    }
    storage.setItem(REFRESH_TOKEN_STORAGE_KEY, token);
  }

  setTokens(accessToken: string, refreshToken: string): void {
    this.setRefreshToken(refreshToken);
    this.setAccessToken(accessToken);
  }

  clearTokens(): void {
    this.accessToken = null;
    this.getStorage()?.removeItem(REFRESH_TOKEN_STORAGE_KEY);
    this.getStorage()?.removeItem(WELCOME_SEEN_STORAGE_KEY);
  }

  private getStorage(): TokenStorage | undefined {
    if (this.storage) return this.storage;
    try {
      return typeof window === "undefined" ? undefined : window.sessionStorage;
    } catch {
      return undefined;
    }
  }
}

export const authTokenStore = new AuthTokenStore();
