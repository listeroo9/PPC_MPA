import { api, apiBaseUrl } from "./client.ts";
import { ApiError } from "./errors.ts";

export type OrdinanceLegalStatus = "active" | "amended" | "replaced" | "repealed";
export type OrdinanceLifecycleStatus = "active" | "retired";
export type OrdinanceRelationshipType = "amends" | "replaces" | "repeals" | "references";
/**
 * Derived legal effect of recorded amend/replace/repeal relationships as of a date. `no_effect` means no effective event is
 * recorded; it does not assert the ordinance is in force. This is separate from the RECORDED legal status and from each MPA's
 * standing (`legalResolution`), and from the administrative lifecycle status.
 */
export type OrdinanceLegalEffectState = "no_effect" | "amended" | "replaced" | "repealed" | "ambiguous";
export type OrdinanceLegalEffectFilter = OrdinanceLegalEffectState | "scheduled";
/** Where the relationships behind an amended/replaced/repealed effect are effective, relative to the ordinance's own linked MPAs. */
export type OrdinanceEffectMpaScope = "all_linked_mpas" | "some_linked_mpas" | "no_linked_mpa" | "unlinked";
const EFFECT_MPA_SCOPES: OrdinanceEffectMpaScope[] = ["all_linked_mpas", "some_linked_mpas", "no_linked_mpa", "unlinked"];
const LEGAL_EFFECT_STATES: OrdinanceLegalEffectState[] = ["no_effect", "amended", "replaced", "repealed", "ambiguous"];
export type OrdinanceRuleType =
  | "permitted"
  | "prohibited"
  | "conditional"
  | "exception"
  | "penalty"
  | "management"
  | "governance"
  | "other";

export interface OrdinanceLegalEffectItemDto {
  relationship_id: string | null;
  relationship_type: OrdinanceRelationshipType;
  direction: "incoming" | "outgoing";
  status: "effective" | "scheduled";
  effective_date: string | null;
  other_ordinance: { ordinance_id: string; ordinance_number: string; title: string };
}

export interface OrdinanceLegalEffectDto {
  state: OrdinanceLegalEffectState;
  as_of: string;
  ambiguity_reason: string | null;
  scheduled_incoming_count: number;
  next_transition_date: string | null;
  recorded_status: string | null;
  recorded_status_consistent: boolean | null;
  /** List only; null when the state has no effect or the server did not compute it. */
  mpa_scope?: OrdinanceEffectMpaScope | null;
  linked_mpa_count?: number | null;
  /** Detail only. */
  effects?: OrdinanceLegalEffectItemDto[];
}

export interface MpaLegalStandingDto {
  mpa_id: string;
  mpa_name: string;
  relationship_scope: string;
  is_primary: boolean;
  state: LegalResolutionState;
  is_current_ordinance: boolean;
  current_ordinance: { ordinance_id: string; ordinance_number: string; title: string } | null;
  ambiguity_reason: string | null;
  scheduled_count: number;
}

export interface OrdinanceSummaryDto {
  ordinance_id: string;
  ordinance_number: string;
  title: string;
  issuing_body: string;
  legal_status: OrdinanceLegalStatus;
  lifecycle_status: OrdinanceLifecycleStatus;
  date_enacted: string | null;
  effectivity_date: string | null;
  /** Additive; absent from older responses. */
  legal_effect?: OrdinanceLegalEffectDto | null;
}

export interface OrdinanceMpaReferenceDto {
  mpa_id: string;
  name: string;
  status: string;
  archived_at: string | null;
}

export interface OrdinanceMpaLinkDto {
  mpa: OrdinanceMpaReferenceDto;
  relationship_scope: string;
  is_primary: boolean;
}

export type LegalResolutionState = "current" | "amended" | "ambiguous" | "repealed" | "replaced" | "none";

export interface LegalResolutionDto {
  state: LegalResolutionState;
  current_ordinance_id: string | null;
  latest_amendment_context: {
    ordinance_id: string;
    relationship_id: string;
  } | null;
  candidate_ordinance_ids: string[];
}

export interface OrdinanceDetailDto extends OrdinanceSummaryDto {
  summary: string | null;
  source_reference?: string | null;
  retired_at: string | null;
  retirement_reason: string | null;
  created_at: string;
  updated_at: string;
  linked_mpas: OrdinanceMpaLinkDto[];
  date_roles?: Array<{ date_role: string; date_value: string }>;
  relationship_summary: {
    incoming: number;
    outgoing: number;
  };
  legal_resolution: Record<string, LegalResolutionDto>;
  mpa_legal_standing?: MpaLegalStandingDto[];
}

export interface OrdinanceRelationshipDto {
  relationship_id: string;
  direction: "incoming" | "outgoing";
  relationship_type: OrdinanceRelationshipType;
  source_ordinance: {
    ordinance_id: string;
    ordinance_number: string;
    title: string;
  };
  target_ordinance: {
    ordinance_id: string;
    ordinance_number: string;
    title: string;
  };
  effective_date: string | null;
  note: string | null;
}

export interface OrdinanceRuleDto {
  rule_id: string;
  rule_type: OrdinanceRuleType;
  rule_label: string | null;
  description: string;
  scope_type: "entire_mpa" | "component";
  scope: string | null;
  spatial_component_id: string | null;
  component: {
    component_id: string;
    name: string;
    status: string;
  } | null;
  icon_key: string | null;
  penalty_amount: string | null;
  penalty_currency: string | null;
  section_reference: {
    section_id: string;
    section_label: string;
  } | null;
}

export interface OrdinanceLegalEffectItem {
  relationshipId: string | null;
  type: OrdinanceRelationshipType;
  direction: "incoming" | "outgoing";
  status: "effective" | "scheduled";
  effectiveDate: string | null;
  otherOrdinance: { id: string; number: string; title: string };
}

export interface OrdinanceLegalEffect {
  state: OrdinanceLegalEffectState;
  asOf: string;
  ambiguityReason: string | null;
  scheduledIncomingCount: number;
  nextTransitionDate: string | null;
  recordedStatus: string | null;
  /** True when the recorded status agrees with the derived effect, false when it differs, null when it cannot be compared. */
  recordedStatusConsistent: boolean | null;
  /**
   * Where the relationships behind this effect are effective: in all, some or none of the ordinance's linked MPAs, or "unlinked"
   * when it has no MPA. The effect is a fact about recorded relationships, never a universal status; MPA standing is the resolver's.
   */
  mpaScope: OrdinanceEffectMpaScope | null;
  linkedMpaCount: number | null;
  /** Detail only. */
  effects: OrdinanceLegalEffectItem[];
}

