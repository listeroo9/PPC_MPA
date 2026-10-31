import type { MPA, Ordinance } from "../data/mockData.ts";
import { updateOrdinanceProjection } from "./ordinanceMpaSync.ts";

export interface OrdinanceUpdateRequest {
  action: string;
  category?: string;
  recordId?: string;
  status: "pending" | "approved" | "rejected";
  data: unknown;
}

export interface OrdinanceUpdateResult {
  ordinances: Ordinance[];
  mpas: MPA[];
}

export function applyApprovedOrdinanceUpdate(
  request: OrdinanceUpdateRequest,
  updatedOrdinance: Ordinance,
  ordinances: Ordinance[],
  mpas: MPA[],
): OrdinanceUpdateResult | undefined {
  if (request.action !== "update" || request.category !== "ordinance" || request.status !== "approved" || !request.recordId) {
    return undefined;
  }
  const previousOrdinance = ordinances.find((ordinance) => ordinance.id === request.recordId);
  if (!previousOrdinance) return undefined;
  return {
    ordinances: ordinances.map((ordinance) => ordinance.id === request.recordId ? updatedOrdinance : ordinance),
    mpas: updateOrdinanceProjection(mpas, ordinances, updatedOrdinance, {
      previousMpaId: previousOrdinance.mpaId,
      previousOrdinance,
    }),
  };
}
