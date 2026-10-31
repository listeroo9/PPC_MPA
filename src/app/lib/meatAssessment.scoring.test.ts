import test from 'node:test';
import assert from 'node:assert/strict';
import { MEAT_ITEMS, createEmptyMeatAnswers, type MeatItemAnswer, evaluateMeatAssessment, getMeatOverallRating, getMeatSubmissionValidation } from './meatAssessment.ts';

const setPoints = (answers: Record<string, MeatItemAnswer>, itemIds: string[], score: 0 | 1 | 3) => {
  for (const itemId of itemIds) {
    answers[itemId] = { points: score, remarks: 'test' };
  }
};

const setAllToMax = (answers: Record<string, MeatItemAnswer>) => {
  for (const item of MEAT_ITEMS) {
    const points = item.allowablePoints === 3 ? 3 : 1;
    answers[item.id] = { points, remarks: 'test' };
  }
};

const setScoreForLevel = (answers: Record<string, MeatItemAnswer>, level: 1 | 2 | 3 | 4, value: number) => {
  const items = MEAT_ITEMS.filter((item) => item.level === level);
  let remaining = value;
  for (const item of items) {
    const allowed = item.allowablePoints === 3 ? 3 : 1;
    if (remaining <= 0) {
      answers[item.id] = { points: 0, remarks: 'test' };
      continue;
    }
    const points = Math.min(allowed, remaining);
    answers[item.id] = { points: points as 0 | 1 | 3, remarks: 'test' };
    remaining -= points;
  }
};

test('Test A — All zeros', () => {
  const answers = createEmptyMeatAnswers();
  const result = evaluateMeatAssessment(answers, '2026-01-01', '2025-01-01');
  assert.equal(result.totalCumulativeScore, 0);
  assert.equal(result.managementLevelAchieved, 'Under Establishment');
  for (const entry of Object.values(result.managementFocusScores)) {
    assert.equal(entry.actual, 0);
    assert.equal(entry.percentage, 0);
  }
});

test('Test B — Perfect assessment', () => {
  const answers = createEmptyMeatAnswers();
  setAllToMax(answers);
  const result = evaluateMeatAssessment(answers, '2026-01-01', '2018-01-01');
  assert.equal(result.totalCumulativeScore, 84);
  assert.equal(result.overallRating, 'Excellent');
  assert.equal(result.level4Satisfied, true);
  assert.equal(result.managementLevelAchieved, 'Institutionalized');
  for (const entry of Object.values(result.managementFocusScores)) {
    assert.equal(entry.actual, entry.max);
    assert.equal(entry.percentage, 100);
  }
});

test('Test C — High score but failed threshold', () => {
  const answers = createEmptyMeatAnswers();
  setAllToMax(answers);
  answers['1.1.3'] = { points: 0, remarks: 'missing threshold' };
  const result = evaluateMeatAssessment(answers, '2026-01-01', '2018-01-01');
  assert.ok(result.totalCumulativeScore > 63);
  assert.equal(result.thresholdStatus['1'].satisfied, false);
  assert.equal(result.level1Satisfied, false);
});

test('Test D — Score and thresholds pass but MPA too young', () => {
  const answers = createEmptyMeatAnswers();
  setAllToMax(answers);
  const result = evaluateMeatAssessment(answers, '2026-01-01', '2025-12-31');
  assert.equal(result.totalCumulativeScore, 84);
  assert.equal(result.ageEligibility.years, 0);
  assert.equal(result.ageEligibility.level1Satisfied, false);
  assert.equal(result.managementLevelAchieved, 'Under Establishment');
});

test('Age eligibility counts completed calendar years using anniversary dates', () => {
  const onAnniversary = evaluateMeatAssessment(createEmptyMeatAnswers(), '2026-09-06', '2019-09-06');
  const dayBefore = evaluateMeatAssessment(createEmptyMeatAnswers(), '2026-09-05', '2019-09-06');

  assert.equal(onAnniversary.ageEligibility.years, 7);
  assert.equal(onAnniversary.ageEligibility.level4Satisfied, true);
  assert.equal(dayBefore.ageEligibility.years, 6);
  assert.equal(dayBefore.ageEligibility.level4Satisfied, false);
});

