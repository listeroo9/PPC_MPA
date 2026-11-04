import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const formSource = readFileSync(new URL("./ManualMpaEntryForm.tsx", import.meta.url), "utf8");
const boundarySource = readFileSync(new URL("./ManualBoundaryComponentCard.tsx", import.meta.url), "utf8");
const modalStyles = readFileSync(new URL("../../styles/manual-mpa-modal.css", import.meta.url), "utf8");

test("manual MPA entry restores the historical title and ordered sections", () => {
  assert.match(formSource, /<DialogTitle[^>]*>Marine Protected Area Record/);
  assert.match(formSource, /"Manual encoded entry"/);

  const sections = [
    "A. MPA BASIC INFORMATION",
    "B. LEGAL BASIS",
    "C. BOUNDARY COORDINATES",
    "D. AREA AND CLASSIFICATION",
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

test("manual MPA entry keeps the dark scrollable shell and fixed action area", () => {
  assert.match(formSource, /manual-mpa-modal manual-mpa-dark[^"]*h-\[88vh\]/);
  assert.match(formSource, /shrink-0 border-b[^"]*bg-slate-100/);
  assert.match(formSource, /min-h-0 flex-1 space-y-6 overflow-y-auto/);
  assert.match(formSource, /\* Required fields\. Boundary requires at least three valid points\./);
  assert.match(formSource, />Cancel</);
  assert.match(formSource, /Save MPA/);
  assert.match(modalStyles, /\.manual-mpa-modal\.manual-mpa-dark/);
  assert.match(modalStyles, /background-color: var\(--input-bg\) !important/);
});

test("manual MPA entry supports a read-only record view and Admin edit transition", () => {
  assert.match(formSource, /mode\?: "create" \| "view" \| "edit"/);
  assert.match(formSource, /data-testid="mpa-record-dialog"/);
  assert.match(formSource, /<Dialog open modal/);
  assert.doesNotMatch(formSource, /mainModalOpen|setMainModalOpen/);
  assert.match(formSource, /isViewMode && onRequestEdit/);
  assert.match(formSource, /onCancelEdit \? onCancelEdit : requestMainModalClose/);
  assert.match(formSource, /readOnly=\{isViewMode\}/);
  assert.match(formSource, /No current boundary coordinates\./);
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
  assert.match(formSource, /Enter at least three valid coordinate points to form a boundary\./);
  assert.match(boundarySource, /Calculated boundary area:/);
  assert.match(boundarySource, /Not available until three valid points are entered/);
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
