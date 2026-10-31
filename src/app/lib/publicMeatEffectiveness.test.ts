import test from 'node:test';
import assert from 'node:assert/strict';
import { MEAT_ITEMS, createEmptyMeatAnswers, type MeatAssessment } from './meatAssessment.ts';
import { getPublicMeatEffectiveness } from './publicMeatEffectiveness.ts';

const makeAssessment = (overrides: Partial<MeatAssessment> = {}): MeatAssessment => ({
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
