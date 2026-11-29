import type { RefObject } from "react";

import type { PublicOrdinanceInstrument, PublicOrdinanceRule, PublicOrdinanceState, PublicRuleType } from "../../api/publicOrdinance";
import type { PublicLegal } from "../../hooks/usePublicOrdinance";
import { ActivityIcon } from "../ds/ActivityIcon";
import { InlineAlert } from "../ds/InlineAlert";
import { LoadingState } from "../ds/LoadingState";
import { Button } from "../ui/button";

type Withheld = Exclude<PublicOrdinanceState, "current" | "amended">;

const WITHHELD: Record<Withheld, string> = {
  none: "No applicable ordinance is recorded for this MPA.",
  repealed: "The recorded governing ordinance has been repealed and no successor ordinance is currently identified.",
  replaced: "The recorded governing ordinance has been replaced and no current successor is identified.",
  not_yet_effective: "The recorded ordinance is not yet in effect. Its rules are not shown as current.",
  undetermined: "The governing ordinance could not be determined from the recorded legal relationships.",
  not_disclosed: "Legal information for this MPA is not available for public disclosure.",
};
const REFERENCE_NOTICE = "For reference only. This is a summary of recorded information, not the official ordinance text. Confirm current rules with the responsible office.";
const UNAVAILABLE = "Legal information is temporarily unavailable.";

const GROUPS: Array<{ type: PublicRuleType; heading: string; border: string; empty?: string }> = [
  { type: "permitted", heading: "Permitted / Allowed Activities", border: "border-success-line", empty: "No permitted activities have been recorded." },
  { type: "prohibited", heading: "Prohibited Activities", border: "border-danger-line", empty: "No prohibited activities have been recorded." },
  { type: "conditional", heading: "Restrictions / Conditions", border: "border-line-strong", empty: "No restrictions or conditions have been recorded." },
  { type: "exception", heading: "Exceptions", border: "border-line-strong" },
  { type: "penalty", heading: "Penalties / Fines", border: "border-warning-line", empty: "No penalties or fines have been recorded." },
];

/** One line for the MPA summary above the details. */
export function publicOrdinanceLabel(legal: PublicLegal): string {
  if (legal.status === "loading") return "Loading…";
  if (legal.status === "error") return "Temporarily unavailable";
  const { state, ordinance, amendment } = legal.data;
  switch (state) {
    case "current": return ordinance!.number;
    case "amended": return `${ordinance!.number}, as amended by ${amendment!.number}`;
    case "not_yet_effective": return `${ordinance!.number} (not yet in effect)`;
    case "none": return "None recorded";
    case "repealed": return "Repealed; no successor identified";
    case "replaced": return "Replaced; no current successor identified";
    case "undetermined": return "Current ordinance undetermined";
    case "not_disclosed": return "Not available for public disclosure";
  }
}

function Note({ children }: { children: string }) {
  return <p className="rounded-md border border-line-strong bg-surface p-3 text-sm text-fg-secondary">{children}</p>;
}

function Unavailable({ legal }: { legal: Exclude<PublicLegal, { status: "ready" }> }) {
  if (legal.status === "loading") return <LoadingState label="Loading legal information…" rows={2} />;
  return (
    <InlineAlert tone="warning" role="status">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span>{UNAVAILABLE}</span>
        <Button type="button" size="sm" variant="secondary" onClick={legal.retry}>Retry</Button>
      </div>
    </InlineAlert>
  );
}

const DATE_ROLES: Record<string, string> = { adoption: "Adopted", adopted: "Adopted", approval: "Approved", approved: "Approved", mayor_approved: "Approved by the Mayor", attested: "Attested" };
const roleLabel = (role: string) => DATE_ROLES[role] ?? role.replace(/[_-]/g, " ").replace(/^./, (letter) => letter.toUpperCase());

