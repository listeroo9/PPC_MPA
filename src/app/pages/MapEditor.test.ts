import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./MapEditor.tsx", import.meta.url), "utf8");
const formSource = readFileSync(new URL("../components/ManualMpaEntryForm.tsx", import.meta.url), "utf8");
const historicalBranchStart = source.indexOf("if (!mpaWritesEnabled && !showAdvancedSpatialManagement)");
const writeDisabledBranch = source.slice(
  historicalBranchStart,
  source.indexOf("if (!mpaWritesEnabled) {", historicalBranchStart),
);

const MANAGEMENT_HEADING = /<h1[^>]*>\s*Boundary Management\s*<\/h1>/;
const managementBranch = source.slice(source.indexOf("if (!mpaWritesEnabled) {", historicalBranchStart));

test("MPA cards open the record modal; spatial editing stays in it, with one selected-MPA entry to Boundary Management", () => {
  // UI-5: the list and the map now SELECT an MPA (shown in the side panel); "Open MPA record" opens the record modal.
  assert.match(writeDisabledBranch, /listTitle="All MPAs"/);
  assert.match(writeDisabledBranch, /listCount=\{mapSpatialMpas\.length\}/);
  assert.match(writeDisabledBranch, /onMpaSelect=\{\(mpa\) => selectMpaFromMap\(mpa\)\}/);
  assert.match(writeDisabledBranch, /onSelect=\{\(mpa\) => selectMpaFromMap\(mpa\)\}/);
  assert.match(writeDisabledBranch, /onOpenRecord=\{\(\) => \{ closeSheet\(\); void handleOpenMpaRecord\(selectedForPanel\); \}\}/);
  assert.match(writeDisabledBranch, /<Link to="\/dashboard\/map">[\s\S]*?View Map/, "explicit way back to View Map");
  assert.match(writeDisabledBranch, /componentLabelMode="selected-multi"/);
  assert.doesNotMatch(writeDisabledBranch, /map-editor-coordinates|mapSelectedMpa && \(\s*<Card>/);
  assert.doesNotMatch(writeDisabledBranch, /Edit Shape/);
  assert.match(writeDisabledBranch, /mode=\{recordFormMode\}/);
  assert.match(source, /const \[recordModalOpen, setRecordModalOpen\] = useState\(false\)/);
  assert.doesNotMatch(writeDisabledBranch, /key=\{recordFormMode/);
  assert.match(source, /loadManualMpaRecord\(mpa\)\.then\(\(record\) => \{[\s\S]*?setRecordModalOpen\(true\)/);
  assert.match(writeDisabledBranch, /onCancelEdit=\{returnToMpaRecordView\}/);
  assert.match(writeDisabledBranch, /onRequestEdit=/);
  assert.match(writeDisabledBranch, /<MpaListPanel/);
  assert.doesNotMatch(writeDisabledBranch, /bg-blue-700|bg-slate-900|map-light-surface/);
  assert.doesNotMatch(writeDisabledBranch, /View Details|Edit Record/);
  assert.match(writeDisabledBranch, /onRequestEdit=\{isAdmin && recordMpaBeingEdited \? \(\) => \{ setRecordFormMode\("edit"\); recordHandoff\.goTo\(true\); \}/);
  assert.match(writeDisabledBranch, /onEditBoundaryDraft=\{openRecordBoundaryDraft\}/);
  assert.match(writeDisabledBranch, /onSubmitBoundaryDraft=\{submitRecordBoundaryDraft\}/);
  assert.match(formSource, /!isViewMode && <Button[^>]*onClick=\{addBoundaryComponent\}[^>]*>[\s\S]*?Add component/);
  // Only the MPA metadata dialog is shared with the record modal (Staff "Propose change"); component dialogs stay in management.
  assert.doesNotMatch(writeDisabledBranch, /SpatialComponentMetadataDialog/);
  assert.doesNotMatch(writeDisabledBranch, /<MpaMetadataDialog/, "the dialog is defined once, outside the map branch");
  assert.match(writeDisabledBranch, /\{mpaMetadataDialog\}/);
  // Staff get the proposal action in the read-only record; Admins keep Edit. Neither changes the record from the modal.
  assert.match(writeDisabledBranch, /onRequestProposal=\{isStaffOnly && recordMpaBeingEdited \? proposeMpaChangeFromRecord : undefined\}/);
  assert.match(writeDisabledBranch, /onExited=\{\(\) => \{ recordHandoff\.flush\(\); openPendingProposal\(\); \}\}/);
  assert.doesNotMatch(writeDisabledBranch, /Add spatial component|Edit MPA metadata/);
  // The map workspace itself never renders the management view or its heading.
  assert.doesNotMatch(writeDisabledBranch, MANAGEMENT_HEADING);
});

test("Boundary Management is reachable only through the selected-MPA \"Records & components\" entry, and the proposal dialogs live there", () => {
  // Exactly one way in (the setter is only ever called with true from that button).
  assert.equal(source.split("setShowAdvancedSpatialManagement(true)").length - 1, 1);
  const panelStart = writeDisabledBranch.indexOf("<SpatialSelectionPanel");
  const panelEnd = writeDisabledBranch.indexOf("</SpatialSelectionPanel>");
  const entry = writeDisabledBranch.indexOf("setShowAdvancedSpatialManagement(true)");
  assert.ok(panelStart > -1 && entry > panelStart && entry < panelEnd, "the entry sits inside the selection panel");
  const panel = writeDisabledBranch.slice(panelStart, panelEnd);
  assert.match(panel, /<Button[^>]*onClick=\{\(\) => \{ closeSheet\(\); setShowAdvancedSpatialManagement\(true\); \}\}[^>]*>\s*Records &amp; components\s*<\/Button>/);
  // The selection panel only exists while an MPA is selected, so there is no entry without a selection.
  assert.match(writeDisabledBranch, /detail=\{selectedForPanel \? \(\{ closeSheet \}\) => \(/);
  assert.match(writeDisabledBranch, /\) : undefined\}/);
  // The management view, its heading and the metadata/component dialogs belong to the later branch only.
  assert.match(managementBranch, MANAGEMENT_HEADING);
  // The single metadata dialog element (Staff proposal mode for Staff) is rendered in the management view as well.
  assert.match(managementBranch, /\{mpaMetadataDialog\}/);
  assert.equal(source.split("<MpaMetadataDialog").length - 1, 1);
  assert.match(source, /<MpaMetadataDialog[\s\S]*?proposal=\{isStaffOnly\}[\s\S]*?\/>/);
  assert.match(managementBranch, /<SpatialComponentMetadataDialog/);
  assert.match(managementBranch, /onClick=\{\(\) => setShowAdvancedSpatialManagement\(false\)\}>Return to map editor/);
});
