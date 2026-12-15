import {
  MEAT_MANAGEMENT_LEVELS,
  MEAT_OVERALL_RATINGS,
  type MeatManagementLevel,
  type MeatOverallRating,
  type PublicMeatAssessmentProjection,
  type ReviewedMeatResult,
} from "../api/meat.ts";
import { compareRecognizedFirst } from "./meatAssessment.ts";

/**
 * Analytics & Reports presentation of reviewed MEAT assessments. Pure: the scores and levels are the backend's
 * (`calculate_meat_result`); nothing here scores, averages, or derives anything from completion.
 */

export type AssessmentYear = "all" | string;

/** The evaluation year of an assessment (the year of its assessment date). */
export function assessmentYear(result: Pick<ReviewedMeatResult, "assessmentDate">): string {
  return result.assessmentDate.slice(0, 4);
}

/** The distinct evaluation years, latest first. */
export function assessmentYears(results: readonly ReviewedMeatResult[]): string[] {
  return [...new Set(results.map(assessmentYear))].filter((year) => /^\d{4}$/.test(year)).sort().reverse();
}

/** The reviewed assessments of the selected evaluation year (every year: all of them). Inclusive of the whole calendar year. */
export function inAssessmentYear(results: readonly ReviewedMeatResult[], year: AssessmentYear): ReviewedMeatResult[] {
  return year === "all" ? [...results] : results.filter((result) => assessmentYear(result) === year);
}

/**
 * The backend's order for "latest reviewed" (public map, Researcher API): assessment date, then review time (missing last), then id,
 * all descending. The review time never changes after review, so deactivating and reactivating an assessment cannot change precedence.
 */
export function compareLatestFirst(a: ReviewedMeatResult, b: ReviewedMeatResult): number {
  return compareRecognizedFirst(a, b);
}

/** Each MPA's latest reviewed assessment among the given ones (matched by MPA id). */
export function latestReviewedByMpa(results: readonly ReviewedMeatResult[]): Map<string, ReviewedMeatResult> {
  const latest = new Map<string, ReviewedMeatResult>();
  for (const result of [...results].sort(compareLatestFirst)) {
    if (!latest.has(result.mpaId)) latest.set(result.mpaId, result);
  }
  return latest;
}

export interface MeatDistribution {
  /** Assessments counted (each MPA's latest reviewed assessment). */
  total: number;
  levels: Record<MeatManagementLevel, number>;
  ratings: Record<MeatOverallRating, number>;
  /** Reviewed, but the backend returned no result. */
  notCalculable: number;
}

/** Counts by the backend's management level and overall rating. Not calculable results are counted separately, never as a level. */
export function meatDistribution(latest: Iterable<ReviewedMeatResult>): MeatDistribution {
  const levels = Object.fromEntries(MEAT_MANAGEMENT_LEVELS.map((level) => [level, 0])) as Record<MeatManagementLevel, number>;
  const ratings = Object.fromEntries(MEAT_OVERALL_RATINGS.map((rating) => [rating, 0])) as Record<MeatOverallRating, number>;
  let total = 0;
  let notCalculable = 0;
  for (const item of latest) {
    total += 1;
    if (!item.result) {
      notCalculable += 1;
      continue;
    }
    levels[item.result.managementLevelAchieved] += 1;
    ratings[item.result.overallRating] += 1;
  }
  return { total, levels, ratings, notCalculable };
}

export interface MeatResultPresentation {
  kind: "calculable" | "notCalculable";
  /** One line for tables and exports. */
  text: string;
}

/**
 * How a reviewed assessment's result reads. A missing result names its likely cause only when it is known (the MPA has no
 * recorded date established); otherwise it is just unavailable. `establishmentRecorded`: undefined when not known.
 */
export function presentMeatResult(
  item: ReviewedMeatResult,
  options: { establishmentRecorded?: boolean } = {},
): MeatResultPresentation {
  if (item.result) {
    const { managementLevelAchieved, overallRating, totalCumulativeScore } = item.result;
    return {
      kind: "calculable",
      text: `${managementLevelAchieved} · ${overallRating} · total score ${totalCumulativeScore}${item.assessmentDate ? ` · reviewed assessment of ${item.assessmentDate}` : ""}`,
    };
  }
  const reviewed = item.assessmentDate ? `Reviewed ${item.assessmentDate}` : "Reviewed";
  return {
    kind: "notCalculable",
    text: options.establishmentRecorded === false
      ? `${reviewed} — not calculable: establishment date not recorded`
      : `${reviewed} — result unavailable`,
  };
}

/** The period wording used in labels and empty states. */
export function periodLabel(year: AssessmentYear): string {
  return year === "all" ? "all assessment years" : `assessment year ${year}`;
}

/**
 * The backend's public "latest reviewed assessment" of an MPA (reviewed only, one per MPA, chosen by the backend) in the shape the
 * presentation helpers use. The public projection has no evaluator, review time or assessment id. A withheld public date
 * (System Settings showAssessmentDates off) becomes "", which the presentation omits.
 */
export function reviewedResultFromPublic(projection: PublicMeatAssessmentProjection, mpaName = ""): ReviewedMeatResult {
  const result = projection.result;
  return {
    id: `latest-reviewed:${projection.mpa_id}`,
    mpaId: projection.mpa_id,
    mpaName,
    assessmentDate: projection.assessment_date ?? "",
    updatedAt: projection.assessment_date ?? "",
    reviewedAt: null,
    evaluatorName: "",
    result: result
      ? { managementLevelAchieved: result.management_level_achieved, overallRating: result.overall_rating, totalCumulativeScore: result.total_cumulative_score }
      : null,
  };
}