export interface MpaLegalStanding {
  mpaId: string;
  mpaName: string;
  relationshipScope: string;
  isPrimary: boolean;
  state: LegalResolutionState;
  isCurrentOrdinance: boolean;
  currentOrdinance: { id: string; number: string; title: string } | null;
  ambiguityReason: string | null;
  scheduledCount: number;
}

export interface OrdinanceSummary {
  id: string;
  number: string;
  title: string;
  issuingBody: string;
  /** RECORDED status as stored on the ordinance. Not maintained from relationships; see `legalEffect`. */
  legalStatus: OrdinanceLegalStatus;
  lifecycleStatus: OrdinanceLifecycleStatus;
  dateEnacted: string | null;
  effectivityDate: string | null;
  /** Derived effect of amendments, replacements and repeals. Undefined when the server did not send it. */
  legalEffect?: OrdinanceLegalEffect;
}

export interface OrdinanceMpaReference {
  id: string;
  name: string;
  status: string;
  archivedAt: string | null;
}

export interface OrdinanceMpaLink {
  mpa: OrdinanceMpaReference;
  relationshipScope: string;
  isPrimary: boolean;
}

export interface LegalResolution {
  state: LegalResolutionState;
  currentOrdinanceId: string | null;
  latestAmendmentContext: {
    ordinanceId: string;
    relationshipId: string;
  } | null;
  candidateOrdinanceIds: string[];
}

export interface OrdinanceDetail extends OrdinanceSummary {
  summary: string | null;
  sourceReference: string | null;
  retiredAt: string | null;
  retirementReason: string | null;
  createdAt: string;
  updatedAt: string;
  linkedMpas: OrdinanceMpaLink[];
  dateRoles?: Array<{ role: string; value: string }>;
  relationshipSummary: {
    incoming: number;
    outgoing: number;
  };
  legalResolution: Record<string, LegalResolution>;
  /** Each linked MPA's standing with the context to read it (empty without MPA links). */
  mpaLegalStanding: MpaLegalStanding[];
}

export interface OrdinanceRelationship {
  id: string;
  direction: "incoming" | "outgoing";
  type: OrdinanceRelationshipType;
  sourceOrdinance: {
    id: string;
    number: string;
    title: string;
  };
  targetOrdinance: {
    id: string;
    number: string;
    title: string;
  };
  effectiveDate: string | null;
  note: string | null;
}

export interface OrdinanceRule {
  id: string;
  type: OrdinanceRuleType;
  label: string | null;
  description: string;
  scopeType: "entire_mpa" | "component";
  scope: string | null;
  spatialComponentId: string | null;
  component: {
    id: string;
    name: string;
    status: string;
  } | null;
  iconKey: string | null;
  penaltyAmount: string | null;
  penaltyCurrency: string | null;
  sectionReference: {
    id: string;
    label: string;
  } | null;
}

export interface OrdinanceWriteInput {
  number: string;
  title: string;
  issuingBody: string;
  legalStatus?: OrdinanceLegalStatus;
  summary?: string | null;
  dateEnacted?: string | null;
  effectivityDate?: string | null;
  sourceReference?: string | null;
}

export interface OrdinanceAssociationWriteInput {
  mpaId: string;
  relationshipScope: string;
  isPrimary?: boolean;
}

export interface OrdinanceRuleWriteInput {
  type: OrdinanceRuleType;
  label?: string | null;
  description: string;
  scopeType: "entire_mpa" | "component";
  scope?: string | null;
  spatialComponentId?: string | null;
  sectionId?: string | null;
  iconKey?: string | null;
  penaltyAmount?: string | number | null;
  penaltyCurrency?: string | null;
}

export interface OrdinanceAggregateInput {
  metadata: OrdinanceWriteInput;
  mpaAssociations?: Array<{ mpaId: string; relationshipScope: string; isPrimary: boolean }>;
  dateRoles?: Array<{ role: "adoption" | "approval"; value: string }>;
  rules?: Array<{
    type: OrdinanceRuleType;
    label: string;
    description: string;
    scopeType: "entire_mpa" | "component";
    scope?: string | null;
    spatialComponentId?: string | null;
    iconKey?: string | null;
    penaltyAmount?: string | number | null;
    penaltyCurrency?: string | null;
  }>;
  effectiveDate?: string | null;
  relationshipNote?: string | null;
}

export interface OrdinanceCorrectionInput {
  correctionReason: string;
  sourceReference: string;
  /** A verified source document of this ordinance (alternative or addition to the written reference). */
  sourceDocumentId?: string | null;
  /** UX-11B: the server's fingerprint for the legal-standing impact the user confirmed (sent only after confirming it). */
  legalImpactConfirmation?: string;
  metadata?: Partial<OrdinanceWriteInput>;
  rules?: Array<{
    ruleId: string;
    label?: string | null;
    description?: string;
    scopeType?: "entire_mpa" | "component";
    scope?: string | null;
    spatialComponentId?: string | null;
    iconKey?: string | null;
    penaltyAmount?: string | number | null;
    penaltyCurrency?: string | null;
  }>;
  mpaAssociations?: Array<
    | { action: "add"; mpaId: string; relationshipScope: string; isPrimary: boolean }
    | { action: "remove"; mpaId: string }
    | { action: "replace"; mpaId: string; replacementMpaId: string; relationshipScope: string; isPrimary: boolean }
  >;
}

export interface OrdinanceRelationshipWriteInput {
  targetOrdinanceId?: string;
  type?: OrdinanceRelationshipType;
  effectiveDate?: string | null;
  note?: string | null;
}

