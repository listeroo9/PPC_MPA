import { Badge } from './ui/badge';
import { InlineAlert } from './ds/InlineAlert';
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

  const levelData = levelRows.map((row) => {
    const threshold = result.thresholdStatus[String(row.level) as '1' | '2' | '3' | '4'];
    const satisfied = result[row.ageKey] && threshold.satisfied && (
      row.level === 1 ? result.level1Satisfied : row.level === 2 ? result.level2Satisfied : row.level === 3 ? result.level3Satisfied : result.level4Satisfied
    );
    const levelMax = catalog.filter((item) => item.level === row.level).reduce((sum, item) => sum + item.allowablePoints, 0);
    const yearMet = result.ageEligibility[`level${row.level}Satisfied` as 'level1Satisfied' | 'level2Satisfied' | 'level3Satisfied' | 'level4Satisfied'];
    return { row, threshold, satisfied, levelMax, yearMet, score: result[row.scoreKey] };
  });
  const focusData = Object.entries(result.managementFocusScores).map(([focus, value]) => ({
    focus,
    label: MEAT_FOCUS_ITEM_GROUPS[focus as keyof typeof MEAT_FOCUS_ITEM_GROUPS]?.label || focus,
    value,
  }));
  const thresholdBadge = (data: (typeof levelData)[number]) => data.threshold.satisfied
    ? <Badge className="bg-success-bg text-success hover:bg-success-bg">Yes</Badge>
    : <><Badge className="bg-warning-bg text-warning hover:bg-warning-bg">No</Badge><span className="mt-1 block text-sm text-warning">{data.threshold.satisfiedCount} / {data.threshold.requiredCount} satisfied</span></>;
  const satisfiedBadge = (data: (typeof levelData)[number]) => <>
    <Badge className={data.satisfied ? 'bg-success-bg text-success hover:bg-success-bg' : 'bg-surface-raised text-fg-secondary hover:bg-surface-raised'}>{data.satisfied ? 'Satisfied' : 'Not Satisfied'}</Badge>
    {data.threshold.unmetItemIds.length > 0 && <span className="mt-1 block text-sm text-warning">Unmet: {data.threshold.unmetItemIds.join(', ')}</span>}
  </>;
  const headClass = 'border-b border-line px-3 py-2 text-left text-sm font-semibold text-fg-secondary';
  const cellClass = 'border-b border-line px-3 py-3 align-top';

  return (
    <div className="space-y-8 px-4 py-5 sm:px-6 sm:py-6">
      <section aria-labelledby="meat-results-summary" className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-info">Summary of MPA MEAT Results</p>
            <h2 id="meat-results-summary" className="mt-1 break-words text-xl font-semibold text-fg">{displayValue(assessment.mpaName)}</h2>
            <p className="mt-1 text-sm text-fg-secondary">{location}</p>
          </div>
        </div>
        {reviewed ? (
          <InlineAlert tone="success">
            <p className="font-semibold">Reviewed and finalized</p>
            <p>Reviewed by {displayValue(reviewerName || assessment.reviewedBy)} on {displayValue(assessment.reviewedAt?.slice(0, 10))}. This assessment is read-only.</p>
          </InlineAlert>
        ) : (
          <InlineAlert tone="info">
            <p className="font-semibold">Submitted, awaiting Admin review</p>
            <p>This assessment is read-only until it is reviewed or returned. The results below are calculated from the submitted answers.</p>
          </InlineAlert>
        )}
        <dl className="grid gap-x-6 gap-y-4 border-y border-line py-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="sm:col-span-2 lg:col-span-4"><dt className="text-sm text-fg-secondary">Name of MPA</dt><dd className="mt-1 break-words text-base font-semibold text-fg">{displayValue(assessment.mpaName)}</dd></div>
          <div className="sm:col-span-2"><dt className="text-sm text-fg-secondary">Location</dt><dd className="mt-1 font-semibold text-fg">{location}</dd></div>
          <div><dt className="text-sm text-fg-secondary">Date Accomplished</dt><dd className="mt-1 font-semibold text-fg">{displayValue(assessment.assessmentDate)}</dd></div>
          <div><dt className="text-sm text-fg-secondary">MPA Level Achieved</dt><dd className="mt-1 font-semibold text-link">{result.managementLevelAchieved}</dd></div>
          <div><dt className="text-sm text-fg-secondary">Total Cumulative Score</dt><dd className="mt-1 font-semibold text-info">{result.totalCumulativeScore} / {totalMaxPoints}</dd></div>
          <div><dt className="text-sm text-fg-secondary">Overall Rating</dt><dd className="mt-1 font-semibold text-fg">{result.overallRating}</dd></div>
          <div className="sm:col-span-2"><dt className="text-sm text-fg-secondary">Remarks</dt><dd className="mt-1 break-words font-semibold text-fg">{remarks}</dd></div>
          <div><dt className="text-sm text-fg-secondary">Evaluator</dt><dd className="mt-1 break-words font-semibold text-fg">{displayValue(assessment.evaluatorName || assessment.submittedByName)}</dd></div>
          <div><dt className="text-sm text-fg-secondary">Organization / Role</dt><dd className="mt-1 break-words font-semibold text-fg">{displayValue([assessment.evaluatorOrganization, assessment.evaluatorRole].filter(Boolean).join(' / '))}</dd></div>
        </dl>
      </section>

      <section aria-labelledby="meat-results-levels" className="space-y-3">
        <div className="border-b border-line pb-2"><h3 id="meat-results-levels" className="text-base font-semibold text-fg">MPA Level Assessment</h3><p className="mt-1 text-sm text-fg-secondary">Each level requires its cumulative score, age eligibility, thresholds, and all prior levels to be satisfied.</p></div>
        <div className="hidden md:block">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">MPA level assessment results</caption>
            <thead><tr><th scope="col" className={headClass}>MPA Level</th><th scope="col" className={headClass}>Year requirement met?</th><th scope="col" className={headClass}>Total Score Per Level</th><th scope="col" className={headClass}>All threshold questions satisfied?</th><th scope="col" className={headClass}>MPA level satisfied?</th></tr></thead>
            <tbody>
              {levelData.map((data) => (
                <tr key={data.row.level}>
                  <th scope="row" className={`${cellClass} text-left font-semibold text-fg`}>{data.row.label}<span className="mt-1 block text-sm font-normal text-fg-secondary">At least {MEAT_LEVEL_REQUIREMENTS[`level${data.row.level}`].minAgeYears} year(s), {data.row.cumulative} cumulative points</span></th>
                  <td className={cellClass}>{data.yearMet ? 'Yes' : 'No'}</td>
                  <td className={`${cellClass} font-medium`}>{data.score} / {data.levelMax}</td>
                  <td className={cellClass}>{thresholdBadge(data)}</td>
                  <td className={cellClass}>{satisfiedBadge(data)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="divide-y divide-line border-y border-line md:hidden" aria-label="MPA level assessment results">
          {levelData.map((data) => (
            <li key={data.row.level} className="space-y-2 py-3">
              <p className="font-semibold text-fg">{data.row.label}</p>
              <p className="text-sm text-fg-secondary">At least {MEAT_LEVEL_REQUIREMENTS[`level${data.row.level}`].minAgeYears} year(s), {data.row.cumulative} cumulative points</p>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                <div><dt className="text-fg-secondary">Year requirement met?</dt><dd className="font-medium text-fg">{data.yearMet ? 'Yes' : 'No'}</dd></div>
                <div><dt className="text-fg-secondary">Score per level</dt><dd className="font-medium text-fg">{data.score} / {data.levelMax}</dd></div>
                <div><dt className="text-fg-secondary">All thresholds satisfied?</dt><dd>{thresholdBadge(data)}</dd></div>
                <div><dt className="text-fg-secondary">Level satisfied?</dt><dd>{satisfiedBadge(data)}</dd></div>
              </dl>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="meat-results-focus" className="space-y-3">
        <div className="border-b border-line pb-2"><h3 id="meat-results-focus" className="text-base font-semibold text-fg">MPA Management Focus</h3><p className="mt-1 text-sm text-fg-secondary">Summary of the nine management focus areas from the MPA MEAT form.</p></div>
        <div className="hidden md:block">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">MPA management focus scores</caption>
            <thead><tr><th scope="col" className={headClass}>Management Focus</th><th scope="col" className={headClass}>Item Numbers in MPA MEAT Form</th><th scope="col" className={headClass}>Total Available Points</th><th scope="col" className={headClass}>Actual Score per Management Focus</th><th scope="col" className={headClass}>Actual Score / Total Available Points</th></tr></thead>
            <tbody>
              {focusData.map(({ focus, label, value }) => (
                <tr key={focus}><th scope="row" className={`${cellClass} text-left font-semibold text-fg`}>{label}</th><td className={`${cellClass} text-fg-secondary`}>{value.itemIds.join(', ')}</td><td className={cellClass}>{value.max}</td><td className={`${cellClass} font-medium`}>{value.actual}</td><td className={`${cellClass} font-medium text-info`}>{value.actual} / {value.max} ({formatPercentage(value.percentage)})</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="divide-y divide-line border-y border-line md:hidden" aria-label="MPA management focus scores">
          {focusData.map(({ focus, label, value }) => (
            <li key={focus} className="space-y-1 py-3">
              <p className="font-semibold text-fg">{label}</p>
              <p className="text-sm text-fg-secondary">Items: {value.itemIds.join(', ')}</p>
              <p className="text-sm font-medium text-info">{value.actual} / {value.max} ({formatPercentage(value.percentage)})</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="meat-results-overall" className="space-y-2 border-t border-line pt-6 text-sm text-fg-secondary">
        <h3 id="meat-results-overall" className="text-base font-semibold text-fg">Overall Result</h3>
        <p>Cumulative score: <strong className="text-fg">{result.totalCumulativeScore} / 84</strong> · Overall rating: <strong className="text-fg">{result.overallRating}</strong></p>
        {result.totalCumulativeScore === 24 && <InlineAlert tone="warning" className="py-2">The official MPA MEAT summary does not define a rating for exactly 24 points.</InlineAlert>}
        <p>{MEAT_RATING_BOUNDARY_NOTE}</p>
      </section>
    </div>
  );
}
