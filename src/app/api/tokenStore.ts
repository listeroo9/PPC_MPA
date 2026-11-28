import { ApiError } from "./errors.ts";

export interface TokenStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The refresh token. Persistent (localStorage), shared by every tab of this browser profile, so a session survives closing the
 *  browser or the installed PWA. The access token is never stored: it lives in each tab's memory only. */
export const REFRESH_TOKEN_STORAGE_KEY = "mpa_auth_refresh";
/**
 * The authenticated Welcome has been shown in this tab. Tab-scoped (sessionStorage) and removed whenever this tab's session ends,
 * so logout, session expiry and any local sign-out start the next login in this tab afresh.
 */
export const WELCOME_SEEN_STORAGE_KEY = "mpa_welcome_seen";
/**
 * Set once per browser profile when the refresh token first moves from the old tab-scoped storage. The FIRST tab to load after the
 * change may adopt its old sessionStorage token, and only when no persistent token exists; afterwards every legacy token is
 * discarded, never adopted, so a stale tab can neither overwrite a newer login nor bring back one that was logged out.
 */
export const STORAGE_MIGRATED_KEY = "mpa_auth_storage_v2";

export type ExternalSessionChange = "ended" | "replaced";

/** The login (refresh-token family) of a refresh JWT: its jti up to the first "." (rotations are `<family>.<random>`). The payload is
 *  only read, never trusted: the server verifies every token. Null for anything that is not a readable token. */
export function refreshTokenFamily(token: string | null | undefined): string | null {
  if (!token) return null;
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "=");
    const claims = JSON.parse(atob(base64)) as { jti?: unknown };
    if (typeof claims.jti !== "string") return null;
    const family = claims.jti.split(".")[0];
    return family || null;
  } catch {
    return null;
  }
}

export class AuthTokenStore {
  private accessToken: string | null = null;
  /** This tab holds a session (signed in, or restoring the shared one). */
  private owned = false;
  /** The login (refresh family) of that session, compared with the shared token to tell a rotation from another login. */
  private family: string | null = null;
  private migrated = false;
  private readonly storage?: TokenStorage;
  private readonly tabStorage?: TokenStorage;

  /** `storage` = the persistent, shared store (localStorage); `tabStorage` = this tab's store (sessionStorage, legacy + Welcome). */
  constructor(storage?: TokenStorage, tabStorage?: TokenStorage) {
    this.storage = storage;
    this.tabStorage = tabStorage;
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  setAccessToken(token: string): void {
    this.accessToken = token;
  }

  getFamily(): string | null {
    return this.family;
  }

  ownsSession(): boolean {
    return this.owned;
  }

  /** True when `refreshToken` belongs to the login this tab holds. */
  isOwnLogin(refreshToken: string): boolean {
    return this.owned && refreshTokenFamily(refreshToken) === this.family;
  }

  /** This tab takes part in the login of `refreshToken` (a restore starting from the shared token). */
  adoptFamily(refreshToken: string): void {
    this.owned = true;
    this.family = refreshTokenFamily(refreshToken);
  }

  getRefreshToken(): string | null {
    this.migrateLegacyToken();
    return this.getStorage()?.getItem(REFRESH_TOKEN_STORAGE_KEY) ?? null;
  }

  setRefreshToken(token: string): void {
    const storage = this.getStorage();
    if (!storage) {
      throw new ApiError("This browser cannot securely preserve the session for page reloads.", {
        code: "TOKEN_STORAGE_UNAVAILABLE",
      });
    }
    this.migrateLegacyToken();
    storage.setItem(REFRESH_TOKEN_STORAGE_KEY, token);
  }

  setTokens(accessToken: string, refreshToken: string): void {
    this.setRefreshToken(refreshToken);
    this.setAccessToken(accessToken);
    this.owned = true;
    this.family = refreshTokenFamily(refreshToken);
  }

  /** End this tab's session in memory only; the shared token is left alone (it may belong to another tab's login). */
  forgetLocal(): void {
    this.accessToken = null;
    this.owned = false;
    this.family = null;
    this.getTabStorage()?.removeItem(WELCOME_SEEN_STORAGE_KEY);
  }

  /**
   * End this tab's session. The shared refresh token is removed only if it still belongs to THIS tab's login, so a tab can never
   * delete a newer login made in another tab (account switch). A tab without a session removes nothing.
   */
  clearTokens(): void {
    const storage = this.getStorage();
    const stored = storage?.getItem(REFRESH_TOKEN_STORAGE_KEY) ?? null;
    const removeShared = stored !== null && this.isOwnLogin(stored);
    this.forgetLocal();
    this.getTabStorage()?.removeItem(REFRESH_TOKEN_STORAGE_KEY);
    if (removeShared) storage?.removeItem(REFRESH_TOKEN_STORAGE_KEY);
  }

  /**
   * Another tab changed the shared token (the `storage` event). Same login (a rotation): nothing to do. Removed: the login ended
   * (logout, expiry, revocation). A different login: another account signed in. Either way this tab must stop using its session.
   */
  externalChange(): ExternalSessionChange | null {
    if (!this.owned) return null;
    const stored = this.getStorage()?.getItem(REFRESH_TOKEN_STORAGE_KEY) ?? null;
    if (stored === null) return "ended";
    return this.isOwnLogin(stored) ? null : "replaced";
  }

  /** Calls `listener` when another tab ends or replaces this tab's login. Returns the unsubscribe function. */
  watchExternalChanges(listener: (change: ExternalSessionChange) => void): () => void {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return () => {};
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== REFRESH_TOKEN_STORAGE_KEY) return;
      const change = this.externalChange();
      if (change) listener(change);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }

  private migrateLegacyToken(): void {
    if (this.migrated) return;
    this.migrated = true;
    const storage = this.getStorage();
    const tab = this.getTabStorage();
    if (!storage || !tab) return;
    try {
      const legacy = tab.getItem(REFRESH_TOKEN_STORAGE_KEY);
      if (legacy !== null) tab.removeItem(REFRESH_TOKEN_STORAGE_KEY);
      if (storage.getItem(STORAGE_MIGRATED_KEY) !== null) return;
      if (legacy !== null && storage.getItem(REFRESH_TOKEN_STORAGE_KEY) === null) storage.setItem(REFRESH_TOKEN_STORAGE_KEY, legacy);
      storage.setItem(STORAGE_MIGRATED_KEY, "1");
    } catch {
      /* storage unavailable: nothing to migrate */
    }
  }

  private getStorage(): TokenStorage | undefined {
    if (this.storage) return this.storage;
    try {
      return typeof window === "undefined" ? undefined : window.localStorage;
    } catch {
      return undefined;
    }
  }

  private getTabStorage(): TokenStorage | undefined {
    if (this.tabStorage) return this.tabStorage;
    if (this.storage) return undefined; // an injected store (tests) without a tab store: no legacy migration
    try {
      return typeof window === "undefined" ? undefined : window.sessionStorage;
    } catch {
      return undefined;
    }
  }
}

export const authTokenStore = new AuthTokenStore();
