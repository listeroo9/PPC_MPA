import type { MpaLegalStanding, OrdinanceLegalEffect, OrdinanceLegalStatus, OrdinanceLifecycleStatus } from "../api/ordinances.ts";
import {
  legalEffectBadgeText,
  legalEffectLines,
  legalEffectMpaNote,
  legalEffectTone,
  mpaStandingLabel,
  mpaStandingSummary,
  outgoingEffectLines,
  recordedStatusNotice,
  scheduledEffectLines,
} from "../lib/ordinanceLegalEffect.ts";
import { Badge } from "./ui/badge";

/** Compact derived-effect badge for lists. The label always carries the meaning; colour is never the only signal. */
export function LegalEffectBadge({ effect }: { effect: OrdinanceLegalEffect }) {
  return (
    <Badge
      variant={legalEffectTone(effect.state)}
      data-legal-effect={effect.state}
      className="whitespace-normal text-left"
      title="Derived from the ordinance's recorded amendment, replacement and repeal relationships as of today. It is not a universal status: legal standing is determined per MPA, see the details."
    >
      {legalEffectBadgeText(effect)}
    </Badge>
  );
}

const recordedLabel: Record<OrdinanceLegalStatus, string> = { active: "Active", amended: "Amended", replaced: "Replaced", repealed: "Repealed" };

const rowClass = "space-y-1.5 rounded-md border border-line bg-surface p-3";
const rowHeadingClass = "text-xs font-semibold uppercase tracking-wide text-fg-secondary";

/**
 * Four separate facts, never one merged status: the recorded legal status, the derived legal effect of relationships,
 * each linked MPA's standing, and the administrative lifecycle.
 */
export function OrdinanceLegalStandingPanel({
  recordedStatus,
  lifecycleStatus,
  legalEffect,
  mpaLegalStanding,
  ordinanceNumber,
}: {
  recordedStatus: OrdinanceLegalStatus;
  lifecycleStatus?: OrdinanceLifecycleStatus;
  legalEffect?: OrdinanceLegalEffect;
  mpaLegalStanding?: MpaLegalStanding[];
  ordinanceNumber: string;
}) {
  const notice = recordedStatusNotice(legalEffect, recordedStatus);
  const scheduled = legalEffect ? scheduledEffectLines(legalEffect) : [];
  const outgoing = legalEffect ? outgoingEffectLines(legalEffect) : [];
  return (
    <section aria-labelledby="legal-standing-heading" data-testid="legal-standing-panel" className="space-y-3 rounded-md border border-line bg-surface-raised p-4">
      <div>
        <h3 id="legal-standing-heading" className="border-b border-line pb-3 text-sm font-bold uppercase tracking-wide text-fg">Legal standing</h3>
        <p className="mt-2 text-xs text-fg-secondary">
          These are separate facts. The recorded status is what was entered; the legal effect and each MPA's standing are worked out from the recorded legal relationships.
        </p>
      </div>

      <div className={rowClass} data-testid="legal-standing-recorded">
        <p className={rowHeadingClass}>Recorded legal status</p>
        <p className="text-fg"><span className="font-medium">{recordedLabel[recordedStatus]}</span> <span className="text-xs text-fg-secondary">as stored on the ordinance; not updated from amendments, replacements or repeals.</span></p>
        {notice && <p className="text-xs text-warning" role="status" data-testid="legal-standing-mismatch">{notice}</p>}
      </div>

      <div className={rowClass} data-testid="legal-standing-effect">
        <p className={rowHeadingClass}>Legal effect of relationships{legalEffect ? ` (as of ${legalEffect.asOf})` : ""}</p>
        {legalEffect ? (
          <>
            <p><LegalEffectBadge effect={legalEffect} /></p>
            {legalEffectMpaNote(legalEffect) && <p className="text-xs text-fg-secondary" data-testid="legal-standing-scope-note">{legalEffectMpaNote(legalEffect)}</p>}
            <ul className="list-inside list-disc text-sm text-fg-secondary">
              {legalEffectLines(legalEffect).map((line) => <li key={line}>{line}</li>)}
            </ul>
            {scheduled.length > 0 && (
              <div data-testid="legal-standing-scheduled">
                <p className="text-xs font-semibold text-fg">Scheduled, not yet in effect</p>
                <ul className="list-inside list-disc text-sm text-fg-secondary">{scheduled.map((line) => <li key={line}>{line}</li>)}</ul>
              </div>
            )}
            {outgoing.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-fg">What Ordinance {ordinanceNumber} does to others</p>
                <ul className="list-inside list-disc text-sm text-fg-secondary">{outgoing.map((line) => <li key={line}>{line}</li>)}</ul>
              </div>
            )}
          </>
        ) : <p className="text-sm text-fg-secondary">The legal effect was not provided by the server.</p>}
      </div>

      <div className={rowClass} data-testid="legal-standing-mpas">
        <p className={rowHeadingClass}>Standing in each linked MPA</p>
        {mpaLegalStanding && mpaLegalStanding.length > 0 ? (
          <ul className="space-y-2">
            {mpaLegalStanding.map((row) => (
              <li key={row.mpaId} className="text-sm text-fg-secondary" data-mpa-state={row.state}>
                <span className="font-medium text-fg">{row.mpaName}</span>
                <span className="text-xs"> · {row.relationshipScope}{row.isPrimary ? " · primary" : ""} · {mpaStandingLabel(row.state)}</span>
                <span className="block">{mpaStandingSummary(row)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-fg-secondary">No MPA is linked to this ordinance, so no MPA standing can be derived. Its legal effect above still applies.</p>
        )}
        <p className="text-xs text-fg-muted">The same ordinance can have a different standing in different MPAs, because only ordinances linked to an MPA count for that MPA.</p>
      </div>

      {lifecycleStatus && (
        <div className={rowClass} data-testid="legal-standing-lifecycle">
          <p className={rowHeadingClass}>Administrative lifecycle</p>
          <p><Badge variant={lifecycleStatus === "active" ? "success" : "muted"}>{lifecycleStatus === "active" ? "Active in the system" : "Retired from the system"}</Badge> <span className="text-xs text-fg-secondary">Whether the record is in use here; separate from its legal status.</span></p>
        </div>
      )}
    </section>
  );
}
