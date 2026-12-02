import { useEffect, useMemo } from "react";
import type { OrdinanceDetail, OrdinanceRule } from "../api/ordinances.ts";
import { ordinanceRuleCacheKey, useOrdinances } from "../contexts/OrdinanceContext";
import { useSpatial } from "../contexts/SpatialContext";
import type { Ordinance } from "../data/mockData";
import { hasValidPublishedPolygon } from "../lib/publicOrdinanceView";
import { recordedLegalDates, singleRecordedDate } from "../lib/ordinanceLegalDates.ts";
import { OrdinanceRecordDetails } from "./OrdinanceRecordEditor";

export function OrdinanceDetailsPresentation({ ordinanceId }: { ordinanceId: string }) {
  const {
    details,
    detailLoading,
    detailErrors,
    rules,
    ruleLoading,
    ruleErrors,
    relationships,
    refreshOrdinance,
    refreshRelationships,
    refreshRules,
  } = useOrdinances();
  const { spatialMpas, componentLoading, componentErrors } = useSpatial();
  const detail = details[ordinanceId];
  const rulesKey = ordinanceRuleCacheKey(ordinanceId);
  const ordinanceRules = rules[rulesKey];

  useEffect(() => {
    const controller = new AbortController();
    void Promise.allSettled([
      refreshOrdinance(ordinanceId, controller.signal),
      refreshRelationships(ordinanceId, controller.signal),
      refreshRules(ordinanceId, undefined, controller.signal),
    ]);
    return () => controller.abort();
  }, [ordinanceId, refreshOrdinance, refreshRelationships, refreshRules]);

  const linkedMpaRefs = detail?.linkedMpas ?? [];
  const linkedMpa = useMemo(() => {
    for (const { mpa } of linkedMpaRefs) {
      const match = spatialMpas.find((candidate) => candidate.id === mpa.id);
      if (match) return match;
    }
    return undefined;
  }, [linkedMpaRefs, spatialMpas]);
  const boundaryMpa = linkedMpa
    && linkedMpa.status === "active"
    && !linkedMpa.archived
    && !linkedMpa.archivedAt
    && hasValidPublishedPolygon(linkedMpa)
    ? linkedMpa
    : undefined;
  const linkedMpaName = linkedMpaRefs.map(({ mpa }) => mpa.name).join(", ");
  const historicalOrdinance = useMemo(
    () => detail && asHistoricalOrdinance(detail, ordinanceRules ?? []),
    [detail, ordinanceRules],
  );
  const detailError = detailErrors[ordinanceId];
  const rulesError = ruleErrors[rulesKey];
  const waitingForRules = Boolean(detail && ruleLoading[rulesKey] && !ordinanceRules && !rulesError);

  return (
    <div data-testid="ordinance-details-content">
      {detailLoading[ordinanceId] && !detail && <p className="p-5 text-sm text-fg-secondary" role="status">Loading ordinance details…</p>}
      {detailError && <p className="m-5 rounded border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert">Ordinance details could not be loaded: {detailError}</p>}
      {waitingForRules && <p className="p-5 text-sm text-fg-secondary" role="status">Loading ordinance rules…</p>}
      {rulesError && <p className="m-5 rounded border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert">Ordinance rules could not be loaded: {rulesError}</p>}
      {historicalOrdinance && ordinanceRules && !rulesError && (
        <OrdinanceRecordDetails
          ordinance={historicalOrdinance}
          linkedMpa={linkedMpa}
          boundaryMpa={boundaryMpa}
          linkedMpaName={linkedMpaName}
          ordinances={[historicalOrdinance]}
          relationships={[]}
          legalRelationships={relationships[ordinanceId] ?? []}
          showLegalHistory={false}
          showRuleScope={false}
          showMissingRuleNames={false}
          boundaryHeading="G. Linked MPA Boundary"
        />
      )}
      {detail && !linkedMpa && linkedMpaRefs.length > 0 && linkedMpaRefs.some(({ mpa }) => componentLoading[mpa.id]) && (
        <p className="m-5 text-sm text-fg-secondary" role="status">Loading linked MPA boundary…</p>
      )}
      {detail && !linkedMpa && linkedMpaRefs.some(({ mpa }) => componentErrors[mpa.id]) && (
        <p className="m-5 rounded border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert">
          Linked MPA boundary could not be loaded: {linkedMpaRefs.map(({ mpa }) => componentErrors[mpa.id]).filter(Boolean).join(" ")}
        </p>
      )}
    </div>
  );
}

export function asHistoricalOrdinance(detail: OrdinanceDetail, rules: OrdinanceRule[]): Ordinance {
  const mapRules = (type: OrdinanceRule["type"]) => rules
    .filter((rule) => rule.type === type)
    .map((rule) => ({
      id: rule.id,
      name: rule.label ?? "",
      offense: rule.label ?? undefined,
      text: rule.label ?? "",
      description: rule.description,
      iconKey: rule.iconKey ?? undefined,
      amount: rule.penaltyAmount === null ? undefined : Number(rule.penaltyAmount),
      penaltyCurrency: rule.penaltyCurrency ?? undefined,
      scopeType: rule.scopeType === "component" ? "component" as const : "mpa" as const,
      spatialComponentId: rule.spatialComponentId ?? undefined,
    }));

  return {
    id: detail.id,
    number: detail.number,
    title: detail.title,
    dateEnacted: detail.dateEnacted ?? "",
    // Stored role rows, including historical role names; differing recorded values are kept apart (no single date is chosen).
    adoptionDate: singleRecordedDate(recordedLegalDates(detail.dateRoles, "adoption")),
    approvalDate: singleRecordedDate(recordedLegalDates(detail.dateRoles, "approval")),
    recordedAdoptionDates: recordedLegalDates(detail.dateRoles, "adoption"),
    recordedApprovalDates: recordedLegalDates(detail.dateRoles, "approval"),
    effectivity: detail.effectivityDate ?? "",
    mpaId: detail.linkedMpas.find(({ isPrimary }) => isPrimary)?.mpa.id,
    sourceReference: detail.sourceReference ?? undefined,
    issuingBody: detail.issuingBody,
    legalStatus: detail.legalStatus,
    summary: detail.summary ?? "",
    isActive: detail.legalStatus === "active" || detail.legalStatus === "amended",
    isAmended: detail.legalStatus === "amended",
    isRepealed: detail.legalStatus === "repealed",
    isReplaced: detail.legalStatus === "replaced",
    permittedActivities: mapRules("permitted"),
    prohibitedActivities: mapRules("prohibited"),
    restrictions: mapRules("conditional"),
    penalties: mapRules("penalty"),
  };
}
