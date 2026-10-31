import { EffectivenessData, historicalEffectiveness, mockEffectivenessData } from '../data/mockData';

export const EFFECTIVENESS_STORAGE_KEY = 'mpa_effectiveness_assessments';

export type AssessmentFrequency = EffectivenessData['reportingFrequency'];
export type AssessmentStatus = EffectivenessData['status'];

export type EffectivenessAssessment = EffectivenessData;

export type EffectivenessDisplayBand = {
  key: 'green' | 'yellow' | 'orange' | 'red';
  label: 'Good' | 'Moderate' | 'Needs Attention' | 'Critical';
  color: string;
  scoreRange: string;
};

export function getLatestReviewedEffectivenessForMpa(
  assessments: EffectivenessAssessment[],
  mpaId: string,
): EffectivenessAssessment | undefined {
  return assessments
    .filter((assessment) => assessment.mpaId === mpaId && assessment.status === 'Reviewed' && Number.isFinite(assessment.overall) && assessment.overall >= 0 && assessment.overall <= 100)
    .sort((a, b) => {
      const dateComparison = b.assessmentDate.localeCompare(a.assessmentDate);
      if (dateComparison !== 0) return dateComparison;
      if (b.year !== a.year) return b.year - a.year;
      if ((b.periodNumber ?? 0) !== (a.periodNumber ?? 0)) return (b.periodNumber ?? 0) - (a.periodNumber ?? 0);
      return b.id.localeCompare(a.id);
    })[0];
}

export function getEffectivenessDisplayBand(score: number): EffectivenessDisplayBand | undefined {
  if (!Number.isFinite(score) || score < 0 || score > 100) return undefined;
  if (score >= 85) return { key: 'green', label: 'Good', color: '#16a34a', scoreRange: '85-100' };
  if (score >= 70) return { key: 'yellow', label: 'Moderate', color: '#eab308', scoreRange: '70-84.99' };
  if (score >= 50) return { key: 'orange', label: 'Needs Attention', color: '#f97316', scoreRange: '50-69.99' };
  return { key: 'red', label: 'Critical', color: '#dc2626', scoreRange: '0-49.99' };
}

export type CriterionAssessment = {
  score: number;
  observation: string;
};

export type AssessmentCriteria = {
  management: Record<string, CriterionAssessment>;
  enforcement: Record<string, CriterionAssessment>;
  community: Record<string, CriterionAssessment>;
  ecological: Record<string, CriterionAssessment>;
};

export const CRITERIA_DEFINITIONS = {
  management: [
    ['planImplementation', 'Management plan implementation'],
    ['managementActivities', 'Management activities conducted'],
    ['resourceAvailability', 'Management resource availability'],
    ['monitoringDocumentation', 'Monitoring and documentation'],
    ['facilitiesInfrastructure', 'MPA facilities and infrastructure'],
  ],
  enforcement: [
    ['patrolMonitoring', 'Patrol and monitoring activities'],
    ['enforcementPresence', 'Enforcement presence'],
    ['violationMonitoring', 'Violation monitoring'],
    ['violationResponse', 'Response to reported violations'],
    ['enforcementDocumentation', 'Enforcement documentation'],
  ],
  community: [
    ['communityParticipation', 'Community participation'],
    ['stakeholderEngagement', 'Stakeholder engagement'],
    ['informationEducation', 'Information and education activities'],
    ['communityCompliance', 'Community compliance'],
    ['communityConsultations', 'Community consultations'],
  ],
  ecological: [
    ['habitatCondition', 'Habitat condition'],
    ['coralReefCondition', 'Coral reef condition'],
    ['seagrassCondition', 'Seagrass condition'],
    ['mangroveCondition', 'Mangrove condition'],
    ['environmentalThreats', 'Observed environmental threats'],
  ],
} as const;

export type IndicatorKey = keyof typeof CRITERIA_DEFINITIONS;

function scoreToCriterionValue(score: number): number {
  return Math.max(1, Math.min(5, Math.round(score / 20)));
}

function createCriteria(scores: EffectivenessData['scores']): AssessmentCriteria {
  return (Object.keys(CRITERIA_DEFINITIONS) as IndicatorKey[]).reduce((result, indicator) => {
    const value = scoreToCriterionValue(scores[indicator]);
    result[indicator] = CRITERIA_DEFINITIONS[indicator].reduce((criteria, [key]) => {
      criteria[key] = { score: value, observation: '' };
      return criteria;
    }, {} as Record<string, CriterionAssessment>);
    return result;
  }, {} as AssessmentCriteria);
}

export function calculateIndicatorScore(criteria: Record<string, CriterionAssessment>): number {
  const values = Object.values(criteria).map((criterion) => criterion.score);
  return values.length ? Number(((values.reduce((sum, score) => sum + score, 0) / values.length) * 20).toFixed(2)) : 0;
}

export function calculateIndicatorScores(criteria: AssessmentCriteria): EffectivenessData['scores'] {
  return {
    management: calculateIndicatorScore(criteria.management),
    enforcement: calculateIndicatorScore(criteria.enforcement),
    community: calculateIndicatorScore(criteria.community),
    ecological: calculateIndicatorScore(criteria.ecological),
  };
}

