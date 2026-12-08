/**
 * Phase 2B Admin review: labels, current-versus-proposed comparisons and decision-error interpretation for approval requests.
 *
 * Pure functions over the backend's request detail (`proposed_payload`, `previous_snapshot`, `approved_snapshot`). The backend
 * re-validates every proposal at approval time and remains the authority; nothing here decides whether a change is allowed.
 */
import { iconKeyFallbackLabel } from "./activityIconKeys.ts";
import { mpaClassificationDisplayLabel } from "./mpaClassificationStyle.ts";
import { ApiError } from "../api/errors.ts";
import type { ApprovalAction, ApprovalRequestSummary, ApprovalRequestType } from "../api/approvals.ts";

type JsonRecord = Record<string, unknown>;

export function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
}

function asList(value: unknown): JsonRecord[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * The justification shown as the "Request reason" in Admin review. `reason` is the request-level field; an ordinance correction instead
 * carries its required justification inside the proposal as `correction_reason`. The request-level reason wins when both exist, and
 * neither field is ever copied into or overwritten by the other. Existing records keep working because only presentation changes.
 */
export function requestReasonFor(
  reason: string | null | undefined,
  proposedPayload: unknown,
): { text: string; source: "request" | "correction" } | null {
  const requestReason = text(reason);
  if (requestReason) return { text: requestReason, source: "request" };
  const correctionReason = text(asRecord(proposedPayload).correction_reason);
  return correctionReason ? { text: correctionReason, source: "correction" } : null;
}

// --- Labels ------------------------------------------------------------------------------------------------------------

const OPERATION_LABELS: Record<string, string> = {
  "mpa_boundary:update": "Boundary revision",
  "mpa:create": "New MPA",
  "mpa:update": "MPA details update",
  "mpa:archive": "MPA archive",
  "mpa:reactivate": "MPA reactivation",
  "mpa_component:create": "New component",
  "mpa_component:update": "Component update",
  "mpa_component:retire": "Component retirement",
  "mpa_component:reactivate": "Component reactivation",
  "ordinance:create": "New ordinance",
  "ordinance:update": "Ordinance correction",
  "ordinance:amend": "Ordinance amendment",
  "ordinance:replace": "Ordinance replacement",
  "ordinance:repeal": "Ordinance repeal",
};

const TYPE_LABELS: Record<ApprovalRequestType, string> = {
  mpa_boundary: "Boundary",
  mpa: "MPA record",
  mpa_component: "Spatial component",
  ordinance: "Ordinance",
};

const ACTION_LABELS: Record<ApprovalAction, string> = {
  create: "Create",
  update: "Update",
  delete: "Delete",
  archive: "Archive",
  retire: "Retire",
  reactivate: "Reactivate",
  amend: "Amend",
  replace: "Replace",
  repeal: "Repeal",
};

export function operationLabel(requestType: ApprovalRequestType, action: ApprovalAction): string {
  return OPERATION_LABELS[`${requestType}:${action}`] ?? `${TYPE_LABELS[requestType]} ${ACTION_LABELS[action].toLowerCase()} (unsupported)`;
}

export function requestTypeLabel(requestType: ApprovalRequestType): string {
  return TYPE_LABELS[requestType];
}

export function actionLabel(action: ApprovalAction): string {
  return ACTION_LABELS[action];
}

export function requestTitle(request: Pick<ApprovalRequestSummary,
  "requestType" | "action" | "targetComponentName" | "targetMpaName" | "targetOrdinanceId" | "targetOrdinanceNumber" | "proposalLabel">): string {
  if (request.proposalLabel) return request.proposalLabel;
  if (request.requestType === "mpa_boundary") {
    return request.targetComponentName ? `${request.targetComponentName} boundary update` : "Boundary update";
  }
  if (request.requestType === "mpa_component") {
    if (request.action === "create") return `New component in ${request.targetMpaName || "an MPA"}`;
    return request.targetComponentName || "MPA component";
  }
  if (request.requestType === "mpa") return request.targetMpaName || (request.action === "create" ? "New MPA" : "MPA");
  if (request.targetOrdinanceNumber) return `Ordinance ${request.targetOrdinanceNumber}`;
  return request.action === "create" ? "New ordinance" : request.targetOrdinanceId || "Ordinance";
}

// --- Values and field comparisons -------------------------------------------------------------------------------------

export function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "Not recorded";
  if (typeof value === "string") return value.trim() ? value : "Not recorded";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "Not recorded";
  return JSON.stringify(value);
}