export interface OrdinanceSectionDto {
  section_id: string;
  ordinance_id: string;
  section_label: string;
  sequence_number: number;
  title: string | null;
  content: string;
  category: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrdinanceSection {
  id: string;
  ordinanceId: string;
  label: string;
  sequenceNumber: number;
  title: string | null;
  content: string;
  category: string | null;
}

export interface OrdinanceListFilters {
  /** Filters the RECORDED status. */
  legal_status?: OrdinanceLegalStatus;
  /** Filters the DERIVED effect (as of today, or `as_of`). `scheduled` selects ordinances with a future-dated event. */
  legal_effect?: OrdinanceLegalEffectFilter;
  as_of?: string;
  lifecycle_status?: OrdinanceLifecycleStatus;
  search?: string;
  mpa_id?: string;
}

export interface PaginatedOrdinanceResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

const LEGAL_STATUSES: OrdinanceLegalStatus[] = ["active", "amended", "replaced", "repealed"];
const LIFECYCLE_STATUSES: OrdinanceLifecycleStatus[] = ["active", "retired"];
const RELATIONSHIP_TYPES: OrdinanceRelationshipType[] = ["amends", "replaces", "repeals", "references"];
const RULE_TYPES: OrdinanceRuleType[] = [
  "permitted", "prohibited", "conditional", "exception", "penalty", "management", "governance", "other",
];
const RESOLUTION_STATES: LegalResolutionState[] = ["current", "amended", "ambiguous", "repealed", "replaced", "none"];

function invalidResponse(message: string, code: string): ApiError {
  return new ApiError(message, { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNullableRecord(value: unknown, requiredStrings: string[]): boolean {
  return value === null || (
    isRecord(value) && requiredStrings.every((key) => typeof value[key] === "string")
  );
}

function assertResolution(value: unknown): asserts value is LegalResolutionDto {
  if (
    !isRecord(value)
    || typeof value.state !== "string"
    || !RESOLUTION_STATES.includes(value.state as LegalResolutionState)
    || !isNullableString(value.current_ordinance_id)
    || !Array.isArray(value.candidate_ordinance_ids)
    || !value.candidate_ordinance_ids.every((id) => typeof id === "string")
    || !(value.latest_amendment_context === null || (
      isRecord(value.latest_amendment_context)
      && typeof value.latest_amendment_context.ordinance_id === "string"
      && typeof value.latest_amendment_context.relationship_id === "string"
    ))
  ) {
    throw invalidResponse("The server returned an invalid legal resolution.", "INVALID_LEGAL_RESOLUTION");
  }
}

function assertOrdinanceSummary(value: unknown): asserts value is OrdinanceSummaryDto {
  if (
    !isRecord(value)
    || typeof value.ordinance_id !== "string"
    || typeof value.ordinance_number !== "string"
    || typeof value.title !== "string"
    || typeof value.issuing_body !== "string"
    || typeof value.legal_status !== "string"
    || !LEGAL_STATUSES.includes(value.legal_status as OrdinanceLegalStatus)
    || typeof value.lifecycle_status !== "string"
    || !LIFECYCLE_STATUSES.includes(value.lifecycle_status as OrdinanceLifecycleStatus)
    || !isNullableString(value.date_enacted)
    || !isNullableString(value.effectivity_date)
    || ("legal_effect" in value && value.legal_effect !== null && !isLegalEffect(value.legal_effect))
  ) {
    throw invalidResponse("The server returned an invalid ordinance.", "INVALID_ORDINANCE");
  }
}

function isLegalEffect(value: unknown): value is OrdinanceLegalEffectDto {
  return isRecord(value)
    && typeof value.state === "string"
    && LEGAL_EFFECT_STATES.includes(value.state as OrdinanceLegalEffectState)
    && typeof value.as_of === "string"
    && isNullableString(value.ambiguity_reason)
    && typeof value.scheduled_incoming_count === "number"
    && isNullableString(value.next_transition_date)
    && isNullableString(value.recorded_status)
    && (value.recorded_status_consistent === null || typeof value.recorded_status_consistent === "boolean")
    && (!("mpa_scope" in value) || value.mpa_scope === null || EFFECT_MPA_SCOPES.includes(value.mpa_scope as OrdinanceEffectMpaScope))
    && (!("linked_mpa_count" in value) || value.linked_mpa_count === null || typeof value.linked_mpa_count === "number")
    && (!("effects" in value) || (Array.isArray(value.effects) && value.effects.every((item) =>
      isRecord(item)
      && isNullableString(item.relationship_id)
      && typeof item.relationship_type === "string"
      && (item.direction === "incoming" || item.direction === "outgoing")
      && (item.status === "effective" || item.status === "scheduled")
      && isNullableString(item.effective_date)
      && isRecord(item.other_ordinance)
      && typeof item.other_ordinance.ordinance_id === "string"
      && typeof item.other_ordinance.ordinance_number === "string"
      && typeof item.other_ordinance.title === "string")));
}

function isMpaLegalStanding(value: unknown): value is MpaLegalStandingDto {
  return isRecord(value)
    && typeof value.mpa_id === "string"
    && typeof value.mpa_name === "string"
    && typeof value.relationship_scope === "string"
    && typeof value.is_primary === "boolean"
    && typeof value.state === "string"
    && typeof value.is_current_ordinance === "boolean"
    && (value.current_ordinance === null || (isRecord(value.current_ordinance)
      && typeof value.current_ordinance.ordinance_id === "string"
      && typeof value.current_ordinance.ordinance_number === "string"
      && typeof value.current_ordinance.title === "string"))
    && isNullableString(value.ambiguity_reason)
    && typeof value.scheduled_count === "number";
}

function assertOrdinanceDetail(value: unknown): asserts value is OrdinanceDetailDto {
  assertOrdinanceSummary(value);
  if (
    !isRecord(value)
    || !isNullableString(value.summary)
    || ("source_reference" in value && !isNullableString(value.source_reference))
    || !isNullableString(value.retired_at)
    || !isNullableString(value.retirement_reason)
    || typeof value.created_at !== "string"
    || typeof value.updated_at !== "string"
    || !Array.isArray(value.linked_mpas)
    || ("date_roles" in value && (!Array.isArray(value.date_roles)
      || !value.date_roles.every((item) =>
        isRecord(item)
        && typeof item.date_role === "string"
        && typeof item.date_value === "string")))
    || !value.linked_mpas.every((link) =>
      isRecord(link)
      && isRecord(link.mpa)
      && typeof link.mpa.mpa_id === "string"
      && typeof link.mpa.name === "string"
      && typeof link.mpa.status === "string"
      && isNullableString(link.mpa.archived_at)
      && typeof link.relationship_scope === "string"
      && typeof link.is_primary === "boolean")
    || !isRecord(value.relationship_summary)
    || typeof value.relationship_summary.incoming !== "number"
    || !Number.isInteger(value.relationship_summary.incoming)
    || typeof value.relationship_summary.outgoing !== "number"
    || !Number.isInteger(value.relationship_summary.outgoing)
    || !isRecord(value.legal_resolution)
    || ("mpa_legal_standing" in value && (!Array.isArray(value.mpa_legal_standing) || !value.mpa_legal_standing.every(isMpaLegalStanding)))
  ) {
    throw invalidResponse("The server returned invalid ordinance details.", "INVALID_ORDINANCE_DETAIL");
  }
  Object.values(value.legal_resolution).forEach(assertResolution);
}

function assertRelationship(value: unknown): asserts value is OrdinanceRelationshipDto {
  if (
    !isRecord(value)
    || typeof value.relationship_id !== "string"
    || (value.direction !== "incoming" && value.direction !== "outgoing")
    || typeof value.relationship_type !== "string"
    || !RELATIONSHIP_TYPES.includes(value.relationship_type as OrdinanceRelationshipType)
    || !isRecord(value.source_ordinance)
    || typeof value.source_ordinance.ordinance_id !== "string"
    || typeof value.source_ordinance.ordinance_number !== "string"
    || typeof value.source_ordinance.title !== "string"
    || !isRecord(value.target_ordinance)
    || typeof value.target_ordinance.ordinance_id !== "string"
    || typeof value.target_ordinance.ordinance_number !== "string"
    || typeof value.target_ordinance.title !== "string"
    || !isNullableString(value.effective_date)
    || !isNullableString(value.note)
  ) {
    throw invalidResponse("The server returned an invalid ordinance relationship.", "INVALID_ORDINANCE_RELATIONSHIP");
  }
}

function assertRule(value: unknown): asserts value is OrdinanceRuleDto {
  if (
    !isRecord(value)
    || typeof value.rule_id !== "string"
    || typeof value.rule_type !== "string"
    || !RULE_TYPES.includes(value.rule_type as OrdinanceRuleType)
    || !isNullableString(value.rule_label)
    || typeof value.description !== "string"
    || (value.scope_type !== "entire_mpa" && value.scope_type !== "component")
    || !isNullableString(value.scope)
    || !isNullableString(value.spatial_component_id)
    || !isNullableRecord(value.component, ["component_id", "name", "status"])
    || !isNullableString(value.icon_key)
    || !isNullableString(value.penalty_amount)
    || !isNullableString(value.penalty_currency)
    || !isNullableRecord(value.section_reference, ["section_id", "section_label"])
    || (value.scope_type === "entire_mpa" && value.spatial_component_id !== null)
    || (value.scope_type === "component" && value.spatial_component_id === null)
    || (value.component !== null
      && isRecord(value.component)
      && value.component.component_id !== value.spatial_component_id)
  ) {
    throw invalidResponse("The server returned an invalid ordinance rule.", "INVALID_ORDINANCE_RULE");
  }
}

function assertPage<T>(
  value: unknown,
  assertItem: (item: unknown) => asserts item is T,
): asserts value is PaginatedOrdinanceResponse<T> {
  if (
    !isRecord(value)
    || typeof value.count !== "number"
    || !Number.isInteger(value.count)
    || value.count < 0
    || !isNullableString(value.next)
    || !isNullableString(value.previous)
    || !Array.isArray(value.results)
  ) {
    throw invalidResponse("The server returned invalid ordinance pagination data.", "INVALID_ORDINANCE_PAGINATION");
  }
  value.results.forEach(assertItem);
}

function mapResolution(dto: LegalResolutionDto): LegalResolution {
  return {
    state: dto.state,
    currentOrdinanceId: dto.current_ordinance_id,
    latestAmendmentContext: dto.latest_amendment_context
      ? {
        ordinanceId: dto.latest_amendment_context.ordinance_id,
        relationshipId: dto.latest_amendment_context.relationship_id,
      }
      : null,
    candidateOrdinanceIds: [...dto.candidate_ordinance_ids],
  };
}

export function mapOrdinanceSummary(dto: OrdinanceSummaryDto): OrdinanceSummary {
  assertOrdinanceSummary(dto);
  return {
    id: dto.ordinance_id,
    number: dto.ordinance_number,
    title: dto.title,
    issuingBody: dto.issuing_body,
    legalStatus: dto.legal_status,
    lifecycleStatus: dto.lifecycle_status,
    dateEnacted: dto.date_enacted,
    effectivityDate: dto.effectivity_date,
    ...(dto.legal_effect ? { legalEffect: mapLegalEffect(dto.legal_effect) } : {}),
  };
}

function mapLegalEffect(dto: OrdinanceLegalEffectDto): OrdinanceLegalEffect {
  return {
    state: dto.state,
    asOf: dto.as_of,
    ambiguityReason: dto.ambiguity_reason,
    scheduledIncomingCount: dto.scheduled_incoming_count,
    nextTransitionDate: dto.next_transition_date,
    recordedStatus: dto.recorded_status,
    recordedStatusConsistent: dto.recorded_status_consistent,
    mpaScope: dto.mpa_scope ?? null,
    linkedMpaCount: dto.linked_mpa_count ?? null,
    effects: (dto.effects ?? []).map((item) => ({
      relationshipId: item.relationship_id,
      type: item.relationship_type,
      direction: item.direction,
      status: item.status,
      effectiveDate: item.effective_date,
      otherOrdinance: {
        id: item.other_ordinance.ordinance_id,
        number: item.other_ordinance.ordinance_number,
        title: item.other_ordinance.title,
      },
    })),
  };
}

export function mapOrdinanceDetail(dto: OrdinanceDetailDto): OrdinanceDetail {
  assertOrdinanceDetail(dto);
  return {
    ...mapOrdinanceSummary(dto),
    summary: dto.summary,
    sourceReference: dto.source_reference ?? null,
    retiredAt: dto.retired_at,
    retirementReason: dto.retirement_reason,
    createdAt: dto.created_at,
    updatedAt: dto.updated_at,
    linkedMpas: dto.linked_mpas.map((link) => ({
      mpa: {
        id: link.mpa.mpa_id,
        name: link.mpa.name,
        status: link.mpa.status,
        archivedAt: link.mpa.archived_at,
      },
      relationshipScope: link.relationship_scope,
      isPrimary: link.is_primary,
    })),
    dateRoles: dto.date_roles?.map(({ date_role, date_value }) => ({
      role: date_role,
      value: date_value,
    })),
    relationshipSummary: { ...dto.relationship_summary },
    legalResolution: Object.fromEntries(
      Object.entries(dto.legal_resolution).map(([mpaId, resolution]) => [mpaId, mapResolution(resolution)]),
    ),
    mpaLegalStanding: (dto.mpa_legal_standing ?? []).map((row) => ({
      mpaId: row.mpa_id,
      mpaName: row.mpa_name,
      relationshipScope: row.relationship_scope,
      isPrimary: row.is_primary,
      state: row.state,
      isCurrentOrdinance: row.is_current_ordinance,
      currentOrdinance: row.current_ordinance
        ? { id: row.current_ordinance.ordinance_id, number: row.current_ordinance.ordinance_number, title: row.current_ordinance.title }
        : null,
      ambiguityReason: row.ambiguity_reason,
      scheduledCount: row.scheduled_count,
    })),
  };
}

export function mapOrdinanceRelationship(dto: OrdinanceRelationshipDto): OrdinanceRelationship {
  assertRelationship(dto);
  return {
    id: dto.relationship_id,
    direction: dto.direction,
    type: dto.relationship_type,
    sourceOrdinance: {
      id: dto.source_ordinance.ordinance_id,
      number: dto.source_ordinance.ordinance_number,
      title: dto.source_ordinance.title,
    },
    targetOrdinance: {
      id: dto.target_ordinance.ordinance_id,
      number: dto.target_ordinance.ordinance_number,
      title: dto.target_ordinance.title,
    },
    effectiveDate: dto.effective_date,
    note: dto.note,
  };
}

export function mapOrdinanceRule(dto: OrdinanceRuleDto): OrdinanceRule {
  assertRule(dto);
  return {
    id: dto.rule_id,
    type: dto.rule_type,
    label: dto.rule_label,
    description: dto.description,
    scopeType: dto.scope_type,
    scope: dto.scope,
    spatialComponentId: dto.spatial_component_id,
    component: dto.component ? {
      id: dto.component.component_id,
      name: dto.component.name,
      status: dto.component.status,
    } : null,
    iconKey: dto.icon_key,
    penaltyAmount: dto.penalty_amount,
    penaltyCurrency: dto.penalty_currency,
    sectionReference: dto.section_reference ? {
      id: dto.section_reference.section_id,
      label: dto.section_reference.section_label,
    } : null,
  };
}

async function listAll<T>(
  path: string,
  filters: URLSearchParams,
  assertItem: (item: unknown) => asserts item is T,
  signal?: AbortSignal,
): Promise<PaginatedOrdinanceResponse<T>> {
  const firstUrl = new URL(`${apiBaseUrl}${path}`);
  filters.forEach((value, key) => firstUrl.searchParams.set(key, value));
  firstUrl.searchParams.set("page", "1");
  firstUrl.searchParams.set("page_size", "100");
  const apiPath = new URL(apiBaseUrl).pathname.replace(/\/+$/, "");
  const pathname = (url: URL) => `${url.pathname.slice(apiPath.length)}${url.search}`;
  const first = await api.get<unknown>(pathname(firstUrl), { signal });
  assertPage(first, assertItem);
  const results = [...first.results];
  const getId = (item: T) => {
    const record = item as Record<string, unknown>;
    return String(
      record.ordinance_id
      ?? record.relationship_id
      ?? record.rule_id
      ?? record.section_id
      ?? record.mpa_id,
    );
  };
  const ids = new Set(results.map(getId));
  let next = first.next;
  let expectedPage = 2;
  while (next) {
    if (signal?.aborted) throw new DOMException("The request was aborted.", "AbortError");
    const nextUrl = new URL(next, apiBaseUrl);
    const page = Number(nextUrl.searchParams.get("page"));
    if (!Number.isInteger(page) || page !== expectedPage) {
      throw invalidResponse("The server returned invalid ordinance pagination data.", "INVALID_ORDINANCE_PAGINATION");
    }
    expectedPage += 1;
    const pageUrl = new URL(firstUrl);
    pageUrl.searchParams.set("page", String(page));
    const response = await api.get<unknown>(pathname(pageUrl), { signal });
    assertPage(response, assertItem);
    if (response.count !== first.count) {
      throw invalidResponse("Ordinance data changed while loading pages. Please retry.", "ORDINANCE_PAGINATION_CHANGED");
    }
    for (const item of response.results) {
      const id = getId(item);
      if (ids.has(id)) {
        throw invalidResponse("Ordinance data changed while loading pages. Please retry.", "ORDINANCE_PAGINATION_CHANGED");
      }
      ids.add(id);
      results.push(item);
    }
    next = response.next;
  }
  if (results.length !== first.count) {
    throw invalidResponse("The server returned an incomplete ordinance list.", "INCOMPLETE_ORDINANCE_LIST");
  }
  return { ...first, results };
}

export async function listOrdinances(
  filters: OrdinanceListFilters = {},
  signal?: AbortSignal,
): Promise<{ count: number; results: OrdinanceSummary[] }> {
  const query = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value.trim() !== "") query.set(key, value.trim());
  });
  const response = await listAll("/ordinances/", query, assertOrdinanceSummary, signal);
  return { count: response.count, results: response.results.map(mapOrdinanceSummary) };
}

export function aggregatePayload(input: OrdinanceAggregateInput): Record<string, unknown> {
  return {
    metadata: {
      ordinance_number: input.metadata.number,
      title: input.metadata.title,
      issuing_body: input.metadata.issuingBody,
      summary: input.metadata.summary ?? null,
      date_enacted: input.metadata.dateEnacted ?? null,
      effectivity_date: input.metadata.effectivityDate ?? null,
      source_reference: input.metadata.sourceReference ?? null,
    },
    ...(input.dateRoles ? {
      date_roles: input.dateRoles.map(({ role, value }) => ({
        date_role: role,
        date_value: value,
      })),
    } : {}),
    ...(input.mpaAssociations ? {
      mpa_associations: input.mpaAssociations.map((association) => ({
        mpa_id: association.mpaId,
        relationship_scope: association.relationshipScope,
        is_primary: association.isPrimary,
      })),
    } : {}),
    ...(input.rules ? {
      rules: input.rules.map((rule) => ({
        rule_type: rule.type,
        rule_label: rule.label,
        description: rule.description,
        scope_type: rule.scopeType,
        scope: rule.scope ?? null,
        spatial_component_id: rule.spatialComponentId ?? null,
        icon_key: rule.iconKey ?? null,
        penalty_amount: rule.penaltyAmount ?? null,
        penalty_currency: rule.penaltyCurrency ?? null,
      })),
    } : {}),
    ...("effectiveDate" in input ? { effective_date: input.effectiveDate ?? null } : {}),
    ...("relationshipNote" in input ? { relationship_note: input.relationshipNote ?? null } : {}),
  };
}

export async function createOrdinanceAggregate(input: OrdinanceAggregateInput): Promise<OrdinanceDetail> {
  const response = await api.post<unknown>("/ordinances/", aggregatePayload(input));
  assertOrdinanceDetail(response);
  return mapOrdinanceDetail(response);
}

export async function createOrdinanceLegalLayer(
  targetId: string,
  operation: "amendments" | "replacements" | "repeals",
  input: OrdinanceAggregateInput,
): Promise<OrdinanceDetail> {
  if (!targetId.trim()) throw invalidResponse("An ordinance ID is required.", "INVALID_ORDINANCE_ID");
  const response = await api.post<unknown>(
    `/ordinances/${encodeURIComponent(targetId)}/${operation}/`,
    aggregatePayload(input),
  );
  assertOrdinanceDetail(response);
  return mapOrdinanceDetail(response);
}

export async function correctOrdinance(
  ordinanceId: string,
  input: OrdinanceCorrectionInput,
): Promise<OrdinanceDetail> {
  if (!ordinanceId.trim()) throw invalidResponse("An ordinance ID is required.", "INVALID_ORDINANCE_ID");
  const response = await api.patch<unknown>(`/ordinances/${encodeURIComponent(ordinanceId)}/corrections/`, correctionPayload(input));
  assertOrdinanceDetail(response);
  if (response.ordinance_id !== ordinanceId) {
    throw invalidResponse("The server returned a different ordinance.", "INVALID_ORDINANCE");
  }
  return mapOrdinanceDetail(response);
}

export interface OrdinanceSourceDocument {
  id: string;
  fileName: string;
  documentType: string | null;
  verificationStatus: string;
}

export async function listOrdinanceSourceDocuments(ordinanceId: string, signal?: AbortSignal): Promise<OrdinanceSourceDocument[]> {
  if (!ordinanceId.trim()) throw invalidResponse("An ordinance ID is required.", "INVALID_ORDINANCE_ID");
  const response = await api.get<unknown>(`/ordinances/${encodeURIComponent(ordinanceId)}/source-documents/`, { signal });
  if (!isRecord(response) || !Array.isArray(response.results)) {
    throw invalidResponse("The server returned invalid source documents.", "INVALID_SOURCE_DOCUMENTS");
  }
  return response.results.map((row: unknown) => {
    if (!isRecord(row) || typeof row.source_document_id !== "string" || typeof row.file_name !== "string"
      || typeof row.verification_status !== "string" || !isNullableString(row.document_type)) {
      throw invalidResponse("The server returned an invalid source document.", "INVALID_SOURCE_DOCUMENTS");
    }
    return {
      id: row.source_document_id,
      fileName: row.file_name,
      documentType: (row.document_type as string | null) ?? null,
      verificationStatus: row.verification_status,
    };
  });
}

/** The correction payload; also the proposed_payload of a Staff `ordinance/update` proposal. */
export function correctionPayload(input: OrdinanceCorrectionInput): Record<string, unknown> {
  return {
    correction_reason: input.correctionReason,
    source_reference: input.sourceReference,
    ...(input.sourceDocumentId ? { source_document_id: input.sourceDocumentId } : {}),
    ...(input.legalImpactConfirmation ? { legal_impact_confirmation: input.legalImpactConfirmation } : {}),
    ...(input.metadata ? {
      metadata: {
        ...(input.metadata.number !== undefined ? { ordinance_number: input.metadata.number } : {}),
        ...(input.metadata.title !== undefined ? { title: input.metadata.title } : {}),
        ...(input.metadata.issuingBody !== undefined ? { issuing_body: input.metadata.issuingBody } : {}),
        ...("summary" in input.metadata ? { summary: input.metadata.summary ?? null } : {}),
        ...("dateEnacted" in input.metadata ? { date_enacted: input.metadata.dateEnacted ?? null } : {}),
        ...("effectivityDate" in input.metadata ? { effectivity_date: input.metadata.effectivityDate ?? null } : {}),
        ...("sourceReference" in input.metadata ? { source_reference: input.metadata.sourceReference ?? null } : {}),
      },
    } : {}),
    ...(input.rules ? {
      rules: input.rules.map((rule) => ({
        rule_id: rule.ruleId,
        ...(rule.label !== undefined ? { rule_label: rule.label } : {}),
        ...(rule.description !== undefined ? { description: rule.description } : {}),
        ...(rule.scopeType !== undefined ? { scope_type: rule.scopeType } : {}),
        ...("scope" in rule ? { scope: rule.scope ?? null } : {}),
        ...("spatialComponentId" in rule ? { spatial_component_id: rule.spatialComponentId ?? null } : {}),
        ...("iconKey" in rule ? { icon_key: rule.iconKey ?? null } : {}),
        ...("penaltyAmount" in rule ? { penalty_amount: rule.penaltyAmount ?? null } : {}),
        ...("penaltyCurrency" in rule ? { penalty_currency: rule.penaltyCurrency ?? null } : {}),
      })),
    } : {}),
    ...(input.mpaAssociations ? {
      mpa_associations: input.mpaAssociations.map((association) => ({
        action: association.action,
        mpa_id: association.mpaId,
        ...("replacementMpaId" in association ? { replacement_mpa_id: association.replacementMpaId } : {}),
        ...("relationshipScope" in association ? { relationship_scope: association.relationshipScope } : {}),
        ...("isPrimary" in association ? { is_primary: association.isPrimary } : {}),
      })),
    } : {}),
  };
}

export async function getOrdinance(id: string, signal?: AbortSignal): Promise<OrdinanceDetail> {
  if (!id.trim()) throw invalidResponse("An ordinance ID is required.", "INVALID_ORDINANCE_ID");
  const response = await api.get<unknown>(`/ordinances/${encodeURIComponent(id)}/`, { signal });
  assertOrdinanceDetail(response);
  if (response.ordinance_id !== id) {
    throw invalidResponse("The server returned a different ordinance.", "INVALID_ORDINANCE");
  }
  return mapOrdinanceDetail(response);
}

export async function listOrdinanceRelationships(
  ordinanceId: string,
  signal?: AbortSignal,
): Promise<OrdinanceRelationship[]> {
  if (!ordinanceId.trim()) throw invalidResponse("An ordinance ID is required.", "INVALID_ORDINANCE_ID");
  const response = await listAll(
    `/ordinances/${encodeURIComponent(ordinanceId)}/relationships/`,
    new URLSearchParams(),
    assertRelationship,
    signal,
  );
  const relationships = response.results.map(mapOrdinanceRelationship);
  if (relationships.some((relationship) =>
    (relationship.direction === "outgoing" && relationship.sourceOrdinance.id !== ordinanceId)
    || (relationship.direction === "incoming" && relationship.targetOrdinance.id !== ordinanceId))) {
    throw invalidResponse("The server returned an incorrectly directed ordinance relationship.", "INVALID_ORDINANCE_RELATIONSHIP");
  }
  return relationships;
}

export async function listOrdinanceRules(
  ordinanceId: string,
  spatialComponentId?: string | null,
  signal?: AbortSignal,
): Promise<OrdinanceRule[]> {
  if (!ordinanceId.trim()) throw invalidResponse("An ordinance ID is required.", "INVALID_ORDINANCE_ID");
  const query = new URLSearchParams();
  if (spatialComponentId) query.set("spatial_component_id", spatialComponentId);
  const response = await listAll(
    `/ordinances/${encodeURIComponent(ordinanceId)}/rules/`,
    query,
    assertRule,
    signal,
  );
  const rules = response.results.map(mapOrdinanceRule);
  if (spatialComponentId && rules.some((rule) =>
    rule.scopeType === "component" && rule.spatialComponentId !== spatialComponentId)) {
    throw invalidResponse("The server returned a rule for a different spatial component.", "INVALID_ORDINANCE_RULE");
  }
  return rules;
}

function assertSection(value: unknown): asserts value is OrdinanceSectionDto {
  if (
    !isRecord(value)
    || typeof value.section_id !== "string"
    || typeof value.ordinance_id !== "string"
    || typeof value.section_label !== "string"
    || typeof value.sequence_number !== "number"
    || !Number.isInteger(value.sequence_number)
    || value.sequence_number < 0
    || !isNullableString(value.title)
    || typeof value.content !== "string"
    || !isNullableString(value.category)
    || typeof value.created_at !== "string"
    || typeof value.updated_at !== "string"
  ) {
    throw invalidResponse("The server returned an invalid ordinance section.", "INVALID_ORDINANCE_SECTION");
  }
}

function mapSection(dto: OrdinanceSectionDto): OrdinanceSection {
  assertSection(dto);
  return {
    id: dto.section_id,
    ordinanceId: dto.ordinance_id,
    label: dto.section_label,
    sequenceNumber: dto.sequence_number,
    title: dto.title,
    content: dto.content,
    category: dto.category,
  };
}

function ordinanceWritePayload(input: Partial<OrdinanceWriteInput>): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if ("number" in input) payload.ordinance_number = input.number;
  if ("title" in input) payload.title = input.title;
  if ("issuingBody" in input) payload.issuing_body = input.issuingBody;
  if ("legalStatus" in input) payload.legal_status = input.legalStatus;
  if ("summary" in input) payload.summary = input.summary ?? null;
  if ("dateEnacted" in input) payload.date_enacted = input.dateEnacted ?? null;
  if ("effectivityDate" in input) payload.effectivity_date = input.effectivityDate ?? null;
  if ("sourceReference" in input) payload.source_reference = input.sourceReference ?? null;
  return payload;
}

