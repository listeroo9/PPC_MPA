import type { BrowserContext, Page } from "playwright";

import { REFRESH_TOKEN_STORAGE_KEY, WELCOME_SEEN_STORAGE_KEY } from "../api/tokenStore.ts";

/**
 * Seeds an already-authenticated browser session for tests that open an authenticated screen directly (the app restores the session from the
 * refresh token in localStorage, exactly like reopening the app with a saved session).
 *
 * The one-time Welcome (components/WelcomeOverlay) shows on every FRESH authenticated entry and makes the shell inert while it is up. A screen
 * test is about the screen, so by default this marks the Welcome as already seen, the way a real user's session looks after the greeting:
 *
 *   await seedAuthenticatedSession(context, "my-suite-refresh");                       // ordinary screen test: no Welcome
 *   await seedAuthenticatedSession(context, "my-suite-refresh", { welcome: "unseen" }); // a test that wants a fresh entry (the Welcome shows)
 *
 * Tests that sign in through the real Login flow (Welcome.browser.test.ts, AuthStage.browser.test.ts) do not use this: they start with no
 * session at all, so they exercise the genuine behaviour. Production code has no switch for this; the Welcome is never hidden for tests.
 *
 * Works on a context (every page in it) or on a single page.
 */
export async function seedAuthenticatedSession(
  target: BrowserContext | Page,
  refreshToken: string,
  options: { welcome?: "seen" | "unseen" } = {},
): Promise<void> {
  const welcome = options.welcome ?? "seen";
  // Test aid only: `MPA_TEST_THEME=light` runs any authenticated suite (and its screenshots) in the Light theme through the real preference key.
  const theme = process.env.MPA_TEST_THEME === "light" || process.env.MPA_TEST_THEME === "dark" ? process.env.MPA_TEST_THEME : null;
  if (theme) await target.addInitScript((value) => { try { localStorage.setItem("mpa-theme", value); } catch { /* ignore */ } }, theme);
  await target.addInitScript(
    (seed) => {
      localStorage.setItem(seed.refreshKey, seed.refreshToken);
      if (seed.welcome === "seen") sessionStorage.setItem(seed.welcomeKey, "1");
      else sessionStorage.removeItem(seed.welcomeKey);
    },
    { refreshKey: REFRESH_TOKEN_STORAGE_KEY, refreshToken, welcomeKey: WELCOME_SEEN_STORAGE_KEY, welcome },
  );
}
