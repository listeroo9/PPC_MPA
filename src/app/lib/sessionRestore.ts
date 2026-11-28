/**
 * Restoring a saved session on page load (AuthContext) when the server cannot be reached for now.
 *
 * A temporary failure (no connection, 5xx, 429: `isTemporaryApiFailure` in api/client.ts) keeps the saved refresh token and
 * retries on a short, bounded schedule; after the last scheduled retry only the user (Try again) or the browser coming back
 * online starts another attempt. Every attempt makes at most one refresh request (the ApiClient shares a refresh in flight),
 * so a failing server sees a handful of requests per tab, never a loop. A server-sent Retry-After is honoured, capped so a
 * bad header cannot park the screen for hours.
 */

/** Waits before automatic retry 1, 2, 3 and 4 (after failure 1..4). There is no fifth automatic retry. */
export const SESSION_RESTORE_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000] as const;

/** Longest server-requested wait that is honoured as given. */
export const SESSION_RESTORE_MAX_SERVER_WAIT_MS = 300_000;

/** The server-requested wait (Retry-After), in ms and capped; 0 when the server asked for none. */
export function serverRequestedWaitMs(retryAfterSeconds?: number): number {
  if (retryAfterSeconds === undefined || !Number.isFinite(retryAfterSeconds) || retryAfterSeconds <= 0) return 0;
  return Math.min(retryAfterSeconds * 1000, SESSION_RESTORE_MAX_SERVER_WAIT_MS);
}

/**
 * Delay before the next automatic attempt after `failures` consecutive temporary failures (1-based), or null when automatic
 * retries are exhausted. Never shorter than the server-requested wait.
 */
export function nextSessionRestoreDelayMs(failures: number, retryAfterSeconds?: number): number | null {
  if (!Number.isInteger(failures) || failures < 1) return null;
  const scheduled = SESSION_RESTORE_RETRY_DELAYS_MS[failures - 1];
  if (scheduled === undefined) return null;
  return Math.max(scheduled, serverRequestedWaitMs(retryAfterSeconds));
}
