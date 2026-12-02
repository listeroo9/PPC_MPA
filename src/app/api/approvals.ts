import { api, apiBaseUrl } from "./client.ts";
import { ApiError } from "./errors.ts";

export type ApprovalRequestType = "mpa_boundary" | "mpa" | "mpa_component" | "ordinance";
// "amend" | "replace" | "repeal" are the ordinance legal lifecycle proposals (B8b, backend only so far). They are listed so that a
// pending request of that kind never makes a whole approvals list fail validation; no screen offers or decides them yet.
export type ApprovalAction = "create" | "update" | "delete" | "archive" | "retire" | "reactivate" | "amend" | "replace" | "repeal";
export type ApprovalStatus = "pending" | "approved" | "rejected";

export interface ApprovalBoundary {
  status: string;
  verificationStatus: string | null;
  effectiveDate: string | null;
  declaredAreaHa: string | null;
  coordinateSource?: unknown;
  calculatedAreaHa?: number | null;
  geometry?: unknown;
}

export interface ApprovalRequestSummary {
  id: string;
  requestType: ApprovalRequestType;
  action: ApprovalAction;
  status: ApprovalStatus;
  requesterId: string;
  requesterName: string;
  reviewerId: string | null;
  reviewerName: string | null;
  targetMpaId: string | null;
  targetMpaName: string | null;
  targetSpatialComponentId: string | null;
  targetComponentName: string | null;
  targetBoundaryVersionId: string | null;
  targetBoundary: ApprovalBoundary | null;
  targetOrdinanceId: string | null;
  /** Present when the backend supplies it (Phase 2B). */
  targetOrdinanceNumber?: string | null;
  /** Backend label for create proposals, which have no target to name. */
  proposalLabel?: string | null;
  resultMpaId: string | null;
  resultSpatialComponentId: string | null;
  resultBoundaryVersionId: string | null;
  resultOrdinanceId: string | null;
  reason: string | null;
  rejectionReason: string | null;
  decisionNote: string | null;
  submittedAt: string;
  reviewedAt: string | null;
}

export interface ApprovalRequestDetail extends ApprovalRequestSummary {
  proposedPayload: unknown;
  previousSnapshot: unknown;
  approvedSnapshot: unknown;
}

export interface PaginatedApprovalResponse {
  count: number;
  next: string | null;
  previous: string | null;
  results: ApprovalRequestSummary[];
}

export interface ApprovalListFilters {
  status?: ApprovalStatus;
  request_type?: ApprovalRequestType;
  action?: ApprovalAction;
}

export type ApprovalSubmission =
  | {
    request_type: "mpa_boundary";
    action: "update";
    target_mpa_id: string;
    target_spatial_component_id: string;
    target_boundary_version_id: string;
    reason?: string;
  }
  | {
    request_type: "mpa";
    action: "archive" | "reactivate";
    target_mpa_id: string;
    reason?: string;
  }
  | {
    request_type: "mpa_component";
    action: "retire" | "reactivate";
    target_spatial_component_id: string;
    target_mpa_id?: string;
    reason?: string;
  }
  | ProposalSubmission;

type ProposalPayload = Record<string, unknown>;

/** Phase 2B proposals: the change travels in `proposed_payload` and is applied only when an Admin approves it. */
export type ProposalSubmission =
  | { request_type: "mpa"; action: "create"; proposed_payload: ProposalPayload; reason?: string }
  | { request_type: "mpa"; action: "update"; target_mpa_id: string; proposed_payload: ProposalPayload; reason?: string }
  | { request_type: "mpa_component"; action: "create"; target_mpa_id: string; proposed_payload: ProposalPayload; reason?: string }
  | { request_type: "mpa_component"; action: "update"; target_spatial_component_id: string; target_mpa_id?: string; proposed_payload: ProposalPayload; reason?: string }
  | { request_type: "ordinance"; action: "create"; proposed_payload: ProposalPayload; reason?: string }
  | { request_type: "ordinance"; action: "update"; target_ordinance_id: string; proposed_payload: ProposalPayload; reason?: string }
  // B8b/B8c: the proposed payload is the NEW legal instrument; the target is the ordinance being amended, replaced or repealed.
  | { request_type: "ordinance"; action: "amend" | "replace" | "repeal"; target_ordinance_id: string; proposed_payload: ProposalPayload; reason?: string };

export interface ApprovalDecision {
  decision_note?: string;
  verification_note?: string;
  source_checked?: boolean;
  /** Sent only after the Admin explicitly confirms the MPA the server named. */
  public_visibility_acknowledgement?: { mpa_id: string };
  /** UX-11B: sent only after the Admin confirms the CURRENT legal-standing impact the server reported for an ordinance correction. */
  legal_impact_confirmation?: string;
}

