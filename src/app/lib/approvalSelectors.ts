import type {
  ApprovalAction,
  ApprovalRequestSummary,
  ApprovalRequestType,
  ApprovalStatus,
} from "../api/approvals.ts";

export type ApprovalRequestTypeFilter = ApprovalRequestType | "all" | "other";

/**
 * Request type/action pairs the backend can decide (target-only workflows and Phase 2B proposals). The backend stays the authority;
 * this only decides which controls the Admin UI offers.
 */
export const DECIDABLE_APPROVAL_OPERATIONS: ReadonlyArray<readonly [ApprovalRequestType, ApprovalAction]> = [
  ["mpa_boundary", "update"],
  ["mpa", "archive"],
  ["mpa", "reactivate"],
  ["mpa", "create"],
  ["mpa", "update"],
  ["mpa_component", "retire"],
  ["mpa_component", "reactivate"],
  ["mpa_component", "create"],
  ["mpa_component", "update"],
  ["ordinance", "create"],
  ["ordinance", "update"],
  // B8c: Staff-proposed legal lifecycle operations (the backend creates the new instrument and the relationship, unverified).
  ["ordinance", "amend"],
  ["ordinance", "replace"],
  ["ordinance", "repeal"],
];

export function isDecidableApprovalOperation(requestType: ApprovalRequestType, action: ApprovalAction): boolean {
  return DECIDABLE_APPROVAL_OPERATIONS.some(([type, candidate]) => type === requestType && candidate === action);
}

export function canDecideApprovalRequest(
  request: Pick<ApprovalRequestSummary, "requestType" | "action" | "status">,
  isAdmin: boolean,
): boolean {
  if (!isAdmin || request.status !== "pending") return false;
  return isDecidableApprovalOperation(request.requestType, request.action);
}

export function getPendingApprovalRequests(
  requests: readonly ApprovalRequestSummary[],
): ApprovalRequestSummary[] {
  return requests.filter((request) => request.status === "pending");
}

export function getPendingApprovalCount(
  requests: readonly ApprovalRequestSummary[],
): number {
  return getPendingApprovalRequests(requests).length;
}

export function getPendingApprovalCountByType(
  requests: readonly ApprovalRequestSummary[],
  requestType: ApprovalRequestType,
): number {
  return getPendingApprovalRequests(requests).filter((request) => request.requestType === requestType).length;
}

export function filterApprovalRequests(
  requests: readonly ApprovalRequestSummary[],
  status: ApprovalStatus,
  typeFilter: ApprovalRequestTypeFilter,
  search: string,
): ApprovalRequestSummary[] {
  const query = search.trim().toLowerCase();
  return requests
    .filter((request) => request.status === status)
    .filter((request) => {
      if (typeFilter === "all") return true;
      if (typeFilter === "other") return request.requestType === "ordinance";
      return request.requestType === typeFilter;
    })
    .filter((request) => !query || [
      request.id,
      request.requestType === "mpa_boundary"
        ? request.targetComponentName ? `${request.targetComponentName} boundary update` : "Boundary update"
        : request.requestType === "mpa_component"
          ? request.targetComponentName || "MPA component"
          : request.targetMpaName || request.targetOrdinanceNumber || request.targetOrdinanceId || "Ordinance",
      request.proposalLabel,
      request.targetOrdinanceNumber,
      request.targetMpaName,
      request.targetComponentName,
      request.requesterName,
      request.requestType,
      request.action,
    ].some((value) => String(value || "").toLowerCase().includes(query)));
}
