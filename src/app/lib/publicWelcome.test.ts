import assert from "node:assert/strict";
import test from "node:test";

import { PUBLIC_WELCOME_STORAGE_KEY, claimPublicWelcome, hasSeenPublicWelcome, releasePublicWelcome, resetPublicWelcomeDecision, type WelcomeStorage } from "./publicWelcome.ts";

const memory = (): WelcomeStorage & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); } };
};

test("a fresh tab shows the welcome once; the flag is its own sessionStorage key", () => {
  resetPublicWelcomeDecision();
  const storage = memory();
  assert.equal(PUBLIC_WELCOME_STORAGE_KEY, "mpa_public_welcome_seen");
  assert.equal(claimPublicWelcome({ hash: "", signedIn: false }, storage), true);
  assert.equal(hasSeenPublicWelcome(storage), true);
  assert.deepEqual([...storage.data.keys()], ["mpa_public_welcome_seen"]);
});

test("a remount while the welcome is up keeps it; once it has left it is never shown again, and a later page load in the tab sees the flag", () => {
  resetPublicWelcomeDecision();
  const storage = memory();
  assert.equal(claimPublicWelcome({ hash: "", signedIn: false }, storage), true);
  assert.equal(claimPublicWelcome({ hash: "", signedIn: false }, storage), true, "the router remounted the page mid-welcome");
  releasePublicWelcome();
  assert.equal(claimPublicWelcome({ hash: "", signedIn: false }, storage), false);
  resetPublicWelcomeDecision(); // a new page load: only the session flag remains
  assert.equal(claimPublicWelcome({ hash: "", signedIn: false }, storage), false);
});

test("a deep link to a section, a signed-in visitor, or unavailable storage never shows it (and still counts as the tab's entry)", () => {
  resetPublicWelcomeDecision();
  const deep = memory();
  assert.equal(claimPublicWelcome({ hash: "#about", signedIn: false }, deep), false);
  assert.equal(hasSeenPublicWelcome(deep), true);
  resetPublicWelcomeDecision();
  assert.equal(claimPublicWelcome({ hash: "", signedIn: true }, memory()), false);
  resetPublicWelcomeDecision();
  assert.equal(claimPublicWelcome({ hash: "", signedIn: false }, undefined), false);
  resetPublicWelcomeDecision();
  const broken: WelcomeStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.equal(claimPublicWelcome({ hash: "", signedIn: false }, broken), false);
});
