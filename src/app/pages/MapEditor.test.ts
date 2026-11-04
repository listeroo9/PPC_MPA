import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./MapEditor.tsx", import.meta.url), "utf8");
const historicalBranchStart = source.indexOf("if (!mpaWritesEnabled && !showAdvancedSpatialManagement)");
const writeDisabledBranch = source.slice(
  historicalBranchStart,
  source.indexOf("if (!mpaWritesEnabled) {", historicalBranchStart),
);
const advancedBranchStart = source.indexOf("if (!mpaWritesEnabled) {", historicalBranchStart);
const advancedBranch = source.slice(
  advancedBranchStart,
  source.indexOf("\n  return (\n    <div className={`space-y-6", advancedBranchStart),
);

test("historical map presentation is primary and backend spatial controls remain available in advanced management", () => {
  assert.match(writeDisabledBranch, /All MPAs \(\{spatialMpas\.length\}\)/);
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
  assert.match(writeDisabledBranch, /Advanced spatial management/);
  assert.match(
    advancedBranch,
    /<CardContent className="map-light-surface relative h-full p-0">[\s\S]*?<SimpleMapView/,
  );
  assert.match(
    advancedBranch,
    /isAdmin && readOnlyMpa && !readOnlyMpa\.archived && readOnlyMpa\.status === "active"[\s\S]*?onClick=\{openNewComponentDialog\}[\s\S]*?Add component/,
  );
  assert.match(advancedBranch, /<MpaMetadataDialog[\s\S]*?open=\{metadataDialogOpen\}/);
  assert.match(advancedBranch, /<SpatialComponentMetadataDialog[\s\S]*?open=\{componentDialogOpen\}/);
  assert.match(advancedBranch, /<BackendBoundaryDraftDialog[\s\S]*?open=\{boundaryDraftDialogOpen\}/);
});
