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

test("MPA cards open the record modal and spatial editing stays within that workflow", () => {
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
  assert.doesNotMatch(writeDisabledBranch, /View Details|Edit Record|Boundary Management/);
  assert.match(writeDisabledBranch, /onRequestEdit=\{isAdmin && recordMpaBeingEdited \? \(\) => \{ setRecordFormMode\("edit"\); recordHandoff\.goTo\(true\); \}/);
  assert.match(writeDisabledBranch, /onEditBoundaryDraft=\{openRecordBoundaryDraft\}/);
  assert.match(writeDisabledBranch, /onSubmitBoundaryDraft=\{submitRecordBoundaryDraft\}/);
  assert.match(formSource, /!isViewMode && <Button[^>]*onClick=\{addBoundaryComponent\}[^>]*>[\s\S]*?Add component/);
  assert.doesNotMatch(writeDisabledBranch, /MpaMetadataDialog|SpatialComponentMetadataDialog/);
  assert.doesNotMatch(writeDisabledBranch, /Boundary Management|Add spatial component|Edit MPA metadata/);
});
