import { api } from "./client.ts";
import { ApiError } from "./errors.ts";
import {
  buildListQuery,
  parsePaginatedResult,
  type PaginatedResult,
  type PaginationOptions,
} from "./pagination.ts";
import { RESEARCH_SCOPES, type ResearchScope } from "./researchClients.ts";

/**
 * Research access requests (Admin review) plus the two anonymous researcher calls.
 *
 * Security notes
 * - The one-time claim secret is only ever sent in a POST body, never a URL, and the
 *   claim page keeps it in memory. The API token returned by `redeemResearchClaim`
 *   is shown once and must never be persisted.
 * - Admin payloads never contain secrets; mappers reject any value that looks like one.
 * - Lifetime presets mirror the backend (apps/research/access_requests.py), which stays
 *   authoritative and re-validates everything.
 */

export const CLAIM_LIFETIME_OPTIONS = [1, 3, 7] as const;
export const CLAIM_LIFETIME_DEFAULT = 1;
export const TOKEN_LIFETIME_OPTIONS = [1, 3, 7, 14, 30] as const;
export const TOKEN_LIFETIME_DEFAULT = 3;

export type ResearchRequestStatus = "pending" | "approved" | "rejected";
export type ResearchTargetMode = "selected" | "assisted" | "all";
export type ResearchGrantMode = "selected" | "all";
export type ResearchItemDecision = "pending" | "approved" | "rejected";
export type ResearcherConfirmation = "not_required" | "pending" | "accepted" | "declined";
/** Where a requested record came from: picked by the researcher, or matched by an Admin. */
export type RequestTargetOrigin = "researcher" | "admin_resolution";
/** Where a granted record came from (the four provenance values of the grant). */
export type GrantTargetOrigin = "researcher" | "admin_resolution" | "admin_narrowed_all" | "admin_issued";

export interface ResearchRequestItemTarget {
  id: string;
  label: string | null;
  origin: RequestTargetOrigin;
  currentlyAvailable: boolean;
}

/** One requested dataset with its own target mode (Admin detail payloads only). */
export interface ResearchRequestItem {
  id: string;
  scope: ResearchScope;
  targetKind: "mpa" | "ordinance";
  targetMode: ResearchTargetMode;
  /** Researcher's own words (assisted only). Plain text: never render as HTML. */
  assistedDescription: string | null;
  decision: ResearchItemDecision;
  resolutionNote: string | null;
  targets: ResearchRequestItemTarget[];
}

export interface ResearchGrantSummary {
  id: string;
  researcherConfirmation: ResearcherConfirmation;
  researcherRespondedAt: string | null;
  revokedAt: string | null;
  requestId?: string | null;
  items: Array<{
    id: string;
    scope: ResearchScope;
    targetKind: "mpa" | "ordinance";
    targetMode: ResearchGrantMode;
    revokedAt: string | null;
    /** `currentlyAvailable` is present only on the Admin credential detail (Phase 2C-G1). */
    targets: Array<{ id: string; label: string | null; origin: GrantTargetOrigin; currentlyAvailable?: boolean }>;
  }>;
}
export type ResearchClaimState = "none" | "active" | "expired" | "invalidated" | "claimed";
export type ResearchEmailDelivery = "sent" | "failed" | "none";

export interface ResearchRequestCredential {
  clientId: string;
  tokenPrefix: string;
  scopes: ResearchScope[];
  effectiveStatus: "active" | "expired" | "revoked";
  expiresAt: string | null;
  lastUsedAt: string | null;
}

export interface ResearchAccessRequestRecord {
  id: string;
  requesterName: string;
  requesterEmail: string;
  organization: string | null;
  purpose: string;
  requestedScopes: ResearchScope[];
  status: ResearchRequestStatus;
  submittedAt: string;
  reviewedAt: string | null;
  reviewedBy: { id: string; displayName: string } | null;
  grantedScopes: ResearchScope[] | null;
  claimLifetimeDays: number | null;
  tokenLifetimeDays: number | null;
  adminNote: string | null;
  claim: {
    state: ResearchClaimState;
    expiresAt: string | null;
    claimedAt: string | null;
    invalidatedAt: string | null;
    claimsIssued: number;
  };
  credential: ResearchRequestCredential | null;
  claimEmail: ResearchEmailDelivery;
  rejectionEmail: ResearchEmailDelivery;
  /** Advisory duration asked for by the researcher (the Admin decides). */
  requestedTokenLifetimeDays: number | null;
  /** Per-dataset items; null on list rows (only single-request payloads carry them). */
  items: ResearchRequestItem[] | null;
  /** The grant created at approval; null when none / not loaded. */
  grant: ResearchGrantSummary | null;
}

