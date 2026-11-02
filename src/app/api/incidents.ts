import { api } from "./client.ts";
import { ApiError } from "./errors.ts";
import {
  buildListQuery,
  collectAllPages,
  parsePaginatedResult,
  type PaginatedResult,
  type PaginationOptions,
} from "./pagination.ts";

export type IncidentReviewStatus = "draft" | "pending_review" | "approved" | "returned";
export type IncidentStatus = "Open" | "Investigating" | "Resolved" | "Archived";
export type IncidentSeverity = "Low" | "Medium" | "High" | "Critical";
export type IncidentPriority = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
export type IncidentReportSource =
  | "staff_observation"
  | "witness_report"
  | "patrol_report"
  | "phone_radio"
  | "barangay_agency_referral"
  | "other";
export type IncidentLocationCertainty = "exact" | "approximate" | "unknown";

export interface FieldIncidentAnalysis {
  summary: string | null;
  recommendedAction: string | null;
  suggestedSeverity: string | null;
  priorityLevel: string | null;
  detectedRiskFactors: string[] | null;
}

export interface FieldIncident {
  id: string;
  mpaId: string | null;
  mpaName: string | null;
  reportedById: string;
  reportedByName: string;
  violationType: string | null;
  severity: IncidentSeverity | null;
  priority: IncidentPriority | null;
  status: IncidentStatus;
  reviewStatus: IncidentReviewStatus;
  reviewedById: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewFeedback: string | null;
  suspects: string | null;
  evidenceDescription: string | null;
  locationDescription: string | null;
  rawLocationText: string | null;
  latitude: number | null;
  longitude: number | null;
  notes: string | null;
  occurredAt: string | null;
  reportSource: IncidentReportSource | null;
  sourceDescription: string | null;
  locationCertainty: IncidentLocationCertainty | null;
  incidentNarrative: string | null;
  immediateAction: string | null;
  immediateResponseRequired: boolean;
  reportedAt: string;
  createdAt: string;
  updatedAt: string;
  analysis: FieldIncidentAnalysis | null;
}

export interface IncidentWriteInput {
  mpaId?: string | null;
  violationType?: string | null;
  severity?: IncidentSeverity | null;
  priority?: IncidentPriority | null;
  suspects?: string | null;
  evidenceDescription?: string | null;
  locationDescription?: string | null;
  rawLocationText?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  notes?: string | null;
  occurredAt?: string | null;
  reportSource?: IncidentReportSource | null;
  sourceDescription?: string | null;
  locationCertainty?: IncidentLocationCertainty | null;
  incidentNarrative?: string | null;
  immediateAction?: string | null;
  immediateResponseRequired?: boolean;
}

export interface PublicIncident {
  id: string;
  mpaId: string;
  mpaName: string;
  violationType: string | null;
  severity: IncidentSeverity | null;
  status: Exclude<IncidentStatus, "Archived">;
  occurredOn: string | null;
  reportedOn: string;
  generalLocation: string;
}

export interface PublicIncidentSummary {
  mpaId: string;
  mpaName: string;
  activeCount: number;
  resolvedCount: number;
  totalApprovedCount: number;
  incidents: PublicIncident[];
}

interface IncidentDto {
  incident_id: string;
  mpa_id: string | null;
  mpa_name: string | null;
  reported_by_id: string;
  reported_by_name: string;
  violation_type: string | null;
  severity: IncidentSeverity | null;
  priority: IncidentPriority | null;
  status: IncidentStatus;
  review_status: IncidentReviewStatus;
  reviewed_by_id: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_feedback: string | null;
  suspects: string | null;
  evidence_description: string | null;
  location_description: string | null;
  raw_location_text: string | null;
  latitude: number | null;
  longitude: number | null;
  notes: string | null;
  occurred_at: string | null;
  report_source: IncidentReportSource | null;
  source_description: string | null;
  location_certainty: IncidentLocationCertainty | null;
  incident_narrative: string | null;
  immediate_action: string | null;
  immediate_response_required: boolean;
  reported_at: string;
  created_at: string;
  updated_at: string;
  analysis: {
    summary: string | null;
    recommended_action: string | null;
    suggested_severity: string | null;
    priority_level: string | null;
    detected_risk_factors: string[] | null;
  } | null;
}

