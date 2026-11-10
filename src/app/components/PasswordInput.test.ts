import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const component = readFileSync(new URL("./PasswordInput.tsx", import.meta.url), "utf8");
const login = readFileSync(new URL("../pages/Login.tsx", import.meta.url), "utf8");
const passwordChange = readFileSync(new URL("./PasswordChangeForm.tsx", import.meta.url), "utf8");
const userManagement = readFileSync(new URL("../pages/UserManagement.tsx", import.meta.url), "utf8");
const routes = readFileSync(new URL("../routes.tsx", import.meta.url), "utf8");

test("hidden password uses EyeOff and exposes the Show password action", () => {
  assert.match(component, /const \[visible, setVisible\] = useState\(false\)/);
  assert.match(component, /type=\{visible \? "text" : "password"\}/);
  assert.match(component, /aria-label=\{`\$\{visible \? "Hide" : "Show"\} \$\{visibilityLabel\}`\}/);
  assert.match(component, /aria-pressed=\{visible\}/);
  assert.match(component, /: <EyeOff[\s\S]*?data-icon="eye-off"/);
  assert.match(component, /visibilityLabel = "password"/);
});

test("visible password uses Eye and exposes the Hide password action", () => {
  assert.match(component, /\? <Eye aria-hidden="true" className="size-4" data-icon="eye"/);
  assert.match(component, /aria-label=\{`\$\{visible \? "Hide" : "Show"\} \$\{visibilityLabel\}`\}/);
});

test("visibility toggle preserves field value and does not submit", () => {
  assert.match(component, /type="button"/);
  assert.match(component, /onMouseDown=\{\(event\) => event\.preventDefault\(\)\}/);
  assert.match(component, /onClick=\{\(\) => setVisible\(\(previous\) => !previous\)\}/);
  assert.match(component, /type=\{visible \? "text" : "password"\}/);
  assert.match(component, /visibilityLabel = "password"/);
});

test("recovery-key visibility actions use recovery-key labels", () => {
  assert.match(component, /aria-label=\{`\$\{visible \? "Hide" : "Show"\} \$\{visibilityLabel\}`\}/);
  assert.match(userManagement, /visibilityLabel="recovery key"/);
});

test("visibility button is keyboard focusable and has a visible focus ring", () => {
  assert.match(component, /focus-visible:ring-2/);
  assert.match(component, /focus-visible:ring-\[var\(--focus-ring\)\]/);
});

test("login password uses the shared visibility control and current-password autofill", () => {
  assert.match(login, /<PasswordInput[\s\S]*?id="password"[\s\S]*?autoComplete="current-password"/);
  assert.doesNotMatch(login, /<Input[\s\S]*?id="password"[\s\S]*?type="password"/);
});

test("normal and forced password changes expose independent controls for all three fields", () => {
  assert.equal((passwordChange.match(/<PasswordInput/g) ?? []).length, 3);
  assert.match(passwordChange, /id="current-password"[\s\S]*?autoComplete="current-password"/);
  assert.match(passwordChange, /id="new-password"[\s\S]*?autoComplete="new-password"/);
  assert.match(passwordChange, /id="confirm-new-password"[\s\S]*?autoComplete="new-password"/);
});

test("User Management password entry fields use independent visibility controls", () => {
  assert.match(userManagement, /<PasswordInput id="initial-password"/);
  assert.match(userManagement, /<PasswordInput id="temporary-password"/);
  assert.match(userManagement, /<PasswordInput id="confirm-temporary-password"/);
  assert.match(userManagement, /id="emergency-current-password"[\s\S]*?visibilityButtonClassName=/);
  assert.match(userManagement, /id="emergency-recovery-key"[\s\S]*?visibilityLabel="recovery key"/);
});

test("Emergency Recovery fields unmount when dismissed, resetting local visibility state", () => {
  assert.match(userManagement, /open=\{Boolean\(emergencyTarget\)\}/);
  assert.match(userManagement, /const closeEmergencyDialog = \(\) => \{\s*setEmergencyTarget\(null\)/);
  assert.match(component, /const \[visible, setVisible\] = useState\(false\)/);
});

test("recovery acknowledgement uses readable foreground on the dark modal", () => {
  assert.match(userManagement, /flex items-start gap-2 text-sm text-fg/);
  assert.doesNotMatch(userManagement, /flex items-start gap-2 text-sm text-slate-800/);
  assert.match(userManagement, /disabled=\{!recoveryAcknowledged\}/);
});

test("the legacy signup prototype is not part of the active router", () => {
  assert.doesNotMatch(routes, /import .*SignUp/);
  assert.doesNotMatch(routes, /path:\s*["']signup["']/);
});
