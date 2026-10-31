import type { MpaBoundaryRequest } from "../contexts/MpaContext";
import type { PendingRequest } from "../contexts/DataContext";

export type StaffRequest = PendingRequest | MpaBoundaryRequest;

export function getStaffRequestsForUser(
  pendingRequests: readonly PendingRequest[],
  boundaryRequests: readonly MpaBoundaryRequest[],
  userId: string,
): StaffRequest[] {
  const requestsById = new Map<string, StaffRequest>();

  for (const request of [...pendingRequests, ...boundaryRequests]) {
    if (request.submittedBy === userId) {
      requestsById.set(request.id, request);
    }
  }

  return [...requestsById.values()].sort(
    (a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime(),
  );
}
