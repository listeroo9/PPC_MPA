/**
 * POL-03: files a planned Staff record proposal (lib/recordProposalPlan) as its independent approval requests, in order, and reports exactly
 * what happened to each one.
 *
 * - The requests are independent: an Admin approves or rejects each one separately, so this is never an atomic record update.
 * - It stops at the first request that is not filed; the rest are reported as not attempted.
 * - A retry skips what the ledger records as filed, so a filed request is not sent twice from this form. This is client-side tracking only,
 *   not server-side idempotency: closing the form discards the ledger, and only `mpa_component/create` has a server-side duplicate check.
 * - An ambiguous failure (no response, a network error, a 5xx, an unreadable response) may have reached the server, even when no new
 *   request is visible afterwards. Before each request the
 *   Staff member's own pending requests of that kind for the same target are listed; after an ambiguous failure they are listed again. A
 *   request that appeared in between counts as this one only when it is reliably associated with it (`reconcileAmbiguousSubmission`):
 *   same request type, action and target, the same reason, and a stored `proposed_payload` equal to what this form sent. A new request
 *   with other content (another tab, device or session of the same account) is never taken for this one. Anything that cannot be
 *   matched exactly once is "uncertain": it is never re-sent automatically, and retry is refused until the Staff member has checked
 *   My Requests (Staff Proposals), because sending again could file a duplicate.
 * - A boundary correction is a draft first: if the draft was saved but its submission failed, the draft is reported as saved and NOT
 *   submitted (never as a filed proposal), and a retry only submits it. The draft also stays on the record, where its author can submit it.
 */
import { ApiError } from "../api/errors.ts";
import { mapMpaMetadataPatch } from "../api/mpas.ts";
import type { ApprovalSubmission } from "../api/approvals.ts";
import type { BoundaryDraftInput } from "../api/spatial.ts";
import { getApiErrorMessage } from "../api/errors.ts";
import { SafeguardCancelled } from "./proposalSafeguards.ts";
import { stepFingerprint, type RecordProposalPlan, type RecordProposalStep } from "./recordProposalPlan.ts";
import type { RecordMetadataChanges } from "./recordMetadataPatch.ts";

export type ProposalStepStatus = "submitted" | "draft-saved" | "failed" | "uncertain" | "not-attempted";

export interface ProposalStepOutcome {
  key: string;
  label: string;
  status: ProposalStepStatus;
  detail?: string;
}

export interface ProposalLedgerEntry {
  fingerprint: string;
  status: "submitted" | "draft-saved" | "uncertain";
  requestId?: string;
  draftId?: string;
}

export type ProposalLedger = Map<string, ProposalLedgerEntry>;

export interface RecordProposalDeps {
  /** The `mpa/update` proposal through the shared metadata submission (conflict check, declared-area safeguard, reason). */
  submitMetadata: (changes: RecordMetadataChanges, reason: string) => Promise<{ requestId: string }>;
  submitProposal: (submission: ApprovalSubmission) => Promise<{ requestId: string }>;
  /** Creates the Staff member's own draft, or updates it when `ownDraftId` is given. */
  saveDraft: (componentId: string, input: BoundaryDraftInput, ownDraftId?: string) => Promise<{ draftId: string }>;
  submitDraft: (draftId: string) => Promise<{ requestId: string }>;
  draftStatus: (draftId: string) => Promise<string>;
  /** The actor's own pending requests of one kind for one target. */
  pendingRequests: (requestType: "mpa" | "mpa_component", action: "update" | "create", target: { mpaId?: string; componentId?: string }) => Promise<PendingRequestRef[]>;
  /** The stored `proposed_payload` of one of the actor's own requests (the request detail). */
  requestPayload: (requestId: string) => Promise<unknown>;
}

/** The summary fields of a listed pending request that the reconciliation compares. */
export interface PendingRequestRef {
  id: string;
  requestType: string;
  action: string;
  targetMpaId: string | null;
  targetSpatialComponentId: string | null;
  reason: string | null;
}

