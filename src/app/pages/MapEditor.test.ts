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
  assert.match(writeDisabledBranch, /All MPAs \(\{mapSpatialMpas\.length\}\)/);
  assert.match(writeDisabledBranch, /onMpaSelect=\{\(mpa\) => void handleOpenMpaRecord\(mpa\)\}/);
  assert.match(writeDisabledBranch, /onClick=\{\(\) => void handleOpenMpaRecord\(mpa\)\}/);
  assert.doesNotMatch(writeDisabledBranch, /map-editor-coordinates|mapSelectedMpa && \(\s*<Card>/);
  assert.doesNotMatch(writeDisabledBranch, /Edit Shape/);
  assert.match(writeDisabledBranch, /mode=\{recordFormMode\}/);
  assert.match(source, /const \[recordModalOpen, setRecordModalOpen\] = useState\(false\)/);
  assert.doesNotMatch(writeDisabledBranch, /key=\{recordFormMode/);
  assert.match(source, /loadManualMpaRecord\(mpa\)\.then\(\(record\) => \{[\s\S]*?setRecordModalOpen\(true\)/);
  assert.match(writeDisabledBranch, /onCancelEdit=\{returnToMpaRecordView\}/);
  assert.match(writeDisabledBranch, /onRequestEdit=/);
  assert.match(writeDisabledBranch, /bg-blue-700/);
  assert.match(writeDisabledBranch, /bg-slate-900/);
  assert.doesNotMatch(writeDisabledBranch, /View Details|Edit Record|Boundary Management/);
  assert.match(writeDisabledBranch, /onRequestEdit=\{isAdmin && recordMpaBeingEdited \? \(\) => setRecordFormMode\("edit"\)/);
  assert.match(writeDisabledBranch, /onEditBoundaryDraft=\{openRecordBoundaryDraft\}/);
  assert.match(writeDisabledBranch, /onSubmitBoundaryDraft=\{submitRecordBoundaryDraft\}/);
  assert.match(formSource, /!isViewMode && <Button[^>]*onClick=\{addBoundaryComponent\}[^>]*>[\s\S]*?Add component/);
  assert.doesNotMatch(writeDisabledBranch, /MpaMetadataDialog|SpatialComponentMetadataDialog/);
  assert.doesNotMatch(writeDisabledBranch, /Boundary Management|Add spatial component|Edit MPA metadata/);
});
