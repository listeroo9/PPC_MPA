/**
 * "Once per browser tab" for the public Landing welcome. The flag lives in sessionStorage under its own key (never localStorage, and not the
 * authenticated Welcome's key): it is set the first time the Landing mounts in a tab, so route changes, Login/Researcher Portal and Back, the About
 * anchor, theme changes and hash/query changes can never replay it. A new tab or window is a new session and shows it again.
 */
export const PUBLIC_WELCOME_STORAGE_KEY = "mpa_public_welcome_seen";

export interface WelcomeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function browserStorage(): WelcomeStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** True when the welcome must NOT be shown. Storage that is unavailable counts as seen: it is decoration, never worth showing twice by accident. */
export function hasSeenPublicWelcome(storage: WelcomeStorage | undefined = browserStorage()): boolean {
  if (!storage) return true;
  try {
    return storage.getItem(PUBLIC_WELCOME_STORAGE_KEY) !== null;
  } catch {
    return true;
  }
}

export function markPublicWelcomeSeen(storage: WelcomeStorage | undefined = browserStorage()): void {
  try {
    storage?.setItem(PUBLIC_WELCOME_STORAGE_KEY, "1");
  } catch {
    /* storage unavailable: nothing to remember */
  }
}

/**
 * The decision, taken once when the Landing first mounts: show it only for a fresh public entry (not seen in this tab, not a deep link to a
 * section, and nobody is signed in: a signed-in visitor is redirected to the dashboard). Whatever the answer, the tab has now "had" its entry.
 */
export function claimPublicWelcome(options: { hash: string; signedIn: boolean }, storage: WelcomeStorage | undefined = browserStorage()): boolean {
  // The page may mount the Landing more than once while it is still starting up (the router and auth settle): the answer given to the first
  // mount stands until the welcome has finished, so a remount neither drops it nor replays it.
  if (decision !== null) return decision;
  const show = !hasSeenPublicWelcome(storage) && options.hash === "" && !options.signedIn;
  markPublicWelcomeSeen(storage);
  decision = show;
  return show;
}

let decision: boolean | null = null;

/** The welcome has left: from now on this page load answers "no" (the session flag already says so for every later load in the tab). */
export function releasePublicWelcome(): void {
  decision = false;
}

/** Tests only: forget the per-page-load decision. */
export function resetPublicWelcomeDecision(): void {
  decision = null;
}
