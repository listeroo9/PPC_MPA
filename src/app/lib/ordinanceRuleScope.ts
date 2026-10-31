import type {
  MPA,
  MpaSpatialComponent,
  Ordinance,
  OrdinanceRuleScope,
} from "../data/mockData.ts";
import type { CurrentOrdinanceResolution } from "./ordinanceRelationships.ts";

export type OrdinanceRuleGroup = "permittedActivities" | "prohibitedActivities" | "restrictions" | "penalties";

export interface ScopedOrdinanceRule {
  id: string;
  name?: string;
  offense?: string;
  text?: string;
  description?: string;
  amount?: number;
  iconKey?: string;
  icon?: string;
  scopeType?: "mpa" | "component";
  spatialComponentId?: string;
}

export interface RuleScopeOption {
  id: string;
  label: string;
  status?: MpaSpatialComponent["status"];
}

const ruleFields: Record<OrdinanceRuleGroup, keyof Ordinance> = {
  permittedActivities: "permittedActivities",
  prohibitedActivities: "prohibitedActivities",
  restrictions: "restrictions",
  penalties: "penalties",
};

export function getOrdinanceRuleScope(rule: ScopedOrdinanceRule): OrdinanceRuleScope {
  if (rule.scopeType === "mpa") return { scopeType: "mpa" };
  if (rule.scopeType === "component" || rule.spatialComponentId) {
    return { scopeType: "component", spatialComponentId: rule.spatialComponentId };
  }
  return { scopeType: "mpa" };
}

export function ordinanceRulesForGroup(ordinance: Ordinance, group: OrdinanceRuleGroup): ScopedOrdinanceRule[] {
  const field = ruleFields[group];
  const rules = ordinance[field];
  return Array.isArray(rules) ? rules as ScopedOrdinanceRule[] : [];
}

function componentTitle(component: MpaSpatialComponent): string {
  return component.name?.trim() || component.componentType?.trim() || "Unnamed spatial component";
}

export function getPersistedRuleScopeOptions(mpa?: MPA): RuleScopeOption[] {
  if (!mpa) return [];
  const components = (mpa.spatialComponents || []).filter((component) => component.mpaId === mpa.id);
  const byId = new Map(components.map((component) => [component.id, component]));
  const pathFor = (component: MpaSpatialComponent, seen = new Set<string>()): string => {
    if (seen.has(component.id)) return componentTitle(component);
    seen.add(component.id);
    const parent = component.parentComponentId ? byId.get(component.parentComponentId) : undefined;
    return parent ? `${pathFor(parent, seen)} → ${componentTitle(component)}` : componentTitle(component);
  };
  return components
    .filter((component) => component.status !== "retired")
    .sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id))
    .map((component) => ({ id: component.id, label: pathFor(component), status: component.status }));
}

export function ruleScopeDisplayLabel(rule: ScopedOrdinanceRule, mpa?: MPA): string {
  const scope = getOrdinanceRuleScope(rule);
  if (scope.scopeType === "mpa") return "Entire MPA";
  if (!scope.spatialComponentId || !mpa) return "Referenced spatial component unavailable";
  const components = (mpa.spatialComponents || []).filter((item) => item.mpaId === mpa.id);
  const byId = new Map(components.map((component) => [component.id, component]));
  const component = components.find((item) =>
    item.id === scope.spatialComponentId && item.mpaId === mpa.id,
  );
  if (!component) return "Referenced spatial component unavailable";
  const pathFor = (item: MpaSpatialComponent, seen = new Set<string>()): string => {
    if (seen.has(item.id)) return componentTitle(item);
    seen.add(item.id);
    const parent = item.parentComponentId ? byId.get(item.parentComponentId) : undefined;
    return parent ? `${pathFor(parent, seen)} → ${componentTitle(item)}` : componentTitle(item);
  };
  return `${pathFor(component)}${component.status === "retired" ? " (Retired)" : ""}`;
}

export function validateOrdinanceRuleScope(
  rule: ScopedOrdinanceRule,
  mpa?: MPA,
  options: { allowExistingMissingReference?: boolean } = {},
): string | undefined {
  const scope = getOrdinanceRuleScope(rule);
  if (scope.scopeType === "mpa") return undefined;
  if (!scope.spatialComponentId) return "Select a spatial component for each component-scoped rule.";
  if (!mpa) return "Select a related MPA before assigning rules to a spatial component.";
  const exists = mpa.spatialComponents?.some((component) =>
    component.id === scope.spatialComponentId && component.mpaId === mpa.id,
  );
  if (exists) return undefined;
  if (options.allowExistingMissingReference) return undefined;
  return "Choose a spatial component belonging to the selected MPA.";
}

export function currentRuleOrdinances(
  resolution: CurrentOrdinanceResolution,
  ordinances: Ordinance[],
): Ordinance[] {
  const candidates = resolution.status === "resolved"
    ? [resolution.primaryOrdinance]
    : resolution.status === "amended"
      ? [resolution.baseOrdinance, resolution.latestInstrument]
      : [];
  return candidates.filter((ordinance, index) =>
    candidates.findIndex((candidate) => candidate.id === ordinance.id) === index
    && ordinances.some((saved) => saved.id === ordinance.id && saved.isActive && !saved.isRetired && !saved.isRepealed && !saved.isReplaced),
  );
}

export function scopedRulesForDisplay(
  ordinances: Ordinance[],
  group: OrdinanceRuleGroup,
  mpa: MPA,
  selectedComponentId?: string | null,
): Array<{ ordinance: Ordinance; rule: ScopedOrdinanceRule; scopeLabel: string }> {
  return ordinances.flatMap((ordinance) =>
    ordinanceRulesForGroup(ordinance, group)
      .filter((rule) => {
        const scope = getOrdinanceRuleScope(rule);
        if (scope.scopeType === "mpa") return true;
        if (!selectedComponentId || scope.spatialComponentId !== selectedComponentId) return false;
        const component = mpa.spatialComponents?.find((item) =>
          item.id === selectedComponentId && item.mpaId === mpa.id,
        );
        return Boolean(component && component.status !== "retired");
      })
      .map((rule) => ({ ordinance, rule, scopeLabel: ruleScopeDisplayLabel(rule, mpa) })),
  );
}

export function getScopedRuleCounts(ordinances: Ordinance[], mpa: MPA): number {
  return (["permittedActivities", "prohibitedActivities", "restrictions", "penalties"] as const)
    .flatMap((group) => ordinances.flatMap((ordinance) => ordinanceRulesForGroup(ordinance, group)))
    .filter((rule) => getOrdinanceRuleScope(rule).scopeType === "component")
    .filter((rule) => rule.spatialComponentId && mpa.spatialComponents?.some((component) =>
      component.id === rule.spatialComponentId && component.mpaId === mpa.id && component.status !== "retired",
    )).length;
}

export function ruleScopeBeforeAfter(
  before: ScopedOrdinanceRule,
  after: ScopedOrdinanceRule,
  mpa?: MPA,
): { before: string; after: string } {
  return { before: ruleScopeDisplayLabel(before, mpa), after: ruleScopeDisplayLabel(after, mpa) };
}
