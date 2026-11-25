import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * Source-contract test for the logout confirmation (the project has no DOM test environment; behaviour is covered by
 * pages/LogoutConfirm.browser.test.ts in real Chromium). It pins the wording, the button order and colours, that the dialog itself never
 * touches authentication, and that every user-initiated Log out control opens it instead of signing out directly.
 */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const dialog = read("./LogoutConfirmDialog.tsx");
const rootLayout = read("../layouts/RootLayout.tsx");
const publicMap = read("../pages/PublicMapViewer.tsx");
const accountMenu = read("../layouts/shell/AccountMenu.tsx");

test("the dialog uses the required wording", () => {
  assert.match(dialog, />Are you sure you want to log out\?<\/AlertDialogTitle>/);
  assert.match(dialog, />You will need to sign in again to access your account\.<\/AlertDialogDescription>/);
  assert.match(dialog, />Cancel<\/AlertDialogCancel>/);
  assert.match(dialog, />\s*Log Out\s*<\/AlertDialogAction>/);
});

test("Cancel comes first (left) and Log Out second (right); Log Out is the red solid token pair", () => {
  assert.ok(dialog.indexOf("<AlertDialogCancel") < dialog.indexOf("<AlertDialogAction"));
  assert.match(dialog, /bg-danger-solid text-danger-solid-fg/);
  // Cancel keeps the design system's secondary variant: no one-off colour override on it.
  assert.doesNotMatch(dialog, /<AlertDialogCancel[^>]*className/);
});

test("the dialog follows the design-system rules and never signs the user out itself", () => {
  assert.doesNotMatch(dialog, /backdrop-blur/);
  assert.doesNotMatch(dialog, /useAuth|logout\(|logoutFromServer|authTokenStore|navigate\(/);
  assert.match(dialog, /event\.preventDefault\(\); onConfirm\(\)/, "the action does not close the dialog by itself; the caller decides");
  assert.match(dialog, /disabled=\{busy\}/);
  assert.match(dialog, /if \(!next && !busy\) onCancel\(\)/, "Escape/backdrop are ignored while a logout is running");
});

test("the account menu, mobile drawer and public-map menu open the confirmation instead of logging out directly", () => {
  assert.match(accountMenu, /onSignOut/); // the menu itself is unchanged: it still just calls its handler
  assert.match(rootLayout, /<AccountMenu user=\{user\} onSignOut=\{\(\) => requestLogout\("account"\)\} \/>/);
  assert.match(rootLayout, /data-testid="mobile-signout-button"[\s\S]{0,200}requestLogout\("drawer"\)/);
  assert.doesNotMatch(rootLayout, /onClick=\{\(\) => \{ void handleLogout\(\)/);
  assert.match(rootLayout, /<LogoutConfirmDialog /);
  assert.match(publicMap, /<DropdownMenuItem onSelect=\{requestLogout\}/);
  assert.match(publicMap, /<LogoutConfirmDialog /);
});

test("confirming runs the existing handler once, guarded by a ref (not only by state)", () => {
  for (const source of [rootLayout, publicMap]) {
    assert.match(source, /if \(loggingOut\.current\) return;\s*loggingOut\.current = true;/);
    assert.match(source, /await handleLogout\(\)/);
  }
});

test("forced sign-outs do not go through the confirmation", () => {
  const authContext = read("../contexts/AuthContext.tsx");
  assert.doesNotMatch(authContext, /LogoutConfirm/);
  assert.doesNotMatch(read("../components/PasswordChangeForm.tsx"), /LogoutConfirm/);
  assert.doesNotMatch(read("../api/client.ts"), /LogoutConfirm/);
});
