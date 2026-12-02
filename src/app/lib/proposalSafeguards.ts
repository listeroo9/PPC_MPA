/**
 * Phase 2B safeguards that the server enforces on writes and proposals, and that the UI resolves by asking the user and retrying:
 *
 * - `unacknowledged_public_visibility_conflict`: the change removes the named MPA from the public map (Admin direct component edits).
 * - `declared_area_source_required`: a declared legal area change needs a justification and legal source (Admin edits and proposals).
 * - `mpa_identity_confirmation_required`: a new MPA proposal may duplicate an existing MPA.
 * - `ordinance_number_confirmation_required`: a new or corrected ordinance reuses an active ordinance number.
 * - `legal_impact_confirmation_required`: a valid correction of an ordinance's enacted or effectivity date changes calculated legal
 *   standing (UX-11B). The confirmation is the server's fingerprint of that exact assessment; an invalid correction
 *   (`legal_date_correction_conflict`) is never confirmable.
 *
 * The server stays authoritative: the UI only adds what the server asked for, after an explicit user decision.
 */
import { ApiError } from "../api/errors.ts";
import type { DeclaredAreaSourceInput } from "../api/mpas.ts";

export interface SafeguardIssue {
  code: string;
  detail: string;
  context: Record<string, unknown>;
}

export function safeguardIssue(error: unknown): SafeguardIssue | null {
  if (!(error instanceof ApiError)) return null;
  const body = error.details && typeof error.details === "object" ? error.details as Record<string, unknown> : {};
  const issues = Array.isArray(body.issues) ? body.issues : [];
  const first = issues[0] && typeof issues[0] === "object" ? issues[0] as Record<string, unknown> : null;
  if (!first || typeof first.code !== "string") return null;
  return {
    code: first.code,
    detail: typeof first.detail === "string" ? first.detail : error.message,
    context: first.context && typeof first.context === "object" ? first.context as Record<string, unknown> : {},
  };
}

/** What a retry adds after the user resolved a safeguard. */
export interface SafeguardExtras {
  acknowledgement?: { mpaId: string };
  areaSource?: DeclaredAreaSourceInput;
  confirmDistinctMpa?: boolean;
  confirmDistinctInstrument?: boolean;
  legalImpactConfirmation?: string;
}

export type SafeguardPrompt =
  | { kind: "visibility"; mpaId: string; mpaName: string | null; message: string }
  | { kind: "areaSource"; mpaId: string | null; message: string }
  | { kind: "confirm"; title: string; message: string; confirmLabel: string; details?: string[] };

/**
 * Thrown when the user cancels a safeguard prompt: nothing was saved and the form should stay as it is. An ApiError so the existing
 * form error displays (which show ApiError messages) explain it.
 */
export class SafeguardCancelled extends ApiError {
  constructor() {
    super("Cancelled before anything was saved.", { code: "SAFEGUARD_CANCELLED" });
    this.name = "SafeguardCancelled";
  }
}

/** The prompt to show for a server safeguard, or null when the error is not a resolvable safeguard. */
export function promptForSafeguard(issue: SafeguardIssue, options: { mpaId?: string | null } = {}): SafeguardPrompt | null {
  if (issue.code === "unacknowledged_public_visibility_conflict" && typeof issue.context.mpa_id === "string") {
    return {
      kind: "visibility",
      mpaId: issue.context.mpa_id,
      mpaName: typeof issue.context.mpa_name === "string" ? issue.context.mpa_name : null,
      message: issue.detail,
    };
  }
  if (issue.code === "declared_area_source_required") {
    return { kind: "areaSource", mpaId: options.mpaId ?? null, message: issue.detail };
  }
  if (issue.code === "mpa_identity_confirmation_required") {
    return { kind: "confirm", title: "Possible duplicate MPA", message: issue.detail, confirmLabel: "This is a distinct MPA" };
  }
  if (issue.code === "legal_impact_confirmation_required" && typeof issue.context.confirmation === "string") {
    return {
      kind: "confirm",
      title: "Confirm the change in legal standing",
      message: "This date correction is consistent with the recorded legal relationships, but it changes how legal standing is calculated. Legal ordering, scheduled changes and public ordinance information may change. Review the changes before saving.",
      details: legalImpactSummaries(issue.context),
      confirmLabel: "Confirm and save the correction",
    };
  }
  if (issue.code === "ordinance_number_confirmation_required") {
    return { kind: "confirm", title: "Ordinance number already in use", message: issue.detail, confirmLabel: "This is a legally distinct instrument" };
  }
  return null;
}