function comparable(value: unknown): string {
  if (value === null || value === undefined || (typeof value === "string" && !value.trim())) return "";
  if (typeof value === "number" || (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim()))) {
    return String(Number(value));
  }
  return typeof value === "string" ? value.trim() : JSON.stringify(value);
}

export interface FieldChange {
  field: string;
  label: string;
  current: string;
  proposed: string;
  changed: boolean;
  /** Set for an icon field: the stored keys, so the review can show the pictograms. The texts above never contain a key. */
  icon?: { current: string | null; proposed: string | null };
}

export type FieldLabels = Record<string, string>;
export type NameLookup = (id: string) => string | null | undefined;

function describeId(id: unknown, lookup?: NameLookup): unknown {
  if (typeof id !== "string") return id;
  const name = lookup?.(id);
  return name ? `${name}` : id;
}

/** One row per proposed field, comparing it with the stored base snapshot; `changed` marks real differences. */
export function compareFields(
  current: JsonRecord,
  proposed: JsonRecord,
  labels: FieldLabels,
  options: { ids?: Record<string, NameLookup> } = {},
): FieldChange[] {
  return Object.keys(proposed)
    .filter((field) => field in labels)
    .map((field) => {
      if (field === "icon_key") {
        const icon = { current: text(current[field]), proposed: text(proposed[field]) };
        return {
          field,
          label: labels[field],
          current: iconKeyFallbackLabel(icon.current),
          proposed: iconKeyFallbackLabel(icon.proposed),
          changed: comparable(current[field]) !== comparable(proposed[field]),
          icon,
        };
      }
      const lookup = options.ids?.[field];
      const before = lookup ? describeId(current[field], lookup) : current[field];
      const after = lookup ? describeId(proposed[field], lookup) : proposed[field];
      return {
        field,
        label: labels[field],
        current: formatValue(lookup && current[field] == null ? "None (top level)" : before),
        proposed: formatValue(lookup && proposed[field] == null ? "None (top level)" : after),
        changed: comparable(current[field]) !== comparable(proposed[field]),
      };
    });
}

export const MPA_FIELD_LABELS: FieldLabels = {
  // POL-03: the same terms as the MPA record and metadata forms (labels only; the field keys and values are unchanged).
  name: "MPA Name / Complete Name",
  short_name: "Short Name",
  mpa_type: "MPA Classification",
  sitio: "Sitio",
  barangay: "Location / Area Covered",
  municipality: "Municipality / City",
  province: "Province",
  declared_area_ha: "Declared legal area (ha)",
  location_description: "Additional location description",
  date_established: "Date established",
  public_description: "Public description",
  public_history: "Public history",
};

export const COMPONENT_FIELD_LABELS: FieldLabels = {
  name: "Name",
  component_type: "Component type",
  parent_component_id: "Parent component",
  display_order: "Display order",
  zone_name: "Zone name",
  site_name: "Site name",
  boundary_description: "Boundary description",
};

export const ORDINANCE_FIELD_LABELS: FieldLabels = {
  ordinance_number: "Ordinance number",
  title: "Title",
  issuing_body: "Issuing body",
  summary: "Summary",
  date_enacted: "Date enacted",
  effectivity_date: "Effectivity date",
  source_reference: "Source reference",
};