export interface ResearchRequestDecisionResult {
  request: ResearchAccessRequestRecord;
  /** False when the email could not be delivered; the Admin can re-issue (approvals) to retry. */
  emailSent: boolean;
}

/** One per-dataset decision for the item-based approval payload. */
export interface ResearchItemDecisionInput {
  requestItemId: string;
  decision: "approved" | "rejected";
  targetMode?: ResearchGrantMode;
  /** Researcher picks to keep (selected/assisted) or the narrowed records (all -> selected). */
  targetIds?: string[];
  /** Assisted only: records the Admin matched to the description. */
  matchedTargetIds?: string[];
  resolutionNote?: string;
}

export interface ApproveResearchRequestInput {
  /** Item-based decisions (Phase 2C-E UI). */
  items?: ResearchItemDecisionInput[];
  /** Legacy dataset-level approval (still accepted by the backend). */
  grantedScopes?: ResearchScope[];
  claimLifetimeDays: number;
  tokenLifetimeDays: number;
  adminNote?: string;
}

/** One requested dataset in the submission payload. */
export interface ResearchRequestItemInput {
  scope: ResearchScope;
  targetMode: ResearchTargetMode;
  targetIds?: string[];
  description?: string;
}

export interface SubmitResearchRequestInput {
  requesterName: string;
  requesterEmail: string;
  organization?: string;
  purpose: string;
  /** Item-based request (Phase 2C-E). */
  items?: ResearchRequestItemInput[];
  /** Legacy: every listed dataset with all records. */
  requestedScopes?: ResearchScope[];
  requestedTokenLifetimeDays?: number | null;
}

/** Returned once by a successful submission. The status code is a secret: memory only. */
export interface SubmittedResearchRequest {
  reference: string;
  statusCode: string;
}

export type ClaimTargetSource = "selected_by_you" | "matched_by_admin" | "chosen_by_admin";

export interface ResearchClaimPreview {
  confirmationRequired: boolean;
  tokenLifetimeDays: number | null;
  claimExpiresAt: string;
  datasets: Array<{
    scope: ResearchScope;
    targetKind: "mpa" | "ordinance";
    targetMode: ResearchGrantMode;
    targets: Array<{ id: string; label: string | null; source: ClaimTargetSource }>;
  }>;
}

export interface RedeemedResearchCredential {
  /** Shown once by the claim page. Never store, log or put in a URL. */
  credential: string;
  client: {
    name: string;
    organization: string;
    scopes: ResearchScope[];
    tokenPrefix: string;
    expiresAt: string | null;
  };
}

/** Shape of every one-time secret / credential this system issues (claim, token, status code). */
const SECRET_PATTERN = /ppc[crs]_[0-9a-f]{12}_/;
const FORBIDDEN_KEYS = new Set([
  "claim_hash", "claim_prefix", "token_hash", "secret", "claim_secret", "api_token",
  "status_hash", "status_prefix", "status_code",
]);
/**
 * Free text typed by people (researcher or Admin) or record names. These may legitimately contain
 * anything, including text that merely LOOKS like a token, so only structural fields are scanned for
 * secret-shaped values. Forbidden KEYS are rejected everywhere, at any depth.
 */
const FREE_TEXT_KEYS = new Set([
  "requester_name", "requester_email", "organization", "purpose", "assisted_description",
  "resolution_note", "admin_note", "label", "display_name", "revocation_reason", "name", "contact_email",
]);

