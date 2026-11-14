import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { seedAuthenticatedSession } from "./authSession.ts";

/** Runs the init script the helper registers against a fake sessionStorage, the way the browser would on every page load. */
async function seeded(options?: { welcome?: "seen" | "unseen" }, preset: Record<string, string> = {}) {
  let script: ((arg: unknown) => void) | undefined;
  let argument: unknown;
  await seedAuthenticatedSession({ addInitScript: async (fn: (arg: unknown) => void, arg: unknown) => { script = fn; argument = arg; } } as never, "suite-refresh", options);
  const data = new Map(Object.entries(preset));
  (globalThis as { sessionStorage?: unknown }).sessionStorage = { setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k), getItem: (k: string) => data.get(k) ?? null };
  script!(argument);
  delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  return data;
}

test("authenticated test sessions default to a Welcome that was already seen; a test can ask for a fresh, unseen entry", async () => {
  assert.deepEqual([...(await seeded())], [["mpa_auth_refresh", "suite-refresh"], ["mpa_welcome_seen", "1"]], "ordinary screen tests do not meet the Welcome");
  const unseen = await seeded({ welcome: "unseen" }, { mpa_welcome_seen: "1" });
  assert.equal(unseen.get("mpa_auth_refresh"), "suite-refresh");
  assert.equal(unseen.has("mpa_welcome_seen"), false, "a test that wants the Welcome gets an unseen session");
});

test("browser tests seed authenticated sessions through the shared helper (the only exceptions are the real-Login suites and the researcher isolation checks)", () => {
  const pages = new URL("../pages/", import.meta.url);
  // Welcome/AuthStage sign in through the real Login flow; ResearcherPortal injects an ADMIN token on public researcher pages on purpose
  // (it must be ignored) and never enters the authenticated app.
  const allowed = new Set(["Welcome.browser.test.ts", "ResearcherPortal.browser.test.ts"]);
  const offenders = readdirSync(pages).filter((file) => /\.test\.ts$/.test(file) && !allowed.has(file) && /["']mpa_auth_refresh["']/.test(readFileSync(new URL(file, pages), "utf8")));
  assert.deepEqual(offenders, [], "use seedAuthenticatedSession(...) from test-utils/authSession.ts so the one-time Welcome is deterministic");
});

test("the Welcome is not hidden in production code: no test switch, no environment check", () => {
  const overlay = readFileSync(new URL("../components/WelcomeOverlay.tsx", import.meta.url), "utf8");
  const layout = readFileSync(new URL("../layouts/RootLayout.tsx", import.meta.url), "utf8");
  for (const source of [overlay, layout]) assert.equal(/import\.meta\.env|process\.env|navigator\.webdriver|__TEST__|playwright/i.test(source), false);
  const login = readFileSync(new URL("../pages/Login.tsx", import.meta.url), "utf8");
  assert.equal(/toast\.dismiss\(\)/.test(login), false, "Login never clears every toast; it dismisses only the code-stage toasts it created");
  assert.match(login, /for \(const id of codeToastIds\.current\) toast\.dismiss\(id\)/);
});
