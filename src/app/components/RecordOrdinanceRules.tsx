import { ActivityIcon } from "./ds/ActivityIcon";
import { formatArea } from "../lib/formatArea";
import { hasEcosystemRecords, type EcosystemTypeSummary } from "../lib/recordEcosystemSummary";
import { recordRuleScopeLabel, type RecordRuleView } from "../lib/recordOrdinanceRules";

/**
 * Phase 2E-D: read-only presentation of recorded data in the MPA record (view and edit). These are information lists, not disabled
 * form fields: the linked ordinance owns the rules (sections E–H) and the Ecosystem Inventory owns ecosystem records (section D).
 * Every value is shown as recorded; nothing missing is filled in.
 */
export function RecordRuleList({ rules, emptyText, label }: { rules: readonly RecordRuleView[]; emptyText: string; label: string }) {
  if (rules.length === 0) return <p className="text-sm text-fg-secondary">{emptyText}</p>;
  return (
    <ul className="space-y-2" aria-label={label}>
      {rules.map((rule) => (
        <li key={rule.id} className="flex items-start gap-3 rounded-lg border border-line bg-surface p-3 text-sm" data-testid="record-rule">
          <ActivityIcon iconKey={rule.iconKey} showUnavailable />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              {rule.label
                ? <p className="min-w-0 break-words font-semibold text-fg">{rule.label}</p>
                : <p className="text-xs text-fg-secondary">No rule label recorded</p>}
              <span className="shrink-0 text-xs text-fg-secondary">{rule.typeLabel}</span>
            </div>
            <p className="mt-1 whitespace-pre-line break-words text-fg">{rule.description}</p>
            {rule.penalty && (
              <p className="mt-1 text-fg">
                <span className="text-fg-secondary">Recorded amount: </span>
                {rule.penalty.currency ? `${rule.penalty.currency} ` : ""}{rule.penalty.amount}
              </p>
            )}
            <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-secondary">
              <div className="min-w-0 break-words">
                <dt className="inline">Applies to: </dt>
                <dd className="inline text-fg">{recordRuleScopeLabel(rule.scope)}</dd>
              </div>
              {rule.sectionReference && (
                <div className="min-w-0 break-words">
                  <dt className="inline">Ordinance section: </dt>
                  <dd className="inline text-fg">{rule.sectionReference}</dd>
                </div>
              )}
            </dl>
          </div>
        </li>
      ))}
    </ul>
  );
}

function coverageText(summary: Exclude<EcosystemTypeSummary, { kind: "none" }>): string {
  if (summary.kind === "multiple") {
    return `${summary.baselineCount} baseline records — no single total; review them in the Ecosystem Inventory`;
  }
  if (summary.kind === "single-without-value") return "Baseline record without an area value";
  return summary.unit.trim().toLowerCase() === "hectares" && Number.isFinite(Number(summary.value))
    ? `${formatArea(Number(summary.value))} ha`
    : `${summary.value} ${summary.unit}`.trim();
}

/** A single baseline record's review status, shown separately from its value. */
function reviewText(summary: EcosystemTypeSummary): string | null {
  if (summary.kind !== "single" && summary.kind !== "single-without-value") return null;
  return summary.verified ? "Verified" : "Unreviewed";
}

export function RecordEcosystemSummary({ summaries }: { summaries: readonly EcosystemTypeSummary[] }) {
  const recorded = summaries.filter(hasEcosystemRecords);
  if (recorded.length === 0) return <p className="mt-3 text-sm text-fg-secondary">No ecosystem records for this MPA.</p>;
  return (
    <dl className="mt-3 space-y-1" aria-label="Ecosystem records">
      {recorded.map((summary) => (
        <div key={summary.type} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-line py-2 text-sm">
          <dt className="font-medium text-fg">{summary.label}</dt>
          <dd className="min-w-0 break-words text-right text-fg-secondary">
            <span>{summary.kind === "none" ? "No baseline coverage record" : coverageText(summary)}</span>
            {reviewText(summary) && <span className="block text-xs">{reviewText(summary)}</span>}
            {summary.monitoringCount > 0 && (
              <span className="block text-xs">
                {summary.monitoringCount} monitoring observation{summary.monitoringCount === 1 ? "" : "s"} (not added to coverage)
              </span>
            )}
            {summary.unclassifiedCount > 0 && (
              <span className="block text-xs">
                {summary.unclassifiedCount} unclassified record{summary.unclassifiedCount === 1 ? "" : "s"} (not marked baseline or monitoring; review in the Ecosystem Inventory)
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