export const RULE_FIELD_LABELS: FieldLabels = {
  rule_type: "Rule type",
  rule_label: "Label",
  description: "Description",
  scope_type: "Scope",
  scope: "Scope note",
  spatial_component_id: "Component scope",
  icon_key: "Icon",
  penalty_amount: "Penalty amount",
  penalty_currency: "Penalty currency",
};

export const SECTION_FIELD_LABELS: FieldLabels = {
  title: "Title",
  content: "Content",
  category: "Category",
  source_document_id: "Source document",
  source_page: "Source page",
  source_reference: "Source reference",
  verification_status: "Verification",
};

// --- Declared legal area provenance -----------------------------------------------------------------------------------

export interface DeclaredAreaSource {
  justification: string | null;
  sourceOrdinanceId: string | null;
  sourceReference: string | null;
  /** A written reference is only what the requester typed; approval does not verify it. */
  referenceUnverified: boolean;
}

export function declaredAreaSource(payload: unknown): DeclaredAreaSource | null {
  const source = asRecord(payload).declared_area_source;
  if (!source || typeof source !== "object") return null;
  const record = asRecord(source);
  const reference = text(record.source_reference);
  return {
    justification: text(record.justification),
    sourceOrdinanceId: text(record.source_ordinance_id),
    sourceReference: reference,
    referenceUnverified: reference !== null,
  };
}

// --- Operation-specific reviews ---------------------------------------------------------------------------------------

export interface MpaUpdateReview {
  changes: FieldChange[];
  areaSource: DeclaredAreaSource | null;
}

/** The classification row shows the readable label for both values (the comparison itself still uses the stored identifiers). */
function readableClassification(change: FieldChange): FieldChange {
  if (change.field !== "mpa_type") return change;
  const label = (value: string) => (value === "Not recorded" ? value : mpaClassificationDisplayLabel(value));
  return { ...change, current: label(change.current), proposed: label(change.proposed) };
}

export function reviewMpaUpdate(previousSnapshot: unknown, proposedPayload: unknown): MpaUpdateReview {
  const payload = asRecord(proposedPayload);
  return {
    changes: compareFields(asRecord(previousSnapshot), payload, MPA_FIELD_LABELS).map(readableClassification),
    areaSource: declaredAreaSource(payload),
  };
}

export interface ComponentUpdateReview {
  changes: FieldChange[];
  parentChanged: boolean;
  movesToTopLevel: boolean;
  status: string;
}

export function reviewComponentUpdate(previousSnapshot: unknown, proposedPayload: unknown, names?: NameLookup): ComponentUpdateReview {
  const component = asRecord(asRecord(previousSnapshot).component);
  const payload = asRecord(proposedPayload);
  const changes = compareFields(component, payload, COMPONENT_FIELD_LABELS, { ids: { parent_component_id: names ?? (() => null) } });
  const parentChange = changes.find((row) => row.field === "parent_component_id");
  return {
    changes,
    parentChanged: Boolean(parentChange?.changed),
    movesToTopLevel: Boolean(parentChange?.changed) && payload.parent_component_id == null,
    status: formatValue(component.status),
  };
}

export interface ComponentCreateReview {
  rows: Array<{ label: string; value: string }>;
  topLevel: boolean;
  parentStatus: string | null;
}

export function reviewComponentCreate(previousSnapshot: unknown, proposedPayload: unknown, names?: NameLookup): ComponentCreateReview {
  const payload = asRecord(proposedPayload);
  const parent = asRecord(asRecord(previousSnapshot).parent);
  const parentId = text(payload.parent_component_id);
  return {
    rows: Object.entries(COMPONENT_FIELD_LABELS)
      .filter(([field]) => field in payload || field === "parent_component_id")
      .map(([field, label]) => ({
        label,
        value: field === "parent_component_id"
          ? parentId ? formatValue(names?.(parentId) ?? parentId) : "None (top level)"
          : formatValue(payload[field]),
      })),
    topLevel: !parentId,
    parentStatus: parentId ? formatValue(parent.status) : null,
  };
}

