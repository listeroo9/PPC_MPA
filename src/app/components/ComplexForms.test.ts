import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * UI-4B contracts for the large forms. These pin structure and accessibility wiring (not visuals) and, just as
 * importantly, that the redesign did not touch what the forms submit.
 */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const manual = read("./ManualMpaEntryForm.tsx");
const ordinance = read("./OrdinanceRecordEditor.tsx");
const meat = read("./MeatAssessmentForm.tsx");
const results = read("./MeatAssessmentResults.tsx");
const host = read("../pages/ManagementEffectiveness.tsx");

test("the three large editors are structured size=lg dialogs: header, one scrolling body, sticky footer", () => {
  for (const [name, source] of [["Manual MPA", manual], ["Ordinance editor", ordinance], ["MEAT", host]] as const) {
    assert.match(source, /<DialogContent[\s\S]*?size="lg"/, `${name} uses the lg dialog size (full-screen on phones)`);
  }
  assert.match(manual, /<DialogBody className="space-y-8/);
  assert.match(ordinance, /<DialogBody className="manual-mpa-modal manual-mpa-dark space-y-8/);
  assert.match(meat, /<DialogBody className="manual-mpa-modal manual-mpa-dark/);
  for (const source of [manual, ordinance, meat]) assert.match(source, /<DialogFooter/);
});

test("validation is persistent and next to the work, not toast-only", () => {
  assert.match(manual, /data-testid="mpa-validation-message"/);
  assert.match(manual, /aria-invalid": requiredError\(id\) \? true : undefined/);
  assert.match(manual, /Shown only after the person has left the field/);
  assert.match(ordinance, /data-testid="ordinance-save-error"/);
  assert.match(ordinance, /const fail = \(message: string\) => setSaveError\(message\)/);
  assert.match(ordinance, /const footerError = saveError \?\? apiError;/);
  assert.match(meat, /const \[formError, setFormError\]/);
  assert.match(meat, /problem === 'missing' \? `Item \$\{item\.id\} still needs an answer\.`/);
  assert.match(meat, /goToItem\(firstProblem\)/);
});

test("repeatable rows have unique accessible names and keep keyboard focus when a row is removed", () => {
  assert.match(ordinance, /aria-label=\{`Remove \$\{rowNoun\.toLowerCase\(\)\} \$\{index \+ 1\}`\}/);
  assert.match(ordinance, /aria-label=\{`\$\{rowNoun\} \$\{index \+ 1\} scope`\}/);
  assert.match(ordinance, /role="group" aria-label=\{`\$\{rowNoun\} \$\{index \+ 1\}`\}/);
  assert.match(ordinance, /document\.getElementById\(`\$\{uid\}-\$\{nextId\}-name`\)/);
  assert.match(ordinance, /\(next \?\? addButtonRef\.current\)\?\.focus\(\)/);
  assert.match(manual, /const focusAfterRemove = \(addButtonId: string\)/);
  for (const id of ["add-permitted-activity", "add-prohibited-activity", "add-restriction", "add-penalty"]) assert.ok(manual.includes(`id="${id}"`), id);
});

test("MEAT: read-only answers are text (not disabled controls), scoring/validation come from the unchanged library", () => {
  assert.match(meat, /readOnly \? \(\s*<span className="text-sm font-medium text-fg">\{answerText\}<\/span>/);
  assert.match(meat, /readOnly=\{readOnly\}/);
  assert.match(meat, /import \{[\s\S]*?countAnsweredMeatItems,[\s\S]*?evaluateMeatAssessment,[\s\S]*?getMeatSubmissionValidation,[\s\S]*?MEAT_LEVELS,[\s\S]*?\} from '\.\.\/lib\/meatAssessment'/);
  assert.match(meat, /options = \[0, item\.allowablePoints\]/);
  assert.match(meat, /schema: 'mpa-meat-2011'/);
  assert.match(meat, /status: submit \? 'Submitted' : initial\?\.status === 'Returned' \? 'Returned' : 'Draft'/);
  assert.match(meat, /★ Threshold Requirement/);
  assert.match(meat, /role="progressbar" aria-label="Items answered"/);
  assert.doesNotMatch(meat, /autosave|localStorage|sessionStorage/i);
  assert.match(results, /Reviewed and finalized/);
  assert.match(results, /Submitted, awaiting Admin review/);
  assert.match(results, /result\.totalCumulativeScore\} \/ 84/);
});

test("the forms still submit the same shapes: no new fields, no draft concept added", () => {
  assert.match(manual, /onSaveDraft\(mpa\)/);
  assert.match(manual, /onSubmitForApproval\(mpa\)/);
  assert.match(manual, /onSaveMpa\(/);
  // Phase 2B: a correction may cite a verified source document (one added optional argument); B8d adds one more optional argument,
  // the affected MPA ids, sent only for a Staff amend/replace/repeal proposal (undefined otherwise).
  assert.match(ordinance, /onSave\(ordinanceWithRules\(form, rules\), correctionReason\.trim\(\), effectiveDate, relationshipNote\.trim\(\), sourceDocumentId \|\| undefined, legalProposal \? scopeIds : undefined\)/);
  assert.doesNotMatch(ordinance, /Save Draft/);
  assert.doesNotMatch(ordinance + manual + meat, /viewport-fit/);
});
