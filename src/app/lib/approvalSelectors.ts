import type {
  ApprovalRequestSummary,
  ApprovalRequestType,
  ApprovalStatus,
} from "../api/approvals.ts";

export type ApprovalRequestTypeFilter = ApprovalRequestType | "all" | "other";

export function canDecideApprovalRequest(
  request: Pick<ApprovalRequestSummary, "requestType" | "action" | "status">,
  isAdmin: boolean,
): boolean {
  if (!isAdmin || request.status !== "pending") return false;
  if (request.requestType === "mpa_boundary") return request.action === "update";
  if (request.requestType === "mpa") return ["archive", "reactivate"].includes(request.action);
  if (request.requestType === "mpa_component") return ["retire", "reactivate"].includes(request.action);
  return false;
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
          : request.targetMpaName || request.targetOrdinanceId || "Unsupported ordinance request",
      request.targetMpaName,
      request.targetComponentName,
      request.requesterName,
      request.requestType,
      request.action,
    ].some((value) => String(value || "").toLowerCase().includes(query)));
}
