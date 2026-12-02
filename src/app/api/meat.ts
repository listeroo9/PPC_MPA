import { api } from "./client.ts";
import { ApiError } from "./errors.ts";
import {
  buildListQuery,
  collectAllPages,
  parsePaginatedResult,
  type PaginatedResult,
  type PaginationOptions,
} from "./pagination.ts";
import {
  MEAT_FOCUS_ITEM_GROUPS,
  MEAT_ITEMS,
  createEmptyMeatAnswers,
  type MeatAssessment,
  type MeatAssessmentStatus,
  type MeatItemAnswer,
  type MeatItemDefinition,
  type MeatManagementFocus,
} from "../lib/meatAssessment.ts";

interface MeatItemDto {
  meat_item_id: string;
  item_code: string;
  level_number: number;
  section_code: string | null;
  title: string;
  guide_question: string;
  verification_guidance: string | null;
  max_points: number;
  is_threshold: boolean;
  sequence_number: number;
}

interface MeatResponseDto {
  item_code: string;
  actual_points: 0 | 1 | 3 | null;
  remarks: string | null;
}

interface MeatAssessmentDto {
  assessment_id: string;
  mpa_id: string;
  mpa_name: string;
  assessment_date: string;
  submitted_by_id: string;
  submitted_by_name: string;
  status: "draft" | "submitted" | "reviewed" | "returned";
  evaluator_name: string;
  evaluator_organization: string | null;
  evaluator_role: string | null;
  notes: string | null;
  admin_feedback: string | null;
  reviewed_by_id: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  returned_by_id: string | null;
  returned_by_name: string | null;
  returned_at: string | null;
  created_at: string;
  updated_at: string;
  responses: MeatResponseDto[];
}

interface PublicMeatFocusScoreDto {
  actual: number;
  max: number;
  percentage: number;
  item_codes: string[];
}

interface PublicMeatResultDto {
  management_level_achieved: "Under Establishment" | "Established" | "Strengthened" | "Sustained" | "Institutionalized";
  total_cumulative_score: number;
  overall_rating: "Fair" | "Good" | "Very Good" | "Excellent" | "Unresolved (24)";
  management_focus_scores: Record<string, PublicMeatFocusScoreDto>;
}

export interface PublicMeatAssessmentProjection {
  mpa_id: string;
  /** Null when System Settings withhold assessment dates from public effectiveness views (showAssessmentDates). */
  assessment_date: string | null;
  result: PublicMeatResultDto | null;
}

