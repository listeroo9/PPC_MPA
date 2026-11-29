import { useEffect } from "react";
import { ActivityIcon } from "./ds/ActivityIcon";
import { ordinanceRuleCacheKey, useOrdinances } from "../contexts/OrdinanceContext";
import type { LegalResolution, OrdinanceRule } from "../api/ordinances.ts";

interface BackendOrdinanceReadDetailsProps {
  ordinanceId?: string;
  mpaId?: string;
  componentId?: string | null;
  dark?: boolean;
}

const ruleLabels: Record<OrdinanceRule["type"], string> = {
  permitted: "Permitted activities",
  prohibited: "Prohibited activities",
  conditional: "Restrictions / conditions",
  exception: "Exceptions",
  penalty: "Penalties / fines",
  management: "Management rules",
  governance: "Governance rules",
  other: "Other rules",
};

function resolutionLabel(resolution: LegalResolution): string {
  switch (resolution.state) {
    case "current": return "Current";
    case "amended": return "Amended; original remains the governing ordinance";
    case "ambiguous": return "Ambiguous legal state";
    case "repealed": return "Repealed; no successor identified";
    case "replaced": return "Replaced; no current successor identified";
    case "none": return "No active ordinance recorded";
  }
}

export function BackendOrdinanceReadDetails({
  ordinanceId,
  mpaId,
  componentId,
  dark = false,
}: BackendOrdinanceReadDetailsProps) {
  const {
    details,
    detailLoading,
    detailErrors,
    relationships,
    relationshipLoading,
    relationshipErrors,
    rules,
    ruleLoading,
    ruleErrors,
    mpaLegalData,
    resolutionLoading,
    resolutionErrors,
    refreshOrdinance,
    refreshRelationships,
    refreshRules,
    refreshMpaLegalData,
  } = useOrdinances();
  const text = dark ? "text-fg" : "text-fg";
  const secondary = dark ? "text-fg-secondary" : "text-fg-secondary";
  const surface = dark ? "border-line-strong bg-surface" : "border-line bg-surface-raised";
  const currentRuleKey = ordinanceId ? ordinanceRuleCacheKey(ordinanceId, componentId) : "";

  useEffect(() => {
    const controller = new AbortController();
    if (mpaId) {
      void refreshMpaLegalData(mpaId, controller.signal).then(async ({ resolution }) => {
        const currentId = resolution.currentOrdinanceId;
        if (!currentId) return;
        await Promise.allSettled([
          refreshOrdinance(currentId, controller.signal),
          refreshRelationships(currentId, controller.signal),
          refreshRules(currentId, componentId, controller.signal),
        ]);
      }).catch(() => undefined);
    } else if (ordinanceId) {
      void Promise.allSettled([
        refreshOrdinance(ordinanceId, controller.signal),
        refreshRelationships(ordinanceId, controller.signal),
        refreshRules(ordinanceId, componentId, controller.signal),
      ]);
    }
    return () => controller.abort();
  }, [
    componentId,
    mpaId,
    ordinanceId,
    refreshMpaLegalData,
    refreshOrdinance,
    refreshRelationships,
    refreshRules,
  ]);

  if (mpaId) {
    const data = mpaLegalData[mpaId];
    if (resolutionLoading[mpaId] && !data) {
      return <p className={secondary} role="status">Loading backend ordinance associations and legal resolution…</p>;
    }
    if (resolutionErrors[mpaId]) {
      return <p className="text-sm text-danger" role="alert">Backend ordinance data unavailable: {resolutionErrors[mpaId]}</p>;
    }
    if (!data) return null;
    const resolution = data.resolution;
    const currentId = resolution.currentOrdinanceId;
    const current = currentId ? details[currentId] : undefined;
    const currentSummary = currentId ? data.ordinances.find((item) => item.id === currentId) : undefined;
    const amendment = resolution.latestAmendmentContext
      ? data.ordinances.find((item) => item.id === resolution.latestAmendmentContext?.ordinanceId)
      : undefined;
    const key = currentId ? ordinanceRuleCacheKey(currentId, componentId) : "";
    return (
      <section className={`space-y-3 rounded-md border p-3 ${dark ? "border-line-strong" : "border-line"}`} aria-label="Backend ordinance and legal data">
        <div>
          <h3 className={`text-sm font-semibold ${text}`}>Ordinance &amp; legal basis</h3>
          <p className={`text-xs ${secondary}`}>Associations, legal resolution, relationships, and rules are read from the management service.</p>
        </div>
        <p className={`text-sm ${text}`}>{resolutionLabel(resolution)}</p>
        {data.ordinances.length === 0 && <p className={`text-sm ${secondary}`}>No ordinances are associated with this MPA in the backend.</p>}
        {data.ordinances.length > 0 && (
          <div>
            <h4 className={`text-xs font-semibold ${text}`}>Associated legal history</h4>
            <ul className={`mt-1 list-inside list-disc text-xs ${secondary}`}>
              {data.ordinances.map((ordinance) => (
                <li key={ordinance.id}>
                  Ordinance No. {ordinance.number} — {ordinance.title} (recorded status: {ordinance.legalStatus}; lifecycle: {ordinance.lifecycleStatus})
                </li>
              ))}
            </ul>
          </div>
        )}
        {resolution.state === "ambiguous" && (
          <div className={`rounded border p-3 text-sm ${surface}`} role="status">
            <p className={`font-semibold ${text}`}>The backend reports multiple current candidates.</p>
            <ul className={`mt-2 list-inside list-disc ${secondary}`}>
              {resolution.candidateOrdinanceIds.map((id) => {
                const candidate = data.ordinances.find((item) => item.id === id);
                return <li key={id}>{candidate ? `Ordinance No. ${candidate.number} — ${candidate.title}` : `Ordinance details unavailable (${id})`}</li>;
              })}
            </ul>
          </div>
        )}
        {currentId && (
          <div className={`space-y-2 rounded border p-3 ${surface}`}>
            {(detailLoading[currentId] || (resolutionLoading[mpaId] && data)) && (
              <p className={`text-xs ${secondary}`} role="status">Refreshing backend ordinance detail…</p>
            )}
            {detailErrors[currentId] && <p className="text-sm text-danger" role="alert">Ordinance detail unavailable: {detailErrors[currentId]}</p>}
            <p className={`font-semibold ${text}`}>
              {current
                ? `Ordinance No. ${current.number} — ${current.title}`
                : currentSummary
                  ? `Ordinance No. ${currentSummary.number} — ${currentSummary.title}`
                  : `Current ordinance details unavailable (${currentId})`}
            </p>
            {current && (
              <div className={`grid gap-1 text-xs sm:grid-cols-2 ${secondary}`}>
                <p>Issuing body: {current.issuingBody}</p>
                <p>Recorded legal status: {current.legalStatus}</p>
                <p>Administrative lifecycle: {current.lifecycleStatus}</p>
                <p>Date enacted: {current.dateEnacted || "Not recorded"}</p>
                <p>Effectivity date: {current.effectivityDate || "Not recorded"}</p>
                {current.retiredAt && <p>Retired at: {current.retiredAt}</p>}
                {current.retirementReason && <p>Retirement reason: {current.retirementReason}</p>}
                {current.summary && <p className="sm:col-span-2">{current.summary}</p>}
              </div>
            )}
            {resolution.state === "amended" && (
              <p className={`text-xs ${secondary}`}>
                Amendment context: {amendment
                  ? `Ordinance No. ${amendment.number} — ${amendment.title}`
                  : `ordinance details unavailable (${resolution.latestAmendmentContext?.ordinanceId})`}.
                Amendment rules are not merged into the governing ordinance rules.
              </p>
            )}
            {componentId && <p className={`text-xs ${secondary}`}>Rules shown include MPA-wide rules and rules scoped to this exact component only.</p>}
            <RuleList
              cacheKey={key}
              rules={rules[key]}
              loading={ruleLoading[key]}
              error={ruleErrors[key]}
              dark={dark}
            />
            <RelationshipList
              ordinanceId={currentId}
              relationships={relationships[currentId]}
              loading={relationshipLoading[currentId]}
              error={relationshipErrors[currentId]}
              dark={dark}
            />
          </div>
        )}
        {resolution.state !== "ambiguous" && resolution.candidateOrdinanceIds.length > 1 && (
          <p className={`text-xs ${secondary}`} role="status">The backend returned multiple candidates without a current ordinance ID.</p>
        )}
      </section>
    );
  }

  if (!ordinanceId) return null;
  const detail = details[ordinanceId];
  const ordinanceRelationships = relationships[ordinanceId];
  const ordinanceRules = rules[currentRuleKey];
  return (
    <section className="space-y-4" aria-label="Backend ordinance detail">
      {detailLoading[ordinanceId] && <p className={secondary} role="status">Loading ordinance details…</p>}
      {detailErrors[ordinanceId] && <p className="text-sm text-danger" role="alert">Ordinance detail unavailable: {detailErrors[ordinanceId]}</p>}
      {detail && (
        <>
          <div className={`rounded-md border p-3 ${surface}`}>
            <h3 className={`font-semibold ${text}`}>Ordinance No. {detail.number} — {detail.title}</h3>
            <div className={`mt-2 grid gap-1 text-sm sm:grid-cols-2 ${secondary}`}>
              <p>Issuing body: {detail.issuingBody}</p>
              <p>Recorded legal status: {detail.legalStatus}</p>
              <p>Administrative lifecycle: {detail.lifecycleStatus}</p>
              <p>Date enacted: {detail.dateEnacted || "Not recorded"}</p>
              <p>Effectivity date: {detail.effectivityDate || "Not recorded"}</p>
              <p>Summary: {detail.summary || "Not recorded"}</p>
              {detail.retiredAt && <p>Retired at: {detail.retiredAt}</p>}
              {detail.retirementReason && <p>Retirement reason: {detail.retirementReason}</p>}
            </div>
            <h4 className={`mt-3 text-sm font-semibold ${text}`}>Linked MPAs</h4>
            {detail.linkedMpas.length === 0
              ? <p className={`text-sm ${secondary}`}>No MPA association is recorded.</p>
              : <ul className={`list-inside list-disc text-sm ${secondary}`}>
                {detail.linkedMpas.map((link) => (
                  <li key={link.mpa.id}>
                    {link.mpa.name} · {link.relationshipScope}{link.isPrimary ? " · Primary" : ""}
                  </li>
                ))}
              </ul>}
            {detail.linkedMpas.map((link) => {
              const resolution = detail.legalResolution[link.mpa.id];
              return (
                <p key={`resolution-${link.mpa.id}`} className={`mt-1 text-xs ${secondary}`}>
                  Legal resolution for {link.mpa.name}: {resolution ? resolutionLabel(resolution) : "Unavailable"}
                </p>
              );
            })}
          </div>
          <RuleList cacheKey={currentRuleKey} rules={ordinanceRules} loading={ruleLoading[currentRuleKey]} error={ruleErrors[currentRuleKey]} dark={dark} />
          <RelationshipList ordinanceId={ordinanceId} relationships={ordinanceRelationships} loading={relationshipLoading[ordinanceId]} error={relationshipErrors[ordinanceId]} dark={dark} />
        </>
      )}
    </section>
  );
}