test('Age eligibility requires the anniversary date before counting the current year', () => {
  const oneYearBefore = evaluateMeatAssessment(createEmptyMeatAnswers(), '2020-09-05', '2019-09-06');
  const oneYearOnAnniversary = evaluateMeatAssessment(createEmptyMeatAnswers(), '2020-09-06', '2019-09-06');

  assert.equal(oneYearBefore.ageEligibility.years, 0);
  assert.equal(oneYearBefore.ageEligibility.level1Satisfied, false);
  assert.equal(oneYearOnAnniversary.ageEligibility.years, 1);
  assert.equal(oneYearOnAnniversary.ageEligibility.level1Satisfied, true);
});

test('Test E — Sequential level behavior', () => {
  const answers = createEmptyMeatAnswers();
  setPoints(answers, ['1.1.1', '1.1.2', '1.2.1', '1.2.2', '1.2.3', '1.2.4', '1.3.1', '1.3.2', '1.3.3', '1.4.1', '1.4.2', '1.4.3', '1.4.4', '1.4.5', '1.4.6', '1.4.7'], 1);
  setPoints(answers, ['1.1.3', '1.2.4', '1.3.3', '1.4.2', '1.4.3'], 3);
  const result = evaluateMeatAssessment(answers, '2026-01-01', '2018-01-01');
  assert.equal(result.level1Satisfied, true);
  assert.equal(result.level2Satisfied, false);
  assert.equal(result.level3Satisfied, false);
  assert.equal(result.level4Satisfied, false);
  assert.equal(result.managementLevelAchieved, 'Established');
});

test('Test F — Nine-focus mapping', () => {
  const answers = createEmptyMeatAnswers();
  setAllToMax(answers);
  const result = evaluateMeatAssessment(answers, '2026-01-01', '2018-01-01');
  assert.deepEqual(Object.fromEntries(Object.entries(result.managementFocusScores).map(([key, value]) => [key, value.max])), {
    'management-plan': 9,
    'management-body': 11,
    'legal-instrument': 5,
    'community-participation': 2,
    financing: 12,
    iec: 7,
    enforcement: 20,
    'monitoring-evaluation': 16,
    'site-development': 2,
  });
});

test('Test G — unanswered vs zero', () => {
  const answers = createEmptyMeatAnswers();
  answers['1.1.1'] = { points: 0, remarks: 'explicit zero' };
  assert.equal(answers['1.1.1'].points, 0);
  assert.equal(answers['1.2.1'].points, null);
  const result = evaluateMeatAssessment(answers, '2026-01-01', '2020-01-01');
  assert.ok(result.unansweredItemIds.includes('1.2.1'));
  assert.ok(!result.unansweredItemIds.includes('1.1.1'));
});

test('Test H — rating boundaries', () => {
  for (const [score, expected] of [
    [23, 'Fair'],
    [24, 'Unresolved (24)'],
    [25, 'Good'],
    [39, 'Good'],
    [40, 'Very Good'],
    [61, 'Very Good'],
    [62, 'Excellent'],
    [84, 'Excellent'],
  ] as const) {
    assert.equal(getMeatOverallRating(score), expected);
  }
});

test('rating logic returns explicit unresolved state for exact 24', () => {
  assert.equal(getMeatOverallRating(24), 'Unresolved (24)');
  assert.equal(getMeatOverallRating(23), 'Fair');
  assert.equal(getMeatOverallRating(25), 'Good');
});

test('scoring and validation use the supplied backend catalog', () => {
  const catalog = [{ ...MEAT_ITEMS[0], id: 'server-item', allowablePoints: 1 as const, threshold: true }];
  const answers = createEmptyMeatAnswers(catalog);
  answers['server-item'] = { points: 1, remarks: 'verified' };

  const result = evaluateMeatAssessment(answers, '2026-01-01', '2018-01-01', catalog);
  const validation = getMeatSubmissionValidation(
    answers,
    '2026-01-01',
    '2018-01-01',
    'mpa-1',
    catalog,
  );
  assert.equal(result.level1Score, 1);
  assert.equal(result.thresholdStatus['1'].satisfied, true);
  assert.deepEqual(result.unansweredItemIds, []);
  assert.equal(validation.valid, true);
});