export function normalizeEffectivenessAssessment(raw: EffectivenessAssessment): EffectivenessAssessment {
  const criteria = raw.criteria || createCriteria(raw.scores);
  const scores = calculateIndicatorScores(criteria);
  return {
    ...raw,
    criteria,
    scores,
    overall: calculateOverallScore(scores),
  };
}

const sampleAssessments: EffectivenessAssessment[] = [
  ...historicalEffectiveness,
  ...mockEffectivenessData,
  {
    ...mockEffectivenessData[0],
    id: 'assessment-mpa-1-2026-q1-submitted',
    reportingPeriod: 'Q1 2026',
    year: 2026,
    periodNumber: 1,
    quarter: 1,
    assessmentDate: '2026-03-20',
    status: 'Submitted',
    notes: 'Awaiting Admin review.',
  },
  {
    ...mockEffectivenessData[1],
    id: 'assessment-mpa-2-2026-q1-returned',
    reportingPeriod: 'Q1 2026',
    year: 2026,
    periodNumber: 1,
    quarter: 1,
    assessmentDate: '2026-03-21',
    status: 'Returned',
    notes: 'Patrol activity observations need clarification.',
    adminFeedback: 'Please add the patrol reference number and activity count.',
  },
  {
    ...mockEffectivenessData[2],
    id: 'assessment-mpa-3-2026-q1-draft',
    reportingPeriod: 'Q1 2026',
    year: 2026,
    periodNumber: 1,
    quarter: 1,
    assessmentDate: '2026-03-22',
    status: 'Draft',
    notes: 'Draft field observations.',
  },
];

export function calculateOverallScore(scores: EffectivenessData['scores']): number {
  return Number(((scores.management + scores.enforcement + scores.community + scores.ecological) / 4).toFixed(2));
}

export function getPeriodLabel(frequency: AssessmentFrequency, year: number, period: string): string {
  if (frequency === 'Annual') return `${year}`;
  if (frequency === 'Semi-Annual') return `${period} ${year}`;
  if (frequency === 'Monthly') return `${period} ${year}`;
  return `${period} ${year}`;
}

export function loadEffectivenessAssessments(): EffectivenessAssessment[] {
  const stored = localStorage.getItem(EFFECTIVENESS_STORAGE_KEY);
  if (!stored) {
    const normalized = sampleAssessments.map(normalizeEffectivenessAssessment);
    saveEffectivenessAssessments(normalized);
    return normalized;
  }

  try {
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed)
      ? (parsed as EffectivenessAssessment[]).map(normalizeEffectivenessAssessment)
      : sampleAssessments.map(normalizeEffectivenessAssessment);
  } catch {
    return sampleAssessments.map(normalizeEffectivenessAssessment);
  }
}

export function loadPersistedEffectivenessAssessments(): EffectivenessAssessment[] {
  const stored = localStorage.getItem(EFFECTIVENESS_STORAGE_KEY);
  if (!stored) return [];
  try {
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed as EffectivenessAssessment[] : [];
  } catch {
    return [];
  }
}

export function saveEffectivenessAssessments(assessments: EffectivenessAssessment[]): void {
  localStorage.setItem(EFFECTIVENESS_STORAGE_KEY, JSON.stringify(assessments));
  try {
    window.dispatchEvent(new Event('effectiveness-assessments-updated'));
  } catch {
    // Ignore event dispatch errors in non-browser test environments.
  }
}

export function hasDuplicateAssessment(
  assessments: EffectivenessAssessment[],
  candidate: Pick<EffectivenessAssessment, 'mpaId' | 'year' | 'reportingFrequency' | 'reportingPeriod'>,
  excludedId?: string,
): boolean {
  return assessments.some((assessment) =>
    assessment.id !== excludedId &&
    assessment.mpaId === candidate.mpaId &&
    assessment.year === candidate.year &&
    assessment.reportingFrequency === candidate.reportingFrequency &&
    assessment.reportingPeriod === candidate.reportingPeriod,
  );
}

export function getComparableAssessments(
  assessments: EffectivenessAssessment[],
  assessment: EffectivenessAssessment,
): EffectivenessAssessment[] {
  return assessments
    .filter((candidate) =>
      candidate.mpaId === assessment.mpaId &&
      candidate.reportingFrequency === assessment.reportingFrequency &&
      candidate.status === 'Reviewed' &&
      candidate.id !== assessment.id,
    )
    .sort((a, b) => {
      const periodA = `${a.year}-${a.periodNumber ?? 0}-${a.assessmentDate}`;
      const periodB = `${b.year}-${b.periodNumber ?? 0}-${b.assessmentDate}`;
      return periodB.localeCompare(periodA);
    });
}

export function getOfficialAssessments(assessments: EffectivenessAssessment[]): EffectivenessAssessment[] {
  return assessments.filter((assessment) => assessment.status === 'Reviewed');
}

export function getScoreChanges(current: EffectivenessAssessment, previous?: EffectivenessAssessment) {
  if (!previous) return null;

  return {
    management: Number((current.scores.management - previous.scores.management).toFixed(2)),
    enforcement: Number((current.scores.enforcement - previous.scores.enforcement).toFixed(2)),
    community: Number((current.scores.community - previous.scores.community).toFixed(2)),
    ecological: Number((current.scores.ecological - previous.scores.ecological).toFixed(2)),
    overall: Number((current.overall - previous.overall).toFixed(2)),
  };
}