function RuleList({
  cacheKey,
  rules,
  loading,
  error,
  dark,
}: {
  cacheKey: string;
  rules?: OrdinanceRule[];
  loading?: boolean;
  error?: string;
  dark: boolean;
}) {
  const text = dark ? "text-fg" : "text-fg";
  const secondary = dark ? "text-fg-secondary" : "text-fg-secondary";
  const [ordinanceId, componentId] = cacheKey.split("::");
  if (loading) return <p className={`text-xs ${secondary}`} role="status">Loading backend ordinance rules…</p>;
  if (error) return <p className="text-xs text-danger" role="alert">Ordinance rules unavailable: {error}</p>;
  if (!rules) return null;
  const visibleRules = componentId && componentId !== "all"
    ? rules.filter((rule) => rule.scopeType === "entire_mpa" || rule.spatialComponentId === componentId)
    : rules;
  return (
    <div>
      <h4 className={`text-sm font-semibold ${text}`}>Rules</h4>
      {visibleRules.length === 0
        ? <p className={`text-xs ${secondary}`}>No rules are recorded for this ordinance and scope.</p>
        : <div className="mt-2 space-y-3">
          {Object.entries(ruleLabels).map(([type, label]) => {
            const group = visibleRules.filter((rule) => rule.type === type);
            if (group.length === 0) return null;
            return (
              <section key={`${ordinanceId}-${type}`}>
                <h5 className={`text-xs font-semibold ${secondary}`}>{label}</h5>
                <ul className="mt-1 space-y-1">
                  {group.map((rule) => (
                    <li key={rule.id} className={`flex items-start gap-3 rounded border p-2 text-xs ${dark ? "border-line-strong bg-surface text-fg-secondary" : "border-line bg-surface text-fg-secondary"}`}>
                      <ActivityIcon iconKey={rule.iconKey} />
                      <div className="min-w-0">
                        {rule.label && rule.label !== rule.description && <p className="font-semibold text-fg">{rule.label}</p>}
                        <p>{rule.description}</p>
                        <p className="mt-1 text-fg-muted">
                          Scope: {rule.scopeType === "entire_mpa"
                            ? rule.scope || "Entire MPA"
                            : rule.component?.name || `Component unavailable (${rule.spatialComponentId})`}
                          {rule.sectionReference ? ` · ${rule.sectionReference.label}` : ""}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>}
    </div>
  );
}

function RelationshipList({
  ordinanceId,
  relationships,
  loading,
  error,
  dark,
}: {
  ordinanceId: string;
  relationships?: ReturnType<typeof useOrdinances>["relationships"][string];
  loading?: boolean;
  error?: string;
  dark: boolean;
}) {
  const text = dark ? "text-fg" : "text-fg";
  const secondary = dark ? "text-fg-secondary" : "text-fg-secondary";
  if (loading) return <p className={`text-xs ${secondary}`} role="status">Loading legal relationships…</p>;
  if (error) return <p className="text-xs text-danger" role="alert">Relationships unavailable: {error}</p>;
  if (!relationships) return null;
  return (
    <div>
      <h4 className={`text-sm font-semibold ${text}`}>Legal relationships</h4>
      {relationships.length === 0
        ? <p className={`text-xs ${secondary}`}>No relationships are recorded.</p>
        : <ul className="mt-2 space-y-1">
          {relationships.map((relationship) => {
            const related = relationship.direction === "outgoing"
              ? relationship.targetOrdinance
              : relationship.sourceOrdinance;
            return (
              <li key={relationship.id} className={`rounded border p-2 text-xs ${dark ? "border-line-strong bg-surface" : "border-line bg-surface"}`}>
                <span className={`font-medium ${text}`}>
                  {relationship.direction === "outgoing" ? "This ordinance" : `Ordinance No. ${related.number}`}
                  {` ${relationship.type} `}
                  {relationship.direction === "outgoing"
                    ? (related.number ? `Ordinance No. ${related.number} — ${related.title}` : `unavailable target (${relationship.targetOrdinance.id})`)
                    : `this ordinance (No. ${relationship.targetOrdinance.number})`}
                </span>
                {relationship.effectiveDate && <p className={secondary}>Effective: {relationship.effectiveDate}</p>}
                {relationship.note && <p className={secondary}>{relationship.note}</p>}
              </li>
            );
          })}
        </ul>}
      <span className="sr-only">Relationships loaded for {ordinanceId}</span>
    </div>
  );
}
