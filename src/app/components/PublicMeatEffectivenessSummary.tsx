import { Badge } from './ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import type { PublicMeatEffectiveness } from '../lib/publicMeatEffectiveness';

interface PublicMeatEffectivenessSummaryProps {
  effectiveness: PublicMeatEffectiveness;
  showFocus?: boolean;
}

export function PublicMeatEffectivenessSummary({ effectiveness, showFocus = true }: PublicMeatEffectivenessSummaryProps) {
  if (!effectiveness.available) {
    return <p className="text-sm text-muted-foreground">{effectiveness.label === 'Result Unavailable' ? 'A reviewed assessment exists, but its result is currently unavailable.' : 'No reviewed effectiveness assessment available.'}</p>;
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 text-sm">
        <div className="rounded-md bg-surface-raised p-2"><p className="text-xs text-muted-foreground">Level Achieved</p><p className="font-semibold">{effectiveness.mpaLevelAchieved}</p></div>
        <div className="rounded-md bg-surface-raised p-2"><p className="text-xs text-muted-foreground">Score</p><p className="font-semibold">{effectiveness.totalCumulativeScore} / 84</p></div>
        <div className="rounded-md bg-surface-raised p-2"><p className="text-xs text-muted-foreground">Rating</p><p className="font-semibold">{effectiveness.overallRating}</p></div>
        {effectiveness.assessmentDate && <div className="rounded-md bg-surface-raised p-2"><p className="text-xs text-muted-foreground">Evaluation Date</p><p className="font-semibold">{effectiveness.assessmentDate}</p></div>}
      </div>
      {effectiveness.totalCumulativeScore === 24 && <p className="rounded-md bg-warning-bg p-2 text-xs text-warning">The official MPA MEAT summary does not define a rating for exactly 24 points.</p>}
      {showFocus && <div className="space-y-2"><p className="text-sm font-semibold text-fg">Management Focus</p>{effectiveness.managementFocus.map((focus) => <div key={focus.id} className="space-y-1"><div className="flex items-center justify-between gap-2 text-xs"><span>{focus.label}</span><span className="font-medium">{focus.percentage.toFixed(1)}%</span></div><div className="h-1.5 overflow-hidden rounded-full bg-surface-raised"><div className="h-full rounded-full bg-brand" style={{ width: `${Math.min(100, Math.max(0, focus.percentage))}%` }} /></div></div>)}</div>}
      <p className="text-xs leading-5 text-muted-foreground">This result is based on the latest reviewed MPA Management Effectiveness Assessment Tool (MPA MEAT) evaluation available in the system.</p>
    </div>
  );
}
