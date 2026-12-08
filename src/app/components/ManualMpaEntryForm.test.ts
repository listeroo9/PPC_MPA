import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { spatialComponentTypeLabel } from "../lib/spatialComponentTypes.ts";

const formSource = readFileSync(new URL("./ManualMpaEntryForm.tsx", import.meta.url), "utf8");
const boundarySource = readFileSync(new URL("./ManualBoundaryComponentCard.tsx", import.meta.url), "utf8");
const componentTypesSource = readFileSync(new URL("../lib/spatialComponentTypes.ts", import.meta.url), "utf8");
const manualCoordinatesSource = readFileSync(new URL("../lib/manualCoordinates.ts", import.meta.url), "utf8");
const modalStyles = readFileSync(new URL("../../styles/manual-mpa-modal.css", import.meta.url), "utf8");

test("manual MPA entry restores the historical title and ordered sections", () => {
  assert.match(formSource, /<DialogTitle[^>]*>\{title\}<\/DialogTitle>/);
  assert.ok(formSource.includes('`Marine Protected Area Record${mode === "edit"'), "the record title is kept (metadata scope has its own)");
  assert.match(formSource, /"Manual encoded entry"/);

  const sections = [
    "A. MPA BASIC INFORMATION",
    "B. LEGAL BASIS",
    "C. SPATIAL COMPONENTS / BOUNDARIES",
    "D. MPA AREA AND ECOSYSTEM SUMMARY",
    "E. PERMITTED / ALLOWED ACTIVITIES",
    "F. PROHIBITED ACTIVITIES",
    "G. RESTRICTIONS / CONDITIONS",
    "H. PENALTIES / FINES",
  ];
  let previousSection = -1;
  for (const section of sections) {
    const position = formSource.indexOf(section);
    assert.notEqual(position, -1, `Missing section: ${section}`);
    assert.ok(position > previousSection, `Section out of order: ${section}`);
    previousSection = position;
  }
});