export function applySafeguardAnswer(extras: SafeguardExtras, prompt: SafeguardPrompt, issue: SafeguardIssue, answer: unknown): SafeguardExtras {
  if (prompt.kind === "visibility") return { ...extras, acknowledgement: { mpaId: prompt.mpaId } };
  if (prompt.kind === "areaSource") return { ...extras, areaSource: answer as DeclaredAreaSourceInput };
  if (issue.code === "mpa_identity_confirmation_required") return { ...extras, confirmDistinctMpa: true };
  if (issue.code === "legal_impact_confirmation_required") return { ...extras, legalImpactConfirmation: String(issue.context.confirmation) };
  return { ...extras, confirmDistinctInstrument: true };
}

/** The server's plain-language summary of each assessed legal-standing change. */
export function legalImpactSummaries(context: Record<string, unknown>): string[] {
  const impacts = Array.isArray(context.impacts) ? context.impacts : [];
  return impacts
    .map((item) => (item && typeof item === "object" ? (item as Record<string, unknown>).summary : null))
    .filter((summary): summary is string => typeof summary === "string" && summary.trim().length > 0);
}

/**
 * Run a write, resolving server safeguards by asking the user (`ask` resolves to null/false when cancelled) and retrying with only
 * what the server asked for. A safeguard the user already answered is never answered again automatically.
 */
export async function runWithSafeguards<T>(
  attempt: (extras: SafeguardExtras) => Promise<T>,
  ask: (prompt: SafeguardPrompt) => Promise<unknown>,
  options: { mpaId?: string | null } = {},
): Promise<T> {
  let extras: SafeguardExtras = {};
  const answered = new Set<string>();
  for (;;) {
    try {
      return await attempt(extras);
    } catch (error) {
      const issue = safeguardIssue(error);
      const prompt = issue ? promptForSafeguard(issue, options) : null;
      if (!issue || !prompt || answered.has(issue.code)) throw error;
      const answer = await ask(prompt);
      if (answer === null || answer === false || answer === undefined) throw new SafeguardCancelled();
      answered.add(issue.code);
      extras = applySafeguardAnswer(extras, prompt, issue, answer);
    }
  }
}

// --- Proposal payload helpers ----------------------------------------------------------------------------------------

function comparableValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "string") {
    const trimmed = value.trim();
    return /^-?\d+(\.\d+)?$/.test(trimmed) ? String(Number(trimmed)) : trimmed;
  }
  return JSON.stringify(value);
}

/** Only the proposed fields that differ from the current record (a proposal must not restate unchanged values). */
export function changedFields(current: Record<string, unknown>, proposed: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(proposed).filter(([field, value]) => comparableValue(current[field]) !== comparableValue(value)),
  );
}

function flattenFieldErrors(value: unknown, prefix = ""): string[] {
  if (typeof value === "string") return [prefix ? `${prefix}: ${value}` : value];
  if (Array.isArray(value)) return value.flatMap((item) => flattenFieldErrors(item, prefix));
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) =>
      flattenFieldErrors(item, prefix ? `${prefix}.${key}` : key.replace(/_/g, " ")));
  }
  return [];
}

/** An ApiError for a refused or cancelled proposal whose message includes the server's reasons (forms display ApiError messages). */
export function proposalRefused(error: unknown): ApiError {
  if (error instanceof SafeguardCancelled) return error;
  if (error instanceof ApiError) {
    return new ApiError(describeProposalError(error), { status: error.status, code: error.code, details: error.details });
  }
  return new ApiError(error instanceof Error ? error.message : "The proposal could not be submitted.", { code: "PROPOSAL_FAILED" });
}

/** A readable message for a refused submission, including the server's field-level reasons. */
export function describeProposalError(error: unknown): string {
  if (!(error instanceof ApiError)) return error instanceof Error ? error.message : "The proposal could not be submitted.";
  const issue = safeguardIssue(error);
  if (!issue) return error.message;
  const details = flattenFieldErrors(issue.context.errors).slice(0, 6);
  return details.length ? `${issue.detail} ${details.join("; ")}.` : issue.detail;
}
