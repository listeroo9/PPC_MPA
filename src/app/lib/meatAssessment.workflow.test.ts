import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyMeatAnswers,
  getLatestReviewedMeatAssessment,
  getMeatSubmissionValidation,
  isMeatAssessmentActive,
  isMeatAssessmentEditable,
  evaluateMeatAssessment,
  MEAT_ITEMS,
  type MeatAssessment,
} from './meatAssessment.ts';

const makeAssessment = (overrides: Partial<MeatAssessment> = {}): MeatAssessment => ({
  lifecycleStatus: overrides.lifecycleStatus ?? 'active',
  id: overrides.id ?? 'meat-1',
  schema: 'mpa-meat-2011',
  mpaId: overrides.mpaId ?? 'mpa-1',
  mpaName: overrides.mpaName ?? 'Test MPA',
  assessmentDate: overrides.assessmentDate ?? '2026-09-06',
  evaluatorName: overrides.evaluatorName ?? 'Tester',
  evaluatorOrganization: overrides.evaluatorOrganization ?? 'Office',
  evaluatorRole: overrides.evaluatorRole ?? 'Staff',
  remarks: overrides.remarks ?? '',
  answers: overrides.answers ?? createEmptyMeatAnswers(),
  status: overrides.status ?? 'Draft',
  submittedBy: overrides.submittedBy ?? 'user-1',
  submittedByName: overrides.submittedByName ?? 'User One',
  createdAt: overrides.createdAt ?? '2025-01-01T00:00:00.000Z',
  updatedAt: overrides.updatedAt ?? '2025-01-02T00:00:00.000Z',
  adminFeedback: overrides.adminFeedback,
  reviewedBy: overrides.reviewedBy,
  reviewedAt: overrides.reviewedAt,
  returnedBy: overrides.returnedBy,
  returnedAt: overrides.returnedAt,
});

test('Draft assessments remain editable', () => {
  assert.equal(isMeatAssessmentEditable('Draft'), true);
  assert.equal(isMeatAssessmentEditable('Returned'), true);
  assert.equal(isMeatAssessmentEditable('Submitted'), false);
  assert.equal(isMeatAssessmentEditable('Reviewed'), false);
});

test('Incomplete submit is blocked with unanswered items', () => {
  const answers = createEmptyMeatAnswers();
  answers['1.1.1'] = { points: 1, remarks: 'ok' };
  const validation = getMeatSubmissionValidation(answers, '2026-09-06', '2019-09-06', 'mpa-1');
  assert.equal(validation.valid, false);
  assert.ok(validation.missingItems.length > 0);
  assert.ok(validation.message.includes('unanswered'));
});

test('Invalid points are rejected even if programmatically supplied', () => {
  const answers = createEmptyMeatAnswers();
  for (const item of Object.keys(answers)) {
    answers[item] = { points: 2 as any, remarks: 'bad' };
  }
  const validation = getMeatSubmissionValidation(answers, '2026-09-06', '2019-09-06', 'mpa-1');
  assert.equal(validation.valid, false);
  assert.ok(validation.invalidItemIds.length > 0);
});

test('Missing establishment date blocks submission', () => {
  const answers = createEmptyMeatAnswers();
  for (const item of Object.keys(answers)) {
    answers[item] = { points: item.includes('1.1.3') ? 3 : 1, remarks: 'ok' };
  }
  const validation = getMeatSubmissionValidation(answers, '2026-09-06', '', 'mpa-1');
  assert.equal(validation.valid, false);
  assert.ok(validation.message.includes('establishment information is required'));
});

test('Complete valid assessment passes submission validation', () => {
  const answers = createEmptyMeatAnswers();
  for (const item of MEAT_ITEMS) answers[item.id] = { points: item.allowablePoints, remarks: 'verified' };
  const validation = getMeatSubmissionValidation(answers, '2026-09-06', '2019-09-06', 'mpa-1');
  assert.equal(validation.valid, true);
  assert.equal(validation.unansweredCount, 0);
});

test('MPA and evaluation date are required for submission', () => {
  const answers = createEmptyMeatAnswers();
  assert.equal(getMeatSubmissionValidation(answers, '2026-09-06', '2019-09-06', '').valid, false);
  assert.equal(getMeatSubmissionValidation(answers, '', '2019-09-06', 'mpa-1').valid, false);
});

