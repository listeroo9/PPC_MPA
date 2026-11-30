/**
 * B8c: Staff-proposed ordinance legal lifecycle operations (amend, replace, repeal): proposal-form helpers and the Admin review model.
 *
 * Pure functions. The backend remains the authority (it re-validates every proposal at submission and at approval); nothing here decides
 * whether a legal change is allowed. The "expected result" is a plain-language projection from the current record and is labelled as such.
 */
import type { LegalResolutionState, MpaLegalStanding, OrdinanceLegalEffect } from "../api/ordinances.ts";
import { asRecord, formatValue, type NameLookup } from "./approvalReview.ts";

export type LegalLifecycleAction = "amend" | "replace" | "repeal";
export const LEGAL_LIFECYCLE_ACTIONS: ReadonlyArray<LegalLifecycleAction> = ["amend", "replace", "repeal"];

export const isLegalLifecycleAction = (value: string): value is LegalLifecycleAction => (LEGAL_LIFECYCLE_ACTIONS as ReadonlyArray<string>).includes(value);

const NOUN: Record<LegalLifecycleAction, string> = { amend: "amendment", replace: "replacement", repeal: "repeal" };
const PAST: Record<LegalLifecycleAction, string> = { amend: "amended", replace: "replaced", repeal: "repealed" };

export const legalLifecycleNoun = (action: LegalLifecycleAction): string => NOUN[action];
export const legalLifecyclePast = (action: LegalLifecycleAction): string => PAST[action];

// --- Staff form -----------------------------------------------------------------------------------------------------

/** Mirrors the backend rule (at least 6 characters, 3 letters or digits, one letter) for early feedback; the backend decides. */
export function isMeaningfulCitation(value: string | null | undefined): boolean {
  const text = (value ?? "").trim();
  return text.length >= 6 && [...text].filter((ch) => /[\p{L}\p{N}]/u.test(ch)).length >= 3 && /\p{L}/u.test(text);
}

export interface LegalScopeMpa {
  id: string;
  name: string;
  relationshipScope: string;
  isPrimary: boolean;
}

/** The scope the Staff form sends: exactly the ticked MPAs among the target's own links, each keeping that link's scope and primary flag. */
export function legalScopeAssociations(links: ReadonlyArray<LegalScopeMpa>, selectedIds: ReadonlyArray<string>): Array<{ mpaId: string; relationshipScope: string; isPrimary: boolean }> {
  const chosen = new Set(selectedIds);
  return links.filter((link) => chosen.has(link.id)).map((link) => ({ mpaId: link.id, relationshipScope: link.relationshipScope, isPrimary: link.isPrimary }));
}

export function legalScopeProblem(links: ReadonlyArray<LegalScopeMpa>, selectedIds: ReadonlyArray<string>): string | null {
  if (links.length === 0) return null;
  return legalScopeAssociations(links, selectedIds).length === 0
    ? "Choose at least one affected MPA. A legal change that is linked to none of the ordinance's MPAs would not be effective in any of them."
    : null;
}

export const CITATION_UNVERIFIED_NOTE =
  "Supporting information supplied by you. It is recorded as unverified and is not independently verified legal evidence; approving the proposal does not verify it.";

export function citationProblem(value: string | null | undefined): string | null {
  return isMeaningfulCitation(value)
    ? null
    : "Enter the written legal citation for the new instrument (for example its number, series and section). A placeholder is not enough.";
}

export function effectiveDateProblem(value: string | null | undefined, targetFloorDate?: string | null): string | null {
  const text = (value ?? "").trim();
  if (!text) return "An effective date is required. A future date keeps the event scheduled until it takes effect.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) return "Enter the effective date as a valid date.";
  if (targetFloorDate && text < targetFloorDate) return `The effective date cannot be earlier than the target ordinance's own effectivity or enactment date (${targetFloorDate}).`;
  return null;
}

export function legalProposalTitle(action: LegalLifecycleAction): string {
  return `Propose ordinance ${NOUN[action]}`;
}

