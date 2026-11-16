import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { AuthTokenStore, REFRESH_TOKEN_STORAGE_KEY, WELCOME_SEEN_STORAGE_KEY, type TokenStorage } from "../api/tokenStore.ts";
import { hasSeenWelcome, markWelcomeSeen } from "./welcomeSession.ts";

const memory = (): TokenStorage & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); }, removeItem: (key) => { data.delete(key); } };
};

test("the Welcome flag: unseen at first, seen once marked, scoped to the storage it was written to", () => {
  const storage = memory();
  assert.equal(hasSeenWelcome(storage), false, "a fresh authenticated session has not seen it");
  markWelcomeSeen(storage);
  assert.equal(hasSeenWelcome(storage), true);
  assert.equal(storage.data.get(WELCOME_SEEN_STORAGE_KEY), "1");
  assert.equal(hasSeenWelcome(memory()), false, "another session (another storage) starts unseen");
});

test("clearing the session tokens (logout, expiry, local sign-out) resets the flag so the next login shows the Welcome again", () => {
  const storage = memory();
  const store = new AuthTokenStore(storage);
  store.setTokens("access", "refresh");
  markWelcomeSeen(storage);
  assert.equal(hasSeenWelcome(storage), true);
  store.clearTokens();
  assert.equal(storage.data.has(REFRESH_TOKEN_STORAGE_KEY), false);
  assert.equal(hasSeenWelcome(storage), false, "clearTokens removes the Welcome flag with the tokens");
});

test("unavailable storage never shows the Welcome (sign-in itself needs it), and a throwing storage is safe", () => {
  assert.equal(hasSeenWelcome(undefined), true);
  const broken: TokenStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => undefined };
  assert.equal(hasSeenWelcome(broken), true);
  assert.doesNotThrow(() => markWelcomeSeen(broken));
});

test("the flag is session-scoped by construction: never localStorage, and the Welcome is mounted from the authenticated layout only", () => {
  const session = readFileSync(new URL("./welcomeSession.ts", import.meta.url), "utf8");
  assert.equal(/localStorage/.test(session.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")), false, "no permanent flag");
  assert.match(session, /window\.sessionStorage/);
  const layout = readFileSync(new URL("../layouts/RootLayout.tsx", import.meta.url), "utf8");
  assert.match(layout, /<WelcomeOverlay /, "mounted from the authenticated root layout");
  assert.match(layout, /shell\.setAttribute\("inert", ""\)/, "the shell is inert while it is up");
  const login = readFileSync(new URL("../pages/Login.tsx", import.meta.url), "utf8");
  assert.equal(/Welcome back/.test(login), false, "the old toast is gone: the Welcome replaces it");
  // the authenticated Welcome is a thin wrapper over the shared startup scene, which owns the keyboard and the choreography
  const wrapper = readFileSync(new URL("../components/WelcomeOverlay.tsx", import.meta.url), "utf8");
  assert.match(wrapper, /<StartupScene[\s\S]*variant="authenticated"/, "the authenticated Welcome IS the shared startup scene (no second overlay)");
  assert.equal(/quote=/.test(wrapper), false, "the public quote is never part of the authenticated Welcome");
  const overlay = readFileSync(new URL("../components/StartupScene.tsx", import.meta.url), "utf8");
  assert.equal(/@radix-ui|DialogContent|<Dialog/.test(wrapper + overlay), false, "not a Radix dialog: no second focus trap");
  // only click, Enter, Space and Escape dismiss; Tab is held, everything else is ignored
  assert.match(overlay, /event\.key === "Enter" \|\| event\.key === " " \|\| event\.key === "Escape"/);
  assert.equal(/event\.key\s*(===|!==)\s*"(Tab|ArrowRight|ArrowLeft|ArrowUp|ArrowDown|a)"/.test(overlay.replace('event.key === "Tab"', "")), false, "no other key is wired to dismiss");
});
