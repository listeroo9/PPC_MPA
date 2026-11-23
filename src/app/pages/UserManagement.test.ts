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
  assert.match(source, /flex items-start gap-2 text-sm text-fg/);
});

test("recovery credentials and result are not written to browser storage", () => {
  assert.doesNotMatch(source, /(?:localStorage|sessionStorage)\s*\.\s*(?:setItem|set)\s*\(/);
  assert.doesNotMatch(source, /console\.(?:log|info|warn|error)\s*\(/);
});

test("Admin reset asks for Protected Authority credentials while Staff reset stays simple", () => {
  const resetDialog = source.slice(
    source.indexOf("open={Boolean(resetTarget)}"),
    source.indexOf("open={Boolean(emergencyTarget)}"),
  );
  assert.match(resetDialog, /Protected Authority action/);
  assert.match(resetDialog, /\{resetNeeds && <AuthorityCredentialsFields idPrefix="reset"/);
  assert.match(resetDialog, /disabled=\{isSaving \|\| \(resetNeeds && !isHolder\)\}/);
  assert.match(resetDialog, /Set a temporary password for \$\{resetTarget\?\.displayName\}/, "Staff targets keep the simple wording");
  assert.doesNotMatch(resetDialog, /recovery key|id="reset-current-admin-password"|id="reset-admin-recovery-key"/i);
  assert.match(source, /candidate\.userId === currentUser\?\.id/);
});

test("Admin reset credentials are transient and cleared after success, failure or cancellation", () => {
  assert.match(source, /const \[authPassword, setAuthPassword\] = useState\(""\)/);
  assert.match(source, /const \[authCode, setAuthCode\] = useState\(""\)/);
  assert.match(source, /const clearPasswordResetState = \(\) => \{\s*setTemporaryPassword\(""\);\s*setConfirmTemporaryPassword\(""\);\s*clearAuthority\(\);/);
  assert.match(source, /closePasswordReset\(\);\s*setSelected\(updated\)/);
  assert.match(source, /if \(resetNeeds\) clearAuthority\(\);/);
  assert.match(source, /if \(!anyAccountDialogOpen\) \{ setAuthPassword\(""\); setAuthCode\(""\); \}/, "every close path clears the credentials");
  assert.match(source, /onOpenChange=\{\(open\) => \{ if \(!open\) closePasswordReset\(\); \}\}/);
  assert.doesNotMatch(source, /(?:localStorage|sessionStorage)\s*\.\s*(?:setItem|set)\s*\(/);
});

test("Protected Authority fields appear only for actions that need them, and Staff operations add no extra step", () => {
  assert.match(source, /\{createNeeds && <AuthorityCredentialsFields idPrefix="create"/);
  assert.match(source, /\{editNeeds && <AuthorityCredentialsFields idPrefix="edit"/);
  assert.match(source, /\{deleteNeeds && <AuthorityCredentialsFields idPrefix="delete"/);
  assert.match(source, /\.\.\.\(createNeeds \? \{ authority:/);
  assert.match(source, /\.\.\.\(editNeeds \? \{ authority:/);
  assert.match(source, /\.\.\.\(resetNeeds \? \{ authority:/);
  assert.match(source, /\.\.\.\(deleteNeeds \? \{ authorityCode:/);
});

test("permanent deletion shows target identity and asks for the acting Admin password (plus the authenticator code for Admin targets)", () => {
  const deleteDialog = source.slice(
    source.indexOf("open={Boolean(deleteTarget)}"),
    source.indexOf("<AlertDialog\n", source.indexOf("open={Boolean(deleteTarget)}")),
  );
  assert.match(deleteDialog, /<DialogTitle>Delete Account Permanently<\/DialogTitle>/);
  assert.match(deleteDialog, /deleteTarget\.email/);
  assert.match(deleteDialog, /Role: \{roleLabel\(deleteTarget\.role\)\}/);
  assert.match(deleteDialog, /Status: \{statusLabel\(deleteTarget\.status\)\}/);
  assert.match(deleteDialog, /Enter your current Admin password/);
  assert.match(source, /currentPassword: deleteCurrentPassword,\s*\.\.\.\(deleteNeeds \? \{ authorityCode: authCode\.trim\(\) \} : \{\}\)/);
  assert.match(deleteDialog, /disabled=\{isSaving \|\| !deleteCurrentPassword \|\| \(deleteNeeds && \(!isHolder \|\| !isAuthorityCode\(authCode\)\)\)\}/);
  assert.doesNotMatch(deleteDialog, /type="email"|deleteConfirmation|exact email/i);
  assert.doesNotMatch(deleteDialog, /target.*password/i);
});

test("permanent deletion clears credentials on close and after a failed request", () => {
  assert.match(source, /const closeDeleteDialog = \(\) => \{\s*setDeleteTarget\(null\);\s*setDeleteCurrentPassword\(""\);\s*setDeleteError\(""\);/);
  assert.match(source, /catch \(deleteError\) \{\s*setDeleteCurrentPassword\(""\);/);
  assert.doesNotMatch(source, /(?:localStorage|sessionStorage)\s*\.\s*(?:setItem|set)\s*\(/);
});

test("permanent deletion refreshes the list on success and displays backend errors", () => {
  const handler = source.slice(
    source.indexOf("const savePermanentDelete"),
    source.indexOf("const savePasswordReset"),
  );
  assert.match(handler, /await permanentlyDeleteUser\(deleteTarget\.userId/);
  assert.match(handler, /closeDeleteDialog\(\);\s*setSelected\(null\);\s*await reloadUsers\(\)/);
  assert.match(handler, /catch \(deleteError\)[\s\S]*?setDeleteError\(message\)/);
  assert.match(source, /\{deleteError && <InlineAlert tone="danger" role="alert"(?: motion="enter")?><p>\{deleteError\}<\/p><\/InlineAlert>\}/);
});

test("permanent deletion is unavailable for the acting user's own account", () => {
  assert.match(source, /disabled=\{selected\.userId === currentUser\?\.id\}/);
  assert.match(source, /You cannot delete your own account\./);
});

test("permanent deletion explains that access ends but history is kept, and no longer tells people to deactivate instead", () => {
  const deleteDialog = source.slice(
    source.indexOf("open={Boolean(deleteTarget)}"),
    source.indexOf("<AlertDialog\n", source.indexOf("open={Boolean(deleteTarget)}")),
  );
  assert.match(deleteDialog, /lose access permanently/);
  assert.match(deleteDialog, /can no longer sign in and cannot be restored/);
  assert.match(deleteDialog, /is kept and still shows who did it/);
  assert.match(deleteDialog, /<DialogTitle>Delete Account Permanently<\/DialogTitle>/, "the existing action and title are unchanged");
  assert.doesNotMatch(deleteDialog, /deactivate those accounts instead|meaningful\s+operational history/);
  assert.doesNotMatch(source, /Remove Account/, "no second removal button");
});
