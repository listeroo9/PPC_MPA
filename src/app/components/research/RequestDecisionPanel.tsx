import { useState } from "react";
import { RESEARCH_SCOPE_DETAILS } from "../../api/researchClients";
import type { ResearchGrantSummary, ResearchRequestItem } from "../../api/researchRequests";
import { searchAdminTargets } from "../../api/researchTargets";
import { RESOLUTION_NOTE_MAX, type DecisionDraft } from "../../lib/researchRequestItems";
import { Field } from "../ds/Field";
import { StatusBadge } from "../ds/StatusBadge";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { TargetPicker } from "./TargetPicker";

/**
 * Admin review of an item-based research request (Phase 2C-E).
 *
 * Narrowing only, by construction: "keep" checkboxes list ONLY the researcher's own picks; new
 * records can be added only as Admin matches on an assisted dataset (with a required note, and the
 * researcher must confirm them) or as the narrowed set of an all-records dataset. All researcher
 * text is rendered as plain text.
 */

const MODE_TEXT: Record<ResearchRequestItem["targetMode"], string> = {
  selected: "Selected records",
  assisted: "Described (assisted)",
  all: "All eligible records",
};

const ORIGIN_TEXT = { researcher: "Selected by researcher", admin_resolution: "Matched by admin" } as const;
const GRANT_ORIGIN_TEXT = {
  researcher: "Researcher selection",
  admin_resolution: "Admin match",
  admin_narrowed_all: "Admin narrowed",
  admin_issued: "Admin issued",
} as const;
const CONFIRMATION_TEXT = {
  not_required: "Not required",
  pending: "Waiting for the researcher",
  accepted: "Accepted by the researcher",
  declined: "Declined by the researcher (grant revoked)",
} as const;

export function datasetName(scope: ResearchRequestItem["scope"]): string {
  return RESEARCH_SCOPE_DETAILS[scope].label;
}

