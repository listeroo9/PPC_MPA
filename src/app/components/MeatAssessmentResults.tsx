import { Badge } from './ui/badge';
import type { MPA } from '../data/mockData';
import {
  MEAT_LEVEL_REQUIREMENTS,
  MEAT_FOCUS_ITEM_GROUPS,
  MEAT_RATING_BOUNDARY_NOTE,
  type MeatAssessment,
  type MeatItemDefinition,
  type MeatScoringResult,
} from '../lib/meatAssessment';

interface MeatAssessmentResultsProps {
  assessment: MeatAssessment;
  mpa?: MPA;
  result: MeatScoringResult;
  reviewerName?: string;
  catalog: MeatItemDefinition[];
}

const displayValue = (value: string | undefined) => value?.trim() || 'Not available';
const formatPercentage = (value: number) => `${value.toFixed(1)}%`;

const levelRows = [
  { level: 1 as const, label: 'Level 1 - Established', scoreKey: 'level1Score' as const, ageKey: 'level1Satisfied' as const, cumulative: 20 },
  { level: 2 as const, label: 'Level 2 - Strengthened', scoreKey: 'level2Score' as const, ageKey: 'level2Satisfied' as const, cumulative: 31 },
  { level: 3 as const, label: 'Level 3 - Sustained', scoreKey: 'level3Score' as const, ageKey: 'level3Satisfied' as const, cumulative: 47 },
  { level: 4 as const, label: 'Level 4 - Institutionalized', scoreKey: 'level4Score' as const, ageKey: 'level4Satisfied' as const, cumulative: 63 },
];

