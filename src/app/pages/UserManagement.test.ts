import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./UserManagement.tsx", import.meta.url), "utf8");

test("recovery input blocks backdrop and Escape dismissal", () => {
  const inputDialog = source.slice(
    source.indexOf("open={Boolean(emergencyTarget)}"),
    source.indexOf("<AlertDialog\n", source.indexOf("open={Boolean(emergencyTarget)}")),
  );
  assert.match(inputDialog, /onInteractOutside=\{\(event\) => event\.preventDefault\(\)\}/);
  assert.match(inputDialog, /onEscapeKeyDown=\{\(event\) => event\.preventDefault\(\)\}/);
});

test("empty input may close immediately, but entered credentials require discard confirmation", () => {
  assert.match(source, /if \(emergencyCurrentPassword \|\| emergencyRecoveryKey\) \{\s*setDiscardEmergencyOpen\(true\)/);
  assert.match(source, /<AlertDialogTitle>Discard recovery information\?<\/AlertDialogTitle>/);
  assert.match(source, /The entered password and recovery key will be cleared\./);
  assert.match(source, /<AlertDialogCancel>Continue Editing<\/AlertDialogCancel>/);
  assert.match(source, /onClick=\{closeEmergencyDialog\}[\s\S]*?>\s*Discard\s*</);
});

test("continue editing preserves the active recovery form", () => {
  assert.match(source, /<AlertDialogCancel>Continue Editing<\/AlertDialogCancel>/);
  assert.match(source, /onOpenChange=\{setDiscardEmergencyOpen\}/);
  assert.match(source, /const closeEmergencyDialog = \(\) => \{\s*setEmergencyTarget\(null\)/);
});

test("discard clears sensitive input and confirmation state", () => {
  assert.match(source, /const clearEmergencyCredentials = \(\) => \{\s*setEmergencyCurrentPassword\(""\);\s*setEmergencyRecoveryKey\(""\);\s*setEmergencyConfirmed\(false\);/);
  assert.match(source, /const closeEmergencyDialog = \(\) => \{\s*setEmergencyTarget\(null\);\s*setEmergencyError\(""\);\s*setDiscardEmergencyOpen\(false\);\s*clearEmergencyCredentials\(\);/);
});

test("successful result blocks backdrop dismissal", () => {
  const resultDialog = source.slice(
    source.indexOf("open={Boolean(recoveryResult)}"),
    source.indexOf("</DialogContent>", source.indexOf("open={Boolean(recoveryResult)}")),
  );
  assert.match(resultDialog, /onInteractOutside=\{\(event\) => event\.preventDefault\(\)\}/);
});

test("successful result blocks Escape dismissal", () => {
  const resultDialog = source.slice(
    source.indexOf("open={Boolean(recoveryResult)}"),
    source.indexOf("</DialogContent>", source.indexOf("open={Boolean(recoveryResult)}")),
  );
  assert.match(resultDialog, /onEscapeKeyDown=\{\(event\) => event\.preventDefault\(\)\}/);
});

test("Done and the close icon are unavailable before acknowledgement", () => {
  const resultDialog = source.slice(
    source.indexOf("open={Boolean(recoveryResult)}"),
    source.indexOf("</DialogContent>", source.indexOf("open={Boolean(recoveryResult)}")),
  );
  assert.match(resultDialog, /closeButtonDisabled=\{!recoveryAcknowledged\}/);
  assert.match(resultDialog, /disabled=\{!recoveryAcknowledged\}/);
});

test("acknowledgement enables deliberate result dismissal", () => {
  const resultDialog = source.slice(
    source.indexOf("open={Boolean(recoveryResult)}"),
    source.indexOf("</DialogContent>", source.indexOf("open={Boolean(recoveryResult)}")),
  );
  assert.match(source, /I have securely saved or transferred the temporary password\./);
  assert.match(resultDialog, /checked=\{recoveryAcknowledged\}/);
  assert.match(resultDialog, /onChange=\{\(event\) => setRecoveryAcknowledged\(event\.target\.checked\)\}/);
  assert.match(resultDialog, /onClick=\{closeRecoveryResult\}[\s\S]*?>\s*Done\s*</);
  assert.match(source, /const requestRecoveryResultClose = \(\) => \{\s*if \(recoveryAcknowledged\) closeRecoveryResult\(\);/);
});

test("Cancel closes without confirmation when both sensitive fields are empty", () => {
  assert.match(source, /onClick=\{requestEmergencyDialogClose\}>\s*Cancel\s*</);
  assert.match(source, /if \(emergencyCurrentPassword \|\| emergencyRecoveryKey\) \{\s*setDiscardEmergencyOpen\(true\);\s*return;\s*\}\s*closeEmergencyDialog\(\);/);
});

test("input close icon uses the same guarded dismissal as Cancel", () => {
  const inputDialog = source.slice(
    source.indexOf("open={Boolean(emergencyTarget)}"),
    source.indexOf("<AlertDialog\n", source.indexOf("open={Boolean(emergencyTarget)}")),
  );
  assert.match(inputDialog, /onCloseButtonClick=\{requestEmergencyDialogClose\}/);
  assert.match(inputDialog, /onOpenChange=\{\(open\) => \{ if \(!open\) requestEmergencyDialogClose\(\); \}\}/);
});

test("closing the result removes the one-time password from component state", () => {
  assert.match(source, /const closeRecoveryResult = \(\) => \{\s*setRecoveryResult\(null\);\s*setRecoveryAcknowledged\(false\);/);
  assert.match(source, /This temporary password is shown only once\./);
  assert.match(source, /cannot use it until the account is deliberately reactivated/);
  assert.match(source, /required to change this password/);
  assert.match(source, /flex items-start gap-2 text-sm text-slate-200/);
});

test("recovery credentials and result are not written to browser storage", () => {
  assert.doesNotMatch(source, /(?:localStorage|sessionStorage)\s*\.\s*(?:setItem|set)\s*\(/);
  assert.doesNotMatch(source, /console\.(?:log|info|warn|error)\s*\(/);
});

test("Admin reset asks for actor password and recovery key while Staff reset stays simple", () => {
  const resetDialog = source.slice(
    source.indexOf("open={Boolean(resetTarget)}"),
    source.indexOf("open={Boolean(emergencyTarget)}"),
  );
  assert.match(resetDialog, /Resetting another Administrator requires your current password and the Admin Recovery Key/);
  assert.match(resetDialog, /resetTarget\?\.role === "admin"/);
  assert.match(resetDialog, /id="reset-current-admin-password"/);
  assert.match(resetDialog, /id="reset-admin-recovery-key"/);
  assert.match(resetDialog, /visibilityLabel="recovery key"/);
  assert.doesNotMatch(resetDialog, /no valid active session|offline|active refresh session/i);
  assert.match(source, /candidate\.userId === currentUser\?\.id/);
});

test("Admin reset credentials are transient and cleared after success or cancellation", () => {
  assert.match(source, /const \[resetCurrentPassword, setResetCurrentPassword\] = useState\(""\)/);
  assert.match(source, /const \[resetRecoveryKey, setResetRecoveryKey\] = useState\(""\)/);
  assert.match(source, /const clearPasswordResetState = \(\) => \{\s*setTemporaryPassword\(""\);\s*setConfirmTemporaryPassword\(""\);\s*setResetCurrentPassword\(""\);\s*setResetRecoveryKey\(""\);/);
  assert.match(source, /closePasswordReset\(\);\s*setSelected\(updated\)/);
  assert.match(source, /if \(resetTarget\.role === "admin"\) \{\s*setResetCurrentPassword\(""\);\s*setResetRecoveryKey\(""\);/);
  assert.match(source, /onOpenChange=\{\(open\) => \{ if \(!open\) closePasswordReset\(\); \}\}/);
  assert.doesNotMatch(source, /(?:localStorage|sessionStorage)\s*\.\s*(?:setItem|set)\s*\(/);
});
