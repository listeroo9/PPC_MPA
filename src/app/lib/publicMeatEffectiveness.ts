import type { MPA } from '../data/mockData';
import type { PublicMeatAssessmentProjection } from '../api/meat';
import {
  evaluateMeatAssessment,
  getLatestReviewedMeatAssessment,
  type MeatAssessment,
  type MeatOverallRating,
  type MeatScoringResult,
} from './meatAssessment.ts';

export type PublicMeatEffectivenessLevel = MeatScoringResult['managementLevelAchieved'];

export interface PublicMeatEffectivenessFocus {
  id: string;
  label: string;
  actual: number;
  max: number;
  percentage: number;
}

export interface PublicMeatEffectivenessResult {
  available: true;
  mpaId: string;
  mpaLevelAchieved: PublicMeatEffectivenessLevel;
  totalCumulativeScore: number;
  overallRating: MeatOverallRating;
  assessmentDate: string;
  managementFocus: PublicMeatEffectivenessFocus[];
}

export interface PublicMeatNoData {
  available: false;
  mpaId: string;
  label: 'No Reviewed Assessment' | 'Result Unavailable';
}

export type PublicMeatEffectiveness = PublicMeatEffectivenessResult | PublicMeatNoData;

const FOCUS_LABELS: Record<string, string> = {
  'management-plan': 'Management Plan',
  'management-body': 'Management Body',
  'legal-instrument': 'Legal Instrument',
  'community-participation': 'Community Participation',
  financing: 'Financing',
  iec: 'IEC',
  enforcement: 'Enforcement',
  'monitoring-evaluation': 'Monitoring & Evaluation',
  'site-development': 'Site Development',
};

export function getPublicMeatEffectiveness(
  assessments: MeatAssessment[],
  mpa: Pick<MPA, 'id' | 'dateEstablished'>,
): PublicMeatEffectiveness {
  const latest = getLatestReviewedMeatAssessment(assessments, mpa.id);
  if (!latest) return { available: false, mpaId: mpa.id, label: 'No Reviewed Assessment' };

  const result = evaluateMeatAssessment(latest.answers, latest.assessmentDate, mpa.dateEstablished);
  return {
    available: true,
    mpaId: mpa.id,
    mpaLevelAchieved: result.managementLevelAchieved,
    totalCumulativeScore: result.totalCumulativeScore,
    overallRating: result.overallRating,
    assessmentDate: latest.assessmentDate,
    managementFocus: Object.entries(result.managementFocusScores).map(([id, focus]) => ({
      id,
      label: FOCUS_LABELS[id] || id,
      actual: focus.actual,
      max: focus.max,
      percentage: focus.percentage,
    })),
  };
}

export function getPublicMeatEffectivenessFromProjections(
  assessments: PublicMeatAssessmentProjection[],
  mpaId: string,
): PublicMeatEffectiveness {
  const latest = assessments
    .filter((assessment) => assessment.mpa_id === mpaId)
    .sort((left, right) => right.assessment_date.localeCompare(left.assessment_date))[0];
  if (!latest) return { available: false, mpaId, label: 'No Reviewed Assessment' };
  if (!latest.result) return { available: false, mpaId, label: 'Result Unavailable' };
  return {
    available: true,
    mpaId,
    mpaLevelAchieved: latest.result.management_level_achieved,
    totalCumulativeScore: latest.result.total_cumulative_score,
    overallRating: latest.result.overall_rating,
    assessmentDate: latest.assessment_date,
    managementFocus: Object.entries(latest.result.management_focus_scores).map(([id, focus]) => ({
      id,
      label: FOCUS_LABELS[id] || id,
      actual: focus.actual,
      max: focus.max,
      percentage: focus.percentage,
    })),
  };
}

export function getPublicMeatLevelColor(level: PublicMeatEffectivenessLevel | 'No Reviewed Assessment' | 'Result Unavailable'): string {
  switch (level) {
    case 'Under Establishment': return '#64748b';
    case 'Established': return '#0ea5e9';
    case 'Strengthened': return '#14b8a6';
    case 'Sustained': return '#22c55e';
    case 'Institutionalized': return '#15803d';
    default: return '#94a3b8';
  }
}