/** What the form sent for one request: everything a stored request must match to be taken for it. */
export interface ExpectedRequest {
  requestType: "mpa" | "mpa_component";
  action: "update" | "create";
  targetMpaId?: string;
  targetComponentId?: string;
  /** The trimmed reason; empty means none was sent (stored as null). */
  reason: string;
  payload: Record<string, unknown>;
  /**
   * False when part of what was sent is not known here and so cannot be compared: a declared-area change carries the legal source entered
   * in the safeguard prompt. Such a request is never matched; it stays uncertain.
   */
  comparable?: boolean;
}

export type ReconciliationResult =
  /** Exactly one new request matches what was sent: it is this one. */
  | { kind: "filed"; requestId: string }
  /** No new request is visible yet. Not proof that nothing was filed: the request may still be committing. */
  | { kind: "none-new" }
  /** New requests appeared, but none (or more than one) can be reliably associated with this submission, or one could not be read. */
  | { kind: "unresolved"; newRequests: number };

function canonical(value: unknown): unknown {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return a === b;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => sameJson(item, b[index]));
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => key in right && sameJson(left[key], right[key]));
}

/** The stored payload holds exactly what was sent (key order aside), plus only the allowed extra keys. */
export function payloadMatches(expected: Record<string, unknown>, stored: unknown): boolean {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return false;
  const sent = canonical(expected) as Record<string, unknown>;
  const held = stored as Record<string, unknown>;
  for (const key of Object.keys(sent)) {
    if (!(key in held) || !sameJson(sent[key], held[key])) return false;
  }
  return Object.keys(held).every((key) => key in sent);
}

/**
 * After an ambiguous failure: decides whether a request that appeared since `before` is this submission. Only the actor's own requests
 * are listed, but the same account may be used in another tab or device, so the count of new requests alone proves nothing.
 */
export async function reconcileAmbiguousSubmission(options: {
  expected: ExpectedRequest;
  before: ReadonlySet<string>;
  after: readonly PendingRequestRef[];
  requestPayload: (requestId: string) => Promise<unknown>;
}): Promise<ReconciliationResult> {
  const { expected, before, after } = options;
  const added = after.filter((request) => !before.has(request.id));
  if (added.length === 0) return { kind: "none-new" };
  if (expected.comparable === false) return { kind: "unresolved", newRequests: added.length };
  const candidates = added.filter((request) => request.requestType === expected.requestType
    && request.action === expected.action
    && (expected.targetComponentId === undefined || request.targetSpatialComponentId === expected.targetComponentId)
    && (expected.targetMpaId === undefined || request.targetMpaId === expected.targetMpaId)
    && (request.reason ?? "").trim() === expected.reason);
  const matched: string[] = [];
  for (const candidate of candidates) {
    let stored: unknown;
    try {
      stored = await options.requestPayload(candidate.id);
    } catch {
      // A candidate that cannot be read cannot be ruled in or out.
      return { kind: "unresolved", newRequests: added.length };
    }
    if (payloadMatches(expected.payload, stored)) matched.push(candidate.id);
  }
  return matched.length === 1 ? { kind: "filed", requestId: matched[0] } : { kind: "unresolved", newRequests: added.length };
}

export interface RecordProposalResult {
  outcomes: ProposalStepOutcome[];
  /** True when every step is filed. */
  complete: boolean;
  /** The error that stopped the run, if any. */
  error?: unknown;
}

/** Whether a failed request may nevertheless have been received and stored by the server. */
export function isAmbiguousFailure(error: unknown): boolean {
  if (error instanceof SafeguardCancelled) return false;
  if (error instanceof ApiError && error.code === "MPA_METADATA_PRECHECK_FAILED") return false;
  if (!(error instanceof ApiError)) return true;
  if (error.code === "NETWORK_ERROR") return true;
  if (error.status === undefined || error.status === 0) return error.code.startsWith("INVALID_") || error.code === "API_ERROR";
  return error.status >= 500;
}

export class ProposalRetryBlocked extends ApiError {
  constructor(message: string) {
    super(message, { code: "RECORD_PROPOSAL_RETRY_BLOCKED" });
    this.name = "ProposalRetryBlocked";
  }
}

