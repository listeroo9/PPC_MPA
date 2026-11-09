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
}

export interface ResearchRequestDecisionResult {
  request: ResearchAccessRequestRecord;
  /** False when the email could not be delivered; the Admin can re-issue (approvals) to retry. */
  emailSent: boolean;
}

export interface ApproveResearchRequestInput {
  grantedScopes: ResearchScope[];
  claimLifetimeDays: number;
  tokenLifetimeDays: number;
  adminNote?: string;
}

export interface SubmitResearchRequestInput {
  requesterName: string;
  requesterEmail: string;
  organization?: string;
  purpose: string;
  requestedScopes: ResearchScope[];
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

const SECRET_PATTERN = /ppc[cr]_[0-9a-f]{12}_/;
const FORBIDDEN_KEYS = ["claim_hash", "claim_prefix", "token_hash", "secret", "claim_secret", "api_token"];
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
  // Defence in depth: an Admin payload must never carry a secret or hash field/value.
  if (FORBIDDEN_KEYS.some((key) => key in value) || SECRET_PATTERN.test(JSON.stringify(value))) {
    invalid("INVALID_RESEARCH_REQUEST");
  }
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
  return mapDecision(
    await api.post<unknown>(`${ADMIN_BASE}${encodeURIComponent(id)}/approve/`, {
      granted_scopes: input.grantedScopes,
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

/** Anonymous. No Authorization header is sent. */
export async function submitResearchAccessRequest(input: SubmitResearchRequestInput): Promise<void> {
  await api.post<unknown>(
    `${PUBLIC_BASE}requests/`,
    {
      requester_name: input.requesterName,
      requester_email: input.requesterEmail,
      organization: input.organization?.trim() ? input.organization.trim() : null,
      purpose: input.purpose,
      requested_scopes: input.requestedScopes,
    },
    { authenticated: false },
  );
}

/**
 * Anonymous. The claim secret travels ONLY in the POST body (never the URL).
 * Every failure is the same generic "Invalid or expired claim." error.
 */
export async function redeemResearchClaim(claimSecret: string): Promise<RedeemedResearchCredential> {
  const response = await api.post<unknown>(`${PUBLIC_BASE}claims/redeem/`, { claim: claimSecret }, { authenticated: false });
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
