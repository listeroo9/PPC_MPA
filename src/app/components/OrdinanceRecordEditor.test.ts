import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const editorSource = readFileSync(new URL("./OrdinanceRecordEditor.tsx", import.meta.url), "utf8");
const deleteConfirmationSource = readFileSync(new URL("./OrdinanceDeleteConfirmation.tsx", import.meta.url), "utf8");
const registrySource = readFileSync(new URL("../pages/BackendOrdinances.tsx", import.meta.url), "utf8");
const browserTestSource = readFileSync(new URL("../pages/BackendOrdinanceDetails.browser.test.ts", import.meta.url), "utf8");
const manualEntrySource = readFileSync(new URL("./ManualMpaEntryForm.tsx", import.meta.url), "utf8");
const presentationSource = readFileSync(new URL("./OrdinanceDetailsPresentation.tsx", import.meta.url), "utf8");

test("Admin Ordinance record requests deletion without owning confirmation state", () => {
  assert.match(editorSource, /role === "admin" && onRequestDelete/);
  assert.match(editorSource, />Delete Ordinance</);
  assert.doesNotMatch(editorSource, /deleteConfirmOpen|deletePassword|deleteReason|mergeTargetId/);
  assert.match(editorSource, /data-testid="ordinance-view-details"/);
  assert.match(registrySource, /const \[activeModal, setActiveModal\] = useState<ActiveOrdinanceModal>\(null\)/);
  // the editor, its confirmations and View <-> Correct are hand-offs: the current dialog finishes its exit, then the next one opens
  assert.match(registrySource, /handoff\.goTo\("delete-confirm"\)/);
  assert.match(registrySource, /<DialogPresence show=\{activeModal === "delete-confirm" && Boolean\(editorRecord\) && isAdmin\}[^>]*>\s*<OrdinanceDeleteConfirmation/);
  assert.match(registrySource, /<DialogPresence show=\{editorOpen\}[^>]*><OrdinanceRecordEditor/);
  assert.match(registrySource, /<OrdinanceRecordEditor\s+open\s/);
});