test("manual MPA entry separates MPA identity from legal dates and provenance", () => {
  const sectionA = formSource.slice(
    formSource.indexOf('<section aria-labelledby="mpa-basic-information">'),
    formSource.indexOf('<section aria-labelledby="legal-basis">'),
  );
  const sectionB = formSource.slice(
    formSource.indexOf('<section aria-labelledby="legal-basis">'),
    formSource.indexOf('<section aria-labelledby="spatial-components">'),
  );

  // UX-11: the MPA's own date established is MPA identity (Section A); the ordinance's legal dates stay in Section B (UX-11B: all four).
  assert.match(sectionA, /fieldRow\(\s*"date-established",\s*"Date established"/);
  assert.doesNotMatch(sectionA, /Year \/ Date Established|adoption-date|approval-date|enacted-date|effectivity-date/);
  assert.doesNotMatch(sectionB, /date-established/);
  for (const id of ["adoption-date", "approval-date", "enacted-date", "effectivity-date"]) assert.match(sectionB, new RegExp(`fieldRow\\("${id}"`));
  assert.doesNotMatch(sectionA, /fieldRow\("mpa-status"/);
  assert.match(sectionA, /Sitio/);
  assert.match(sectionA, /Location \/ Area Covered/);
  assert.doesNotMatch(sectionA, /Sitio \/ Location/);
  assert.doesNotMatch(sectionA, /"Barangay"/);
  assert.match(sectionA, /form\.barangay/);
  assert.match(sectionA, /form\.sitio/);
  // POL-03: the retired metadata dialog's Sitio rule lives in the shared record form: a single-line input with the backend's 255 limit.
  assert.match(sectionA, /fieldRow\("sitio", "Sitio", <Input id="sitio" maxLength=\{255\}/);
  assert.doesNotMatch(sectionA, /<Textarea id="sitio"/);
  assert.match(formSource, /sitio: existingMpa\.sitio \|\| ""/);
  assert.match(formSource, /sitio: form\.sitio\.trim\(\) \|\| undefined/);
  assert.match(sectionB, /Ordinance Number/);
  // Section B shows the linked Ordinance: only the Add flow can edit it; view and edit show it read-only, with the note.
  assert.match(formSource, /const legalBasisReadOnly = mode !== "create"/);
  assert.match(sectionB, /legalBasisReadOnly && \(/);
  // B8a: the stored value is labelled "Recorded" outside Add, and this MPA's derived standing is shown beside it.
  assert.match(sectionB, /legalBasisReadOnly \? "Recorded Legal Status" : "Legal Status"/);
  assert.match(sectionB, /data-testid="legal-standing-note"[\s\S]*mpaStandingLabel\(legalStandingState\)/);
  assert.match(sectionB, /use the Ordinances module/);
  for (const id of ["ordinance-number", "ordinance-title", "issuing-body", "legal-status", "adoption-date", "approval-date", "related-legal-basis"]) {
    assert.match(sectionB, new RegExp(`fieldRow\\("${id}",[^\\n]*legalBasisReadOnly\\)\\}`), `${id} is read-only outside Add`);
  }
  assert.match(formSource, /isViewMode && !onRequestEdit && onRequestProposal[\s\S]*?Propose change/);
  // POL-03 (D2): the read-only classification is the stored value's label, not a two-way collapse.
  // POL-01: the read-only value is the stored value's label, marked when it is an earlier classification
  assert.match(formSource, /const recordedClassificationLabel = mpaClassificationDisplayLabel\(existingMpa\?\.type\?\.trim\(\) \? existingMpa\.type : form\.managementType\)/);
  assert.match(sectionA, /fieldRow\("management-type", "MPA Classification", classificationControl, "none", "", recordedClassificationLabel\)/);
  // POL-01 (D1): registration and editing offer only the two adopted classifications. A record that already holds an earlier or
  // unrecognised value keeps it as its own, clearly marked option, so an unrelated edit never reclassifies it.
  const control = formSource.slice(formSource.indexOf('const classificationControl = mode === "create"'), formSource.indexOf("const textareaClass ="));
  const editStart = control.indexOf(": <>");
  assert.match(control.slice(0, editStart), /ASSIGNABLE_MPA_TYPES\.map\(\(type\) => <SelectItem key=\{type\} value=\{type\}>\{mpaClassificationLabel\(type\)\}/, "registration offers the two adopted classifications");
  assert.match(control.slice(editStart), /ASSIGNABLE_MPA_TYPES\.map\(\(type\) => <SelectItem key=\{type\} value=\{type\}>\{mpaClassificationLabel\(type\)\}/);
  assert.doesNotMatch(control, /SUPPORTED_MPA_TYPES/, "earlier classifications are never offered for assignment");
  assert.match(control.slice(editStart), /form\.mpaType && !recordedTypeIsAssignable && <SelectItem value=\{form\.mpaType\}>\{mpaClassificationLabel\(form\.mpaType\)\} \(recorded value, kept; not offered for new assignments\)/);
  assert.match(formSource, /type ManagementType = typeof ASSIGNABLE_MPA_TYPES\[number\]/);
  assert.match(formSource, /mpaType: existingMpa\.type\?\.trim\(\) \|\| ""/, "edit starts from the stored classification, never a default");
  assert.doesNotMatch(sectionA, /"nipas-seascape" \? "NIPAS Seascape" : "Locally-managed MPA"/);
  // Ecosystem coverage and the ordinance rules are created with a new record but not persisted by the record save:
  // read-only when viewing or editing, editable only when creating, each with a pointer to the supported module.
  assert.match(formSource, /const recordedDataReadOnly = mode !== "create"/);
  // Phase 2E-F: Edit-mode Cancel uses the same discard prompt as closing: a changed form asks, a clean one returns to View at once,
  // and discarding from Cancel returns to the saved record instead of closing the dialog.
  assert.match(formSource, /onClick=\{mode === "edit" && onCancelEdit \? requestCancelEdit : requestMainModalClose\}>Cancel<\/Button>/);
  assert.match(formSource, /const requestCancelEdit = \(\) => \{[\s\S]*?if \(isDirty\) \{\s*setDiscardTarget\("view"\);\s*setDiscardDialogOpen\(true\);\s*return;\s*\}\s*onCancelEdit\(\);/);
  assert.match(formSource, /if \(discardTarget === "view" && onCancelEdit\) onCancelEdit\(\);\s*else onCancel\(\);/);
  // Sections E–H never claim to be a complete legal interpretation.
  assert.match(formSource, /data-testid="rules-completeness-note"[\s\S]*?not a complete legal interpretation/);
  // Phase 2E-D: the source pointers are shown in View as well as Edit, so both modes say where the read-only data comes from.
  assert.match(formSource, /const recordedDataNote = mode !== "create"/);
  // Recorded rules and ecosystem records are information lists in View/Edit (not disabled form fields), from the dedicated models.
  assert.match(formSource, /recordRules && recordedDataReadOnly\s*\? <RecordRuleList rules=\{recordRules\.bySection\.permitted\}/);
  assert.match(formSource, /recordRules && recordedDataReadOnly\s*\? <RecordRuleList rules=\{recordRules\.bySection\.penalties\}/);
  assert.match(formSource, /recordedDataReadOnly && ecosystemSummary \? <RecordEcosystemSummary summaries=\{ecosystemSummary\} \/>/);
  // POL-03 (D3): the public information (location description, public description, public history) is part of the record form for both
  // roles: read-only in View, editable in Edit, initialised from the stored values only (never rebuilt from sitio/municipality/province),
  // and not offered when registering. The link to the Ordinances module is offered only in View, so leaving can never discard edits.
  for (const [id, field] of [["location-description", "locationDescription"], ["public-description", "publicDescription"], ["public-history", "publicHistory"]]) {
    assert.ok(sectionA.includes(`fieldRow("${id}", `) && sectionA.includes(`<Textarea id="${id}" className={textareaClass} value={form.${field}}`), `${id} is an editable textarea`);
    assert.ok(formSource.includes(`${field}: existingMpa.${field} || ""`), `${field} starts from the stored value`);
  }
  assert.match(sectionA, /\{mode !== "create" && \(\s*<div className="mt-6" role="group" aria-labelledby="public-information">/);
  assert.match(formSource, /\{isViewMode && \(\s*<p[^>]*data-testid="ordinance-link-note">\s*<Link to="\/dashboard\/ordinances"/);
  const rulesStart = formSource.indexOf('<Label className="text-sm font-semibold text-fg">MPA-wide Ecosystem Summary</Label>');
  const rulesEnd = formSource.indexOf("</section>", formSource.indexOf('<section aria-labelledby="penalties-fines">'));
  const recordedSections = formSource.slice(rulesStart, rulesEnd);
  assert.doesNotMatch(recordedSections, /isViewMode/, "sections D (ecosystems) to H use the recorded-data flag");
  for (const id of ["add-permitted-activity", "add-prohibited-activity", "add-restriction", "add-penalty"]) {
    assert.match(recordedSections, new RegExp(`!recordedDataReadOnly && <Button[^>]*id="${id}"`), `${id} is offered only when creating`);
  }
  assert.equal((recordedSections.match(/data-testid="recorded-rules-note"/g) ?? []).length, 4);
  assert.match(recordedSections, /Ecosystem Inventory/);
  assert.match(recordedSections, /Ordinances module/);
  // Declared area is persisted by the record save, so it stays an editable control outside view mode; POL-03 marks an invalid value on
  // the field itself after a blocked save (guided validation, as the retired metadata dialog did).
  assert.match(formSource, /: fieldRow\("declared-area", "Declared Total MPA Area \(hectares\)", <><Input id="declared-area"[^\n]*invalidControlProps\("declared-area", declaredAreaFieldError, "declared-area-hint"\)[^\n]*<p id="declared-area-hint"[^\n]*\{declaredAreaHint\}/);
  // The declared-area guidance restored from the retired metadata dialog: legal area versus GIS-calculated area, and its legal source.
  assert.match(formSource, /kept separate from the GIS-calculated area, which is measured from the boundaries and is not changed here\. Changing it requires a justification and a legal source\./);
  assert.match(sectionB, /Ordinance Title/);
  assert.match(sectionB, /Issuing Body/);
  assert.match(sectionB, /Existing Ordinance records use this number/);
  assert.match(sectionB, /Use existing Ordinance/);
  assert.match(sectionB, /legally distinct instrument/);
  assert.match(sectionB, /adoption-date/);
  assert.match(sectionB, /approval-date/);
  assert.doesNotMatch(sectionB, /cannot be persisted|not editable here/);
  assert.match(sectionB, /Source \/ Legal Reference"/);
});

test("manual MPA entry requires component identity and backend-supported role without exposing source UUID", () => {
  assert.match(boundarySource, /Component Name \*/);
  assert.match(boundarySource, /Component Role \/ Zone Type \*/);
  assert.match(boundarySource, /required value=\{component\.componentType\}/);
  assert.match(boundarySource, /SUPPORTED_SPATIAL_COMPONENT_TYPES\.map/);
  assert.match(componentTypesSource, /"sanctuary"/);
  assert.match(boundarySource, /Parent Boundary/);
  assert.match(boundarySource, /Declared Component Area \(ha\)/);
  assert.doesNotMatch(boundarySource, /Source ordinance ID|Stable ordinance record ID/);
  assert.doesNotMatch(formSource, /Establishing ordinance ID:/);
  assert.equal(spatialComponentTypeLabel("reserve"), "Reserve");
  assert.equal(spatialComponentTypeLabel("sanctuary"), "Marine Sanctuary");
  assert.equal(spatialComponentTypeLabel("buffer"), "Buffer Zone");
  assert.equal(spatialComponentTypeLabel("fish-sanctuary"), "Fish Sanctuary");
  assert.notEqual(spatialComponentTypeLabel("fish-sanctuary"), spatialComponentTypeLabel("sanctuary"));
  assert.match(componentTypesSource, /"sanctuary",\s*"fish-sanctuary"/);
});

test("manual MPA section D is MPA-wide and keeps ecosystem coverage summary", () => {
  const sectionD = formSource.slice(
    formSource.indexOf('<section aria-labelledby="area-ecosystems">'),
    formSource.indexOf('<section aria-labelledby="permitted-activities">'),
  );

  assert.match(sectionD, /Declared Total MPA Area \(hectares\)/);
  assert.match(sectionD, /Calculated current GIS area/);
  assert.doesNotMatch(sectionD, /MPA Type \/ Zone Type|zone-type/);
  for (const ecosystem of ["Mangrove", "Seagrass", "Coral reef"]) {
    assert.ok(sectionD.includes(ecosystem), `Missing ecosystem summary: ${ecosystem}`);
  }
});

test("manual MPA entry keeps the dark scrollable shell and fixed action area", () => {
  assert.match(formSource, /manual-mpa-modal manual-mpa-dark[^"]*h-\[88d?vh\]/);
  assert.match(formSource, /<DialogContent[\s\S]*?size="lg"/);
  assert.match(formSource, /<DialogHeader[^>]*>/);
  assert.match(formSource, /<DialogBody className="space-y-8/);
  assert.match(formSource, /<DialogFooter/);
  assert.match(formSource, /\* Required fields\. A submitted polygon requires at least three valid points\./);
  assert.match(formSource, />Cancel</);
  assert.match(formSource, /Save MPA Record/);
  assert.match(formSource, /The MPA record will be saved immediately/);
  assert.match(formSource, /choose whether to save it as a Draft or apply it directly as Current \/ Verified/);
  assert.match(modalStyles, /\.manual-mpa-modal\.manual-mpa-dark/);
  assert.match(modalStyles, /background-color: var\(--input-bg\) !important/);
});

test("manual MPA entry supports a read-only record view and Admin edit transition", () => {
  assert.match(formSource, /mode\?: "create" \| "view" \| "edit"/);
  assert.match(formSource, /data-testid="mpa-record-dialog"/);
  assert.match(formSource, /<Dialog open=\{open\} modal/);
  assert.doesNotMatch(formSource, /mainModalOpen|setMainModalOpen/);
  assert.match(formSource, /isViewMode && onRequestEdit/);
  // Edit-mode Cancel returns to View through the discard check (Phase 2E-F); outside Edit it closes through the same check.
  assert.match(formSource, /onCancelEdit \? requestCancelEdit : requestMainModalClose/);
  assert.match(formSource, /readOnly=\{isViewMode\}/);
  assert.match(formSource, /Recorded boundaries are shown separately from current authoritative geometry/);
  assert.match(formSource, /mode === "view" && recordChanged/);
  assert.match(boundarySource, /No recorded boundary coordinates\./);
  assert.match(boundarySource, /Recorded Boundary/);
  assert.match(boundarySource, /Current Authoritative Boundary:/);
  assert.match(boundarySource, /Calculated Recorded Boundary Area:/);
  assert.match(boundarySource, /Apply Boundary/);
  assert.match(boundarySource, /Parent Component<\/dt>/);
  assert.match(boundarySource, /Parent Boundary<\/dt>/);
  assert.match(boundarySource, /getParentApplyDependency\(component\.parentComponentId, availableParents\)/);
  assert.match(boundarySource, /disabled=\{parentDependency\?\.blocked\}/);
  assert.match(boundarySource, /isAdmin && onApplyDraft && parentDependency\?\.blocked/);
  assert.match(boundarySource, /!isAdmin && onSubmitDraft/);
  assert.match(boundarySource, /allowDirectApply/);
  assert.match(formSource, /Not available — no current authoritative boundary/);
  assert.match(formSource, /!isViewMode && <Button[\s\S]*?Add Activity/);
  assert.match(formSource, /!isViewMode && <Button[\s\S]*?Add Prohibited Activity/);
  assert.match(formSource, /!isViewMode && <Button[\s\S]*?Add Restriction/);
  assert.match(formSource, /!isViewMode && <Button[\s\S]*?Add Penalty/);
});

test("manual boundary entry provides supported coordinate formats, row controls, and area feedback", () => {
  for (const format of [
    "Decimal Degrees (DD)",
    "Degrees Minutes Seconds (DMS)",
    "Degrees Decimal Minutes (DDM)",
    "UTM / Projected Coordinates",
    "Other / As Written in Source",
  ]) {
    assert.ok(boundarySource.includes(format), `Missing coordinate format: ${format}`);
  }

  assert.match(boundarySource, />Add row</);
  assert.match(boundarySource, /Point \{rowIndex \+ 1\}/);
  assert.match(boundarySource, /aria-label=\{`Remove point \$\{rowIndex \+ 1\}`\}/);
  assert.match(formSource, /When entering boundary coordinates, provide at least three valid points\./);
  assert.match(boundarySource, /Calculated boundary area:/);
  assert.match(boundarySource, /Not available until three valid points are entered/);
});

test("manual coordinate entry renders latitude first for DD, DDM, and DMS", () => {
  const decimalStart = boundarySource.indexOf('coordinateFormat === "geographic-decimal" && <div');
  const decimalInputs = boundarySource.slice(
    decimalStart,
    boundarySource.indexOf('{coordinateFormat === "projected-xy" && <div', decimalStart),
  );
  assert.ok(decimalInputs.indexOf("Point ${rowIndex + 1} latitude") < decimalInputs.indexOf("Point ${rowIndex + 1} longitude"));

  const angularInputs = boundarySource.slice(
    boundarySource.indexOf('(["latitude", "longitude"] as const)'),
    boundarySource.indexOf("{evaluation.error"),
  );
  assert.match(angularInputs, /\["latitude", "longitude"\]/);
  assert.match(angularInputs, /coordinateFormat === "geographic-dms" \? "grid-cols-4" : "grid-cols-3"/);
  assert.match(angularInputs, /coordinateFormat === "geographic-ddm" \? "Decimal minutes" : "Minutes"/);
  assert.match(angularInputs, /coordinateFormat === "geographic-dms" && <Input[^>]+seconds/);
  assert.match(angularInputs, /const directions = isLongitude \? \["E", "W"\] : \["N", "S"\]/);
  assert.ok(angularInputs.includes('coordinateFormat === "geographic-ddm" ? "decimal minutes" : "minutes"'));
  assert.match(manualCoordinatesSource, /function ddmToDecimal\(degrees: number, decimalMinutes: number, hemisphere: Hemisphere\)[\s\S]*degrees \+ decimalMinutes \/ 60/);
  assert.match(manualCoordinatesSource, /function dmsToDecimal\(degrees: number, minutes: number, seconds: number, hemisphere: Hemisphere\)[\s\S]*degrees \+ minutes \/ 60 \+ seconds \/ 3600/);
});

test("save eligibility reports required fields and permits blank optional form sections", () => {
  assert.match(formSource, /const requiredFieldReason = !form\.name\.trim\(\)/);
  assert.match(formSource, /const saveBlockReason = requiredFieldReason \|\| enteredDataReason/);
  // Guided validation: missing required entries are reported only after a save attempt; entered-data problems at once.
  assert.match(formSource, /\(attempted \? saveBlockReason : enteredDataReason\) \|\| validationMessage/);
  assert.match(formSource, /mode === "create" && !form\.ordinanceNumber\.trim\(\)/);
  assert.match(formSource, /mode === "create" && !form\.ordinanceTitle\.trim\(\)/);
  assert.match(formSource, /mode === "create" && !form\.issuingBody\.trim\(\)/);
  assert.match(formSource, /const canSave = !saveBlockReason/);
  assert.match(formSource, /hasManualBoundaryInput\(evaluation\.draft\)/);
  assert.match(formSource, /\$\{componentLabel\} requires at least 3 valid boundary points\./);
  assert.match(formSource, /role="status" data-testid="mpa-validation-message"/);
  assert.match(formSource, /incompleteRule[\s\S]*?Each entered ordinance rule needs both a label and a description/);
  assert.match(formSource, /hasValue: Boolean\(row\.amount\.trim\(\)\)/);
  assert.match(boundarySource, /parsed\.error && hasBoundaryInput/);
  assert.match(formSource, /form\.mangrove\.trim\(\) \? Number\(form\.mangrove\) : Number\.NaN/);
  assert.match(formSource, /form\.seagrass\.trim\(\) \? Number\(form\.seagrass\) : Number\.NaN/);
  assert.match(formSource, /form\.coralReef\.trim\(\) \? Number\(form\.coralReef\) : Number\.NaN/);
});

test("manual activity, restriction, and penalty controls are repeatable local form state", () => {
  for (const control of [
    "Add Activity",
    "Add Prohibited Activity",
    "Add Restriction",
    "Add Penalty",
    "Select icon",
  ]) {
    assert.ok(formSource.includes(control), `Missing form control: ${control}`);
  }

  assert.match(formSource, /setPermittedActivities\(\(rows\) => \[\.\.\.rows, createActivityRow\(\)\]\)/);
  assert.match(formSource, /setProhibitedActivities\(\(rows\) => \[\.\.\.rows, createActivityRow\(\)\]\)/);
  assert.match(formSource, /setRestrictions\(\(rows\) => \[\.\.\.rows, createRestrictionRow\(\)\]\)/);
  assert.match(formSource, /setPenalties\(\(rows\) => \[\.\.\.rows, createPenaltyRow\(\)\]\)/);
  assert.match(formSource, /setter\(\(current\) => current\.filter\(\(item\) => item\.id !== row\.id\)\)/);
  assert.match(formSource, /setRestrictions\(\(current\) => current\.filter\(\(item\) => item\.id !== row\.id\)\)/);
  assert.match(formSource, /setPenalties\(\(current\) => current\.filter\(\(item\) => item\.id !== row\.id\)\)/);
  assert.doesNotMatch(formSource, /localStorage|sessionStorage|fetch\(/);
});

test("coordinate rows append and remove locally while preserving the three-point minimum", () => {
  assert.match(
    formSource,
    /const addBoundaryPoint = useCallback\(\(componentId: string\) => \{\s*setBoundaryComponents\(\(components\) => components\.map\(\(component\) => component\.id === componentId\s*\? \{ \.\.\.component, coordinateRows: \[\.\.\.component\.coordinateRows, createManualCoordinateRow\(\)\] \}/,
  );
  assert.match(formSource, /coordinateRows\.length > 3\s*\? component\.coordinateRows\.filter\(\(row\) => row\.id !== rowId\)/);
  assert.doesNotMatch(formSource, /localStorage|sessionStorage|fetch\(/);
});