export interface ItemChange {
  key: string;
  title: string;
  changes: FieldChange[];
  missing: boolean;
}

export interface AssociationChange {
  key: string;
  summary: string;
}

export interface OrdinanceCorrectionReview {
  reason: string | null;
  sourceDocument: { id: string; label: string; verification: string } | null;
  sourceReference: string | null;
  metadata: FieldChange[];
  rules: ItemChange[];
  sections: ItemChange[];
  associations: AssociationChange[];
  currentLinks: string[];
  relationships: string[];
}

function rowsById(rows: JsonRecord[], key: string): Map<string, JsonRecord> {
  return new Map(rows.map((row) => [String(row[key]), row]));
}

export function reviewOrdinanceCorrection(previousSnapshot: unknown, proposedPayload: unknown, mpaNames?: NameLookup): OrdinanceCorrectionReview {
  const previous = asRecord(previousSnapshot);
  const payload = asRecord(proposedPayload);
  const ordinance = asRecord(previous.ordinance);
  const rules = rowsById(asList(previous.rules), "rule_id");
  const sections = rowsById(asList(previous.sections), "section_id");
  const documents = rowsById(asList(previous.source_documents), "source_document_id");
  const mpa = (id: unknown) => (typeof id === "string" ? mpaNames?.(id) || id : formatValue(id));
  const documentId = text(payload.source_document_id);
  const document = documentId ? documents.get(documentId) : undefined;
  return {
    reason: text(payload.correction_reason),
    sourceDocument: documentId ? {
      id: documentId,
      label: text(document?.file_name) ?? documentId,
      verification: document ? formatValue(document.verification_status) : "Not found in the current record",
    } : null,
    sourceReference: text(payload.source_reference),
    metadata: compareFields(ordinance, asRecord(payload.metadata), ORDINANCE_FIELD_LABELS),
    rules: asList(payload.rules).map((item) => {
      const current = rules.get(String(item.rule_id));
      return {
        key: String(item.rule_id),
        title: text(current?.rule_label) ?? `Rule ${String(item.rule_id)}`,
        changes: compareFields(current ?? {}, item, RULE_FIELD_LABELS),
        missing: !current,
      };
    }),
    sections: asList(payload.sections).map((item) => {
      const current = sections.get(String(item.section_id));
      return {
        key: String(item.section_id),
        title: text(current?.section_label) ?? `Section ${String(item.section_id)}`,
        changes: compareFields(current ?? {}, item, SECTION_FIELD_LABELS),
        missing: !current,
      };
    }),
    associations: asList(payload.mpa_associations).map((item, index) => {
      const scope = text(item.relationship_scope);
      const primary = item.is_primary === true ? ", primary" : item.is_primary === false ? ", not primary" : "";
      const summary = item.action === "add"
        ? `Add link to ${mpa(item.mpa_id)}${scope ? ` (${scope}${primary})` : primary ? ` (${primary.slice(2)})` : ""}`
        : item.action === "remove"
          ? `Remove link to ${mpa(item.mpa_id)}`
          : item.action === "replace"
            ? `Replace link to ${mpa(item.mpa_id)} with ${mpa(item.replacement_mpa_id)}${scope ? ` (${scope}${primary})` : ""}`
            : `Update link to ${mpa(item.mpa_id)}${scope ? `: scope ${scope}` : ""}${primary}`;
      return { key: `${index}-${String(item.mpa_id)}`, summary };
    }),
    currentLinks: asList(previous.mpa_links).map((link) =>
      `${mpa(link.mpa_id)} (${formatValue(link.relationship_scope)}${link.is_primary ? ", primary" : ""})`),
    relationships: asList(previous.relationships).map((row) =>
      `${formatValue(row.relationship_type)}: ${row.source_ordinance_id === ordinance.ordinance_id ? "this ordinance → other" : "other → this ordinance"}`
      + (row.effective_date ? ` (effective ${String(row.effective_date)})` : "")),
  };
}

