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
  /** Null when the public projection withholds assessment dates. */
  assessmentDate: string | null;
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
    .sort((left, right) => (right.assessment_date ?? '').localeCompare(left.assessment_date ?? ''))[0];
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

/**
 * Presentation styling for the public "Management Effectiveness" map colouring. This is NOT a MEAT standard: MEAT defines the five level names
 * and how they are scored, not colours. The one mapping below drives the polygon fills, the legend swatches and the MPA-list indicators, so they
 * can never disagree.
 *
 * - The five scored levels are an ordered violet sequence (lightest = Under Establishment, darkest = Institutionalized); the luminance falls
 *   at every step, so order survives colour-vision differences. None of these hues is used by the MPA classification palette.
 * - The two states without a score are neutral grey and are told apart by FILL PATTERN, not hue: hatched = no reviewed assessment, dotted =
 *   a reviewed assessment whose result cannot be calculated. (Dashes are not used: they already mean Submitted / Draft boundaries.)
 * - `strokeBase` is the darker tone the outline is derived from, so even the lightest level keeps a visible edge.
 */
export type PublicEffectivenessKey =
  | 'under-establishment' | 'established' | 'strengthened' | 'sustained' | 'institutionalized'
  | 'no-reviewed-assessment' | 'result-unavailable';

export type PublicEffectivenessPattern = 'solid' | 'hatch' | 'dots';

export interface PublicEffectivenessStyle {
  key: PublicEffectivenessKey;
  label: PublicMeatEffectivenessLevel | 'No Reviewed Assessment' | 'Result Unavailable';
  color: string;
  strokeBase: string;
  pattern: PublicEffectivenessPattern;
  /** 1-5 for the scored levels, null for the two states without a score. */
  ordinal: number | null;
}

export const PUBLIC_EFFECTIVENESS_STYLES: readonly PublicEffectivenessStyle[] = [
  { key: 'under-establishment', label: 'Under Establishment', color: '#ddd6fe', strokeBase: '#8a7fb8', pattern: 'solid', ordinal: 1 },
  { key: 'established', label: 'Established', color: '#b69cf7', strokeBase: '#7e63c8', pattern: 'solid', ordinal: 2 },
  { key: 'strengthened', label: 'Strengthened', color: '#8b5cf6', strokeBase: '#5f33b8', pattern: 'solid', ordinal: 3 },
  { key: 'sustained', label: 'Sustained', color: '#6a2fc4', strokeBase: '#471f8f', pattern: 'solid', ordinal: 4 },
  { key: 'institutionalized', label: 'Institutionalized', color: '#3f1478', strokeBase: '#2a0d54', pattern: 'solid', ordinal: 5 },
  { key: 'no-reviewed-assessment', label: 'No Reviewed Assessment', color: '#8a94a6', strokeBase: '#5b6578', pattern: 'hatch', ordinal: null },
  { key: 'result-unavailable', label: 'Result Unavailable', color: '#8a94a6', strokeBase: '#5b6578', pattern: 'dots', ordinal: null },
];

const STYLE_BY_LABEL = new Map(PUBLIC_EFFECTIVENESS_STYLES.map((style) => [style.label as string, style]));

/** The presentation style for one MPA's public effectiveness. Only reviewed, calculable results reach a scored level. */
export function getPublicEffectivenessStyle(effectiveness: PublicMeatEffectiveness): PublicEffectivenessStyle {
  const label = effectiveness.available ? effectiveness.mpaLevelAchieved : effectiveness.label;
  return STYLE_BY_LABEL.get(label) ?? STYLE_BY_LABEL.get('No Reviewed Assessment')!;
}

/** Legend rows, in display order, derived from the same mapping used for polygons and the list. */
export function getPublicEffectivenessLegendEntries(): readonly PublicEffectivenessStyle[] {
  return PUBLIC_EFFECTIVENESS_STYLES;
}

/** Explains what the effectiveness colours do and do not show (drafts and submitted assessments never reach the public map). */
export const PUBLIC_EFFECTIVENESS_LEGEND_NOTE = 'Colors reflect the latest reviewed MEAT assessment. Draft and submitted assessments are not shown.';

/**
 * View Map and the Map Editor colour by the same published projection, which covers publicly listed MPAs only. The note keeps
 * "no reviewed assessment" distinguishable from "reviewed, but not publicly disclosed" for signed-in users.
 */
export const AUTHENTICATED_EFFECTIVENESS_LEGEND_NOTE = 'Colors reflect the latest published reviewed MEAT assessment, which covers publicly listed MPAs only: an MPA that is not publicly listed shows as No Reviewed Assessment here even if it has one. Draft and submitted assessments are not shown. Management Effectiveness lists every reviewed assessment.';