export async function createOrdinance(input: OrdinanceWriteInput): Promise<OrdinanceDetail> {
  const response = await api.post<unknown>("/ordinances/", ordinanceWritePayload(input));
  assertOrdinanceDetail(response);
  return mapOrdinanceDetail(response);
}

export async function updateOrdinance(
  ordinanceId: string,
  input: Partial<OrdinanceWriteInput>,
): Promise<OrdinanceDetail> {
  if (!ordinanceId.trim()) throw invalidResponse("An ordinance ID is required.", "INVALID_ORDINANCE_ID");
  const response = await api.patch<unknown>(
    `/ordinances/${encodeURIComponent(ordinanceId)}/`,
    ordinanceWritePayload(input),
  );
  assertOrdinanceDetail(response);
  if (response.ordinance_id !== ordinanceId) {
    throw invalidResponse("The server returned a different ordinance.", "INVALID_ORDINANCE");
  }
  return mapOrdinanceDetail(response);
}

function assertMpaAssociation(value: unknown): asserts value is OrdinanceMpaLinkDto {
  if (
    !isRecord(value)
    || !isRecord(value.mpa)
    || typeof value.mpa.mpa_id !== "string"
    || typeof value.mpa.name !== "string"
    || typeof value.mpa.status !== "string"
    || !isNullableString(value.mpa.archived_at)
    || typeof value.relationship_scope !== "string"
    || typeof value.is_primary !== "boolean"
  ) {
    throw invalidResponse("The server returned an invalid ordinance-MPA association.", "INVALID_ORDINANCE_ASSOCIATION");
  }
}

