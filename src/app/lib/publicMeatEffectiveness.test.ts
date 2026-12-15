import test from 'node:test';
import assert from 'node:assert/strict';
import { MEAT_ITEMS, createEmptyMeatAnswers, type MeatAssessment } from './meatAssessment.ts';
import { readFileSync } from 'node:fs';
import {
  AUTHENTICATED_EFFECTIVENESS_LEGEND_NOTE,
  PUBLIC_EFFECTIVENESS_LEGEND_NOTE,
  PUBLIC_EFFECTIVENESS_STYLES,
  getPublicEffectivenessLegendEntries,
  getPublicEffectivenessStyle,
  getPublicMeatEffectiveness,
  getPublicMeatEffectivenessFromProjections,
} from './publicMeatEffectiveness.ts';
import { MPA_CLASSIFICATION_STYLES, UNCLASSIFIED_MPA_STYLE } from './mpaClassificationStyle.ts';

const makeAssessment = (overrides: Partial<MeatAssessment> = {}): MeatAssessment => ({
  lifecycleStatus: overrides.lifecycleStatus ?? 'active',
  id: overrides.id ?? 'meat-1',
  schema: 'mpa-meat-2011',
  mpaId: overrides.mpaId ?? 'mpa-1',
  mpaName: 'Test MPA',
  assessmentDate: overrides.assessmentDate ?? '2026-09-06',
  evaluatorName: 'Private evaluator',
  evaluatorOrganization: 'Private office',
  evaluatorRole: 'Staff',
  remarks: 'Private remarks',
  answers: overrides.answers ?? createEmptyMeatAnswers(),
  status: overrides.status ?? 'Reviewed',
  submittedBy: 'staff-1',
  submittedByName: 'Private staff',
  createdAt: overrides.createdAt ?? '2026-01-01T00:00:00.000Z',
  updatedAt: overrides.updatedAt ?? '2026-09-06T00:00:00.000Z',
  adminFeedback: 'Private feedback',
  reviewedBy: 'admin-1',
  reviewedAt: '2026-09-06T01:00:00.000Z',
  returnedBy: 'admin-1',
  returnedAt: '2026-08-01T01:00:00.000Z',
});

const perfectAnswers = () => {
  const answers = createEmptyMeatAnswers();
  for (const item of MEAT_ITEMS) answers[item.id] = { points: item.allowablePoints, remarks: 'private evidence' };
  return answers;
};

test('Public projection selects the latest Reviewed assessment and ignores newer unreviewed records', () => {
  const older = makeAssessment({ id: 'older', assessmentDate: '2025-09-06', updatedAt: '2025-09-07T00:00:00.000Z' });
  const latestReviewed = makeAssessment({ id: 'latest-reviewed', assessmentDate: '2026-09-06', updatedAt: '2026-09-07T00:00:00.000Z', answers: perfectAnswers() });
  const newerDraft = makeAssessment({ id: 'newer-draft', assessmentDate: '2027-09-06', status: 'Draft', updatedAt: '2027-09-07T00:00:00.000Z' });
  const result = getPublicMeatEffectiveness([older, latestReviewed, newerDraft], { id: 'mpa-1', dateEstablished: '2019-09-06' });
  assert.equal(result.available, true);
  if (result.available) {
    assert.equal(result.assessmentDate, '2026-09-06');
    assert.equal(result.totalCumulativeScore, 84);
    assert.equal(result.mpaLevelAchieved, 'Institutionalized');
  }
});

test('Public projection isolates MPAs', () => {
  const other = makeAssessment({ mpaId: 'mpa-2', answers: perfectAnswers() });
  const result = getPublicMeatEffectiveness([other], { id: 'mpa-1', dateEstablished: '2019-09-06' });
  assert.deepEqual(result, { available: false, mpaId: 'mpa-1', label: 'No Reviewed Assessment' });
});