/** What one non-boundary step sends, as the reconciliation compares it. */
function expectedFor(step: RecordProposalStep, mpaId: string, reason: string): ExpectedRequest | null {
  if (step.kind === "mpa-update") {
    const payload = mapMpaMetadataPatch(step.changes) as Record<string, unknown>;
    // The declared-area source is entered in the safeguard prompt and not known here, so a declared-area change cannot be compared exactly.
    return { requestType: "mpa", action: "update", targetMpaId: mpaId, reason, payload, comparable: !("declared_area_ha" in payload) };
  }
  if (step.kind === "component-update") {
    return { requestType: "mpa_component", action: "update", targetComponentId: step.componentId, reason, payload: step.payload };
  }
  if (step.kind === "component-create") return { requestType: "mpa_component", action: "create", targetMpaId: mpaId, reason, payload: step.payload };
  return null;
}

export async function executeRecordProposal(options: {
  mpaId: string;
  plan: RecordProposalPlan;
  ledger: ProposalLedger;
  reason: string;
  deps: RecordProposalDeps;
}): Promise<RecordProposalResult> {
  const { mpaId, plan, ledger, deps } = options;
  const reason = options.reason.trim();
  const planKeys = new Set(plan.steps.map((step) => step.key));
  const uncertain = [...ledger.entries()].find(([, entry]) => entry.status === "uncertain");
  if (uncertain) {
    throw new ProposalRetryBlocked("It is not certain whether an earlier request in this proposal reached the server, so nothing more was sent. Check My Requests on the Staff Proposals page; then close this form and propose any change that is still missing.");
  }
  for (const [key, entry] of ledger.entries()) {
    const step = plan.steps.find((item) => item.key === key);
    if (!planKeys.has(key) || !step || stepFingerprint(step) !== entry.fingerprint) {
      throw new ProposalRetryBlocked("The changes differ from the requests already filed, so nothing more was sent. Close this form and review the record before proposing again.");
    }
  }

  const outcomes: ProposalStepOutcome[] = plan.steps.map((step) => {
    const entry = ledger.get(step.key);
    return entry?.status === "submitted"
      ? { key: step.key, label: step.label, status: "submitted", detail: "Filed earlier." }
      : { key: step.key, label: step.label, status: "not-attempted" };
  });
  const setOutcome = (index: number, status: ProposalStepStatus, detail?: string) => {
    outcomes[index] = { ...outcomes[index], status, ...(detail ? { detail } : {}) };
  };

  for (const [index, step] of plan.steps.entries()) {
    const fingerprint = stepFingerprint(step);
    const entry = ledger.get(step.key);
    if (entry?.status === "submitted") continue;

    if (step.kind === "boundary") {
      let draftId = entry?.status === "draft-saved" ? entry.draftId : undefined;
      if (!draftId) {
        try {
          draftId = (await deps.saveDraft(step.componentId, step.input, step.ownDraftId)).draftId;
        } catch (error) {
          if (isAmbiguousFailure(error)) {
            ledger.set(step.key, { fingerprint, status: "uncertain" });
            setOutcome(index, "uncertain", "The boundary draft may have been saved. Check the component’s boundary history before proposing it again.");
          } else {
            setOutcome(index, "failed", getApiErrorMessage(error));
          }
          return { outcomes, complete: false, error };
        }
        ledger.set(step.key, { fingerprint, status: "draft-saved", draftId });
      }
      // The boundary submission endpoint takes no reason (existing API contract): say so, rather than imply it was attached.
      const noReason = reason ? " Submitted without your reason: a boundary submission does not carry one." : "";
      try {
        const { requestId } = await deps.submitDraft(draftId);
        ledger.set(step.key, { fingerprint, status: "submitted", draftId, requestId });
        setOutcome(index, "submitted", noReason.trim() || undefined);
      } catch (error) {
        if (isAmbiguousFailure(error)) {
          const status = await deps.draftStatus(draftId).catch(() => null);
          if (status === "pending") {
            ledger.set(step.key, { fingerprint, status: "submitted", draftId });
            setOutcome(index, "submitted", `Confirmed after a connection problem.${noReason}`);
            continue;
          }
          if (status !== "draft") {
            ledger.set(step.key, { fingerprint, status: "uncertain", draftId });
            setOutcome(index, "uncertain", "It is not certain whether the boundary draft was submitted. Check My Requests before submitting it again.");
            return { outcomes, complete: false, error };
          }
        }
        setOutcome(index, "draft-saved", `The boundary draft was saved but NOT submitted for review: ${getApiErrorMessage(error)} Retry to submit it, or submit it later from the record (Submit Boundary for Approval).`);
        return { outcomes, complete: false, error };
      }
      continue;
    }

    const expected = expectedFor(step, mpaId, reason);
    const lookupTarget = expected ? { mpaId: expected.targetMpaId, componentId: expected.targetComponentId } : null;
    const before = expected && lookupTarget
      ? await deps.pendingRequests(expected.requestType, expected.action, lookupTarget)
        .then((requests) => new Set(requests.map((request) => request.id)))
        .catch(() => null)
      : null;
    try {
      const { requestId } = step.kind === "mpa-update"
        ? await deps.submitMetadata(step.changes, reason)
        : step.kind === "component-update"
          ? await deps.submitProposal({
            request_type: "mpa_component",
            action: "update",
            target_spatial_component_id: step.componentId,
            target_mpa_id: mpaId,
            proposed_payload: step.payload,
            ...(reason ? { reason } : {}),
          })
          : await deps.submitProposal({
            request_type: "mpa_component",
            action: "create",
            target_mpa_id: mpaId,
            proposed_payload: step.payload,
            ...(reason ? { reason } : {}),
          });
      ledger.set(step.key, { fingerprint, status: "submitted", requestId });
      setOutcome(index, "submitted");
    } catch (error) {
      if (isAmbiguousFailure(error) && expected && lookupTarget) {
        const after = before
          ? await deps.pendingRequests(expected.requestType, expected.action, lookupTarget).catch(() => null)
          : null;
        const reconciled = before && after
          ? await reconcileAmbiguousSubmission({ expected, before, after, requestPayload: deps.requestPayload })
          : null;
        if (reconciled?.kind === "filed") {
          ledger.set(step.key, { fingerprint, status: "submitted", requestId: reconciled.requestId });
          setOutcome(index, "submitted", "Confirmed after a connection problem: the new request holds exactly these changes.");
          continue;
        }
        // Anything short of an exact match stays uncertain, including "no new request visible yet": a server or network error does not
        // prove the request was not stored. It is never re-sent automatically, and retry is blocked until My Requests has been checked.
        ledger.set(step.key, { fingerprint, status: "uncertain" });
        setOutcome(index, "uncertain", reconciled?.kind === "unresolved"
          ? "The server did not confirm this request, and the request that appeared since could not be matched to these changes. It may have been filed: check My Requests before proposing it again."
          : reconciled?.kind === "none-new"
            ? "The server did not confirm this request, and no matching request is visible yet. It may still have been filed: check My Requests before proposing it again."
            : "The server did not confirm this request and it could not be checked. It may have been filed: check My Requests before proposing it again.");
        return { outcomes, complete: false, error };
      }
      setOutcome(index, "failed", error instanceof SafeguardCancelled ? "Cancelled before it was sent." : getApiErrorMessage(error));
      return { outcomes, complete: false, error };
    }
  }
  return { outcomes, complete: true };
}

const STATUS_TEXT: Record<ProposalStepStatus, string> = {
  submitted: "submitted for Admin review",
  "draft-saved": "draft saved, not submitted",
  failed: "not submitted",
  uncertain: "uncertain — check My Requests",
  "not-attempted": "not attempted",
};

export function proposalStatusText(status: ProposalStepStatus): string {
  return STATUS_TEXT[status];
}

/** The persistent message after a run that did not file every request. */
export function describeProposalStop(result: RecordProposalResult): string {
  const filed = result.outcomes.filter((outcome) => outcome.status === "submitted");
  const stopped = result.outcomes.find((outcome) => ["failed", "uncertain", "draft-saved"].includes(outcome.status));
  const lead = stopped?.status === "uncertain"
    ? `${stopped.label}: ${stopped.detail}`
    : stopped
      ? `${stopped.label} was not submitted: ${stopped.detail ?? "it was refused."}`
      : "The proposal was not completed.";
  if (filed.length === 0) return `${lead} No proposal was filed.`;
  return `${lead} Already filed and waiting for Admin review: ${filed.map((outcome) => outcome.label).join("; ")}. These are independent requests; they are not withdrawn. The form is locked so the filed requests are not sent again: use Retry remaining, or Cancel to close.`;
}