export interface OrdinanceCreateReview {
  metadata: Array<{ label: string; value: string }>;
  dates: string[];
  associations: string[];
  sections: Array<{ key: string; label: string; title: string | null; content: string }>;
  rules: Array<{ key: string; label: string; type: string; description: string; scope: string; section: string | null; iconKey: string | null }>;
  distinctInstrumentConfirmed: boolean;
}

export function reviewOrdinanceCreate(proposedPayload: unknown, mpaNames?: NameLookup): OrdinanceCreateReview {
  const payload = asRecord(proposedPayload);
  const metadata = asRecord(payload.metadata);
  const mpa = (id: unknown) => (typeof id === "string" ? mpaNames?.(id) || id : formatValue(id));
  return {
    metadata: Object.entries(ORDINANCE_FIELD_LABELS)
      .filter(([field]) => field in metadata)
      .map(([field, label]) => ({ label, value: formatValue(metadata[field]) })),
    dates: asList(payload.date_roles).map((row) => `${formatValue(row.date_role)}: ${formatValue(row.date_value)}`),
    associations: asList(payload.mpa_associations).map((row) =>
      `${mpa(row.mpa_id)} (${formatValue(row.relationship_scope)}${row.is_primary ? ", primary" : ""})`),
    sections: asList(payload.sections).map((row, index) => ({
      key: String(row.client_key ?? index),
      label: formatValue(row.section_label),
      title: text(row.title),
      content: formatValue(row.content),
    })),
    rules: asList(payload.rules).map((row, index) => ({
      key: String(index),
      label: formatValue(row.rule_label),
      type: formatValue(row.rule_type),
      description: formatValue(row.description),
      scope: row.scope_type === "component" ? `Component ${formatValue(row.spatial_component_id)}` : "Entire MPA",
      section: text(row.section_key),
      iconKey: text(row.icon_key),
    })),
    distinctInstrumentConfirmed: payload.confirm_distinct_instrument === true,
  };
}

export interface ProposedComponent {
  key: string;
  name: string;
  type: string;
  depth: number;
  parentKey: string | null;
  declaredAreaHa: string | null;
  geometry: unknown;
  /** The proposal's own `coordinate_source` (original text and survey notes), when one was supplied. */
  coordinateSource: Record<string, unknown> | null;
}

export interface MpaCreateReview {
  mpa: Array<{ label: string; value: string }>;
  ordinance: { mode: "existing" | "new"; existingOrdinanceId: string | null; rows: Array<{ label: string; value: string }>; distinctInstrumentConfirmed: boolean };
  dates: string[];
  components: ProposedComponent[];
  ecosystems: string[];
  rules: string[];
  /** The icon key of each entry of `rules`, in the same order. */
  ruleIcons: Array<string | null>;
  distinctMpaConfirmed: boolean;
}

/** Components ordered as a hierarchy (parents before children, depth for indentation). */
export function componentHierarchy(components: JsonRecord[]): ProposedComponent[] {
  const byParent = new Map<string | null, JsonRecord[]>();
  const keys = new Set(components.map((row) => String(row.client_key)));
  for (const row of components) {
    const parent = text(row.parent_client_key);
    const bucket = parent && keys.has(parent) ? parent : null;
    byParent.set(bucket, [...(byParent.get(bucket) ?? []), row]);
  }
  const ordered: ProposedComponent[] = [];
  const visit = (parent: string | null, depth: number, seen: Set<string>) => {
    const children = [...(byParent.get(parent) ?? [])].sort((a, b) => Number(a.display_order ?? 0) - Number(b.display_order ?? 0));
    for (const row of children) {
      const key = String(row.client_key);
      if (seen.has(key)) continue;
      seen.add(key);
      ordered.push({
        key,
        name: formatValue(row.name),
        type: formatValue(row.component_type),
        depth,
        parentKey: text(row.parent_client_key),
        declaredAreaHa: text(row.declared_area_ha) ?? (typeof row.declared_area_ha === "number" ? String(row.declared_area_ha) : null),
        geometry: row.geometry ?? null,
        coordinateSource: row.coordinate_source && typeof row.coordinate_source === "object" && !Array.isArray(row.coordinate_source)
          ? row.coordinate_source as Record<string, unknown>
          : null,
      });
      visit(key, depth + 1, seen);
    }
  };
  visit(null, 0, new Set());
  return ordered;
}

