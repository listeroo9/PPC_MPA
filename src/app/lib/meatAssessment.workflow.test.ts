import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyMeatAnswers,
  getLatestReviewedMeatAssessment,
  getMeatSubmissionValidation,
  isMeatAssessmentEditable,
  evaluateMeatAssessment,
  markMeatAssessmentReturned,
  markMeatAssessmentReviewed,
  mergeMeatAssessmentsForPersistence,
  MEAT_ITEMS,
  type MeatAssessment,
} from './meatAssessment.ts';

const makeAssessment = (overrides: Partial<MeatAssessment> = {}): MeatAssessment => ({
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

test('Persistence guard protects Submitted and Reviewed but permits Draft and Returned edits', () => {
  const draft = makeAssessment({ id: 'draft', status: 'Draft' });
  const returned = makeAssessment({ id: 'returned', status: 'Returned' });
  const submitted = makeAssessment({ id: 'submitted', status: 'Submitted' });
  const reviewed = makeAssessment({ id: 'reviewed', status: 'Reviewed' });
  const incoming = [
    { ...draft, remarks: 'draft changed' },
    { ...returned, remarks: 'returned changed' },
    { ...submitted, remarks: 'illegal change' },
    { ...reviewed, remarks: 'illegal change' },
  ];
  const saved = mergeMeatAssessmentsForPersistence([draft, returned, submitted, reviewed], incoming);
  assert.equal(saved.find((item) => item.id === 'draft')?.remarks, 'draft changed');
  assert.equal(saved.find((item) => item.id === 'returned')?.remarks, 'returned changed');
  assert.equal(saved.find((item) => item.id === 'submitted')?.remarks, submitted.remarks);
  assert.equal(saved.find((item) => item.id === 'reviewed')?.remarks, reviewed.remarks);
});

test('Admin review and return transitions populate metadata and preserve answers', () => {
  const submitted = makeAssessment({ status: 'Submitted' });
  const reviewed = markMeatAssessmentReviewed(submitted, 'admin-1', '2026-09-06T10:00:00.000Z');
  const returned = markMeatAssessmentReturned(submitted, 'admin-1', 'Needs more evidence.', '2026-09-06T11:00:00.000Z');
  assert.equal(reviewed.status, 'Reviewed');
  assert.equal(reviewed.reviewedBy, 'admin-1');
  assert.equal(reviewed.reviewedAt, '2026-09-06T10:00:00.000Z');
  assert.deepEqual(reviewed.answers, submitted.answers);
  assert.equal(returned.status, 'Returned');
  assert.equal(returned.returnedBy, 'admin-1');
  assert.equal(returned.returnedAt, '2026-09-06T11:00:00.000Z');
  assert.equal(returned.adminFeedback, 'Needs more evidence.');
  assert.deepEqual(returned.answers, submitted.answers);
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

test('Latest reviewed helper uses updatedAt to break evaluation-date ties', () => {
  const older = makeAssessment({ id: 'older', status: 'Reviewed', assessmentDate: '2026-09-06', updatedAt: '2026-09-06T10:00:00.000Z' });
  const newer = makeAssessment({ id: 'newer', status: 'Reviewed', assessmentDate: '2026-09-06', updatedAt: '2026-09-06T11:00:00.000Z' });
  assert.equal(getLatestReviewedMeatAssessment([older, newer], 'mpa-1')?.id, 'newer');
});