/** True when a payload carries a forbidden key anywhere, or a secret-shaped value in a structural field. */
export function containsSecretMaterial(value: unknown, key?: string): boolean {
  if (typeof value === "string") return !(key && FREE_TEXT_KEYS.has(key)) && SECRET_PATTERN.test(value);
  if (Array.isArray(value)) return value.some((item) => containsSecretMaterial(item, key));
  if (isRecord(value)) {
    return Object.entries(value).some(([name, item]) => FORBIDDEN_KEYS.has(name) || containsSecretMaterial(item, name));
  }
  return false;
}
const STATUSES: ResearchRequestStatus[] = ["pending", "approved", "rejected"];
const CLAIM_STATES: ResearchClaimState[] = ["none", "active", "expired", "invalidated", "claimed"];
const DELIVERY: ResearchEmailDelivery[] = ["sent", "failed", "none"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function nullableNumber(value: unknown): value is number | null {
  return value === null || typeof value === "number";
}

function invalid(code: string): never {
  throw new ApiError("The server returned invalid research request data.", { code });
}

function isScopeList(value: unknown): value is ResearchScope[] {
  return Array.isArray(value) && value.every((scope) => RESEARCH_SCOPES.includes(scope as ResearchScope));
}

export function mapResearchAccessRequest(value: unknown): ResearchAccessRequestRecord {
  if (!isRecord(value)) invalid("INVALID_RESEARCH_REQUEST");
  // Defence in depth: an Admin payload must never carry a secret or hash field, or a secret-shaped
  // value outside free text (a researcher's purpose may legitimately contain token-like text).
  if (containsSecretMaterial(value)) invalid("INVALID_RESEARCH_REQUEST");
  const claim = value.claim;
  const reviewer = value.reviewed_by;
  const credential = value.credential;
  if (
    typeof value.id !== "string"
    || typeof value.requester_name !== "string"
    || typeof value.requester_email !== "string"
    || !nullableString(value.organization)
    || typeof value.purpose !== "string"
    || !isScopeList(value.requested_scopes)
    || !STATUSES.includes(value.status as ResearchRequestStatus)
    || typeof value.submitted_at !== "string"
    || !nullableString(value.reviewed_at)
    || !(value.granted_scopes === null || isScopeList(value.granted_scopes))
    || !nullableNumber(value.claim_lifetime_days)
    || !nullableNumber(value.token_lifetime_days)
    || !nullableString(value.admin_note)
    || !isRecord(claim)
    || !CLAIM_STATES.includes(claim.state as ResearchClaimState)
    || !nullableString(claim.expires_at)
    || !nullableString(claim.claimed_at)
    || !nullableString(claim.invalidated_at)
    || typeof claim.claims_issued !== "number"
    || !DELIVERY.includes(value.claim_email as ResearchEmailDelivery)
    || !DELIVERY.includes(value.rejection_email as ResearchEmailDelivery)
    || !(reviewer === null || (isRecord(reviewer) && typeof reviewer.id === "string" && typeof reviewer.display_name === "string"))
    || !(credential === null || (
      isRecord(credential)
      && typeof credential.client_id === "string"
      && typeof credential.token_prefix === "string"
      && isScopeList(credential.scopes)
      && ["active", "expired", "revoked"].includes(credential.effective_status as string)
      && nullableString(credential.expires_at)
      && nullableString(credential.last_used_at)
    ))
  ) {
    invalid("INVALID_RESEARCH_REQUEST");
  }
  return {
    id: value.id as string,
    requesterName: value.requester_name as string,
    requesterEmail: value.requester_email as string,
    organization: value.organization as string | null,
    purpose: value.purpose as string,
    requestedScopes: value.requested_scopes as ResearchScope[],
    status: value.status as ResearchRequestStatus,
    submittedAt: value.submitted_at as string,
    reviewedAt: value.reviewed_at as string | null,
    reviewedBy: isRecord(reviewer) ? { id: reviewer.id as string, displayName: reviewer.display_name as string } : null,
    grantedScopes: value.granted_scopes as ResearchScope[] | null,
    claimLifetimeDays: value.claim_lifetime_days as number | null,
    tokenLifetimeDays: value.token_lifetime_days as number | null,
    adminNote: value.admin_note as string | null,
    claim: {
      state: claim.state as ResearchClaimState,
      expiresAt: claim.expires_at as string | null,
      claimedAt: claim.claimed_at as string | null,
      invalidatedAt: claim.invalidated_at as string | null,
      claimsIssued: claim.claims_issued as number,
    },
    credential: isRecord(credential)
      ? {
        clientId: credential.client_id as string,
        tokenPrefix: credential.token_prefix as string,
        scopes: credential.scopes as ResearchScope[],
        effectiveStatus: credential.effective_status as "active" | "expired" | "revoked",
        expiresAt: credential.expires_at as string | null,
        lastUsedAt: credential.last_used_at as string | null,
      }
      : null,
    claimEmail: value.claim_email as ResearchEmailDelivery,
    rejectionEmail: value.rejection_email as ResearchEmailDelivery,
    requestedTokenLifetimeDays: typeof value.requested_token_lifetime_days === "number" ? value.requested_token_lifetime_days : null,
    items: value.items === undefined ? null : mapRequestItems(value.items),
    grant: value.grant === undefined || value.grant === null ? null : mapGrantSummary(value.grant),
  };
}

const TARGET_MODES: ResearchTargetMode[] = ["selected", "assisted", "all"];
const DECISIONS: ResearchItemDecision[] = ["pending", "approved", "rejected"];
const CONFIRMATIONS: ResearcherConfirmation[] = ["not_required", "pending", "accepted", "declined"];
const GRANT_ORIGINS: GrantTargetOrigin[] = ["researcher", "admin_resolution", "admin_narrowed_all", "admin_issued"];

function isKind(value: unknown): value is "mpa" | "ordinance" {
  return value === "mpa" || value === "ordinance";
}

function mapRequestItems(value: unknown): ResearchRequestItem[] {
  if (!Array.isArray(value)) invalid("INVALID_RESEARCH_REQUEST_ITEMS");
  return value.map((item) => {
    if (
      !isRecord(item)
      || typeof item.id !== "string"
      || !RESEARCH_SCOPES.includes(item.scope as ResearchScope)
      || !isKind(item.target_kind)
      || !TARGET_MODES.includes(item.target_mode as ResearchTargetMode)
      || !nullableString(item.assisted_description)
      || !DECISIONS.includes(item.decision as ResearchItemDecision)
      || !nullableString(item.resolution_note)
      || !Array.isArray(item.targets)
    ) invalid("INVALID_RESEARCH_REQUEST_ITEMS");
    return {
      id: item.id,
      scope: item.scope as ResearchScope,
      targetKind: item.target_kind,
      targetMode: item.target_mode as ResearchTargetMode,
      assistedDescription: item.assisted_description as string | null,
      decision: item.decision as ResearchItemDecision,
      resolutionNote: item.resolution_note as string | null,
      targets: item.targets.map((target) => {
        if (
          !isRecord(target)
          || typeof target.id !== "string"
          || !nullableString(target.label)
          || (target.origin !== "researcher" && target.origin !== "admin_resolution")
          || typeof target.currently_available !== "boolean"
        ) invalid("INVALID_RESEARCH_REQUEST_ITEMS");
        return {
          id: target.id,
          label: target.label as string | null,
          origin: target.origin as RequestTargetOrigin,
          currentlyAvailable: target.currently_available as boolean,
        };
      }),
    };
  });
}

export function mapGrantSummary(value: unknown): ResearchGrantSummary {
  if (
    !isRecord(value)
    || typeof value.id !== "string"
    || !CONFIRMATIONS.includes(value.researcher_confirmation as ResearcherConfirmation)
    || !nullableString(value.researcher_responded_at)
    || !nullableString(value.revoked_at)
    || !(value.request_id === undefined || nullableString(value.request_id))
    || !Array.isArray(value.items)
  ) invalid("INVALID_RESEARCH_GRANT");
  return {
    id: value.id,
    researcherConfirmation: value.researcher_confirmation as ResearcherConfirmation,
    researcherRespondedAt: value.researcher_responded_at as string | null,
    revokedAt: value.revoked_at as string | null,
    requestId: value.request_id === undefined ? undefined : (value.request_id as string | null),
    items: value.items.map((item) => {
      if (
        !isRecord(item)
        || typeof item.id !== "string"
        || !RESEARCH_SCOPES.includes(item.scope as ResearchScope)
        || !isKind(item.target_kind)
        || (item.target_mode !== "selected" && item.target_mode !== "all")
        || !nullableString(item.revoked_at)
        || !Array.isArray(item.targets)
      ) invalid("INVALID_RESEARCH_GRANT");
      return {
        id: item.id,
        scope: item.scope as ResearchScope,
        targetKind: item.target_kind,
        targetMode: item.target_mode as ResearchGrantMode,
        revokedAt: item.revoked_at as string | null,
        targets: item.targets.map((target) => {
          if (
            !isRecord(target)
            || typeof target.id !== "string"
            || !nullableString(target.label)
            || !GRANT_ORIGINS.includes(target.origin as GrantTargetOrigin)
            || !(target.currently_available === undefined || typeof target.currently_available === "boolean")
          ) invalid("INVALID_RESEARCH_GRANT");
          return {
            id: target.id,
            label: target.label as string | null,
            origin: target.origin as GrantTargetOrigin,
            ...(typeof target.currently_available === "boolean" ? { currentlyAvailable: target.currently_available } : {}),
          };
        }),
      };
    }),
  };
}

function mapDecision(value: unknown): ResearchRequestDecisionResult {
  if (!isRecord(value) || typeof value.email_sent !== "boolean") invalid("INVALID_RESEARCH_REQUEST_DECISION");
  return { request: mapResearchAccessRequest(value.request), emailSent: value.email_sent };
}

const ADMIN_BASE = "/admin/research-access-requests/";
const PUBLIC_BASE = "/public/research-access/";

export interface ResearchRequestListOptions extends PaginationOptions {
  status?: ResearchRequestStatus;
  search?: string;
  signal?: AbortSignal;
}

export async function listResearchAccessRequests(
  options: ResearchRequestListOptions = {},
): Promise<PaginatedResult<ResearchAccessRequestRecord>> {
  const query = buildListQuery({
    page: options.page,
    page_size: options.pageSize,
    status: options.status,
    search: options.search,
  });
  const response = await api.get<unknown>(`${ADMIN_BASE}${query}`, { signal: options.signal });
  return parsePaginatedResult(
    response,
    mapResearchAccessRequest,
    "The server returned invalid research request data.",
    "INVALID_RESEARCH_REQUEST_RESPONSE",
  );
}

export async function getResearchAccessRequest(id: string, signal?: AbortSignal): Promise<ResearchAccessRequestRecord> {
  return mapResearchAccessRequest(await api.get<unknown>(`${ADMIN_BASE}${encodeURIComponent(id)}/`, { signal }));
}

export async function approveResearchAccessRequest(
  id: string,
  input: ApproveResearchRequestInput,
): Promise<ResearchRequestDecisionResult> {
  const decisions = input.items
    ? {
      items: input.items.map((item) => ({
        request_item_id: item.requestItemId,
        decision: item.decision,
        ...(item.targetMode ? { target_mode: item.targetMode } : {}),
        ...(item.targetIds ? { target_ids: item.targetIds } : {}),
        ...(item.matchedTargetIds && item.matchedTargetIds.length ? { matched_target_ids: item.matchedTargetIds } : {}),
        ...(item.resolutionNote?.trim() ? { resolution_note: item.resolutionNote.trim() } : {}),
      })),
    }
    : { granted_scopes: input.grantedScopes };
  return mapDecision(
    await api.post<unknown>(`${ADMIN_BASE}${encodeURIComponent(id)}/approve/`, {
      ...decisions,
      claim_lifetime_days: input.claimLifetimeDays,
      token_lifetime_days: input.tokenLifetimeDays,
      ...(input.adminNote?.trim() ? { admin_note: input.adminNote.trim() } : {}),
    }),
  );
}

export async function rejectResearchAccessRequest(id: string, adminNote: string): Promise<ResearchRequestDecisionResult> {
  return mapDecision(await api.post<unknown>(`${ADMIN_BASE}${encodeURIComponent(id)}/reject/`, { admin_note: adminNote }));
}

export async function reissueResearchClaim(id: string): Promise<ResearchRequestDecisionResult> {
  return mapDecision(await api.post<unknown>(`${ADMIN_BASE}${encodeURIComponent(id)}/reissue-claim/`, {}));
}

const STATUS_CODE_PATTERN = /^ppcs_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/;

/**
 * Anonymous. No Authorization header is sent. Returns the request reference and the one-time
 * status code; the caller keeps them in memory only (never storage, URLs or analytics).
 */
export async function submitResearchAccessRequest(input: SubmitResearchRequestInput): Promise<SubmittedResearchRequest> {
  const response = await api.post<unknown>(
    `${PUBLIC_BASE}requests/`,
    {
      requester_name: input.requesterName,
      requester_email: input.requesterEmail,
      organization: input.organization?.trim() ? input.organization.trim() : null,
      purpose: input.purpose,
      ...(input.items
        ? {
          items: input.items.map((item) => ({
            scope: item.scope,
            target_mode: item.targetMode,
            ...(item.targetIds && item.targetIds.length ? { target_ids: item.targetIds } : {}),
            ...(item.targetMode === "assisted" ? { description: item.description ?? "" } : {}),
          })),
        }
        : { requested_scopes: input.requestedScopes }),
      ...(input.requestedTokenLifetimeDays ? { requested_token_lifetime_days: input.requestedTokenLifetimeDays } : {}),
    },
    { authenticated: false },
  );
  if (
    !isRecord(response)
    || typeof response.reference !== "string"
    || typeof response.status_code !== "string"
    || !STATUS_CODE_PATTERN.test(response.status_code)
  ) {
    throw new ApiError("The server returned an invalid response.", { code: "INVALID_RESEARCH_SUBMISSION_RESPONSE" });
  }
  return { reference: response.reference, statusCode: response.status_code };
}

// ---------------------------------------------------------------- researcher status lookup (Phase 2C-F)
export interface ResearchRequestStatusResult {
  status: ResearchRequestStatus;
  submittedAt: string;
  reviewedAt: string | null;
  /** Per requested dataset: its record mode and the decision. No records, notes or reviewer data exist here. */
  items: Array<{ scope: ResearchScope; targetMode: ResearchTargetMode; decision: ResearchItemDecision }>;
  /** Researcher confirmation of the grant (null before approval / when rejected). */
  confirmation: ResearcherConfirmation | null;
  claimed: boolean;
  /**
   * Whether the approval is usable NOW (Phase 2C-G1); `status` stays the historical review decision.
   * `ended` covers decline, revocation and expiry alike (no reason is given).
   */
  access: ResearchRequestAccess;
  /** Server-written plain sentence. Render as text only. */
  nextStep: string;
}

export type ResearchRequestAccess = "none" | "awaiting_confirmation" | "ready_to_claim" | "active" | "ended";
const REQUEST_ACCESS: ResearchRequestAccess[] = ["none", "awaiting_confirmation", "ready_to_claim", "active", "ended"];

/** Thrown for every "no such reference + code" answer (one generic message: no oracle). */
export class ResearchStatusNotFoundError extends Error {
  constructor() {
    super("We couldn't find a request with that reference and status code. Check both and try again.");
    this.name = "ResearchStatusNotFoundError";
  }
}

const REQUEST_STATUSES: ResearchRequestStatus[] = ["pending", "approved", "rejected"];

export function mapRequestStatus(value: unknown): ResearchRequestStatusResult {
  const invalid = () => new ApiError("The server returned an invalid response.", { code: "INVALID_RESEARCH_STATUS_RESPONSE" });
  if (
    !isRecord(value)
    || containsSecretMaterial(value)
    || !REQUEST_STATUSES.includes(value.status as ResearchRequestStatus)
    || typeof value.submitted_at !== "string"
    || !nullableString(value.reviewed_at)
    || !Array.isArray(value.items)
    || !(value.confirmation === null || CONFIRMATIONS.includes(value.confirmation as ResearcherConfirmation))
    || typeof value.claimed !== "boolean"
    || !REQUEST_ACCESS.includes(value.access as ResearchRequestAccess)
    || typeof value.next_step !== "string"
  ) throw invalid();
  return {
    status: value.status as ResearchRequestStatus,
    submittedAt: value.submitted_at,
    reviewedAt: value.reviewed_at as string | null,
    items: value.items.map((item) => {
      if (
        !isRecord(item)
        || !RESEARCH_SCOPES.includes(item.scope as ResearchScope)
        || !TARGET_MODES.includes(item.target_mode as ResearchTargetMode)
        || !DECISIONS.includes(item.decision as ResearchItemDecision)
      ) throw invalid();
      return { scope: item.scope as ResearchScope, targetMode: item.target_mode as ResearchTargetMode, decision: item.decision as ResearchItemDecision };
    }),
    confirmation: value.confirmation as ResearcherConfirmation | null,
    claimed: value.claimed,
    access: value.access as ResearchRequestAccess,
    nextStep: value.next_step,
  };
}

/**
 * Anonymous status lookup with the request reference and the one-time status code. Both travel ONLY in the
 * POST body (never a URL); the caller keeps them in memory only. Every mismatch is one generic not-found.
 */
export async function lookupResearchRequestStatus(reference: string, statusCode: string): Promise<ResearchRequestStatusResult> {
  try {
    const response = await api.post<unknown>(
      `${PUBLIC_BASE}requests/status/`,
      { reference: reference.trim(), status_code: statusCode.trim() },
      { authenticated: false },
    );
    return mapRequestStatus(response);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) throw new ResearchStatusNotFoundError();
    throw error;
  }
}