interface PublicIncidentDto {
  incident_id: string;
  mpa_id: string;
  mpa_name: string;
  violation_type: string | null;
  severity: IncidentSeverity | null;
  status: Exclude<IncidentStatus, "Archived">;
  occurred_on: string | null;
  reported_on: string;
  general_location: string;
}

interface PublicIncidentSummaryDto {
  mpa_id: string;
  mpa_name: string;
  active_count: number;
  resolved_count: number;
  total_approved_count: number;
  incidents: PublicIncidentDto[];
}

const reviewStatuses: IncidentReviewStatus[] = ["draft", "pending_review", "approved", "returned"];
const statuses: IncidentStatus[] = ["Open", "Investigating", "Resolved", "Archived"];
const severities: IncidentSeverity[] = ["Low", "Medium", "High", "Critical"];
const priorities: IncidentPriority[] = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];
const reportSources: IncidentReportSource[] = [
  "staff_observation",
  "witness_report",
  "patrol_report",
  "phone_radio",
  "barangay_agency_referral",
  "other",
];
const locationCertainties: IncidentLocationCertainty[] = ["exact", "approximate", "unknown"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function invalidResponse(message: string, code: string): ApiError {
  return new ApiError(message, { code });
}

function assertIncident(value: unknown): asserts value is IncidentDto {
  if (
    !isRecord(value)
    || typeof value.incident_id !== "string"
    || !isNullableString(value.mpa_id)
    || !isNullableString(value.mpa_name)
    || typeof value.reported_by_id !== "string"
    || typeof value.reported_by_name !== "string"
    || !isNullableString(value.violation_type)
    || !(value.severity === null || severities.includes(value.severity as IncidentSeverity))
    || !(value.priority === null || priorities.includes(value.priority as IncidentPriority))
    || !statuses.includes(value.status as IncidentStatus)
    || !reviewStatuses.includes(value.review_status as IncidentReviewStatus)
    || !isNullableString(value.reviewed_by_id)
    || !isNullableString(value.reviewed_by_name)
    || !isNullableString(value.reviewed_at)
    || !isNullableString(value.review_feedback)
    || !isNullableString(value.suspects)
    || !isNullableString(value.evidence_description)
    || !isNullableString(value.location_description)
    || !isNullableString(value.raw_location_text)
    || !(value.latitude === null || (typeof value.latitude === "number" && Number.isFinite(value.latitude)))
    || !(value.longitude === null || (typeof value.longitude === "number" && Number.isFinite(value.longitude)))
    || !isNullableString(value.notes)
    || !isNullableString(value.occurred_at)
    || !(value.report_source === null || reportSources.includes(value.report_source as IncidentReportSource))
    || !isNullableString(value.source_description)
    || !(value.location_certainty === null || locationCertainties.includes(value.location_certainty as IncidentLocationCertainty))
    || !isNullableString(value.incident_narrative)
    || !isNullableString(value.immediate_action)
    || typeof value.immediate_response_required !== "boolean"
    || typeof value.reported_at !== "string"
    || typeof value.created_at !== "string"
    || typeof value.updated_at !== "string"
    || !(value.analysis === null || (
      isRecord(value.analysis)
      && isNullableString(value.analysis.summary)
      && isNullableString(value.analysis.recommended_action)
      && isNullableString(value.analysis.suggested_severity)
      && isNullableString(value.analysis.priority_level)
      && (value.analysis.detected_risk_factors === null || (
        Array.isArray(value.analysis.detected_risk_factors)
        && value.analysis.detected_risk_factors.every((factor) => typeof factor === "string")
      ))
    ))
  ) {
    throw invalidResponse("The server returned an invalid field incident.", "INVALID_FIELD_INCIDENT");
  }
}

function assertPublicIncident(value: unknown): asserts value is PublicIncidentDto {
  if (
    !isRecord(value)
    || typeof value.incident_id !== "string"
    || typeof value.mpa_id !== "string"
    || typeof value.mpa_name !== "string"
    || !isNullableString(value.violation_type)
    || !(value.severity === null || severities.includes(value.severity as IncidentSeverity))
    || !["Open", "Investigating", "Resolved"].includes(String(value.status))
    || !isNullableString(value.occurred_on)
    || typeof value.reported_on !== "string"
    || typeof value.general_location !== "string"
  ) {
    throw invalidResponse("The server returned an invalid public incident.", "INVALID_PUBLIC_INCIDENT");
  }
}

function mapIncident(dto: IncidentDto): FieldIncident {
  assertIncident(dto);
  return {
    id: dto.incident_id,
    mpaId: dto.mpa_id,
    mpaName: dto.mpa_name,
    reportedById: dto.reported_by_id,
    reportedByName: dto.reported_by_name,
    violationType: dto.violation_type,
    severity: dto.severity,
    priority: dto.priority,
    status: dto.status,
    reviewStatus: dto.review_status,
    reviewedById: dto.reviewed_by_id,
    reviewedByName: dto.reviewed_by_name,
    reviewedAt: dto.reviewed_at,
    reviewFeedback: dto.review_feedback,
    suspects: dto.suspects,
    evidenceDescription: dto.evidence_description,
    locationDescription: dto.location_description,
    rawLocationText: dto.raw_location_text,
    latitude: dto.latitude,
    longitude: dto.longitude,
    notes: dto.notes,
    occurredAt: dto.occurred_at,
    reportSource: dto.report_source,
    sourceDescription: dto.source_description,
    locationCertainty: dto.location_certainty,
    incidentNarrative: dto.incident_narrative,
    immediateAction: dto.immediate_action,
    immediateResponseRequired: dto.immediate_response_required,
    reportedAt: dto.reported_at,
    createdAt: dto.created_at,
    updatedAt: dto.updated_at,
    analysis: dto.analysis ? {
      summary: dto.analysis.summary,
      recommendedAction: dto.analysis.recommended_action,
      suggestedSeverity: dto.analysis.suggested_severity,
      priorityLevel: dto.analysis.priority_level,
      detectedRiskFactors: dto.analysis.detected_risk_factors,
    } : null,
  };
}

function mapPublicIncident(dto: PublicIncidentDto): PublicIncident {
  assertPublicIncident(dto);
  return {
    id: dto.incident_id,
    mpaId: dto.mpa_id,
    mpaName: dto.mpa_name,
    violationType: dto.violation_type,
    severity: dto.severity,
    status: dto.status,
    occurredOn: dto.occurred_on,
    reportedOn: dto.reported_on,
    generalLocation: dto.general_location,
  };
}

function writePayload(input: IncidentWriteInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if ("mpaId" in input) payload.mpa_id = input.mpaId;
  if ("violationType" in input) payload.violation_type = input.violationType;
  if ("severity" in input) payload.severity = input.severity;
  if ("priority" in input) payload.priority = input.priority;
  if ("suspects" in input) payload.suspects = input.suspects;
  if ("evidenceDescription" in input) payload.evidence_description = input.evidenceDescription;
  if ("locationDescription" in input) payload.location_description = input.locationDescription;
  if ("rawLocationText" in input) payload.raw_location_text = input.rawLocationText;
  if ("latitude" in input) payload.latitude = input.latitude;
  if ("longitude" in input) payload.longitude = input.longitude;
  if ("notes" in input) payload.notes = input.notes;
  if ("occurredAt" in input) payload.occurred_at = input.occurredAt;
  if ("reportSource" in input) payload.report_source = input.reportSource;
  if ("sourceDescription" in input) payload.source_description = input.sourceDescription;
  if ("locationCertainty" in input) payload.location_certainty = input.locationCertainty;
  if ("incidentNarrative" in input) payload.incident_narrative = input.incidentNarrative;
  if ("immediateAction" in input) payload.immediate_action = input.immediateAction;
  if ("immediateResponseRequired" in input) payload.immediate_response_required = input.immediateResponseRequired;
  return payload;
}

export interface FieldIncidentListOptions extends PaginationOptions {
  search?: string;
  status?: IncidentStatus;
  reviewStatus?: IncidentReviewStatus;
  mpaId?: string;
  signal?: AbortSignal;
}

export async function listFieldIncidents(
  options: FieldIncidentListOptions = {},
): Promise<PaginatedResult<FieldIncident>> {
  const query = buildListQuery({
    page: options.page,
    page_size: options.pageSize,
    search: options.search,
    status: options.status,
    review_status: options.reviewStatus,
    mpa_id: options.mpaId,
  });
  const data = await api.get<unknown>(`/incidents/${query}`, { signal: options.signal });
  return parsePaginatedResult(data, (item) => mapIncident(item as IncidentDto),
    "The server returned an invalid incident list.", "INVALID_FIELD_INCIDENT_LIST");
}

export async function listAllFieldIncidents(
  options: Omit<FieldIncidentListOptions, "page"> = {},
): Promise<FieldIncident[]> {
  return collectAllPages((page) => listFieldIncidents({ ...options, page, pageSize: 100 }));
}

export async function getFieldIncident(id: string, signal?: AbortSignal): Promise<FieldIncident> {
  const data = await api.get<unknown>(`/incidents/${encodeURIComponent(id)}/`, { signal });
  return mapIncident(data as IncidentDto);
}

export async function createFieldIncidentDraft(input: IncidentWriteInput = {}): Promise<FieldIncident> {
  const data = await api.post<unknown>("/incidents/", writePayload(input));
  return mapIncident(data as IncidentDto);
}

export async function updateFieldIncidentDraft(id: string, input: IncidentWriteInput): Promise<FieldIncident> {
  const data = await api.patch<unknown>(`/incidents/${encodeURIComponent(id)}/`, writePayload(input));
  return mapIncident(data as IncidentDto);
}

export async function submitFieldIncident(id: string): Promise<FieldIncident> {
  const data = await api.post<unknown>(`/incidents/${encodeURIComponent(id)}/submit/`, {});
  return mapIncident(data as IncidentDto);
}

export async function approveFieldIncident(id: string): Promise<FieldIncident> {
  const data = await api.post<unknown>(`/incidents/${encodeURIComponent(id)}/approve/`, {});
  return mapIncident(data as IncidentDto);
}

export async function returnFieldIncident(id: string, feedback: string): Promise<FieldIncident> {
  const data = await api.post<unknown>(`/incidents/${encodeURIComponent(id)}/return/`, { feedback });
  return mapIncident(data as IncidentDto);
}

export async function changeFieldIncidentStatus(id: string, status: IncidentStatus): Promise<FieldIncident> {
  const data = await api.post<unknown>(`/incidents/${encodeURIComponent(id)}/status/`, { status });
  return mapIncident(data as IncidentDto);
}

function mapPublicSummary(value: unknown): PublicIncidentSummary {
  if (
    !isRecord(value)
    || typeof value.mpa_id !== "string"
    || typeof value.mpa_name !== "string"
    || !Number.isInteger(value.active_count)
    || !Number.isInteger(value.resolved_count)
    || !Number.isInteger(value.total_approved_count)
    || !Array.isArray(value.incidents)
  ) {
    throw invalidResponse("The server returned an invalid public incident summary.", "INVALID_PUBLIC_INCIDENT_SUMMARY");
  }
  value.incidents.forEach(assertPublicIncident);
  return {
    mpaId: value.mpa_id,
    mpaName: value.mpa_name,
    activeCount: value.active_count as number,
    resolvedCount: value.resolved_count as number,
    totalApprovedCount: value.total_approved_count as number,
    incidents: value.incidents.map((incident) => mapPublicIncident(incident as PublicIncidentDto)),
  };
}

export async function listPublicIncidentSummaries(signal?: AbortSignal): Promise<PublicIncidentSummary[]> {
  const data = await api.get<unknown>("/public/incidents/", { authenticated: false, signal });
  if (!isRecord(data) || !Array.isArray(data.mpas)) {
    throw invalidResponse("The server returned an invalid public incident list.", "INVALID_PUBLIC_INCIDENT_LIST");
  }
  return data.mpas.map(mapPublicSummary);
}

export async function getPublicMpaIncidentSummary(
  mpaId: string,
  signal?: AbortSignal,
): Promise<PublicIncidentSummary> {
  const data = await api.get<unknown>(
    `/public/mpas/${encodeURIComponent(mpaId)}/incidents/`,
    { authenticated: false, signal },
  );
  return mapPublicSummary(data);
}