export interface MeatAssessmentWriteInput {
  mpaId: string;
  assessmentDate: string;
  evaluatorName: string;
  evaluatorOrganization: string;
  evaluatorRole: string;
  notes: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalidResponse(message: string, code: string): ApiError {
  return new ApiError(message, { code });
}

function assertMeatItem(value: unknown): asserts value is MeatItemDto {
  if (
    !isRecord(value)
    || typeof value.meat_item_id !== "string"
    || typeof value.item_code !== "string"
    || !Number.isInteger(value.level_number)
    || !(typeof value.section_code === "string" || value.section_code === null)
    || typeof value.title !== "string"
    || typeof value.guide_question !== "string"
    || !(typeof value.verification_guidance === "string" || value.verification_guidance === null)
    || typeof value.max_points !== "number"
    || ![1, 3].includes(value.max_points)
    || typeof value.is_threshold !== "boolean"
    || !Number.isInteger(value.sequence_number)
  ) {
    throw invalidResponse("The server returned an invalid MEAT catalog item.", "INVALID_MEAT_ITEM");
  }
}

function assertAssessment(value: unknown): asserts value is MeatAssessmentDto {
  if (
    !isRecord(value)
    || typeof value.assessment_id !== "string"
    || typeof value.mpa_id !== "string"
    || typeof value.mpa_name !== "string"
    || typeof value.assessment_date !== "string"
    || typeof value.submitted_by_id !== "string"
    || typeof value.submitted_by_name !== "string"
    || !["draft", "submitted", "reviewed", "returned"].includes(String(value.status))
    || typeof value.evaluator_name !== "string"
    || !(typeof value.evaluator_organization === "string" || value.evaluator_organization === null)
    || !(typeof value.evaluator_role === "string" || value.evaluator_role === null)
    || !(typeof value.notes === "string" || value.notes === null)
    || !(typeof value.admin_feedback === "string" || value.admin_feedback === null)
    || !(typeof value.reviewed_by_id === "string" || value.reviewed_by_id === null)
    || !(typeof value.reviewed_by_name === "string" || value.reviewed_by_name === null)
    || !(typeof value.reviewed_at === "string" || value.reviewed_at === null)
    || !(typeof value.returned_by_id === "string" || value.returned_by_id === null)
    || !(typeof value.returned_by_name === "string" || value.returned_by_name === null)
    || !(typeof value.returned_at === "string" || value.returned_at === null)
    || typeof value.created_at !== "string"
    || typeof value.updated_at !== "string"
    || !Array.isArray(value.responses)
  ) {
    throw invalidResponse("The server returned an invalid MEAT assessment.", "INVALID_MEAT_ASSESSMENT");
  }
  value.responses.forEach(assertMeatResponse);
}

function assertMeatResponse(value: unknown): asserts value is MeatResponseDto {
  if (
    !isRecord(value)
    || typeof value.item_code !== "string"
    || !(value.actual_points === null || (
      typeof value.actual_points === "number"
      && [0, 1, 3].includes(value.actual_points)
    ))
    || !(typeof value.remarks === "string" || value.remarks === null)
  ) {
    throw invalidResponse("The server returned an invalid MEAT response.", "INVALID_MEAT_RESPONSE");
  }
}

const focusByItemCode = new Map<string, MeatManagementFocus>(
  Object.entries(MEAT_FOCUS_ITEM_GROUPS).flatMap(([focus, group]) =>
    group.itemIds.map((itemCode) => [itemCode, focus as MeatManagementFocus]),
  ),
);
const fixtureItemsByCode = new Map(MEAT_ITEMS.map((item) => [item.id, item]));

function mapMeatItem(dto: MeatItemDto): MeatItemDefinition {
  assertMeatItem(dto);
  const fixture = fixtureItemsByCode.get(dto.item_code);
  return {
    id: dto.item_code,
    level: dto.level_number as 1 | 2 | 3 | 4,
    section: dto.section_code || "",
    sectionTitle: fixture?.sectionTitle || dto.section_code || "",
    criterion: dto.title,
    guideQuestion: dto.guide_question,
    verification: dto.verification_guidance || "",
    allowablePoints: dto.max_points as 1 | 3,
    threshold: dto.is_threshold,
    focus: focusByItemCode.get(dto.item_code) || "management-plan",
  };
}

function statusFromDto(status: MeatAssessmentDto["status"]): MeatAssessmentStatus {
  return status[0].toUpperCase() + status.slice(1) as MeatAssessmentStatus;
}

function mapAssessment(dto: MeatAssessmentDto, catalog: MeatItemDefinition[]): MeatAssessment {
  assertAssessment(dto);
  const answers: Record<string, MeatItemAnswer> = createEmptyMeatAnswers(catalog);
  for (const response of dto.responses) {
    if (!answers[response.item_code]) continue;
    answers[response.item_code] = {
      points: response.actual_points,
      remarks: response.remarks || "",
    };
  }
  return {
    id: dto.assessment_id,
    schema: "mpa-meat-2011",
    mpaId: dto.mpa_id,
    mpaName: dto.mpa_name,
    assessmentDate: dto.assessment_date,
    evaluatorName: dto.evaluator_name,
    evaluatorOrganization: dto.evaluator_organization || "",
    evaluatorRole: dto.evaluator_role || "",
    remarks: dto.notes || "",
    answers,
    status: statusFromDto(dto.status),
    submittedBy: dto.submitted_by_id,
    submittedByName: dto.submitted_by_name,
    createdAt: dto.created_at,
    updatedAt: dto.updated_at,
    adminFeedback: dto.admin_feedback || undefined,
    reviewedBy: dto.reviewed_by_id || undefined,
    reviewedByName: dto.reviewed_by_name || undefined,
    reviewedAt: dto.reviewed_at || undefined,
    returnedBy: dto.returned_by_id || undefined,
    returnedAt: dto.returned_at || undefined,
  };
}

export async function listMeatItems(signal?: AbortSignal): Promise<MeatItemDefinition[]> {
  const response = await api.get<unknown>("/meat-items/", { signal });
  if (!Array.isArray(response)) {
    throw invalidResponse("The server returned an invalid MEAT catalog.", "INVALID_MEAT_CATALOG");
  }
  response.forEach(assertMeatItem);
  return response.map(mapMeatItem);
}

export async function listMeatAssessments(
  catalog: MeatItemDefinition[],
  options: PaginationOptions & { signal?: AbortSignal } = {},
): Promise<PaginatedResult<MeatAssessment>> {
  const query = buildListQuery({ page: options.page, page_size: options.pageSize });
  return api.get<unknown>(`/meat-assessments/${query}`, { signal: options.signal })
    .then((response) => parsePaginatedResult(
      response,
      (item) => mapAssessment(item as MeatAssessmentDto, catalog),
      "The server returned an invalid MEAT assessment list.",
      "INVALID_MEAT_ASSESSMENTS",
    ));
}

export async function listAllMeatAssessments(
  catalog: MeatItemDefinition[],
  signal?: AbortSignal,
): Promise<MeatAssessment[]> {
  return collectAllPages((page) => listMeatAssessments(catalog, {
    page,
    pageSize: 100,
    signal,
  }));
}

export async function getMeatAssessment(
  assessmentId: string,
  catalog: MeatItemDefinition[],
  signal?: AbortSignal,
): Promise<MeatAssessment> {
  const response = await api.get<unknown>(`/meat-assessments/${encodeURIComponent(assessmentId)}/`, { signal });
  assertAssessment(response);
  return mapAssessment(response, catalog);
}

function writeMetadata(input: MeatAssessmentWriteInput) {
  return {
    mpa_id: input.mpaId,
    assessment_date: input.assessmentDate,
    evaluator_name: input.evaluatorName,
    evaluator_organization: input.evaluatorOrganization,
    evaluator_role: input.evaluatorRole,
    notes: input.notes,
  };
}

export async function createMeatDraft(
  input: MeatAssessmentWriteInput,
  catalog: MeatItemDefinition[],
): Promise<MeatAssessment> {
  const response = await api.post<unknown>("/meat-assessments/", writeMetadata(input));
  assertAssessment(response);
  return mapAssessment(response, catalog);
}

export async function updateMeatDraft(
  assessmentId: string,
  input: MeatAssessmentWriteInput,
  catalog: MeatItemDefinition[],
): Promise<MeatAssessment> {
  const response = await api.patch<unknown>(
    `/meat-assessments/${encodeURIComponent(assessmentId)}/`,
    writeMetadata(input),
  );
  assertAssessment(response);
  return mapAssessment(response, catalog);
}

export async function saveMeatResponses(
  assessmentId: string,
  answers: Record<string, MeatItemAnswer>,
  catalog: MeatItemDefinition[],
): Promise<MeatAssessment> {
  const response = await api.put<unknown>(
    `/meat-assessments/${encodeURIComponent(assessmentId)}/responses/`,
    {
      responses: catalog.map((item) => ({
        item_code: item.id,
        actual_points: answers[item.id]?.points ?? null,
        remarks: answers[item.id]?.remarks || "",
      })),
    },
  );
  assertAssessment(response);
  return mapAssessment(response, catalog);
}

export async function submitMeatAssessment(
  assessmentId: string,
  catalog: MeatItemDefinition[],
): Promise<MeatAssessment> {
  const response = await api.post<unknown>(
    `/meat-assessments/${encodeURIComponent(assessmentId)}/submit/`,
    {},
  );
  assertAssessment(response);
  return mapAssessment(response, catalog);
}

export async function returnMeatAssessment(
  assessmentId: string,
  reason: string,
  catalog: MeatItemDefinition[],
): Promise<MeatAssessment> {
  const response = await api.post<unknown>(
    `/meat-assessments/${encodeURIComponent(assessmentId)}/return/`,
    { reason },
  );
  assertAssessment(response);
  return mapAssessment(response, catalog);
}

export async function reviewMeatAssessment(
  assessmentId: string,
  catalog: MeatItemDefinition[],
): Promise<MeatAssessment> {
  const response = await api.post<unknown>(
    `/meat-assessments/${encodeURIComponent(assessmentId)}/review/`,
    {},
  );
  assertAssessment(response);
  return mapAssessment(response, catalog);
}

export async function listPublicLatestMeatAssessments(
  signal?: AbortSignal,
): Promise<PublicMeatAssessmentProjection[]> {
  const response = await api.get<unknown>("/public/meat-effectiveness/", {
    authenticated: false,
    signal,
  });
  if (!Array.isArray(response)) {
    throw invalidResponse("The server returned invalid public MEAT data.", "INVALID_PUBLIC_MEAT");
  }
  return response.map((raw): PublicMeatAssessmentProjection => {
    if (
      !isRecord(raw)
      || typeof raw.mpa_id !== "string"
      || !(raw.assessment_date === null || typeof raw.assessment_date === "string")
      || !(raw.result === null || isRecord(raw.result))
    ) {
      throw invalidResponse("The server returned invalid public MEAT data.", "INVALID_PUBLIC_MEAT");
    }
    if (raw.result !== null) {
      const result = raw.result;
      if (
        !["Under Establishment", "Established", "Strengthened", "Sustained", "Institutionalized"].includes(String(result.management_level_achieved))
        || !Number.isInteger(result.total_cumulative_score)
        || !["Fair", "Good", "Very Good", "Excellent", "Unresolved (24)"].includes(String(result.overall_rating))
        || !isRecord(result.management_focus_scores)
      ) {
        throw invalidResponse("The server returned an invalid public MEAT result.", "INVALID_PUBLIC_MEAT_RESULT");
      }
      for (const score of Object.values(result.management_focus_scores)) {
        if (
          !isRecord(score)
          || !Number.isInteger(score.actual)
          || !Number.isInteger(score.max)
          || typeof score.percentage !== "number"
          || !Array.isArray(score.item_codes)
          || !score.item_codes.every((code) => typeof code === "string")
        ) {
          throw invalidResponse("The server returned an invalid public MEAT focus score.", "INVALID_PUBLIC_MEAT_RESULT");
        }
      }
    }
    return {
      mpa_id: raw.mpa_id,
      assessment_date: raw.assessment_date,
      result: raw.result as PublicMeatResultDto | null,
    };
  });
}

// --- Reviewed MEAT results for Analytics & Reports ---------------------------------------------------------------------

export const MEAT_MANAGEMENT_LEVELS = ["Under Establishment", "Established", "Strengthened", "Sustained", "Institutionalized"] as const;
export const MEAT_OVERALL_RATINGS = ["Fair", "Good", "Very Good", "Excellent", "Unresolved (24)"] as const;
export type MeatManagementLevel = typeof MEAT_MANAGEMENT_LEVELS[number];
export type MeatOverallRating = typeof MEAT_OVERALL_RATINGS[number];

/** The backend's MEAT 2011 result (`calculate_meat_result`, the only scoring authority): only the fields reports present. */
export interface MeatBackendResult {
  managementLevelAchieved: MeatManagementLevel;
  overallRating: MeatOverallRating;
  totalCumulativeScore: number;
}

/** One reviewed assessment as Analytics & Reports uses it. `result` is null when the backend could not calculate one. */
export interface ReviewedMeatResult {
  id: string;
  mpaId: string;
  mpaName: string;
  assessmentDate: string;
  updatedAt: string;
  reviewedAt: string | null;
  evaluatorName: string;
  result: MeatBackendResult | null;
}

function parseBackendResult(value: unknown): MeatBackendResult | null {
  if (value === null) return null;
  if (
    !isRecord(value)
    || !MEAT_MANAGEMENT_LEVELS.includes(value.management_level_achieved as MeatManagementLevel)
    || !MEAT_OVERALL_RATINGS.includes(value.overall_rating as MeatOverallRating)
    || typeof value.total_cumulative_score !== "number"
    || !Number.isInteger(value.total_cumulative_score)
    || value.total_cumulative_score < 0
  ) {
    throw invalidResponse("The server returned an invalid MEAT result.", "INVALID_MEAT_RESULT");
  }
  return {
    managementLevelAchieved: value.management_level_achieved as MeatManagementLevel,
    overallRating: value.overall_rating as MeatOverallRating,
    totalCumulativeScore: value.total_cumulative_score,
  };
}

interface AssessmentListRow {
  id: string;
  status: string;
  row: ReviewedMeatResult;
}

function parseResultRow(value: unknown): AssessmentListRow {
  if (
    !isRecord(value)
    || typeof value.assessment_id !== "string"
    || typeof value.mpa_id !== "string"
    || typeof value.mpa_name !== "string"
    || typeof value.assessment_date !== "string"
    || typeof value.updated_at !== "string"
    || typeof value.status !== "string"
    || typeof value.evaluator_name !== "string"
    || !(typeof value.reviewed_at === "string" || value.reviewed_at === null)
    || !("result" in value)
  ) {
    throw invalidResponse("The server returned an invalid MEAT assessment.", "INVALID_MEAT_ASSESSMENT");
  }
  return {
    id: value.assessment_id,
    status: value.status,
    row: {
      id: value.assessment_id,
      mpaId: value.mpa_id,
      mpaName: value.mpa_name,
      assessmentDate: value.assessment_date,
      updatedAt: value.updated_at,
      reviewedAt: value.reviewed_at,
      evaluatorName: value.evaluator_name,
      // Only a reviewed assessment's result is ever read, so another status's result is not validated.
      result: value.status === "reviewed" ? parseBackendResult(value.result) : null,
    },
  };
}

const RESULTS_PAGE_SIZE = 100;

/**
 * Every REVIEWED assessment with its backend-calculated result (Admin: all assessments). All pages are read, and the
 * collection is accepted only when it is complete: the number of distinct assessments received must equal the server's
 * `count` on every page. Anything else (a page missing or added while reading) is an error, never a partial dataset.
 */
export async function listReviewedMeatResults(signal?: AbortSignal): Promise<ReviewedMeatResult[]> {
  const rows = new Map<string, AssessmentListRow>();
  let expected: number | null = null;
  let page = 1;
  for (;;) {
    const query = buildListQuery({ page, page_size: RESULTS_PAGE_SIZE });
    const response = parsePaginatedResult(
      await api.get<unknown>(`/meat-assessments/${query}`, { signal }),
      parseResultRow,
      "The server returned an invalid MEAT assessment list.",
      "INVALID_MEAT_ASSESSMENTS",
    );
    if (expected === null) expected = response.count;
    if (response.count !== expected) {
      throw invalidResponse("The MEAT assessments changed while they were being read. Retry to load a complete set.", "INCOMPLETE_MEAT_ASSESSMENTS");
    }
    for (const item of response.results) rows.set(item.id, item);
    if (response.next === null) break;
    page += 1;
    if (page > Math.ceil(expected / RESULTS_PAGE_SIZE) + 1) {
      throw invalidResponse("The MEAT assessment list did not end as expected. Retry to load a complete set.", "INCOMPLETE_MEAT_ASSESSMENTS");
    }
  }
  if (rows.size !== expected) {
    throw invalidResponse("The MEAT assessment list was incomplete. Retry to load a complete set.", "INCOMPLETE_MEAT_ASSESSMENTS");
  }
  return [...rows.values()].filter((item) => item.status === "reviewed").map((item) => item.row);
}