export interface ApprovalPage<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

const REQUEST_TYPES: ApprovalRequestType[] = ["mpa_boundary", "mpa", "mpa_component", "ordinance"];
const ACTIONS: ApprovalAction[] = ["create", "update", "delete", "archive", "retire", "reactivate", "amend", "replace", "repeal"];
const STATUSES: ApprovalStatus[] = ["pending", "approved", "rejected"];

function invalidResponse(message: string, code: string): ApiError {
  return new ApiError(message, { code });
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function assertBoundary(value: unknown): asserts value is {
  status: string;
  verification_status: string | null;
  effective_date: string | null;
  declared_area_ha: string | null;
  coordinate_source?: Record<string, unknown> | null;
  calculated_area_ha?: number | null;
  geometry?: unknown;
} | null {
  if (value === null) return;
  if (
    !record(value)
    || typeof value.status !== "string"
    || !nullableString(value.verification_status)
    || !nullableString(value.effective_date)
    || !nullableString(value.declared_area_ha)
    || ("coordinate_source" in value && value.coordinate_source !== null && !record(value.coordinate_source))
    || ("calculated_area_ha" in value && value.calculated_area_ha !== null
      && (typeof value.calculated_area_ha !== "number" || !Number.isFinite(value.calculated_area_ha)))
    || ("geometry" in value && value.geometry !== null && !record(value.geometry))
  ) {
    throw invalidResponse("The server returned an invalid approval boundary.", "INVALID_APPROVAL_BOUNDARY");
  }
}

function assertApprovalSummary(value: unknown): asserts value is ApprovalRequestSummaryDto {
  if (
    !record(value)
    || typeof value.approval_request_id !== "string"
    || typeof value.request_type !== "string"
    || !REQUEST_TYPES.includes(value.request_type as ApprovalRequestType)
    || typeof value.action !== "string"
    || !ACTIONS.includes(value.action as ApprovalAction)
    || typeof value.status !== "string"
    || !STATUSES.includes(value.status as ApprovalStatus)
    || typeof value.requester_id !== "string"
    || typeof value.requester_name !== "string"
    || !nullableString(value.reviewer_id)
    || !nullableString(value.reviewer_name)
    || !nullableString(value.target_mpa_id)
    || !nullableString(value.target_mpa_name)
    || !nullableString(value.target_spatial_component_id)
    || !nullableString(value.target_component_name)
    || !nullableString(value.target_boundary_version_id)
    || !nullableString(value.target_ordinance_id)
    || !nullableString(value.result_mpa_id)
    || !nullableString(value.result_spatial_component_id)
    || !nullableString(value.result_boundary_version_id)
    || !nullableString(value.result_ordinance_id)
    || !nullableString(value.reason)
    || !nullableString(value.rejection_reason)
    || !nullableString(value.decision_note)
    || typeof value.submitted_at !== "string"
    || !nullableString(value.reviewed_at)
    || ("target_ordinance_number" in value && !nullableString(value.target_ordinance_number))
    || ("proposal_label" in value && !nullableString(value.proposal_label))
  ) {
    throw invalidResponse("The server returned an invalid approval request.", "INVALID_APPROVAL_REQUEST");
  }
  assertBoundary(value.target_boundary);
}

interface ApprovalRequestSummaryDto {
  approval_request_id: string;
  request_type: ApprovalRequestType;
  action: ApprovalAction;
  status: ApprovalStatus;
  requester_id: string;
  requester_name: string;
  reviewer_id: string | null;
  reviewer_name: string | null;
  target_mpa_id: string | null;
  target_mpa_name: string | null;
  target_spatial_component_id: string | null;
  target_component_name: string | null;
  target_boundary_version_id: string | null;
  target_boundary: {
    status: string;
    verification_status: string | null;
    effective_date: string | null;
    declared_area_ha: string | null;
    coordinate_source?: Record<string, unknown> | null;
    calculated_area_ha?: number | null;
    geometry?: unknown;
  } | null;
  target_ordinance_id: string | null;
  target_ordinance_number?: string | null;
  proposal_label?: string | null;
  result_mpa_id: string | null;
  result_spatial_component_id: string | null;
  result_boundary_version_id: string | null;
  result_ordinance_id: string | null;
  reason: string | null;
  rejection_reason: string | null;
  decision_note: string | null;
  submitted_at: string;
  reviewed_at: string | null;
}

function mapSummary(dto: unknown): ApprovalRequestSummary {
  assertApprovalSummary(dto);
  return {
    id: dto.approval_request_id,
    requestType: dto.request_type,
    action: dto.action,
    status: dto.status,
    requesterId: dto.requester_id,
    requesterName: dto.requester_name,
    reviewerId: dto.reviewer_id,
    reviewerName: dto.reviewer_name,
    targetMpaId: dto.target_mpa_id,
    targetMpaName: dto.target_mpa_name,
    targetSpatialComponentId: dto.target_spatial_component_id,
    targetComponentName: dto.target_component_name,
    targetBoundaryVersionId: dto.target_boundary_version_id,
    targetBoundary: dto.target_boundary ? {
      status: dto.target_boundary.status,
      verificationStatus: dto.target_boundary.verification_status,
      effectiveDate: dto.target_boundary.effective_date,
      declaredAreaHa: dto.target_boundary.declared_area_ha,
      ...("coordinate_source" in dto.target_boundary
        ? { coordinateSource: dto.target_boundary.coordinate_source }
        : {}),
      ...("calculated_area_ha" in dto.target_boundary
        ? { calculatedAreaHa: dto.target_boundary.calculated_area_ha }
        : {}),
      ...("geometry" in dto.target_boundary ? { geometry: dto.target_boundary.geometry } : {}),
    } : null,
    targetOrdinanceId: dto.target_ordinance_id,
    ...("target_ordinance_number" in dto ? { targetOrdinanceNumber: dto.target_ordinance_number ?? null } : {}),
    ...("proposal_label" in dto ? { proposalLabel: dto.proposal_label ?? null } : {}),
    resultMpaId: dto.result_mpa_id,
    resultSpatialComponentId: dto.result_spatial_component_id,
    resultBoundaryVersionId: dto.result_boundary_version_id,
    resultOrdinanceId: dto.result_ordinance_id,
    reason: dto.reason,
    rejectionReason: dto.rejection_reason,
    decisionNote: dto.decision_note,
    submittedAt: dto.submitted_at,
    reviewedAt: dto.reviewed_at,
  };
}

function assertPage(value: unknown): asserts value is {
  count: number;
  next: string | null;
  previous: string | null;
  results: ApprovalRequestSummaryDto[];
} {
  if (
    !record(value)
    || typeof value.count !== "number"
    || !Number.isInteger(value.count)
    || value.count < 0
    || !nullableString(value.next)
    || !nullableString(value.previous)
    || !Array.isArray(value.results)
  ) {
    throw invalidResponse("The server returned invalid approval pagination data.", "INVALID_APPROVAL_PAGINATION");
  }
  value.results.forEach(assertApprovalSummary);
}

async function listAll(filters: ApprovalListFilters, signal?: AbortSignal): Promise<ApprovalPage<ApprovalRequestSummaryDto>> {
  const firstUrl = new URL(`${apiBaseUrl}/approvals/`);
  Object.entries(filters).forEach(([key, value]) => {
    if (value) firstUrl.searchParams.set(key, value);
  });
  firstUrl.searchParams.set("page", "1");
  firstUrl.searchParams.set("page_size", "100");
  const apiPath = new URL(apiBaseUrl).pathname.replace(/\/+$/, "");
  const path = (url: URL) => `${url.pathname.slice(apiPath.length)}${url.search}`;
  const first = await api.get<unknown>(path(firstUrl), { signal });
  assertPage(first);
  const results = [...first.results];
  const ids = new Set(results.map((item) => item.approval_request_id));
  let next = first.next;
  let expectedPage = 2;
  while (next) {
    if (signal?.aborted) throw new DOMException("The request was aborted.", "AbortError");
    const nextUrl = new URL(next, apiBaseUrl);
    const page = Number(nextUrl.searchParams.get("page"));
    if (!Number.isInteger(page) || page !== expectedPage) {
      throw invalidResponse("The server returned invalid approval pagination data.", "INVALID_APPROVAL_PAGINATION");
    }
    expectedPage += 1;
    const pageUrl = new URL(firstUrl);
    pageUrl.searchParams.set("page", String(page));
    const response = await api.get<unknown>(path(pageUrl), { signal });
    assertPage(response);
    if (response.count !== first.count) {
      throw invalidResponse("Approval data changed while loading pages. Please retry.", "APPROVAL_PAGINATION_CHANGED");
    }
    for (const item of response.results) {
      if (ids.has(item.approval_request_id)) {
        throw invalidResponse("Approval data changed while loading pages. Please retry.", "APPROVAL_PAGINATION_CHANGED");
      }
      ids.add(item.approval_request_id);
      results.push(item);
    }
    next = response.next;
  }
  if (results.length !== first.count) {
    throw invalidResponse("The server returned an incomplete approval list.", "INCOMPLETE_APPROVAL_LIST");
  }
  return { ...first, results };
}

export async function listApprovalRequests(
  filters: ApprovalListFilters = {},
  signal?: AbortSignal,
): Promise<{ count: number; results: ApprovalRequestSummary[] }> {
  const response = await listAll(filters, signal);
  return { count: response.count, results: response.results.map(mapSummary) };
}

export async function getApprovalRequest(id: string, signal?: AbortSignal): Promise<ApprovalRequestDetail> {
  if (!id.trim()) throw invalidResponse("An approval request ID is required.", "INVALID_APPROVAL_REQUEST_ID");
  const response = await api.get<unknown>(`/approvals/${encodeURIComponent(id)}/`, { signal });
  if (!record(response)) throw invalidResponse("The server returned an invalid approval detail.", "INVALID_APPROVAL_REQUEST");
  assertApprovalSummary(response);
  if (
    !("proposed_payload" in response)
    || !("previous_snapshot" in response)
    || !("approved_snapshot" in response)
  ) {
    throw invalidResponse("The server omitted approval review details.", "INVALID_APPROVAL_DETAIL");
  }
  return {
    ...mapSummary(response),
    proposedPayload: response.proposed_payload,
    previousSnapshot: response.previous_snapshot,
    approvedSnapshot: response.approved_snapshot,
  };
}

function assertSupportedSubmission(submission: ApprovalSubmission): void {
  if ("proposed_payload" in submission) {
    const payload = submission.proposed_payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).length === 0) {
      throw invalidResponse("A proposal needs the proposed changes.", "INVALID_APPROVAL_PAYLOAD");
    }
    const missingTarget = (submission.action === "update" && submission.request_type === "mpa" && !submission.target_mpa_id)
      || (submission.request_type === "mpa_component" && submission.action === "create" && !submission.target_mpa_id)
      || (submission.request_type === "mpa_component" && submission.action === "update" && !submission.target_spatial_component_id)
      || (submission.request_type === "ordinance" && submission.action !== "create" && !submission.target_ordinance_id);
    if (missingTarget) throw invalidResponse("This proposal is missing its target record.", "INVALID_APPROVAL_TARGET");
    return;
  }
  if (submission.request_type === "mpa_boundary" && submission.action === "update") {
    if (!submission.target_mpa_id || !submission.target_spatial_component_id || !submission.target_boundary_version_id) {
      throw invalidResponse("A boundary approval requires backend MPA, component, and pending boundary-version IDs.", "INVALID_APPROVAL_TARGET");
    }
    return;
  }
  if (submission.request_type === "mpa" && ["archive", "reactivate"].includes(submission.action)) {
    if (!submission.target_mpa_id) throw invalidResponse("An MPA lifecycle approval requires an MPA ID.", "INVALID_APPROVAL_TARGET");
    if (submission.action === "archive" && !submission.reason?.trim()) {
      throw invalidResponse("A reason is required to request MPA archiving.", "APPROVAL_REASON_REQUIRED");
    }
    return;
  }
  if (submission.request_type === "mpa_component" && ["retire", "reactivate"].includes(submission.action)) {
    if (!submission.target_spatial_component_id) throw invalidResponse("A component lifecycle approval requires a component ID.", "INVALID_APPROVAL_TARGET");
    if (submission.action === "retire" && !submission.reason?.trim()) {
      throw invalidResponse("A reason is required to request component retirement.", "APPROVAL_REASON_REQUIRED");
    }
    return;
  }
  throw invalidResponse(
    `The ${submission.request_type}/${submission.action} approval workflow is not supported.`,
    "UNSUPPORTED_APPROVAL_OPERATION",
  );
}