function mapMpaAssociation(dto: OrdinanceMpaLinkDto): OrdinanceMpaLink {
  assertMpaAssociation(dto);
  return {
    mpa: {
      id: dto.mpa.mpa_id,
      name: dto.mpa.name,
      status: dto.mpa.status,
      archivedAt: dto.mpa.archived_at,
    },
    relationshipScope: dto.relationship_scope,
    isPrimary: dto.is_primary,
  };
}

export async function associateOrdinanceWithMpa(
  ordinanceId: string,
  input: OrdinanceAssociationWriteInput,
): Promise<OrdinanceMpaLink> {
  if (!ordinanceId.trim() || !input.mpaId.trim()) {
    throw invalidResponse("Ordinance and MPA IDs are required.", "INVALID_ORDINANCE_ASSOCIATION");
  }
  const response = await api.post<unknown>(
    `/ordinances/${encodeURIComponent(ordinanceId)}/mpas/`,
    {
      mpa_id: input.mpaId,
      relationship_scope: input.relationshipScope,
      ...(input.isPrimary !== undefined ? { is_primary: input.isPrimary } : {}),
    },
  );
  assertMpaAssociation(response);
  if (response.mpa.mpa_id !== input.mpaId) {
    throw invalidResponse("The server returned a different MPA association.", "INVALID_ORDINANCE_ASSOCIATION");
  }
  return mapMpaAssociation(response);
}