test('No Reviewed assessment is explicit no-data and not Under Establishment', () => {
  const result = getPublicMeatEffectiveness([makeAssessment({ status: 'Draft' })], { id: 'mpa-1', dateEstablished: '2019-09-06' });
  assert.equal(result.available, false);
  if (!result.available) assert.equal(result.label, 'No Reviewed Assessment');
});

test('A valid Reviewed Under Establishment result is distinct from no-data', () => {
  const result = getPublicMeatEffectiveness([makeAssessment()], { id: 'mpa-1', dateEstablished: '2025-09-06' });
  assert.equal(result.available, true);
  if (result.available) {
    assert.equal(result.mpaLevelAchieved, 'Under Establishment');
    assert.equal(result.totalCumulativeScore, 0);
  }
});

test('Perfect Reviewed result exposes only public summary fields', () => {
  const result = getPublicMeatEffectiveness([makeAssessment({ answers: perfectAnswers() })], { id: 'mpa-1', dateEstablished: '2019-09-06' });
  assert.equal(result.available, true);
  assert.equal('answers' in result, false);
  assert.equal('adminFeedback' in result, false);
  assert.equal('reviewedBy' in result, false);
  assert.equal('remarks' in result, false);
  if (result.available) assert.ok(result.managementFocus.every((focus) => focus.percentage === 100));
});

test('Public projection preserves the unresolved exact-24 rating', () => {
  const answers = createEmptyMeatAnswers();
  let remaining = 24;
  for (const item of MEAT_ITEMS) {
    const points = item.allowablePoints <= remaining ? item.allowablePoints : 0;
    answers[item.id] = { points, remarks: '' };
    remaining -= points;
    if (remaining <= 0) break;
  }
  const result = getPublicMeatEffectiveness([makeAssessment({ answers })], { id: 'mpa-1', dateEstablished: '2019-09-06' });
  assert.equal(result.available, true);
  if (result.available) assert.equal(result.overallRating, 'Unresolved (24)');
});

test('Public map summaries use the backend projection without exposing assessment details', () => {
  const result = getPublicMeatEffectivenessFromProjections([{
    mpa_id: 'mpa-1',
    assessment_date: '2026-09-06',
    result: {
      management_level_achieved: 'Sustained',
      total_cumulative_score: 55,
      overall_rating: 'Very Good',
      management_focus_scores: {
        financing: { actual: 8, max: 12, percentage: 66.7, item_codes: ['1.4.3'] },
      },
    },
  }], 'mpa-1');
  assert.deepEqual(result, {
    available: true,
    mpaId: 'mpa-1',
    mpaLevelAchieved: 'Sustained',
    totalCumulativeScore: 55,
    overallRating: 'Very Good',
    assessmentDate: '2026-09-06',
    managementFocus: [{
      id: 'financing',
      label: 'Financing',
      actual: 8,
      max: 12,
      percentage: 66.7,
    }],
  });
  assert.equal('responses' in result, false);
  assert.equal('submittedBy' in result, false);
});

// ---- presentation styling for the public Management Effectiveness colouring (NOT a MEAT standard) ----

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test('the five scored levels are an ordered sequence: strictly darker at every step, one colour each', () => {
  const scored = PUBLIC_EFFECTIVENESS_STYLES.filter((style) => style.ordinal !== null);
  assert.deepEqual(scored.map((style) => style.label), ['Under Establishment', 'Established', 'Strengthened', 'Sustained', 'Institutionalized']);
  assert.deepEqual(scored.map((style) => style.ordinal), [1, 2, 3, 4, 5]);
  for (let i = 1; i < scored.length; i += 1) assert.ok(luminance(scored[i].color) < luminance(scored[i - 1].color), `${scored[i].label} is darker than ${scored[i - 1].label}`);
  assert.equal(new Set(scored.map((style) => style.color)).size, 5);
  assert.ok(scored.every((style) => style.pattern === 'solid'));
});

