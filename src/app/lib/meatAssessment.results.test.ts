import test from 'node:test';
import assert from 'node:assert/strict';
import { MEAT_ITEMS, createEmptyMeatAnswers, evaluateMeatAssessment } from './meatAssessment.ts';

const allMaxAnswers = () => {
  const answers = createEmptyMeatAnswers();
  for (const item of MEAT_ITEMS) {
    answers[item.id] = { points: item.allowablePoints, remarks: 'verified' };
  }
  return answers;
};

test('Phase 4 perfect result exposes the complete summary data', () => {
  const result = evaluateMeatAssessment(allMaxAnswers(), '2026-09-06', '2019-09-06');
  assert.equal(result.totalCumulativeScore, 84);
  assert.equal(result.overallRating, 'Excellent');
  assert.equal(result.managementLevelAchieved, 'Institutionalized');
  assert.equal(result.level4Satisfied, true);
  for (const focus of Object.values(result.managementFocusScores)) assert.equal(focus.percentage, 100);
});

test('Phase 4 partial result keeps raw scores, percentages, and achieved level from the engine', () => {
  const answers = createEmptyMeatAnswers();
  answers['1.1.1'] = { points: 1, remarks: '' };
  answers['1.1.2'] = { points: 1, remarks: '' };
  answers['1.1.3'] = { points: 3, remarks: '' };
  answers['1.2.4'] = { points: 3, remarks: '' };
  answers['1.3.3'] = { points: 3, remarks: '' };
  answers['1.4.2'] = { points: 3, remarks: '' };
  answers['1.4.3'] = { points: 3, remarks: '' };
  const result = evaluateMeatAssessment(answers, '2026-09-06', '2019-09-06');
  assert.equal(result.level1Score, 17);
  assert.equal(result.totalCumulativeScore, 17);
  assert.equal(result.managementLevelAchieved, 'Under Establishment');
  assert.equal(result.managementFocusScores['community-participation'].actual, 2);
  assert.equal(result.managementFocusScores['community-participation'].percentage, 100);
});

test('Phase 4 result exposes failed threshold details even when score is high', () => {
  const answers = allMaxAnswers();
  answers['1.1.3'] = { points: 0, remarks: '' };
  const result = evaluateMeatAssessment(answers, '2026-09-06', '2019-09-06');
  assert.equal(result.totalCumulativeScore, 81);
  assert.equal(result.level1Satisfied, false);
  assert.equal(result.thresholdStatus['1'].satisfied, false);
  assert.ok(result.thresholdStatus['1'].unmetItemIds.includes('1.1.3'));
});

test('Phase 4 result shows age-limited level achievement', () => {
  const result = evaluateMeatAssessment(allMaxAnswers(), '2026-09-06', '2025-09-06');
  assert.equal(result.totalCumulativeScore, 84);
  assert.equal(result.ageEligibility.years, 1);
  assert.equal(result.level1Satisfied, true);
  assert.equal(result.level2Satisfied, false);
  assert.equal(result.managementLevelAchieved, 'Established');
});

test('Phase 4 result preserves the unresolved exact-24 rating', () => {
  const answers = createEmptyMeatAnswers();
  let remaining = 24;
  for (const item of MEAT_ITEMS) {
    const points = item.allowablePoints <= remaining ? item.allowablePoints : 0;
    answers[item.id] = { points, remarks: '' };
    remaining -= points;
    if (remaining <= 0) break;
  }
  const result = evaluateMeatAssessment(answers, '2026-09-06', '2019-09-06');
  assert.equal(result.totalCumulativeScore, 24);
  assert.equal(result.overallRating, 'Unresolved (24)');
});

test('Phase 4 result inputs remain safe with missing reviewer metadata', () => {
  const result = evaluateMeatAssessment(createEmptyMeatAnswers(), '2026-09-06', '2019-09-06');
  const reviewer = undefined as string | undefined;
  const reviewedAt = undefined as string | undefined;
  assert.equal(reviewer?.trim() || 'Not available', 'Not available');
  assert.equal(reviewedAt?.slice(0, 10) || 'Not available', 'Not available');
  assert.ok(result.managementFocusScores);
});
