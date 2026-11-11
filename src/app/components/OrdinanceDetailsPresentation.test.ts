import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const adapterSource = readFileSync(new URL("./OrdinanceDetailsPresentation.tsx", import.meta.url), "utf8");
const historicalSource = readFileSync(new URL("./OrdinanceRecordEditor.tsx", import.meta.url), "utf8");
const pageSource = readFileSync(new URL("../pages/BackendOrdinances.tsx", import.meta.url), "utf8");
const globalStyles = readFileSync(new URL("../../styles/globals.css", import.meta.url), "utf8");

test("the historical Ordinance record adapter preserves structured backend rule values", () => {
  assert.match(adapterSource, /import \{ OrdinanceRecordDetails \} from "\.\/OrdinanceRecordEditor"/);
  assert.match(adapterSource, /asHistoricalOrdinance\(detail, ordinanceRules \?\? \[\]\)/);
  assert.match(adapterSource, /showLegalHistory=\{false\}/);
  assert.match(adapterSource, /showRuleScope=\{false\}/);
  assert.match(adapterSource, /boundaryHeading="G\. Linked MPA Boundary"/);
  assert.match(pageSource, /asHistoricalOrdinance/);
  assert.match(pageSource, /<OrdinanceRecordEditor/);
  assert.match(adapterSource, /name: rule\.label \?\? ""/);
  assert.match(adapterSource, /amount: rule\.penaltyAmount === null \? undefined : Number\(rule\.penaltyAmount\)/);

  for (const heading of [
    "A. Ordinance Information",
    "B. Subject / Area Covered",
    "C. Permitted / Allowed Activities",
    "D. Prohibited Activities",
    "E. Restrictions / Conditions",
    "F. Penalties / Fines",
  ]) {
    assert.ok(historicalSource.includes(heading), `Missing historical section: ${heading}`);
  }
  assert.ok(adapterSource.includes('boundaryHeading="G. Linked MPA Boundary"'));
  assert.match(historicalSource, /function OrdinanceInformationSection/);
  assert.match(historicalSource, /function SubjectAreaSection/);
  assert.match(historicalSource, /space-y-4 bg-surface p-5 text-sm text-fg-secondary/);
  assert.match(historicalSource, /rounded-md border border-line bg-surface-raised p-4/);
  assert.match(historicalSource, /h-\[300px\]/);
});

test("the unified structured modal keeps the historical shell and dark theme", () => {
  assert.match(historicalSource, /manual-mpa-modal manual-mpa-dark !z-\[2000\]/);
  assert.match(historicalSource, /<DialogContent[\s\S]*?size="lg"/);
  assert.match(historicalSource, /sm:w-\[84vw\] sm:!max-w-\[1100px\]/);
  assert.match(pageSource, /mode=\{editorMode\}/);
  assert.match(pageSource, /setEditorMode\("correct"\)/);
  assert.match(pageSource, /createOrdinanceAggregate/);
  assert.match(pageSource, /createOrdinanceLegalLayer/);
  assert.match(pageSource, /correctOrdinance/);
  assert.match(pageSource, /onAmend/);
  assert.match(pageSource, /onReplace/);
  assert.match(pageSource, /onRepeal/);
  assert.match(globalStyles, /\.manual-mpa-dark \{\s*--mpa-modal-bg: var\(--surface-1\)/);
  assert.match(globalStyles, /\.manual-mpa-dark :not\(img\)\.bg-white/);
});

test("the backend adapter does not pass legal provenance or management fields into rule cards", () => {
  assert.match(adapterSource, /description: rule\.description/);
  assert.match(adapterSource, /iconKey: rule\.iconKey \?\? undefined/);
  assert.doesNotMatch(adapterSource, /sectionReference|section_label|lifecycleStatus|source section/i);
  assert.match(historicalSource, /showRuleScope &&/);
  assert.match(historicalSource, /showLegalHistory &&/);
});