test('no effectiveness colour is also an MPA classification colour (the two meanings can never be confused)', () => {
  const classification = new Set([...MPA_CLASSIFICATION_STYLES, UNCLASSIFIED_MPA_STYLE].map((style) => style.color.toLowerCase()));
  for (const style of PUBLIC_EFFECTIVENESS_STYLES) assert.equal(classification.has(style.color.toLowerCase()), false, `${style.label} reuses a classification colour`);
});

test('the two states without a score are told apart by pattern, not hue, and are not mistaken for a scored level', () => {
  const none = PUBLIC_EFFECTIVENESS_STYLES.find((style) => style.key === 'no-reviewed-assessment')!;
  const unavailable = PUBLIC_EFFECTIVENESS_STYLES.find((style) => style.key === 'result-unavailable')!;
  assert.equal(none.ordinal, null);
  assert.equal(unavailable.ordinal, null);
  assert.notEqual(none.pattern, 'solid');
  assert.notEqual(unavailable.pattern, 'solid');
  assert.notEqual(none.pattern, unavailable.pattern);
  assert.notEqual(none.label, unavailable.label);
});

test('every projection maps to exactly one style: the five levels, no reviewed assessment, result unavailable', () => {
  const level = (name: string) => ({ mpa_id: 'm', assessment_date: '2026-01-01', result: { management_level_achieved: name, total_cumulative_score: 10, overall_rating: 'Good', management_focus_scores: {} } });
  for (const name of ['Under Establishment', 'Established', 'Strengthened', 'Sustained', 'Institutionalized']) {
    const effectiveness = getPublicMeatEffectivenessFromProjections([level(name) as never], 'm');
    assert.equal(getPublicEffectivenessStyle(effectiveness).label, name);
  }
  assert.equal(getPublicEffectivenessStyle(getPublicMeatEffectivenessFromProjections([], 'm')).key, 'no-reviewed-assessment');
  assert.equal(getPublicEffectivenessStyle(getPublicMeatEffectivenessFromProjections([{ mpa_id: 'm', assessment_date: '2026-01-01', result: null }], 'm')).key, 'result-unavailable');
  // another MPA's reviewed result never leaks onto this one
  assert.equal(getPublicEffectivenessStyle(getPublicMeatEffectivenessFromProjections([level('Sustained') as never], 'other')).key, 'no-reviewed-assessment');
});

test('the legend lists every state from the same mapping, and says drafts and submitted assessments are not shown', () => {
  assert.deepEqual(getPublicEffectivenessLegendEntries().map((style) => style.key), PUBLIC_EFFECTIVENESS_STYLES.map((style) => style.key));
  assert.equal(getPublicEffectivenessLegendEntries().length, 7);
  assert.match(PUBLIC_EFFECTIVENESS_LEGEND_NOTE, /latest reviewed MEAT assessment/);
  assert.match(PUBLIC_EFFECTIVENESS_LEGEND_NOTE, /Draft and submitted assessments are not shown/);
});

test('signed-in maps keep "no reviewed assessment" distinguishable from "not publicly disclosed" (POL-02 closure)', () => {
  assert.match(AUTHENTICATED_EFFECTIVENESS_LEGEND_NOTE, /publicly listed MPAs only/);
  assert.match(AUTHENTICATED_EFFECTIVENESS_LEGEND_NOTE, /Draft and submitted assessments are not shown/);
  assert.doesNotMatch(PUBLIC_EFFECTIVENESS_LEGEND_NOTE, /publicly listed/, 'the public map keeps its own note');
  for (const page of ['../pages/AuthenticatedMap.tsx', '../pages/MapEditor.tsx']) {
    const source = readFileSync(new URL(page, import.meta.url), 'utf8');
    assert.match(source, /<MapLegend [^>]*effectivenessNote=\{AUTHENTICATED_EFFECTIVENESS_LEGEND_NOTE\}/, page);
  }
  const publicSource = readFileSync(new URL('../pages/PublicMapViewer.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(publicSource, /AUTHENTICATED_EFFECTIVENESS_LEGEND_NOTE/);
});