test("page-owned deletion confirmation preserves controlled-delete safeguards", () => {
  assert.match(deleteConfirmationSource, /Delete Ordinance \{ordinance\.number\}\?/);
  assert.match(deleteConfirmationSource, /This is not the same as repealing an Ordinance/);
  assert.match(deleteConfirmationSource, /Current Admin password/);
  assert.match(deleteConfirmationSource, /<PasswordInput[\s\S]*?autoComplete="current-password"[\s\S]*?visibilityLabel="Admin password"/);
  assert.match(deleteConfirmationSource, /onDeleteBlocked: \(reason: OrdinanceDeletionReason\) => void/);
  assert.match(deleteConfirmationSource, /isDependencyBlockedError\(error\)/);
  assert.match(deleteConfirmationSource, /listOrdinances\(\{ search: ordinance\.number \}/);
  assert.match(deleteConfirmationSource, /item\.id !== ordinance\.id/);
  assert.match(deleteConfirmationSource, /Preserve links and provenance under an existing Ordinance/);
  assert.match(deleteConfirmationSource, /Conflicting aggregates, legal relationships, and approval history will block deletion/);
  assert.match(deleteConfirmationSource, /data-testid="ordinance-delete-confirmation"/);
  assert.doesNotMatch(
    deleteConfirmationSource.slice(0, deleteConfirmationSource.indexOf("export function OrdinanceDeleteBlockedConfirmation")),
    /Force Delete Entire Record/,
  );
  assert.match(deleteConfirmationSource, /onClick=\{\(event\) => \{ event\.preventDefault\(\); void confirmDeletion\(\); \}\}/);
  assert.match(deleteConfirmationSource, /catch \(error\)[\s\S]*?setDeletePassword\(""\);[\s\S]*?setDeleteError\(message\)/);
  assert.match(deleteConfirmationSource, /if \(deleting\) return/);
});

test("confirmation close clears transient state and page restores the selected Ordinance view", () => {
  assert.match(deleteConfirmationSource, /const closeConfirmation = \(\) => \{[\s\S]*?setDeletePassword\(""\);[\s\S]*?setMergeTargetId\("none"\);[\s\S]*?onOpenChange\(false\)/);
  assert.match(registrySource, /setDeleteReason\(""\);\s*handoff\.goTo\("editor"\);/);
  assert.match(registrySource, /if \(!open\) \{\s*setFocusDeleteButton\(true\);\s*setDeleteReason\(""\);\s*handoff\.goTo\("editor"\);/);
  assert.match(editorSource, /focusDeleteButton[\s\S]*?deleteButtonRef\.current\?\.focus\(\)/);
});

test("dependency conflict uses one compact page-owned blocked step before Force Delete", () => {
  // UX-11 added the MPA metadata dialog opened from the Ordinance details, as one more page-owned step of the same hand-off.
  assert.match(registrySource, /"editor" \| "delete-confirm" \| "delete-blocked" \| "force-delete-confirm" \| "mpa-metadata" \| null/);
  assert.match(registrySource, /activeModal === "delete-blocked" && Boolean\(editorRecord\) && isAdmin/);
  assert.match(registrySource, /onBack=\{\(\) => handoff\.goTo\("delete-confirm"\)\}/);
  assert.match(registrySource, /setForceDeleteReason\(deleteReason\);\s*handoff\.goTo\("force-delete-confirm"\)/);
  assert.match(deleteConfirmationSource, /data-testid="ordinance-delete-blocked-confirmation"/);
  assert.match(deleteConfirmationSource, /<AlertDialogTitle[^>]*>Deletion blocked<\/AlertDialogTitle>/);
  assert.match(deleteConfirmationSource, /This Ordinance still has protected dependencies and cannot be deleted normally/);
  assert.match(deleteConfirmationSource, /continue to Force Delete/);
  assert.match(deleteConfirmationSource, /Continue to Force Delete/);
  assert.doesNotMatch(
    deleteConfirmationSource.slice(
      deleteConfirmationSource.indexOf("export function OrdinanceDeleteBlockedConfirmation"),
      deleteConfirmationSource.indexOf("export function OrdinanceForceDeleteConfirmation"),
    ),
    /PasswordInput|Current Admin password|<Select\b|Delete Ordinance \{ordinance\.number\}|Force Delete Entire Record/,
  );
  assert.match(browserTestSource, /blockDelete = true/);
  assert.match(browserTestSource, /Back restores only the normal delete confirmation/);
  assert.match(browserTestSource, /only the force-delete confirmation is active/);
  assert.match(browserTestSource, /force delete requires an independent second password/);
  assert.match(browserTestSource, /X returns to the details view without stacking dialogs/);
});

test("Admin Ordinance view exposes the destructive confirmation only from the page controller", () => {
  assert.match(editorSource, /Delete Ordinance<\/Button>/);
  assert.match(deleteConfirmationSource, /AlertDialog open=\{open\} onOpenChange=\{handleOpenChange\}/);
  assert.match(deleteConfirmationSource, /aria-label="Close delete confirmation"/);
});

test("successful deletion closes the record and refreshes the Ordinance and MPA registries", () => {
  assert.match(registrySource, /await deleteOrdinance\([\s\S]*mergeIntoOrdinanceId/);
  assert.match(registrySource, /setActiveModal\(null\)/);
  assert.match(registrySource, /setEditorRecord\(null\)[\s\S]*?setEditorTarget\(undefined\)[\s\S]*?setEditorDetail\(null\)[\s\S]*?setEditorRelationships\(\[\]\)/);
  assert.match(registrySource, /refreshOrdinances\(filters\)/);
  assert.match(registrySource, /refreshMpaLegalData\(mpaId\)/);
  assert.match(registrySource, /ordinanceListHeadingRef\.current\?\.focus\(\)/);
  assert.match(registrySource, /onDelete=\{handleEditorDelete\}/);
});

test("Ordinance editor uses Manual MPA legal labels and preserves date roles", () => {
  const sharedLabels = [
    "Ordinance Number",
    "Ordinance Title",
    "Issuing Body",
    "Adoption Date",
    "Approval Date",
    "Source / Legal Reference",
  ];
  for (const label of sharedLabels) {
    assert.ok(editorSource.includes(label), `Ordinance editor is missing ${label}`);
    assert.ok(manualEntrySource.includes(label), `Manual MPA entry is missing ${label}`);
  }
  // UX-11B: four separate legal dates in every mode (Adoption, Approval, Enacted, Effectivity); none is ever copied from another.
  assert.match(editorSource, /field\("Adoption Date"[\s\S]*field\("Approval Date"[\s\S]*field\("Enacted Date", ordinance\.dateEnacted\)[\s\S]*field\("Effectivity Date", ordinance\.effectivity\)/);
  assert.doesNotMatch(editorSource, /readOnly && field\("Effectivity Date"/, "effectivity is no longer view-only");
  assert.doesNotMatch(editorSource, /Date Enacted \/ Approved/, "enactment is not merged with approval");
  // A correction never changes adoption/approval (role records); enactment/effectivity are corrected under the server's safeguard.
  assert.match(editorSource, /disabled=\{mode === "correct" && \(label === "Adoption Date" \|\| label === "Approval Date"\)\}/);
  assert.match(presentationSource, /adoptionDate: singleRecordedDate\(recordedLegalDates\(detail\.dateRoles, "adoption"\)\)/);
  assert.match(presentationSource, /approvalDate: singleRecordedDate\(recordedLegalDates\(detail\.dateRoles, "approval"\)\)/);
  assert.match(registrySource, /dateEnacted: ordinance\.dateEnacted\?\.trim\(\) \|\| null/);
  assert.doesNotMatch(registrySource, /dateEnacted: null/, "registration no longer discards the enacted date");
  assert.match(registrySource, /if \(updated\.effectivity !== editorRecord\.effectivity\) metadata\.effectivityDate/);
  assert.match(registrySource, /role: "adoption"/);
  assert.match(registrySource, /role: "approval"/);
  assert.match(browserTestSource, /"2007-04-16"/);
  assert.match(browserTestSource, /"2007-05-21"/);
});

test("Related MPA choices use active backend records and preserve aggregate association semantics", () => {
  assert.match(registrySource, /const \{ allMpas, isLoadingMpas, mpaError, refreshMpas \} = useMpa\(\)/);
  assert.match(registrySource, /return allMpas\.map\(\(mpa\) =>/);
  assert.match(editorSource, /mpa\.status === "active" && !mpa\.archived && !mpa\.archivedAt/);
  assert.match(editorSource, /disabled=\{unavailable\}/);
  assert.match(editorSource, /Already linked to Ordinance \$\{mpa\.primaryOrdinance\?\.number/);
  assert.match(editorSource, /Use Amend, Replace, or Repeal for legal changes\./);
  assert.match(editorSource, /Primary Ordinance status could not be verified/);
  assert.match(editorSource, /Unable to load existing MPAs\./);
  assert.match(editorSource, /Retry loading MPAs/);
  assert.match(registrySource, /mpaAssociations: \[\{ mpaId: ordinance\.mpaId, relationshipScope: "primary", isPrimary: true \}\]/);
  assert.match(registrySource, /mpaLoading=\{isLoadingMpas\}[\s\S]*mpaError=\{mpaError\}/);
  assert.match(registrySource, /refreshMpas\(\)/);
  assert.match(browserTestSource, /primary_ordinance_status: "linked"/);
  assert.match(browserTestSource, /Already linked to Ordinance 325/);
  assert.match(browserTestSource, /assert\.equal\(await stPaulOption\.isDisabled\(\), true\)/);
  assert.match(browserTestSource, /assert\.equal\(await lacsonOption\.isDisabled\(\), false\)/);
});