const SOURCES: ClaimTargetSource[] = ["selected_by_you", "matched_by_admin", "chosen_by_admin"];

/** Anonymous and read-only: what a claim would grant. Redeems nothing. Secret only in the POST body. */
export async function previewResearchClaim(claimSecret: string): Promise<ResearchClaimPreview> {
  const response = await api.post<unknown>(`${PUBLIC_BASE}claims/preview/`, { claim: claimSecret }, { authenticated: false });
  if (
    !isRecord(response)
    || typeof response.confirmation_required !== "boolean"
    || !nullableNumber(response.token_lifetime_days)
    || typeof response.claim_expires_at !== "string"
    || !Array.isArray(response.datasets)
  ) {
    throw new ApiError("The server returned an invalid response.", { code: "INVALID_RESEARCH_CLAIM_PREVIEW" });
  }
  return {
    confirmationRequired: response.confirmation_required,
    tokenLifetimeDays: response.token_lifetime_days as number | null,
    claimExpiresAt: response.claim_expires_at,
    datasets: response.datasets.map((dataset) => {
      if (
        !isRecord(dataset)
        || !RESEARCH_SCOPES.includes(dataset.scope as ResearchScope)
        || !isKind(dataset.target_kind)
        || (dataset.target_mode !== "selected" && dataset.target_mode !== "all")
        || !Array.isArray(dataset.targets)
      ) throw new ApiError("The server returned an invalid response.", { code: "INVALID_RESEARCH_CLAIM_PREVIEW" });
      return {
        scope: dataset.scope as ResearchScope,
        targetKind: dataset.target_kind,
        targetMode: dataset.target_mode as ResearchGrantMode,
        targets: dataset.targets.map((target) => {
          if (!isRecord(target) || typeof target.id !== "string" || !nullableString(target.label) || !SOURCES.includes(target.source as ClaimTargetSource)) {
            throw new ApiError("The server returned an invalid response.", { code: "INVALID_RESEARCH_CLAIM_PREVIEW" });
          }
          return { id: target.id, label: target.label as string | null, source: target.source as ClaimTargetSource };
        }),
      };
    }),
  };
}