export function reviewMpaCreate(proposedPayload: unknown): MpaCreateReview {
  const payload = asRecord(proposedPayload);
  const mpa = asRecord(payload.mpa);
  const ordinance = asRecord(payload.ordinance);
  const existing = text(ordinance.existing_ordinance_id);
  return {
    mpa: Object.entries(MPA_FIELD_LABELS)
      .filter(([field]) => field in mpa)
      .map(([field, label]) => ({ label, value: field === "mpa_type" && text(mpa[field]) ? mpaClassificationDisplayLabel(text(mpa[field])) : formatValue(mpa[field]) })),
    ordinance: {
      mode: existing ? "existing" : "new",
      existingOrdinanceId: existing,
      rows: [
        ["ordinance_number", "Ordinance number"],
        ["title", "Title"],
        ["issuing_body", "Issuing body"],
        ["summary", "Summary"],
        ["date_enacted", "Enacted date"],
        ["effectivity_date", "Effectivity date"],
        ["source_reference", "Source reference"],
      ].filter(([field]) => field in ordinance).map(([field, label]) => ({ label, value: formatValue(ordinance[field]) })),
      distinctInstrumentConfirmed: ordinance.confirm_distinct_instrument === true,
    },
    dates: [["adoption_date", "Adoption"], ["approval_date", "Approval"]]
      .filter(([field]) => text(payload[field]))
      .map(([field, label]) => `${label}: ${String(payload[field])}`),
    components: componentHierarchy(asList(payload.components)),
    ecosystems: asList(payload.ecosystems).map((row) =>
      `${formatValue(row.ecosystem_type)}${row.area_value != null ? ` · ${formatValue(row.area_value)} ${formatValue(row.area_unit ?? "hectares")}` : ""}`),
    rules: asList(payload.rules).map((row) => `${formatValue(row.rule_type)}: ${formatValue(row.rule_label)}`),
    ruleIcons: asList(payload.rules).map((row) => text(row.icon_key)),
    distinctMpaConfirmed: payload.confirm_distinct_mpa === true,
  };
}

// --- Public visibility (advisory preview; the server decides) -------------------------------------------------------

/**
 * Whether approving this request could remove its MPA from the public map under the existing publication rule (every active top-level
 * component needs a published boundary). Advisory only: the server evaluates the actual before/after state at decision time.
 */
export function mayHideFromPublicMap(request: { requestType: ApprovalRequestType; action: ApprovalAction; previousSnapshot: unknown; proposedPayload: unknown }): boolean {
  const payload = asRecord(request.proposedPayload);
  const previous = asRecord(request.previousSnapshot);
  if (request.requestType !== "mpa_component") return false;
  if (request.action === "create") return !text(payload.parent_component_id);
  if (request.action === "update") {
    return "parent_component_id" in payload && payload.parent_component_id == null && asRecord(previous.component).parent_component_id != null;
  }
  if (request.action === "reactivate") return previous.parent_component_id == null;
  // Retiring a top-level component hides the MPA when it is the last active one (the server decides).
  if (request.action === "retire") return previous.parent_component_id == null;
  return false;
}

// --- Decision errors ----------------------------------------------------------------------------------------------------

