import type { OrdinanceRule, OrdinanceRuleType } from "../api/ordinances.ts";

/**
 * Phase 2E-D: how the linked ordinance's rules are presented, read-only, in the MPA record (sections E–H).
 *
 * Applicability comes only from the schema: a rule has no MPA of its own. It is either Entire-MPA scoped (no component; it applies to
 * the MPA under this ordinance) or scoped to one spatial component, and every component belongs to exactly one MPA. The record loads
 * this MPA's complete component list (every lifecycle status, all pages), so a component-scoped rule applies here exactly when its
 * component is in that list; otherwise it belongs to another MPA linked to the same ordinance and is not listed as applying here.
 * Without a component list the applicability of component rules is unknown and they are shown with that label, never hidden.
 */
export type RecordRuleSection = "permitted" | "prohibited" | "restrictions" | "penalties";

export const RULE_TYPE_LABELS: Record<OrdinanceRuleType, string> = {
  permitted: "Permitted",
  prohibited: "Prohibited",
  conditional: "Condition / restriction",
  exception: "Exception",
  penalty: "Penalty",
  management: "Management rule",
  governance: "Governance rule",
  other: "Other rule",
};

export type RecordRuleScope =
  | { kind: "entire-mpa"; text: string | null }
  | { kind: "component"; name: string; retired: boolean }
  | { kind: "unknown"; componentName: string | null };

export interface RecordRuleView {
  id: string;
  section: RecordRuleSection;
  type: OrdinanceRuleType;
  typeLabel: string;
  /** The recorded label, or null when none was recorded (never invented). */
  label: string | null;
  description: string;
  sectionReference: string | null;
  scope: RecordRuleScope;
  /** Exactly as recorded: the amount string and the currency, or null when no amount was recorded. */
  penalty: { amount: string; currency: string | null } | null;
  /** The recorded icon key: an identifier for `ActivityIcon`, never shown as text. */
  iconKey: string | null;
}

export interface RecordRuleSummary {
  bySection: Record<RecordRuleSection, RecordRuleView[]>;
  /** Rules scoped to components of other MPAs linked to the same ordinance (not listed). */
  otherMpaRuleCount: number;
}

export interface RecordComponentRef {
  id: string;
  name?: string | null;
  componentType?: string | null;
  status?: string | null;
}

export function recordRuleSection(type: OrdinanceRuleType): RecordRuleSection {
  if (type === "permitted") return "permitted";
  if (type === "prohibited") return "prohibited";
  if (type === "penalty") return "penalties";
  return "restrictions";
}

const blankToNull = (value: string | null | undefined) => (value && value.trim() ? value.trim() : null);

/**
 * @param components this MPA's complete component list, or `undefined` when it is not known (applicability then cannot be decided).
 */
export function summarizeRecordRules(rules: readonly OrdinanceRule[], components: readonly RecordComponentRef[] | undefined): RecordRuleSummary {
  const bySection: Record<RecordRuleSection, RecordRuleView[]> = { permitted: [], prohibited: [], restrictions: [], penalties: [] };
  const byId = components ? new Map(components.map((component) => [component.id, component])) : undefined;
  let otherMpaRuleCount = 0;
  for (const rule of rules) {
    let scope: RecordRuleScope;
    if (rule.scopeType === "entire_mpa" || !rule.spatialComponentId) {
      scope = { kind: "entire-mpa", text: blankToNull(rule.scope) };
    } else if (!byId) {
      scope = { kind: "unknown", componentName: blankToNull(rule.component?.name) };
    } else {
      const component = byId.get(rule.spatialComponentId);
      if (!component) {
        otherMpaRuleCount += 1;
        continue;
      }
      scope = {
        kind: "component",
        name: blankToNull(component.name) ?? blankToNull(rule.component?.name) ?? blankToNull(component.componentType) ?? "Unnamed component",
        retired: (component.status ?? rule.component?.status) === "retired",
      };
    }
    const section = recordRuleSection(rule.type);
    bySection[section].push({
      id: rule.id,
      section,
      type: rule.type,
      typeLabel: RULE_TYPE_LABELS[rule.type] ?? rule.type,
      label: blankToNull(rule.label),
      description: rule.description,
      sectionReference: blankToNull(rule.sectionReference?.label),
      scope,
      penalty: blankToNull(rule.penaltyAmount) ? { amount: rule.penaltyAmount!.trim(), currency: blankToNull(rule.penaltyCurrency) } : null,
      iconKey: blankToNull(rule.iconKey),
    });
  }
  return { bySection, otherMpaRuleCount };
}

export function recordRuleScopeLabel(scope: RecordRuleScope): string {
  if (scope.kind === "entire-mpa") return scope.text ? `Entire MPA (${scope.text})` : "Entire MPA";
  if (scope.kind === "component") return `Component: ${scope.name}${scope.retired ? " (retired)" : ""}`;
  return scope.componentName ? `Component: ${scope.componentName} (MPA not confirmed)` : "Component (MPA not confirmed)";
}