/** Anonymous: decline Admin-matched records. The grant is revoked; no credential is ever issued from it. */
export async function declineResearchClaim(claimSecret: string): Promise<void> {
  await api.post<unknown>(`${PUBLIC_BASE}claims/decline/`, { claim: claimSecret }, { authenticated: false });
}

/** True for the redeem error raised when matched records still need the researcher's acceptance. */
export function isConfirmationRequiredError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 400 && isRecord(error.details) && error.details.code === "confirmation_required";
}

/**
 * Anonymous. The claim secret travels ONLY in the POST body (never the URL).
 * Every failure is the same generic "Invalid or expired claim." error.
 */
export async function redeemResearchClaim(
  claimSecret: string,
  options: { acceptMatchedTargets?: boolean } = {},
): Promise<RedeemedResearchCredential> {
  const body = options.acceptMatchedTargets ? { claim: claimSecret, accept_matched_targets: true } : { claim: claimSecret };
  const response = await api.post<unknown>(`${PUBLIC_BASE}claims/redeem/`, body, { authenticated: false });
  if (
    !isRecord(response)
    || typeof response.credential !== "string"
    || !/^ppcr_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/.test(response.credential)
    || !isRecord(response.client)
    || typeof response.client.name !== "string"
    || typeof response.client.organization !== "string"
    || !isScopeList(response.client.scopes)
    || typeof response.client.token_prefix !== "string"
    || !nullableString(response.client.expires_at)
  ) {
    throw new ApiError("The server returned an invalid response.", { code: "INVALID_RESEARCH_CLAIM_RESPONSE" });
  }
  return {
    credential: response.credential,
    client: {
      name: response.client.name,
      organization: response.client.organization,
      scopes: response.client.scopes,
      tokenPrefix: response.client.token_prefix,
      expiresAt: response.client.expires_at,
    },
  };
}