/** Read-only view of the requested datasets (and the grant once approved). */
export function RequestItemsView({ items, grant }: { items: ResearchRequestItem[]; grant: ResearchGrantSummary | null }) {
  return (
    <div className="space-y-3" data-request-items>
      <ul className="space-y-2">
        {items.map((item) => (
          <li key={item.id} className="space-y-1.5 rounded-md border border-line bg-surface p-3 text-sm" data-request-item={item.scope}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium text-fg">{datasetName(item.scope)}</p>
              <span className="flex flex-wrap items-center gap-2">
                <span className="rounded border border-line-strong px-1.5 py-0.5 text-xs text-fg-secondary" data-item-mode={item.targetMode}>{MODE_TEXT[item.targetMode]}</span>
                {item.decision !== "pending" && (
                  <StatusBadge status={item.decision} label={item.decision === "approved" ? "Approved" : "Rejected"} data-item-decision={item.decision} />
                )}
              </span>
            </div>
            {item.assistedDescription && (
              <div className="rounded border border-line bg-canvas p-2">
                <p className="text-xs font-medium text-fg-secondary">Researcher's description</p>
                <p className="whitespace-pre-wrap break-words text-fg" data-assisted-description>{item.assistedDescription}</p>
              </div>
            )}
            {item.targets.length > 0 && (
              <ul className="space-y-0.5">
                {item.targets.map((target) => (
                  <li key={target.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="min-w-0 break-words text-fg">{target.label ?? "Unknown record"}</span>
                    <span className="flex items-center gap-2 text-xs text-fg-muted">
                      {ORIGIN_TEXT[target.origin]}
                      {!target.currentlyAvailable && <StatusBadge status="expired" label="Unavailable" data-target-unavailable />}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {item.resolutionNote && <p className="text-xs text-fg-secondary"><span className="font-medium">Matching note:</span> <span className="whitespace-pre-wrap break-words">{item.resolutionNote}</span></p>}
          </li>
        ))}
      </ul>
      {grant && (
        <div className="space-y-2 rounded-md border border-line-strong p-3 text-sm" data-grant-summary>
          <p className="font-medium text-fg">Grant</p>
          <p className="text-xs text-fg-secondary">Researcher confirmation: <span data-grant-confirmation={grant.researcherConfirmation}>{CONFIRMATION_TEXT[grant.researcherConfirmation]}</span></p>
          <ul className="space-y-1">
            {grant.items.map((item) => (
              <li key={item.id} className="text-xs text-fg-secondary">
                <span className="font-medium text-fg">{datasetName(item.scope)}</span>
                {item.revokedAt ? " — revoked" : ""}
                {": "}
                {item.targetMode === "all" ? "all eligible records" : item.targets.map((target) => `${target.label ?? "Unknown record"} (${GRANT_ORIGIN_TEXT[target.origin]})`).join(", ")}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** One editable decision per requested dataset. */
export function RequestDecisionPanel({
  item,
  draft,
  problems,
  linkedMpaOptions,
  onChange,
}: {
  item: ResearchRequestItem;
  draft: DecisionDraft;
  problems: string[];
  /** MPAs referenced elsewhere in this request, offered as "linked to" filters for ordinance matching. */
  linkedMpaOptions: Array<{ id: string; label: string }>;
  onChange: (next: DecisionDraft) => void;
}) {
  const [linkedMpa, setLinkedMpa] = useState<string | null>(null);
  // Any research-eligible MPA can be used as the "linked to" filter (Admin search), not only MPAs in this request.
  const [linkedPick, setLinkedPick] = useState<Array<{ id: string; label: string }>>([]);
  const base = `decision-${item.id}`;
  const researcherTargets = item.targets.filter((target) => target.origin === "researcher");
  const setDraft = (patch: Partial<DecisionDraft>) => onChange({ ...draft, ...patch });
  const adminLoad = (extra: { linkedMpa?: string }) => ({ search, page, signal }: { search: string; page: number; signal: AbortSignal }) =>
    searchAdminTargets(item.scope, { search, page, signal, ...extra });

  return (
    <fieldset className="min-w-0 space-y-3 rounded-lg border border-line bg-surface p-4" data-decision-panel={item.scope}>
      <legend className="sr-only">Decision for {datasetName(item.scope)}</legend>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium text-fg">{datasetName(item.scope)}</p>
        <span className="text-xs text-fg-secondary">Requested: {MODE_TEXT[item.targetMode]}</span>
      </div>
      <div className="flex flex-wrap gap-4" role="radiogroup" aria-label={`Decision for ${datasetName(item.scope)}`}>
        {(["approved", "rejected"] as const).map((value) => (
          <label key={value} className="flex min-h-9 items-center gap-2 text-sm text-fg pointer-coarse:min-h-11">
            <input
              type="radio"
              name={`${base}-decision`}
              className="size-4 accent-[var(--brand)] pointer-coarse:size-5"
              checked={draft.decision === value}
              onChange={() => setDraft({ decision: value })}
            />
            {value === "approved" ? "Approve this dataset" : "Reject this dataset"}
          </label>
        ))}
      </div>

      {draft.decision === "approved" && (
        <div className="space-y-3">
          {item.assistedDescription && (
            <div className="rounded border border-line bg-canvas p-2 text-sm">
              <p className="text-xs font-medium text-fg-secondary">Researcher's description</p>
              <p className="whitespace-pre-wrap break-words text-fg">{item.assistedDescription}</p>
            </div>
          )}

          {item.targetMode !== "all" && researcherTargets.length > 0 && (
            <fieldset className="space-y-1">
              <legend className="mb-1 text-sm font-medium text-fg">Researcher's selections to keep (untick to narrow)</legend>
              {researcherTargets.map((target) => (
                <label key={target.id} className="flex min-h-9 items-start gap-2 text-sm text-fg pointer-coarse:min-h-11">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 accent-[var(--brand)] pointer-coarse:size-5"
                    checked={draft.keepIds.includes(target.id)}
                    onChange={(event) => setDraft({
                      keepIds: event.target.checked ? [...draft.keepIds, target.id] : draft.keepIds.filter((id) => id !== target.id),
                    })}
                  />
                  <span className="min-w-0 break-words">
                    {target.label ?? "Unknown record"}
                    {!target.currentlyAvailable && <span className="ml-2 text-xs text-warning">(currently unavailable)</span>}
                  </span>
                </label>
              ))}
            </fieldset>
          )}

          {item.targetMode === "all" && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-4" role="radiogroup" aria-label={`Records for ${datasetName(item.scope)}`}>
                <label className="flex min-h-9 items-center gap-2 text-sm text-fg">
                  <input type="radio" name={`${base}-all`} className="size-4 accent-[var(--brand)]" checked={!draft.narrowAll} onChange={() => setDraft({ narrowAll: false, narrowedTargets: [] })} />
                  Keep all eligible records
                </label>
                <label className="flex min-h-9 items-center gap-2 text-sm text-fg">
                  <input type="radio" name={`${base}-all`} className="size-4 accent-[var(--brand)]" checked={draft.narrowAll} onChange={() => setDraft({ narrowAll: true })} />
                  Only specific records
                </label>
              </div>
              {draft.narrowAll && (
                <TargetPicker
                  id={`${base}-narrow`}
                  label="Records to allow"
                  mode="multiple"
                  selected={draft.narrowedTargets}
                  onChange={(next) => setDraft({ narrowedTargets: next })}
                  load={adminLoad({})}
                />
              )}
            </div>
          )}

          {item.targetMode === "assisted" && (
            <div className="space-y-3 rounded-md border border-warning-line bg-warning-bg p-3">
              <p className="text-sm font-medium text-fg">Match records to the description</p>
              <p className="text-xs text-fg-secondary">Matched records are shown to the researcher, who must accept them before any credential is issued.</p>
              {item.targetKind === "ordinance" && (
                <div className="space-y-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-fg-secondary">Show ordinances linked to:</span>
                    <Button type="button" size="sm" variant={linkedMpa === null ? "default" : "secondary"} onClick={() => { setLinkedMpa(null); setLinkedPick([]); }}>Any MPA</Button>
                    {linkedMpaOptions.map((mpa) => (
                      <Button key={mpa.id} type="button" size="sm" variant={linkedMpa === mpa.id ? "default" : "secondary"} onClick={() => { setLinkedMpa(mpa.id); setLinkedPick([]); }}>{mpa.label}</Button>
                    ))}
                  </div>
                  <details className="rounded-md border border-line bg-surface p-2" data-linked-mpa-finder>
                    <summary className="cursor-pointer text-sm text-fg">Find another MPA</summary>
                    <div className="mt-2">
                      <TargetPicker
                        id={`${base}-linked-mpa`}
                        label="MPA the ordinances are linked to"
                        mode="single"
                        selected={linkedPick}
                        onChange={(next) => { setLinkedPick(next); setLinkedMpa(next[0]?.id ?? null); }}
                        load={({ search, page, signal }) => searchAdminTargets("mpas:read", { search, page, signal })}
                        searchPlaceholder="Search by name or barangay"
                      />
                    </div>
                  </details>
                </div>
              )}
              <TargetPicker
                key={linkedMpa ?? "any"}
                id={`${base}-match`}
                label="Matched records"
                mode="multiple"
                selected={draft.matchedTargets}
                excludeIds={researcherTargets.map((target) => target.id)}
                onChange={(next) => setDraft({ matchedTargets: next })}
                load={adminLoad(linkedMpa ? { linkedMpa } : {})}
                searchPlaceholder={item.targetKind === "ordinance" ? "Search by number or title" : "Search by name or barangay"}
              />
              <Field id={`${base}-note`} label="Matching note" required={draft.matchedTargets.length > 0} hint="Why these records fit the researcher's description (internal).">
                <Textarea
                  id={`${base}-note`}
                  rows={3}
                  maxLength={RESOLUTION_NOTE_MAX}
                  value={draft.resolutionNote}
                  onChange={(event) => setDraft({ resolutionNote: event.target.value })}
                  aria-describedby={`${base}-note-hint`}
                />
              </Field>
            </div>
          )}
        </div>
      )}

      {problems.length > 0 && (
        <div role="alert" data-decision-problems><ul className="space-y-0.5 text-sm text-danger">
          {problems.map((problem) => <li key={problem}>{problem}</li>)}
        </ul></div>
      )}
    </fieldset>
  );
}
