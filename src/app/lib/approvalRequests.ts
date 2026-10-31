import type { MpaBoundaryRequest } from "../contexts/MpaContext";
import type { PendingRequest } from "../contexts/DataContext";

export type ApprovalRequestKind = "mpa" | "ordinance" | "data";

export type ApprovalQueueItem =
  | { kind: "mpa"; request: MpaBoundaryRequest }
  | { kind: "ordinance"; request: PendingRequest }
  | { kind: "data"; request: PendingRequest };

export type ApprovalRequestStatus = PendingRequest["status"] | MpaBoundaryRequest["status"];

export function getApprovalRequests(
  pendingRequests: readonly PendingRequest[],
  boundaryRequests: readonly MpaBoundaryRequest[],
): ApprovalQueueItem[] {
  const requestsById = new Map<string, ApprovalQueueItem>();

  for (const request of [...pendingRequests, ...boundaryRequests]) {
    const item: ApprovalQueueItem =
      "mpa" in request
        ? { kind: "mpa", request }
        : {
            kind: request.data.category === "ordinance" ? "ordinance" : "data",
            request,
          };
    requestsById.set(request.id, item);
  }

  return [...requestsById.values()].sort(
    (a, b) =>
      new Date(b.request.submittedAt).getTime() -
      new Date(a.request.submittedAt).getTime(),
  );
}

export function getPendingApprovalRequests(
  pendingRequests: readonly PendingRequest[],
  boundaryRequests: readonly MpaBoundaryRequest[],
): ApprovalQueueItem[] {
  return getApprovalRequests(pendingRequests, boundaryRequests).filter(
    (item) => item.request.status === "pending",
  );
}

export function filterApprovalRequests(
  requests: readonly ApprovalQueueItem[],
  status: ApprovalRequestStatus,
  kind: "all" | ApprovalRequestKind,
  search: string,
): ApprovalQueueItem[] {
  const normalizedSearch = search.trim().toLowerCase();
  return requests
    .filter((item) => item.request.status === status)
    .filter((item) => kind === "all" || item.kind === kind)
    .filter((item) => {
      const values = item.kind === "mpa"
        ? [
            item.request.id,
            item.request.mpa.name,
            item.request.mpa.barangay,
            item.request.submittedByName,
          ]
        : [
            item.request.id,
            item.request.submittedByName,
            item.request.data.title,
            item.request.data.description,
            item.request.data.category,
          ];
      return !normalizedSearch || values.some((value) =>
        String(value || "").toLowerCase().includes(normalizedSearch),
      );
    });
}

export function getPendingApprovalCount(
  pendingRequests: readonly PendingRequest[],
  boundaryRequests: readonly MpaBoundaryRequest[],
): number {
  return getPendingApprovalRequests(pendingRequests, boundaryRequests).length;
}

export function getPendingBoundaryRequests(
  pendingRequests: readonly PendingRequest[],
  boundaryRequests: readonly MpaBoundaryRequest[],
): Extract<ApprovalQueueItem, { kind: "mpa" }>[] {
  return getPendingApprovalRequests(pendingRequests, boundaryRequests).filter(
    (item): item is Extract<ApprovalQueueItem, { kind: "mpa" }> =>
      item.kind === "mpa",
  );
}

export function getPendingOrdinanceRequests(
  pendingRequests: readonly PendingRequest[],
  boundaryRequests: readonly MpaBoundaryRequest[],
): Extract<ApprovalQueueItem, { kind: "ordinance" }>[] {
  return getPendingApprovalRequests(pendingRequests, boundaryRequests).filter(
    (item): item is Extract<ApprovalQueueItem, { kind: "ordinance" }> =>
      item.kind === "ordinance",
  );
}