export async function updateOrdinanceMpaAssociation(
  ordinanceId: string,
  mpaId: string,
  input: Partial<Pick<OrdinanceAssociationWriteInput, "relationshipScope" | "isPrimary">>,
): Promise<OrdinanceMpaLink> {
  const payload: Record<string, unknown> = {};
  if ("relationshipScope" in input) payload.relationship_scope = input.relationshipScope;
  if ("isPrimary" in input) payload.is_primary = input.isPrimary;
  const response = await api.patch<unknown>(
    `/ordinances/${encodeURIComponent(ordinanceId)}/mpas/${encodeURIComponent(mpaId)}/`,
    payload,
  );
  assertMpaAssociation(response);
  if (response.mpa.mpa_id !== mpaId) {
    throw invalidResponse("The server returned a different MPA association.", "INVALID_ORDINANCE_ASSOCIATION");
  }
  return mapMpaAssociation(response);
}

function ruleWritePayload(input: Partial<OrdinanceRuleWriteInput>): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if ("type" in input) payload.rule_type = input.type;
  if ("label" in input) payload.rule_label = input.label ?? null;
  if ("description" in input) payload.description = input.description;
  if ("scopeType" in input) payload.scope_type = input.scopeType;
  if ("scope" in input) payload.scope = input.scope ?? null;
  if ("spatialComponentId" in input) payload.spatial_component_id = input.spatialComponentId ?? null;
  if ("sectionId" in input) payload.section_id = input.sectionId ?? null;
  if ("iconKey" in input) payload.icon_key = input.iconKey ?? null;
  if ("penaltyAmount" in input) payload.penalty_amount = input.penaltyAmount ?? null;
  if ("penaltyCurrency" in input) payload.penalty_currency = input.penaltyCurrency ?? null;
  return payload;
}

