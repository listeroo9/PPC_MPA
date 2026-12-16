import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { MPA, MpaSpatialComponent } from "../../data/mockData.ts";
import { summarizeMpaBoundaries } from "./mpaBoundarySummary.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const component = (id: string, statuses: string[], extra: Partial<MpaSpatialComponent> = {}): MpaSpatialComponent => ({
  id, mpaId: "mpa-1", name: id, componentType: "reserve", status: "active", displayOrder: 0,
  geometry: { polygons: [] },
  boundaryVersions: statuses.map((status, index) => ({ id: `${id}-v${index}`, status })),
  ...extra,
} as unknown as MpaSpatialComponent);

const mpa = (components: MpaSpatialComponent[]) => ({ id: "mpa-1", name: "Test MPA", spatialComponents: components, coordinates: [] } as unknown as MPA);

test("the boundary summary separates lifecycle flags and never invents an area", () => {
  assert.equal(summarizeMpaBoundaries(mpa([component("a", ["current"])])).hasCurrent, true);
  const pending = summarizeMpaBoundaries(mpa([component("a", ["current"]), component("b", ["pending", "draft"])]));
  assert.deepEqual([pending.hasCurrent, pending.hasPending, pending.hasDraft, pending.state], [true, true, true, "pending"]);
  assert.equal(pending.calculatedAreaLabel, "Displayed boundary area", "a mixed display is never labeled as the current GIS area");
  assert.equal(pending.calculatedAreaHa, undefined, "no geometry means no area, calculated or estimated");
  const draftOnly = summarizeMpaBoundaries(mpa([component("a", ["draft"])]));
  assert.equal(draftOnly.calculatedAreaLabel, "Recorded boundary area");
  assert.equal(draftOnly.calculatedAreaHa, undefined, "no geometry means no calculated area");
  assert.equal(summarizeMpaBoundaries(mpa([])).state, "none");
});

test("the workspace is token-only, never hides attribution, and the phone panel is non-modal", () => {
  const workspace = read("./SpatialWorkspace.tsx");
  assert.match(workspace, /aria-expanded=\{listOpen\}/);
  assert.match(workspace, /aria-controls=\{listOpen \? "spatial-list-panel" : undefined\}/);
  assert.match(workspace, /pb-\[var\(--safe-bottom\)\]/);
  assert.match(workspace, /<Sheet open=\{detailOpen && hasDetail && !sheetMode\}/);
  assert.match(workspace, /closeSheet: \(\) => setDetailOpen\(false\)/, "details can dismiss the sheet before another modal opens");
  assert.match(workspace, /left-3[\s\S]*right-3[\s\S]*bottom-3/, "one 12px inset system for map overlays");
  assert.doesNotMatch(workspace, /100vh|viewport-fit|calc\(100vh/);
  assert.match(workspace, /useFillViewport/);
  assert.match(read("./useFillViewport.ts"), /visualViewport/);
  assert.doesNotMatch(read("../../../styles/spatial.css"), /attribution[^}]*display:\s*none/);
});

test("the selection panel launches existing flows only: no approve or apply controls of its own", () => {
  const panel = read("./SpatialSelectionPanel.tsx");
  assert.match(panel, /Open MPA record/);
  // POL-02: the area lines come from the shared selected-MPA header; the editor always shows the declared line, even when not recorded
  assert.match(panel, /<SelectedMpaHeader/);
  assert.match(panel, /declaredArea="always"/);
  const header = read("./SelectedMpaHeader.tsx");
  assert.match(header, /Declared legal area/);
  assert.match(header, /calculatedAreaLabel = "Calculated GIS area"/);
  assert.match(panel, /\/dashboard\/admin-approvals/);
  assert.doesNotMatch(panel, />\s*(Approve|Apply Boundary|Reject)\s*</, "approval and direct-apply controls stay in their existing workflows");
  assert.match(panel, /Staff cannot approve boundaries/);
  const details = read("../BackendSpatialDetails.tsx");
  assert.match(details, /Parent-first:/);
  assert.match(details, /Declared legal area/);
  assert.match(details, /StatusBadge/);
});

test("Manual MPA save failures are persistent inline errors owned by the Map Editor", () => {
  const editor = read("../../pages/MapEditor.tsx");
  assert.match(editor, /const \[manualMpaError, setManualMpaError\]/);
  assert.match(editor, /submitError=\{manualMpaError\}/);
  assert.match(editor, /const message = `Unable to save the MPA record: \$\{getApiErrorMessage\(error\)\}`;\s*setManualMpaError\(message\);/);
  const form = read("../ManualMpaEntryForm.tsx");
  assert.match(form, /data-testid="mpa-submit-error"/);
  assert.match(form, /previousBaselineRef/);
});

test("component letters: the shared default draws all; the authenticated and public maps use selected-multi", () => {
  const map = read("../SimpleMapView.tsx");
  assert.match(map, /componentLabelMode = "all"/);
  assert.match(map, /markers\.length >= 2/);
  assert.match(read("../../pages/AuthenticatedMap.tsx"), /componentLabelMode="selected-multi"/);
  assert.match(read("../../pages/PublicMapViewer.tsx"), /componentLabelMode="selected-multi"/, "the public map follows the same clarity rule");
});