export async function submitApprovalRequest(
  submission: ApprovalSubmission,
  signal?: AbortSignal,
): Promise<ApprovalRequestSummary> {
  assertSupportedSubmission(submission);
  const response = await api.post<unknown>("/approvals/", submission, { signal });
  return mapSummary(response);
}

export async function approveApprovalRequest(
  id: string,
  decision: ApprovalDecision = {},
  signal?: AbortSignal,
): Promise<ApprovalRequestSummary> {
  if (!id.trim()) throw invalidResponse("An approval request ID is required.", "INVALID_APPROVAL_REQUEST_ID");
  const response = await api.post<unknown>(`/approvals/${encodeURIComponent(id)}/approve/`, decision, { signal });
  return mapSummary(response);
}

export async function rejectApprovalRequest(
  id: string,
  reason: string,
  signal?: AbortSignal,
): Promise<ApprovalRequestSummary> {
  if (!id.trim()) throw invalidResponse("An approval request ID is required.", "INVALID_APPROVAL_REQUEST_ID");
  if (!reason.trim()) throw invalidResponse("A rejection reason is required.", "APPROVAL_REASON_REQUIRED");
  const response = await api.post<unknown>(`/approvals/${encodeURIComponent(id)}/reject/`, { reason: reason.trim() }, { signal });
  return mapSummary(response);
}
