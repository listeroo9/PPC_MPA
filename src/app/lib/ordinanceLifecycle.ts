import type { Ordinance } from "../data/mockData";

export interface OrdinanceRetirementRequest {
  action: string;
  recordId?: string;
  status?: string;
  justification?: string;
  data: { category?: string; ordinanceLifecycleAction?: string };
}

export function canAdministerOrdinanceLifecycle(role?: string): boolean {
  return role === "admin";
}

export function retireOrdinanceRecord(
  ordinance: Ordinance,
  reason: string,
  retiredAt = new Date().toISOString(),
): Ordinance {
  if (ordinance.isRetired) return ordinance;
  return {
    ...ordinance,
    isActive: false,
    isRetired: true,
    retiredAt,
    retirementReason: reason,
    retiredPreviousState: {
      isActive: ordinance.isActive,
      isRepealed: ordinance.isRepealed,
      isReplaced: ordinance.isReplaced,
      legalStatus: ordinance.legalStatus,
    },
  };
}

export function reactivateOrdinanceRecord(ordinance: Ordinance): Ordinance {
  const previous = ordinance.retiredPreviousState;
  return {
    ...ordinance,
    isActive: previous?.isActive ?? (!ordinance.isRepealed && !ordinance.isReplaced),
    isRepealed: previous?.isRepealed ?? ordinance.isRepealed,
    isReplaced: previous?.isReplaced ?? ordinance.isReplaced,
    legalStatus: previous?.legalStatus ?? ordinance.legalStatus,
    isRetired: false,
    retiredAt: undefined,
    retirementReason: undefined,
    retiredPreviousState: undefined,
  };
}

export function isOrdinanceRetirementRequest(request: OrdinanceRetirementRequest): boolean {
  return request.action === "update"
    && request.data.category === "ordinance"
    && request.data.ordinanceLifecycleAction === "retire"
    && Boolean(request.recordId);
}

export function applyOrdinanceRetirementRequest(
  request: OrdinanceRetirementRequest,
  ordinances: Ordinance[],
  retiredAt = new Date().toISOString(),
): Ordinance[] | null {
  if (!isOrdinanceRetirementRequest(request) || request.status !== "approved") return null;
  const target = ordinances.find((ordinance) => ordinance.id === request.recordId);
  if (!target || target.isRetired) return null;
  const justification = request.justification || "Retirement approved by administrator";
  return ordinances.map((ordinance) => ordinance.id === target.id
    ? retireOrdinanceRecord(ordinance, justification, retiredAt)
    : ordinance);
}
