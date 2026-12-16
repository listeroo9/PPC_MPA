import type { MPA, Ordinance, OrdinanceRelationship } from "../data/mockData";
import type { EffectivenessAssessment } from "./effectivenessStorage";
import {
  getMpaSpatialComponents,
} from "./mpaSpatialComponents.ts";
import { resolveDisplayedExtent } from "./displayedArea.ts";
import {
  currentOrdinanceStatusForMpa,
  resolveCurrentOrdinanceForMpa,
  type CurrentOrdinanceResolution,
} from "./ordinanceRelationships.ts";

export type MpaStatusFilter = "all" | "active" | "archived";

export function selectActiveMpas(mpas: MPA[]): MPA[] {
  return mpas.filter((mpa) => mpa.status === "active" && !mpa.archived && !mpa.archivedAt);
}

export function selectArchivedMpas(mpas: MPA[]): MPA[] {
  return mpas.filter((mpa) => mpa.status === "archived" || mpa.archived === true || Boolean(mpa.archivedAt));
}

export function filterMpasByLifecycle(mpas: MPA[], filter: MpaStatusFilter): MPA[] {
  if (filter === "active") return selectActiveMpas(mpas);
  if (filter === "archived") return selectArchivedMpas(mpas);
  return mpas;
}

/** The server-calculated current-only extent of an operational MPA (complete measurements only); never a client calculation. */
export function currentMpaAreaHa(mpa: MPA): number | undefined {
  const extent = mpa.gisExtent;
  return extent?.complete && extent.areaHa !== null && Number.isFinite(extent.areaHa) ? extent.areaHa : undefined;
}

export function declaredMpaAreaHa(mpa: MPA): number | undefined {
  if (Number.isFinite(mpa.declaredAreaHa)) return mpa.declaredAreaHa;
  if (!mpa.spatialComponents?.length) return undefined;
  const topLevel = mpa.spatialComponents.filter((component) => !component.parentComponentId && component.status !== "retired");
  if (!topLevel.length || topLevel.some((component) => !Number.isFinite(component.declaredAreaHa))) return undefined;
  return topLevel.reduce((sum, component) => sum + (component.declaredAreaHa ?? 0), 0);
}

export function linkedOrdinancesForMpa(mpaId: string, ordinances: Ordinance[]): Ordinance[] {
  return ordinances.filter((ordinance) => ordinance.mpaId === mpaId);
}

export function describeResolvedLegalBasis(resolution: CurrentOrdinanceResolution): string {
  switch (resolution.status) {
    case "resolved":
      return resolution.primaryOrdinance.number || resolution.primaryOrdinance.title;
    case "amended":
      return `${resolution.baseOrdinance.number || resolution.baseOrdinance.title}, as amended by ${resolution.latestInstrument.number || resolution.latestInstrument.title}`;
    case "repealed-no-successor":
      return `${resolution.repealingInstruments.map((item) => item.number || item.title).join(", ")}; repealed with no successor`;
    case "ambiguous":
      return `Ambiguous legal basis: ${resolution.candidates.map((item) => item.number || item.title).join(", ") || "multiple legal histories"}`;
    case "invalid":
      return `Unresolved legal basis: ${resolution.reason}`;
    case "no-active-ordinance":
      return "No active governing ordinance; historical records retained";
  }
}

export function resolveMpaLegalBasis(
  mpaId: string,
  ordinances: Ordinance[],
  relationships: OrdinanceRelationship[],
): { resolution: CurrentOrdinanceResolution; label: string } {
  const resolution = resolveCurrentOrdinanceForMpa(mpaId, ordinances, relationships);
  return { resolution, label: describeResolvedLegalBasis(resolution) };
}

export function summarizeMpaSpatialStructure(mpa: MPA): {
  currentAreaHa?: number;
  activeComponents: number;
  topLevelComponents: number;
  nestedComponents: number;
  establishingSources: string[];
  revisionSources: string[];
} {
  const components = getMpaSpatialComponents(mpa);
  const active = components.filter((component) => component.status !== "retired");
  // Server extent only, and only when it measured exactly the current versions listed here (never an estimate).
  const extent = resolveDisplayedExtent(mpa, { allowEstimate: false });
  return {
    currentAreaHa: extent.kind === "calculated" ? extent.areaHa : undefined,
    activeComponents: active.length,
    topLevelComponents: active.filter((component) => !component.parentComponentId).length,
    nestedComponents: active.filter((component) => Boolean(component.parentComponentId)).length,
    establishingSources: [...new Set(active.map((component) => component.sourceOrdinanceId).filter((id): id is string => Boolean(id)))],
    revisionSources: [...new Set(active.flatMap((component) =>
      (component.boundaryVersions ?? [])
        .filter((version) => version.status === "current" && version.sourceOrdinanceId)
        .map((version) => version.sourceOrdinanceId as string),
    ))],
  };
}

export function getDashboardAggregates(
  mpas: MPA[],
  assessments: EffectivenessAssessment[],
  incidents: Array<{ status?: string | null; priority?: string | null }>,
) {
  const activeMpas = selectActiveMpas(mpas);
  const archivedMpas = selectArchivedMpas(mpas);
  const reviewed = assessments.filter((assessment) => assessment.status === "Reviewed");
  const activeAreas = activeMpas.map(currentMpaAreaHa).filter((area): area is number => area !== undefined);
  const finiteValues = (key: "mangrove" | "seagrass" | "coralReef") =>
    activeMpas.map((mpa) => mpa.ecosystems?.[key]).filter((value): value is number => Number.isFinite(value));
  const sumKnown = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) : undefined;
  const openIncidents = incidents.filter((incident) => incident.status === "Open" || incident.status === "Investigating");
  return {
    totalMpas: mpas.length,
    activeMpas,
    activeCount: activeMpas.length,
    archivedCount: archivedMpas.length,
    pendingCount: mpas.filter((mpa) => mpa.status === "pending" || mpa.status === "review").length,
    activeAreaHa: activeAreas.length ? activeAreas.reduce((sum, value) => sum + value, 0) : undefined,
    ecosystemTotals: {
      mangrove: sumKnown(finiteValues("mangrove")),
      seagrass: sumKnown(finiteValues("seagrass")),
      coralReef: sumKnown(finiteValues("coralReef")),
    },
    reviewedAssessments: reviewed,
    effectivenessAverage: reviewed.length
      ? reviewed.reduce((sum, assessment) => sum + assessment.overall, 0) / reviewed.length
      : undefined,
    openIncidents,
    highPriorityIncidents: openIncidents.filter((incident) => incident.priority === "HIGH" || incident.priority === "CRITICAL"),
  };
}

export function aggregateEcosystemCoverage(mpas: MPA[]) {
  const total = (key: "mangrove" | "seagrass" | "coralReef") => {
    const values = mpas
      .map((mpa) => mpa.ecosystems?.[key])
      .filter((value): value is number => Number.isFinite(value));
    return values.length ? values.reduce((sum, value) => sum + value, 0) : undefined;
  };
  return {
    mangrove: total("mangrove"),
    seagrass: total("seagrass"),
    coralReef: total("coralReef"),
  };
}

export function mpaLegalHistoryRows(mpa: MPA, ordinances: Ordinance[], relationships: OrdinanceRelationship[]) {
  const linked = linkedOrdinancesForMpa(mpa.id, ordinances);
  const legalBasis = resolveMpaLegalBasis(mpa.id, ordinances, relationships);
  return {
    linked,
    legalBasis,
    rows: linked.map((ordinance) => ({
      ordinance,
      currentStatus: currentOrdinanceStatusForMpa(ordinance, ordinances, relationships),
    })),
  };
}