export function legalProposalBanner(action: LegalLifecycleAction, target: { number: string; title: string }): string {
  return `You are proposing the ${NOUN[action]} of Ordinance ${target.number} — ${target.title}. The fields below describe the NEW legal instrument that ${action === "amend" ? "amends" : action === "replace" ? "replaces" : "repeals"} it. `
    + "Submitting creates a pending proposal only; the official record and legal standing do not change unless an Admin approves it.";
}

// --- Admin review ---------------------------------------------------------------------------------------------------

export interface LegalLayerReview {
  action: LegalLifecycleAction;
  noun: string;
  effectiveDate: string | null;
  relationshipNote: string | null;
  citation: string | null;
  confirmDistinct: boolean;
  target: Array<{ label: string; value: string }>;
  instrument: Array<{ label: string; value: string }>;
  dates: string[];
  associations: Array<{ id: string; label: string }>;
  sections: Array<{ key: string; label: string; content: string }>;
  rules: Array<{ key: string; label: string; type: string; description: string; iconKey: string | null }>;
}

function list(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

const TARGET_FIELDS: Array<[string, string]> = [
  ["ordinance_number", "Ordinance number"],
  ["title", "Title"],
  ["issuing_body", "Issuing body"],
  ["date_enacted", "Date enacted"],
  ["effectivity_date", "Effectivity date"],
  ["legal_status", "Recorded legal status"],
  ["lifecycle_status", "Administrative lifecycle"],
];
const INSTRUMENT_FIELDS: Array<[string, string]> = [
  ["ordinance_number", "Ordinance number"],
  ["title", "Title"],
  ["issuing_body", "Issuing body"],
  ["summary", "Summary"],
  ["date_enacted", "Date enacted"],
  ["effectivity_date", "Effectivity date"],
];

export function reviewLegalLayer(action: LegalLifecycleAction, previousSnapshot: unknown, proposedPayload: unknown, mpaNames?: NameLookup): LegalLayerReview {
  const payload = asRecord(proposedPayload);
  const metadata = asRecord(payload.metadata);
  const targetRow = asRecord(asRecord(asRecord(previousSnapshot).target).ordinance);
  const citation = typeof metadata.source_reference === "string" && metadata.source_reference.trim() ? metadata.source_reference.trim() : null;
  const note = typeof payload.relationship_note === "string" && payload.relationship_note.trim() ? payload.relationship_note.trim() : null;
  return {
    action,
    noun: NOUN[action],
    effectiveDate: typeof payload.effective_date === "string" && payload.effective_date ? payload.effective_date : null,
    relationshipNote: note,
    citation,
    confirmDistinct: payload.confirm_distinct_instrument === true,
    target: TARGET_FIELDS.filter(([field]) => field in targetRow).map(([field, label]) => ({ label, value: formatValue(targetRow[field]) })),
    instrument: INSTRUMENT_FIELDS.filter(([field]) => field in metadata).map(([field, label]) => ({ label, value: formatValue(metadata[field]) })),
    dates: list(payload.date_roles).map((row) => `${formatValue(row.date_role)}: ${formatValue(row.date_value)}`),
    associations: list(payload.mpa_associations).map((row) => {
      const id = String(row.mpa_id ?? "");
      return { id, label: `${mpaNames?.(id) || id} (${formatValue(row.relationship_scope)}${row.is_primary ? ", primary" : ""})` };
    }),
    sections: list(payload.sections).map((row, index) => ({ key: String(row.client_key ?? index), label: formatValue(row.section_label), content: formatValue(row.content) })),
    rules: list(payload.rules).map((row, index) => ({ key: String(index), label: formatValue(row.rule_label), type: formatValue(row.rule_type), description: formatValue(row.description), iconKey: typeof row.icon_key === "string" && row.icon_key.trim() ? row.icon_key : null })),
  };
}

export interface ExpectedMpaOutcome {
  mpaId: string;
  mpaName: string;
  current: LegalResolutionState;
  /** Whether the new instrument is linked to this MPA, so the relationship is effective here (the resolver's scoping). */
  applies: boolean;
  scheduled: boolean;
  expected: string;
}

export interface ExpectedLegalOutcome {
  /** Linked MPAs the relationship is effective in, and linked MPAs it is not (they keep their current standing). */
  affectedMpas: string[];
  unaffectedMpas: string[];
  scheduled: boolean;
  effectiveDate: string | null;
  summary: string;
  perMpa: ExpectedMpaOutcome[];
  warnings: string[];
}

export const isFutureDate = (date: string | null | undefined, today: string): boolean => Boolean(date) && (date as string) > today;

/**
 * A plain-language projection of what approving would do, MPA by MPA, from the live detail of the target ordinance. It is NOT a
 * validation: the backend also refuses outcomes that would be ambiguous, and re-checks everything at approval.
 */
export function expectedLegalOutcome(input: {
  action: LegalLifecycleAction;
  effectiveDate: string | null;
  today: string;
  targetNumber: string;
  newNumber: string;
  standing: ReadonlyArray<MpaLegalStanding>;
  newMpaIds: ReadonlyArray<string>;
  legalEffect?: OrdinanceLegalEffect;
}): ExpectedLegalOutcome {
  const { action, effectiveDate, today, targetNumber, newNumber } = input;
  const scheduled = isFutureDate(effectiveDate, today);
  const when = effectiveDate ? (scheduled ? `from ${effectiveDate} (scheduled, not yet in effect)` : `effective ${effectiveDate}`) : "with no effective date";
  const linked = new Set(input.newMpaIds);
  const perMpa = input.standing.map<ExpectedMpaOutcome>((row) => {
    const applies = linked.has(row.mpaId);
    const prefix = scheduled ? `No change today. From ${effectiveDate}: ` : "";
    let expected: string;
    if (!applies) {
      expected = "No change: the new instrument is not linked to this MPA, so the relationship is not effective here.";
    } else if (action === "amend") {
      expected = `${prefix}Ordinance ${targetNumber} ${row.isCurrentOrdinance ? "stays the current ordinance, as amended by" : "is amended by"} Ordinance ${newNumber}.`;
    } else if (!row.isCurrentOrdinance) {
      expected = `${prefix}The ${action === "replace" ? "replacement" : "repeal"} is recorded; Ordinance ${targetNumber} is not the current ordinance in this MPA, so its current ordinance does not change.`;
    } else if (action === "replace") {
      expected = `${prefix}Ordinance ${targetNumber} is replaced and Ordinance ${newNumber} becomes the current ordinance.`;
    } else {
      expected = `${prefix}Ordinance ${targetNumber} is repealed; this MPA would have no current ordinance unless a successor is recorded.`;
    }
    return { mpaId: row.mpaId, mpaName: row.mpaName, current: row.state, applies, scheduled, expected };
  });
  const warnings: string[] = [];
  const effect = input.legalEffect;
  if (effect?.state === "replaced" || effect?.state === "repealed") warnings.push(`Ordinance ${targetNumber} is already ${effect.state} by recorded relationships; the backend will refuse a further replacement or repeal.`);
  if (effect?.state === "ambiguous") warnings.push(`The legal effect on Ordinance ${targetNumber} is already ambiguous; resolve it before approving.`);
  if ((effect?.scheduledIncomingCount ?? 0) > 0) warnings.push(`Ordinance ${targetNumber} already has ${effect?.scheduledIncomingCount} scheduled legal event${effect?.scheduledIncomingCount === 1 ? "" : "s"}${effect?.nextTransitionDate ? ` (next ${effect.nextTransitionDate})` : ""}.`);
  if (input.standing.some((row) => row.state === "ambiguous")) warnings.push("At least one linked MPA already has an ambiguous legal state.");
  if (input.standing.length > 0 && perMpa.every((row) => !row.applies)) warnings.push("The new instrument is linked to none of this ordinance's MPAs, so the relationship would not be effective in any MPA; the backend will refuse it.");
  if (input.standing.length === 0) warnings.push("This ordinance has no linked MPA, so the effect applies to no MPA standing.");
  return {
    affectedMpas: perMpa.filter((row) => row.applies).map((row) => row.mpaName),
    unaffectedMpas: perMpa.filter((row) => !row.applies).map((row) => row.mpaName),
    scheduled,
    effectiveDate,
    summary: `Ordinance ${targetNumber} would be ${PAST[action]} by Ordinance ${newNumber} ${when}.`,
    perMpa,
    warnings,
  };
}
