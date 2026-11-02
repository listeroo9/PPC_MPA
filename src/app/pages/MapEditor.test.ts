import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./MapEditor.tsx", import.meta.url), "utf8");
const writeDisabledBranch = source.slice(
  source.indexOf("if (!mpaWritesEnabled)"),
  source.indexOf("\n  return (\n    <div className={`space-y-6", source.indexOf("if (!mpaWritesEnabled)")),
);

test("backend spatial controls remain clickable and mount their Admin dialogs", () => {
  assert.match(
    writeDisabledBranch,
    /<CardContent className="map-light-surface relative h-full p-0">[\s\S]*?<SimpleMapView/,
  );
  assert.match(
    writeDisabledBranch,
    /isAdmin && readOnlyMpa && !readOnlyMpa\.archived && readOnlyMpa\.status === "active"[\s\S]*?onClick=\{openNewComponentDialog\}[\s\S]*?Add component/,
  );
  assert.match(writeDisabledBranch, /<MpaMetadataDialog[\s\S]*?open=\{metadataDialogOpen\}/);
  assert.match(writeDisabledBranch, /<SpatialComponentMetadataDialog[\s\S]*?open=\{componentDialogOpen\}/);
  assert.match(writeDisabledBranch, /<BackendBoundaryDraftDialog[\s\S]*?open=\{boundaryDraftDialogOpen\}/);
});
