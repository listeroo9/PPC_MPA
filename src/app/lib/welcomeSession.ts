import { WELCOME_SEEN_STORAGE_KEY, type TokenStorage } from "../api/tokenStore.ts";

/**
 * "Once per authenticated session" for the Welcome. The flag is sessionStorage (this tab, this session), never localStorage, and
 * `AuthTokenStore.clearTokens` removes it, so it cannot outlive the session it belongs to.
 */
function browserStorage(): TokenStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** True when the Welcome must NOT be shown. Storage that is unavailable counts as seen (sign-in itself needs it, so this is only a safety). */
export function hasSeenWelcome(storage: TokenStorage | undefined = browserStorage()): boolean {
  if (!storage) return true;
  try {
    return storage.getItem(WELCOME_SEEN_STORAGE_KEY) !== null;
  } catch {
    return true;
  }
}

export function markWelcomeSeen(storage: TokenStorage | undefined = browserStorage()): void {
  try {
    storage?.setItem(WELCOME_SEEN_STORAGE_KEY, "1");
  } catch {
    /* storage unavailable: the Welcome may show again on a refresh, which is harmless */
  }
}