export type DecisionProblem =
  | { kind: "visibility"; mpaId: string; mpaName: string | null; message: string }
  | { kind: "legalImpact"; confirmation: string; impacts: string[]; reassessed: boolean; message: string }
  | { kind: "acknowledgementUnexpected"; message: string }
  | { kind: "stale"; changedFields: string[]; message: string }
  | { kind: "revalidation"; issues: string[]; message: string }
  | { kind: "finalized"; message: string }
  | { kind: "forbidden"; message: string }
  | { kind: "notFound"; message: string }
  | { kind: "invalid"; issues: string[]; message: string }
  | { kind: "other"; message: string };

interface IssueBody { code?: unknown; detail?: unknown; context?: unknown }

function issueMessages(issues: IssueBody[]): string[] {
  return issues.flatMap((issue) => {
    const context = asRecord(issue.context);
    const nested = Array.isArray(context.issues) ? (context.issues as IssueBody[]) : [];
    return [text(issue.detail) ?? formatValue(issue.code), ...nested.map((item) => text(item.detail) ?? formatValue(item.code))];
  });
}

export function classifyDecisionError(error: unknown): DecisionProblem {
  if (!(error instanceof ApiError)) {
    return { kind: "other", message: error instanceof Error ? error.message : "The backend could not process this decision." };
  }
  const body = asRecord(error.details);
  const issues = Array.isArray(body.issues) ? (body.issues as IssueBody[]) : [];
  const first = issues[0] ?? {};
  const context = asRecord(first.context);
  const code = String(first.code ?? body.code ?? "");
  if (error.status === 403) return { kind: "forbidden", message: "The backend denied this decision. Your current Admin permission may have changed." };
  if (error.status === 404) return { kind: "notFound", message: "This request no longer exists. The queue has been refreshed." };
  if (code === "unacknowledged_public_visibility_conflict" && typeof context.mpa_id === "string") {
    return {
      kind: "visibility",
      mpaId: context.mpa_id,
      mpaName: typeof context.mpa_name === "string" ? context.mpa_name : null,
      message: text(first.detail) ?? "Approving this request removes an MPA from the public map.",
    };
  }
  if (code === "legal_impact_confirmation_required" && typeof context.confirmation === "string") {
    const impacts = Array.isArray(context.impacts) ? context.impacts : [];
    return {
      kind: "legalImpact",
      confirmation: context.confirmation,
      impacts: impacts.map((item) => text(asRecord(item).summary)).filter((value): value is string => Boolean(value)),
      reassessed: context.reassessed === true,
      message: context.reassessed === true
        ? "The legal-standing impact changed since it was assessed, so nothing was approved. Review the current impact below."
        : "Approving this correction changes calculated legal standing. Review the current impact below.",
    };
  }
  if (code === "public_visibility_acknowledgement_unexpected") {
    return {
      kind: "acknowledgementUnexpected",
      message: "The public map impact changed since you confirmed it, so nothing was approved. Review the request again.",
    };
  }
  if (code.startsWith("stale_")) {
    return {
      kind: "stale",
      changedFields: Array.isArray(context.changed_fields) ? context.changed_fields.map(String) : [],
      message: "The official record changed after this proposal was submitted, so it cannot be approved as submitted. Reject it and ask for a new proposal based on the current record.",
    };
  }
  if (code === "proposal_revalidation_conflict") {
    return { kind: "revalidation", issues: issueMessages(issues), message: "The proposal no longer passes validation against the current rules and cannot be approved." };
  }
  if (body.code === "approval_request_finalized") {
    return { kind: "finalized", message: "This request was already decided by another reviewer. The queue has been refreshed." };
  }
  if (error.status === 400 || error.status === 409) {
    return { kind: "invalid", issues: issueMessages(issues), message: error.message || "The backend refused this decision." };
  }
  return { kind: "other", message: error.message };
}