export async function createOrdinanceRule(
  ordinanceId: string,
  input: OrdinanceRuleWriteInput,
): Promise<OrdinanceRule> {
  const response = await api.post<unknown>(
    `/ordinances/${encodeURIComponent(ordinanceId)}/rules/`,
    ruleWritePayload(input),
  );
  assertRule(response);
  return mapOrdinanceRule(response);
}

export async function updateOrdinanceRule(
  ordinanceId: string,
  ruleId: string,
  input: Partial<OrdinanceRuleWriteInput>,
): Promise<OrdinanceRule> {
  const response = await api.patch<unknown>(
    `/ordinances/${encodeURIComponent(ordinanceId)}/rules/${encodeURIComponent(ruleId)}/`,
    ruleWritePayload(input),
  );
  assertRule(response);
  if (response.rule_id !== ruleId) {
    throw invalidResponse("The server returned a different ordinance rule.", "INVALID_ORDINANCE_RULE");
  }
  return mapOrdinanceRule(response);
}

export async function listOrdinanceSections(
  ordinanceId: string,
  signal?: AbortSignal,
): Promise<OrdinanceSection[]> {
  const response = await listAll(
    `/ordinances/${encodeURIComponent(ordinanceId)}/sections/`,
    new URLSearchParams(),
    assertSection,
    signal,
  );
  return response.results.map(mapSection);
}