test('Returned assessment can be corrected, rescored, and resubmitted', () => {
  const returned = makeAssessment({ status: 'Returned', adminFeedback: 'Correct the baseline evidence.' });
  const answers = createEmptyMeatAnswers();
  for (const item of MEAT_ITEMS) answers[item.id] = { points: item.allowablePoints, remarks: 'corrected' };
  const validation = getMeatSubmissionValidation(answers, '2026-09-06', '2019-09-06', returned.mpaId);
  const result = evaluateMeatAssessment(answers, '2026-09-06', '2019-09-06');
  const resubmitted = { ...returned, answers, status: 'Submitted' as const };
  assert.equal(isMeatAssessmentEditable(returned.status), true);
  assert.equal(returned.adminFeedback, 'Correct the baseline evidence.');
  assert.equal(validation.valid, true);
  assert.equal(resubmitted.status, 'Submitted');
  assert.equal(result.totalCumulativeScore, 84);
});

test('Latest reviewed helper ignores non-reviewed states and isolates by MPA', () => {
  const reviewed1 = makeAssessment({ id: 'reviewed-1', mpaId: 'mpa-1', status: 'Reviewed', assessmentDate: '2025-09-06', updatedAt: '2025-09-07T00:00:00.000Z' });
  const reviewed2 = makeAssessment({ id: 'reviewed-2', mpaId: 'mpa-1', status: 'Reviewed', assessmentDate: '2026-09-06', updatedAt: '2026-09-06T12:00:00.000Z' });
  const otherMpa = makeAssessment({ id: 'reviewed-other', mpaId: 'mpa-2', status: 'Reviewed', assessmentDate: '2027-09-06', updatedAt: '2027-09-06T00:00:00.000Z' });
  const draft = makeAssessment({ id: 'draft-1', mpaId: 'mpa-1', status: 'Draft', assessmentDate: '2024-09-06' });
  const returned = makeAssessment({ id: 'returned-1', mpaId: 'mpa-1', status: 'Returned', assessmentDate: '2024-09-06' });

  const list = [draft, returned, reviewed1, reviewed2, otherMpa];

  assert.equal(getLatestReviewedMeatAssessment(list, 'mpa-1')?.id, 'reviewed-2');
  assert.equal(getLatestReviewedMeatAssessment(list, 'mpa-2')?.id, 'reviewed-other');
  assert.equal(getLatestReviewedMeatAssessment([draft, returned], 'mpa-1'), null);
});

test('Latest reviewed helper uses the review time (not updatedAt) to break evaluation-date ties', () => {
  // 'z-older' would win an id tie-break and has the later update (e.g. a lifecycle action): neither may decide.
  const older = makeAssessment({ id: 'z-older', status: 'Reviewed', assessmentDate: '2026-09-06', reviewedAt: '2026-09-06T10:00:00.000Z', updatedAt: '2026-09-09T00:00:00.000Z' });
  const newer = makeAssessment({ id: 'a-newer', status: 'Reviewed', assessmentDate: '2026-09-06', reviewedAt: '2026-09-06T11:00:00.000Z', updatedAt: '2026-09-06T11:00:00.000Z' });
  assert.equal(getLatestReviewedMeatAssessment([older, newer], 'mpa-1')?.id, 'a-newer');
});

test('Latest reviewed helper never selects an inactive assessment and falls back to the next active one', () => {
  const inactiveLatest = makeAssessment({ id: 'inactive', status: 'Reviewed', assessmentDate: '2026-09-06', reviewedAt: '2026-09-07T00:00:00.000Z', lifecycleStatus: 'inactive' });
  const earlier = makeAssessment({ id: 'earlier', status: 'Reviewed', assessmentDate: '2025-09-06', reviewedAt: '2025-09-07T00:00:00.000Z' });
  assert.equal(getLatestReviewedMeatAssessment([inactiveLatest, earlier], 'mpa-1')?.id, 'earlier');
  assert.equal(getLatestReviewedMeatAssessment([inactiveLatest], 'mpa-1'), null, 'no eligible assessment: no result');
  assert.equal(isMeatAssessmentActive(inactiveLatest), false);
  assert.equal(isMeatAssessmentActive(earlier), true);
});
