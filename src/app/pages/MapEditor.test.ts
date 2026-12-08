import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./MapEditor.tsx", import.meta.url), "utf8");
const formSource = readFileSync(new URL("../components/ManualMpaEntryForm.tsx", import.meta.url), "utf8");
// The map workspace is the only rendered branch (mpaWritesEnabled is always false); the unreachable legacy editor follows it.
const workspaceStart = source.indexOf("if (!mpaWritesEnabled) {");
const legacyStart = source.indexOf("<div className={`space-y-6 ${editorLayoutClass}`}>", workspaceStart);
const writeDisabledBranch = source.slice(workspaceStart, legacyStart);

const MANAGEMENT_HEADING = /<h1[^>]*>\s*Boundary Management\s*<\/h1>/;

test("MPA cards open the record modal; spatial editing stays in it, and the workspace is the only management view", () => {
  // UI-5: the list and the map now SELECT an MPA (shown in the side panel); "Open MPA record" opens the record modal.
  assert.match(writeDisabledBranch, /listTitle="All MPAs"/);
  // POL-02: the list count follows the shared search field (name or barangay), as on the public map and View Map
  assert.match(writeDisabledBranch, /listCount=\{mapListMpas\.length\}/);
  assert.match(writeDisabledBranch, /<MapSearchField id=\{placement === "panel" \? "map-editor-search-panel" : "map-editor-search"\}[^>]*onChange=\{setMapQuery\}/);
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
  // POL-03: the workspace metadata action opens the shared record form in its metadata scope (the separate metadata dialog is retired).
  // It and the lifecycle, component and boundary-draft dialogs are each defined once, outside the branch, and rendered by the workspace.
  assert.doesNotMatch(source, /MpaMetadataDialog/, "the separate metadata dialog is retired");
  assert.doesNotMatch(writeDisabledBranch, /scope="metadata"/, "the metadata-scope form is defined once, outside the map branch");
  assert.match(writeDisabledBranch, /\{mpaMetadataDialog\}/);
  for (const shared of ["lifecycleRequestDialog", "componentMetadataDialog", "boundaryDraftDialog"]) {
    assert.match(writeDisabledBranch, new RegExp(`\\{${shared}\\}`), `the workspace renders the shared ${shared}`);
  }
  assert.doesNotMatch(writeDisabledBranch, /<SpatialComponentMetadataDialog|<BackendBoundaryDraftDialog|<Dialog open=\{lifecycleRequest/, "no second copy in the workspace");
  // Staff get the proposal action in the read-only record; Admins keep Edit. POL-03: "Propose change" opens the SAME record edit form
  // (View -> Edit hand-off), submitted through its own record-proposal handler, never the new-MPA (mpa/create) handler or a direct save.
  assert.match(writeDisabledBranch, /onRequestProposal=\{isStaffOnly && recordMpaBeingEdited \? proposeMpaChangeFromRecord : undefined\}/);
  assert.match(source, /const proposeMpaChangeFromRecord = \(\) => \{[\s\S]*?setRecordFormMode\("edit"\);\s*recordHandoff\.goTo\(true\);/);
  assert.match(writeDisabledBranch, /onSubmitRecordProposal=\{isStaffOnly && recordFormMode === "edit" && recordMpaBeingEdited \? handleSubmitRecordProposal : undefined\}/);
  assert.match(writeDisabledBranch, /onSubmitForApproval=\{handleSendNewMpaRequest\}/);
  assert.match(writeDisabledBranch, /<DialogPresence show=\{recordModalOpen\} onExited=\{recordHandoff\.flush\}>/);
  assert.doesNotMatch(writeDisabledBranch, /Add spatial component|Edit MPA metadata/);
  // The map workspace itself never renders the management view or its heading.
  assert.doesNotMatch(writeDisabledBranch, MANAGEMENT_HEADING);
});

test("POL-02: the Map Editor uses the shared map interface (colour modes, legend, list, search) of the public map and View Map", () => {
  assert.match(source, /useMapColorMode\(\)/);
  assert.match(writeDisabledBranch, /<MapColorModeSelector value=\{mapColorMode\} onChange=\{setMapColorMode\} \/>/);
  // the map, its legend, the list and the component details are drawn with the same effective mode
  for (const pattern of [/<SimpleMapView[\s\S]*?colorMode=\{mapEffectiveMode\}/, /<MapLegend[^>]*colorMode=\{mapEffectiveMode\}[^>]*showComponentTypes[^>]*legendData=\{mapLegendData\}/, /<MpaListPanel[\s\S]*?colorMode=\{mapEffectiveMode\}/, /<BackendSpatialDetails[\s\S]*?colorMode=\{mapEffectiveMode\}/]) {
    assert.match(writeDisabledBranch, pattern);
  }
  assert.match(writeDisabledBranch, /onLegendDataChange=\{setMapLegendData\}/);
  // differences from the public map come from role and data only: no second renderer, list or legend
  assert.equal((writeDisabledBranch.match(/<SimpleMapView/g) ?? []).length, 1);
  assert.doesNotMatch(source, /PublicMpaList/);
  assert.doesNotMatch(writeDisabledBranch, /<MapView\b/, "the rendered workspace uses SimpleMapView (the legacy branch is unreachable)");
});

test("POL-02b: the Map Editor draws the same adaptive MPA / component names and symbols as View Map, without hiding Draft / Pending status", () => {
  const viewMap = readFileSync(new URL("./AuthenticatedMap.tsx", import.meta.url), "utf8");
  const mapView = readFileSync(new URL("../components/SimpleMapView.tsx", import.meta.url), "utf8");
  // one labelling mechanism, switched on the same way on both pages
  for (const page of [writeDisabledBranch, viewMap]) {
    assert.match(page, /<SimpleMapView[\s\S]*?\bnameLabels\b[\s\S]*?componentLabelMode="selected-multi"/);
  }
  assert.match(writeDisabledBranch, /allowRecordedBoundaries=\{isAdmin\}/, "Admins still see recorded boundaries with their status");
  // a Draft / Pending status chip is never replaced by a drawn name
  assert.match(mapView, /if \(boundaryStatus === "pending" \|\| boundaryStatus === "draft"\) statusMarkerRef\.current\.add\(marker\)/);
  assert.match(mapView, /placedComponentIdsRef\.current\.has\(componentId\) && !statusMarkerRef\.current\.has\(marker\)\) return;/);
});

test("Phase 2E-C: Boundary Management and its \"Records & components\" entry are gone; the shared dialogs stay defined once", () => {
  assert.doesNotMatch(source, /showAdvancedSpatialManagement|setShowAdvancedSpatialManagement/);
  assert.doesNotMatch(source, MANAGEMENT_HEADING);
  assert.doesNotMatch(source, /Records &amp; components|Records & components|Return to map editor/);
  assert.equal(source.split("if (!mpaWritesEnabled) {").length - 1, 1, "one write-disabled branch: the workspace");
  // The selection panel only exists while an MPA is selected.
  assert.match(writeDisabledBranch, /detail=\{selectedForPanel \? \(\{ closeSheet \}\) => \(/);
  assert.equal(source.split('scope="metadata"').length - 1, 1);
  assert.match(source, /scope="metadata"[\s\S]*?onSubmitRecordProposal=\{isStaffOnly \? saveMpaMetadata : undefined\}[\s\S]*?\/>/);
  assert.equal(source.split("<SpatialComponentMetadataDialog").length - 1, 1);
  assert.equal(source.split("<BackendBoundaryDraftDialog").length - 1, 1);
  // The lifecycle dialog is the shared LifecycleActionDialog component (Phase 2E-H), rendered once.
  assert.equal(source.split("<LifecycleActionDialog").length - 1, 1);
  assert.doesNotMatch(source, /<Dialog open=\{lifecycleRequest !== null\}/);
});

test("the workspace selection panel offers every management action through the existing handlers (Phase 2E-B/C)", () => {
  const panelStart = writeDisabledBranch.indexOf("<SpatialSelectionPanel");
  const panel = writeDisabledBranch.slice(panelStart, writeDisabledBranch.indexOf("</SpatialSelectionPanel>"));
  const actionsStart = panel.indexOf("<SelectedMpaActions");
  assert.ok(actionsStart > -1, "the actions sit inside the selection panel");
  const actions = panel.slice(actionsStart, panel.indexOf("/>", panel.indexOf("onBoundaryRevision=")) + 2);
  // Every action closes the phone sheet before opening its dialog (one modal at a time).
  for (const handler of ["setMetadataDialogOpen(true)", "startLifecycleRequest(", "openNewComponentDialog()", "openEditComponentDialog(", "openBoundaryDraft("]) {
    const at = actions.indexOf(handler);
    assert.ok(at > -1, `uses the existing ${handler}`);
    assert.ok(actions.lastIndexOf("closeSheet();", at) > -1, `${handler} runs after closeSheet()`);
  }
  // A continued draft opens the existing version; a new revision opens an empty draft. Nothing here applies a boundary.
  assert.match(actions, /openBoundaryDraft\(selectedWorkspaceComponent, action\.kind === "continue" \? action\.draftId : undefined\)/);
  assert.doesNotMatch(actions, /applyBackendBoundary|applyBoundary|submitApprovalRequest|updateComponent|createComponent/);
  // The metadata action targets the selected MPA.
  assert.match(actions, /setMetadataTarget\(selectedForPanel\);\s*setMetadataDialogOpen\(true\);/);
  // One control per operation: the boundary history in the panel is read-only (no second "continue draft" link).
  assert.doesNotMatch(panel, /onEditDraft=|canEditDraft=/);
  // Lifecycle requests are only opened through the shared opener.
  assert.doesNotMatch(writeDisabledBranch, /setLifecycleRequest\(\{/);
});

test("a component's open draft is continued, never replaced by a blank second draft (Phase 2E-C)", () => {
  const start = source.indexOf("const openBoundaryDraft = async");
  const body = source.slice(start, source.indexOf("const saveBackendBoundaryDraft", start));
  assert.match(body, /if \(!versionId\) \{[\s\S]*?boundaryHistory\[component\.id\]\?\.find\(\(version\) => version\.status === "draft"\)/);
  assert.match(body, /ownsBoundaryDraft\(\{ isAdmin, isStaff, userId: user\?\.id \}, existingDraft\.created_by_id\)/);
  assert.match(body, /versionId = existingDraft\.boundary_version_id;/);
  // The loaded version must still be an editable draft of this component.
  assert.match(body, /version\.status !== "draft" \|\| version\.spatialComponentId !== component\.id/);
  // Saving an existing draft updates it; only a missing draft is created.
  const save = source.slice(source.indexOf("const saveBackendBoundaryDraft"), source.indexOf("const submitBackendBoundaryDraft"));
  assert.match(save, /if \(draftId\) \{\s*saved = await updateBoundaryDraft\(draftId, input\);/);
});