function Instrument({ heading, instrument }: { heading?: string; instrument: PublicOrdinanceInstrument }) {
  const rows: Array<[string, string]> = [
    ["Ordinance Number", instrument.number],
    ["Ordinance Title", instrument.title],
    ["Issuing Body", instrument.issuingBody],
    ["Recorded Legal Status", instrument.legalStatus.replace(/^./, (letter) => letter.toUpperCase())],
    ["Date Enacted", instrument.dateEnacted ?? "Not recorded"],
    ["Effectivity Date", instrument.effectivityDate ?? "Not recorded. The date this ordinance took effect is not confirmed here."],
    ...instrument.dates.map((entry): [string, string] => [roleLabel(entry.role), entry.date]),
  ];
  return (
    <div className="rounded-md border border-line-strong bg-surface p-3 text-sm">
      {heading && <h4 className="mb-2 font-semibold text-fg">{heading}</h4>}
      <dl className="space-y-2">
        {rows.map(([label, value], index) => (
          <div key={`${label}-${index}`}>
            <dt className="text-xs text-fg-muted">{label}</dt>
            <dd className="mt-0.5 break-words font-medium text-fg">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function PublicLegalBasis({ legal }: { legal: PublicLegal }) {
  if (legal.status !== "ready") return <Unavailable legal={legal} />;
  const { state, ordinance, amendment } = legal.data;
  if (state === "current") return <div className="space-y-3"><Note>{REFERENCE_NOTICE}</Note><Instrument instrument={ordinance!} /></div>;
  if (state === "amended") {
    return (
      <div className="space-y-3">
        <Note>{REFERENCE_NOTICE}</Note>
        <Instrument heading="Governing ordinance" instrument={ordinance!} />
        <Instrument heading="Latest amendment" instrument={amendment!} />
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <Note>{WITHHELD[state]}</Note>
      {ordinance && <Note>{REFERENCE_NOTICE}</Note>}
      {ordinance && <Instrument instrument={ordinance} />}
    </div>
  );
}

function penaltyText(rule: PublicOrdinanceRule): string | null {
  if (rule.penaltyAmount === null) return null;
  const amount = Number(rule.penaltyAmount);
  const shown = Number.isFinite(amount) ? amount.toLocaleString("en-US", { maximumFractionDigits: 2 }) : rule.penaltyAmount;
  return rule.penaltyCurrency ? `${rule.penaltyCurrency} ${shown}` : shown;
}

/** Rules of the whole MPA plus those of the selected component; a component rule never applies to a parent, child or sibling. */
const inScope = (rule: PublicOrdinanceRule, componentId?: string | null) =>
  rule.scopeType === "entire_mpa" || rule.componentId === componentId;

function RuleGroups({ instrument, componentId, permittedRef, prohibitedRef }: {
  instrument: PublicOrdinanceInstrument;
  componentId?: string | null;
  permittedRef?: RefObject<HTMLDivElement>;
  prohibitedRef?: RefObject<HTMLDivElement>;
}) {
  const rules = instrument.rules.filter((rule) => inScope(rule, componentId));
  const hidden = instrument.rules.length - rules.length;
  return (
    <div className="space-y-5">
      {GROUPS.map(({ type, heading, border, empty }) => {
        const group = rules.filter((rule) => rule.type === type);
        if (group.length === 0 && !empty) return null;
        return (
          <div key={type} ref={type === "permitted" ? permittedRef : type === "prohibited" ? prohibitedRef : undefined} className="scroll-mt-3">
            <h4 className="mb-2 text-sm font-semibold text-fg">{heading}</h4>
            {group.length === 0 ? <p className="text-sm text-fg-muted">{empty}</p> : (
              <ul className="space-y-2">
                {group.map((rule) => {
                  const penalty = penaltyText(rule);
                  // imported rules may store the same text as label and description
                  const title = rule.label && rule.label !== rule.description ? rule.label : null;
                  return (
                    <li key={rule.id} className={`flex items-start gap-3 rounded-md border bg-surface p-3 text-sm ${border}`}>
                      <ActivityIcon iconKey={rule.iconKey} />
                      <div className="min-w-0 break-words">
                        {title && <p className="font-semibold text-fg">{title}</p>}
                        <p className={title ? "mt-1 text-xs leading-5 text-fg-secondary" : "text-fg"}>{rule.description}</p>
                        {penalty && <p className="mt-1 font-semibold text-warning">{penalty}</p>}
                        <p className="mt-1 text-xs text-fg-muted">{rule.scopeType === "entire_mpa" ? "Entire MPA" : rule.componentName ?? "Boundary component"}</p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
      {hidden > 0 && <p className="text-xs text-fg-muted">Additional rules apply to specific boundary components. Select a component to see its rules.</p>}
    </div>
  );
}

const NO_RULES = "An ordinance is recorded, but no activity rules have been registered for it.";

export function PublicOrdinanceRules({ legal, selectedComponentId, permittedRef, prohibitedRef }: {
  legal: PublicLegal;
  selectedComponentId?: string | null;
  permittedRef?: RefObject<HTMLDivElement>;
  prohibitedRef?: RefObject<HTMLDivElement>;
}) {
  if (legal.status !== "ready") return <Unavailable legal={legal} />;
  const { state, ordinance, amendment } = legal.data;
  if (state !== "current" && state !== "amended") return <Note>{WITHHELD[state]}</Note>;
  const governing = ordinance!.rules.length === 0
    ? <Note>{NO_RULES}</Note>
    : <RuleGroups instrument={ordinance!} componentId={selectedComponentId} permittedRef={permittedRef} prohibitedRef={prohibitedRef} />;
  if (!amendment) return governing;
  return (
    <div className="space-y-5">
      <p className="rounded-md border border-info-line bg-surface p-3 text-sm text-fg-secondary">Rules are not merged. An amendment may change earlier rules; consult the official ordinance text. Only the latest recorded amendment is shown, so this is not necessarily a complete consolidated statement of the regulations.</p>
      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-fg">Governing ordinance: No. {ordinance!.number}</h3>
        {governing}
      </section>
      <section className="space-y-3 border-t border-line pt-4">
        <h3 className="text-sm font-semibold text-fg">Latest amendment: No. {amendment.number}</h3>
        {amendment.rules.length === 0 ? <Note>{NO_RULES}</Note> : <RuleGroups instrument={amendment} componentId={selectedComponentId} />}
      </section>
    </div>
  );
}