export function MeatAssessmentResults({ assessment, mpa, result, reviewerName, catalog }: MeatAssessmentResultsProps) {
  const location = mpa?.barangay ? `${mpa.barangay}, Puerto Princesa City` : 'Not available';
  const reviewed = assessment.status === 'Reviewed';
  const remarks = assessment.adminFeedback || 'No remarks recorded';
  const totalMaxPoints = catalog.reduce((sum, item) => sum + item.allowablePoints, 0);

  return (
    <div className="h-full overflow-y-auto bg-surface-raised px-4 py-5 sm:px-8 sm:py-7">
      <div className="space-y-6">
      <section className="border border-line bg-surface p-5 sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-info">Summary of MPA MEAT Results</p>
            <h2 className="mt-1 text-2xl font-semibold text-fg">{displayValue(assessment.mpaName)}</h2>
            <p className="mt-1 text-sm text-fg-secondary">{location}</p>
          </div>
          <Badge className={reviewed ? 'bg-success-bg text-success hover:bg-success-bg' : 'bg-info-bg text-info hover:bg-info-bg'}>{assessment.status}</Badge>
        </div>
        <div className="mt-6 grid gap-px border border-line bg-surface-raised sm:grid-cols-2 lg:grid-cols-6">
          <div className="bg-surface p-4 sm:col-span-2 lg:col-span-6"><p className="text-xs text-fg-muted">Name of MPA</p><p className="mt-1 break-words text-lg font-semibold text-fg">{displayValue(assessment.mpaName)}</p></div>
          <div className="bg-surface p-4 sm:col-span-2 lg:col-span-3"><p className="text-xs text-fg-muted">Location</p><p className="mt-1 font-semibold text-fg">{location}</p></div>
          <div className="bg-surface p-4 sm:col-span-1 lg:col-span-1"><p className="text-xs text-fg-muted">Date Accomplished</p><p className="mt-1 font-semibold text-fg">{displayValue(assessment.assessmentDate)}</p></div>
          <div className="bg-surface p-4 sm:col-span-1 lg:col-span-2"><p className="text-xs text-fg-muted">MPA Level Achieved</p><p className="mt-1 font-semibold text-link">{result.managementLevelAchieved}</p></div>
          <div className="bg-surface p-4 sm:col-span-1 lg:col-span-2"><p className="text-xs text-fg-muted">Total Cumulative Score</p><p className="mt-1 font-semibold text-info">{result.totalCumulativeScore} / {totalMaxPoints}</p></div>
          <div className="bg-surface p-4 sm:col-span-1 lg:col-span-4"><p className="text-xs text-fg-muted">Remarks</p><p className="mt-1 font-semibold text-fg">{remarks}</p></div>
        </div>
        <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div><p className="text-xs text-fg-muted">Evaluator</p><p className="mt-1 text-sm font-semibold text-fg">{displayValue(assessment.evaluatorName || assessment.submittedByName)}</p></div>
          <div><p className="text-xs text-fg-muted">Organization / Role</p><p className="mt-1 text-sm font-semibold text-fg">{displayValue([assessment.evaluatorOrganization, assessment.evaluatorRole].filter(Boolean).join(' / '))}</p></div>
          <div><p className="text-xs text-fg-muted">Overall Rating</p><p className="mt-1 text-sm font-semibold text-fg">{result.overallRating}</p></div>
        </div>
        {reviewed && (
          <div className="mt-4 rounded-lg border border-success-line bg-success-bg p-3 text-sm text-success">
            <p className="font-semibold">Reviewed and finalized</p>
            <p className="mt-1">Reviewed by {displayValue(reviewerName || assessment.reviewedBy)} on {displayValue(assessment.reviewedAt?.slice(0, 10))}.</p>
          </div>
        )}
      </section>

      <section className="border border-line bg-surface">
        <div className="border-b border-line px-5 py-4 sm:px-7"><h3 className="text-lg font-semibold text-fg">MPA Level Assessment</h3><p className="mt-1 text-sm text-fg-muted">Each level requires its cumulative score, age eligibility, thresholds, and all prior levels to be satisfied.</p></div>
        <div className="overflow-x-auto p-5 sm:p-7"><table className="w-full min-w-[850px] border-collapse text-sm"><thead><tr className="bg-surface-raised text-left text-xs uppercase tracking-wide text-fg-secondary"><th className="border border-line px-4 py-3">MPA Level</th><th className="border border-line px-4 py-3">Year requirement met?</th><th className="border border-line px-4 py-3">Total Score Per Level</th><th className="border border-line px-4 py-3">All threshold questions satisfied?</th><th className="border border-line px-4 py-3">MPA level satisfied?</th></tr></thead><tbody>
          {levelRows.map((row) => {
            const threshold = result.thresholdStatus[String(row.level) as '1' | '2' | '3' | '4'];
            const score = result[row.scoreKey];
            const satisfied = result[row.ageKey] && threshold.satisfied && (
              row.level === 1 ? result.level1Satisfied : row.level === 2 ? result.level2Satisfied : row.level === 3 ? result.level3Satisfied : result.level4Satisfied
            );
            const levelMax = catalog.filter((item) => item.level === row.level).reduce((sum, item) => sum + item.allowablePoints, 0);
            return <tr key={row.level} className="align-top"><td className="border border-line px-4 py-4 font-semibold text-fg">{row.label}<span className="mt-1 block text-xs font-normal text-fg-muted">At least {MEAT_LEVEL_REQUIREMENTS[`level${row.level}`].minAgeYears} year(s), {row.cumulative} cumulative points</span></td><td className="border border-line px-4 py-4">{result.ageEligibility[`level${row.level}Satisfied` as 'level1Satisfied' | 'level2Satisfied' | 'level3Satisfied' | 'level4Satisfied'] ? 'Yes' : 'No'}</td><td className="border border-line px-4 py-4 font-medium">{score} / {levelMax}</td><td className="border border-line px-4 py-4">{threshold.satisfied ? <Badge className="bg-success-bg text-success hover:bg-success-bg">Yes</Badge> : <><Badge className="bg-warning-bg text-warning hover:bg-warning-bg">No</Badge><span className="mt-1 block text-xs text-warning">{threshold.satisfiedCount} / {threshold.requiredCount} satisfied</span></>}</td><td className="border border-line px-4 py-4"><Badge className={satisfied ? 'bg-success-bg text-success hover:bg-success-bg' : 'bg-surface-raised text-fg-secondary hover:bg-surface-raised'}>{satisfied ? 'Satisfied' : 'Not Satisfied'}</Badge>{threshold.unmetItemIds.length > 0 && <span className="mt-1 block text-xs text-warning">Unmet: {threshold.unmetItemIds.join(', ')}</span>}</td></tr>;
          })}
        </tbody></table></div>
      </section>

      <section className="border border-line bg-surface">
        <div className="border-b border-line px-5 py-4 sm:px-7"><h3 className="text-lg font-semibold text-fg">MPA Management Focus</h3><p className="mt-1 text-sm text-fg-muted">Summary of the nine management focus areas from the MPA MEAT form.</p></div>
        <div className="overflow-x-auto p-5 sm:p-7"><table className="w-full min-w-[950px] border-collapse text-sm"><thead><tr className="bg-surface-raised text-left text-xs uppercase tracking-wide text-fg-secondary"><th className="border border-line px-4 py-3">Management Focus</th><th className="border border-line px-4 py-3">Item Numbers in MPA MEAT Form</th><th className="border border-line px-4 py-3">Total Available Points</th><th className="border border-line px-4 py-3">Actual Score per Management Focus</th><th className="border border-line px-4 py-3">Actual Score / Total Available Points</th></tr></thead><tbody>
          {Object.entries(result.managementFocusScores).map(([focus, value]) => (
            <tr key={focus}><td className="border border-line px-4 py-4 font-semibold text-fg">{MEAT_FOCUS_ITEM_GROUPS[focus as keyof typeof MEAT_FOCUS_ITEM_GROUPS]?.label || focus}</td><td className="border border-line px-4 py-4 text-fg-secondary">{value.itemIds.join(', ')}</td><td className="border border-line px-4 py-4">{value.max}</td><td className="border border-line px-4 py-4 font-medium">{value.actual}</td><td className="border border-line px-4 py-4 font-medium text-info">{value.actual} / {value.max} ({formatPercentage(value.percentage)})</td></tr>
          ))}
        </tbody></table></div>
      </section>

      <section className="border border-line bg-surface p-5 text-sm text-fg-secondary sm:p-7"><h3 className="font-semibold text-fg">Overall Result</h3><p className="mt-2">Cumulative score: <strong>{result.totalCumulativeScore} / 84</strong> · Overall rating: <strong>{result.overallRating}</strong></p>{result.totalCumulativeScore === 24 && <p className="mt-3 bg-warning-bg p-3 text-warning">The official MPA MEAT summary does not define a rating for exactly 24 points.</p>}<p className="mt-3 text-xs text-fg-muted">{MEAT_RATING_BOUNDARY_NOTE}</p></section>
      </div>
    </div>
  );
}