export async function createOrdinanceSection(
  ordinanceId: string,
  input: Omit<OrdinanceSection, "id" | "ordinanceId">,
): Promise<OrdinanceSection> {
  const response = await api.post<unknown>(
    `/ordinances/${encodeURIComponent(ordinanceId)}/sections/`,
    {
      section_label: input.label,
      sequence_number: input.sequenceNumber,
      title: input.title,
      content: input.content,
      category: input.category,
    },
  );
  assertSection(response);
  if (response.ordinance_id !== ordinanceId) {
    throw invalidResponse("The server returned a section for a different ordinance.", "INVALID_ORDINANCE_SECTION");
  }
  return mapSection(response);
}

export async function updateOrdinanceSection(
  ordinanceId: string,
  sectionId: string,
  input: Partial<Omit<OrdinanceSection, "id" | "ordinanceId">>,
): Promise<OrdinanceSection> {
  const payload: Record<string, unknown> = {};
  if ("label" in input) payload.section_label = input.label;
  if ("sequenceNumber" in input) payload.sequence_number = input.sequenceNumber;
  if ("title" in input) payload.title = input.title;
  if ("content" in input) payload.content = input.content;
  if ("category" in input) payload.category = input.category;
  const response = await api.patch<unknown>(
    `/ordinances/${encodeURIComponent(ordinanceId)}/sections/${encodeURIComponent(sectionId)}/`,
    payload,
  );
  assertSection(response);
  if (response.ordinance_id !== ordinanceId || response.section_id !== sectionId) {
    throw invalidResponse("The server returned a section outside the requested ownership.", "INVALID_ORDINANCE_SECTION");
  }
  return mapSection(response);
}

export async function createOrdinanceRelationship(
  sourceOrdinanceId: string,
  input: Required<Pick<OrdinanceRelationshipWriteInput, "targetOrdinanceId" | "type">>
    & Omit<OrdinanceRelationshipWriteInput, "targetOrdinanceId" | "type">,
): Promise<OrdinanceRelationship> {
  const response = await api.post<unknown>(
    `/ordinances/${encodeURIComponent(sourceOrdinanceId)}/relationships/`,
    {
      target_ordinance_id: input.targetOrdinanceId,
      relationship_type: input.type,
      ...(input.effectiveDate !== undefined ? { effective_date: input.effectiveDate } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    },
  );
  assertRelationship(response);
  if (
    response.direction !== "outgoing"
    || response.source_ordinance.ordinance_id !== sourceOrdinanceId
    || response.target_ordinance.ordinance_id !== input.targetOrdinanceId
  ) {
    throw invalidResponse("The server returned a relationship with a different direction or target.", "INVALID_ORDINANCE_RELATIONSHIP");
  }
  return mapOrdinanceRelationship(response);
}

export async function updateOrdinanceRelationship(
  relationshipId: string,
  input: OrdinanceRelationshipWriteInput,
): Promise<OrdinanceRelationship> {
  const payload: Record<string, unknown> = {};
  if ("targetOrdinanceId" in input && input.targetOrdinanceId) {
    payload.target_ordinance_id = input.targetOrdinanceId;
  }
  if ("type" in input && input.type) payload.relationship_type = input.type;
  if ("effectiveDate" in input) payload.effective_date = input.effectiveDate ?? null;
  if ("note" in input) payload.note = input.note ?? null;
  const response = await api.patch<unknown>(
    `/relationships/${encodeURIComponent(relationshipId)}/`,
    payload,
  );
  assertRelationship(response);
  if (response.relationship_id !== relationshipId) {
    throw invalidResponse("The server returned a different ordinance relationship.", "INVALID_ORDINANCE_RELATIONSHIP");
  }
  return mapOrdinanceRelationship(response);
}

export async function retireOrdinance(ordinanceId: string, reason: string): Promise<void> {
  await api.post(`/ordinances/${encodeURIComponent(ordinanceId)}/retire/`, { reason });
}

export async function reactivateOrdinance(ordinanceId: string): Promise<void> {
  await api.post(`/ordinances/${encodeURIComponent(ordinanceId)}/reactivate/`, {});
}

export type OrdinanceDeletionReason = "erroneous" | "test" | "duplicate";

export async function deleteOrdinance(
  ordinanceId: string,
  currentPassword: string,
  reason: OrdinanceDeletionReason,
  mergeIntoOrdinanceId?: string,
): Promise<void> {
  if (!ordinanceId.trim()) throw invalidResponse("An ordinance ID is required.", "INVALID_ORDINANCE_ID");
  if (!currentPassword) throw invalidResponse("The current Admin password is required.", "CURRENT_PASSWORD_REQUIRED");
  await api.delete(
    `/ordinances/${encodeURIComponent(ordinanceId)}/delete/`,
    {
      current_password: currentPassword,
      reason,
      ...(mergeIntoOrdinanceId ? { merge_into_ordinance_id: mergeIntoOrdinanceId } : {}),
    },
  );
}

export async function forceDeleteOrdinance(
  ordinanceId: string,
  currentPassword: string,
  reason: OrdinanceDeletionReason,
): Promise<void> {
  if (!ordinanceId.trim()) throw invalidResponse("An ordinance ID is required.", "INVALID_ORDINANCE_ID");
  if (!currentPassword) throw invalidResponse("The current Admin password is required.", "CURRENT_PASSWORD_REQUIRED");
  await api.delete(
    `/ordinances/${encodeURIComponent(ordinanceId)}/force-delete/`,
    {
      current_password: currentPassword,
      reason,
      confirm_force_delete: true,
    },
  );
}
