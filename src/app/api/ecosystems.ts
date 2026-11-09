import { api, apiBaseUrl } from "./client.ts";
import { ApiError } from "./errors.ts";

export type EcosystemType = "mangrove" | "seagrass" | "coral-reef";
export type EcosystemRecordKind = "baseline" | "monitoring";
export type EcosystemRecordKindValue = EcosystemRecordKind | null;
/** Release marker: only verified records can ever be published to researchers. */
export type EcosystemVerificationStatus = "unreviewed" | "verified";

export interface EcosystemRecordDto {
  ecosystem_record_id: string;
  mpa_id: string;
  mpa_name: string;
  ecosystem_type: EcosystemType;
  area_value: string | null;
  area_unit: string;
  record_kind: EcosystemRecordKindValue;
  observation_date: string | null;
  status: string | null;
  source_reference: string | null;
  source_document_id: string | null;
  recorded_by_id: string | null;
  notes: string | null;
  verification_status: EcosystemVerificationStatus;
  verified_at: string | null;
  verified_by_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface EcosystemRecord {
  id: string;
  mpaId: string;
  mpaName: string;
  ecosystemType: EcosystemType;
  areaValue: string | null;
  areaUnit: string;
  recordKind: EcosystemRecordKindValue;
  observationDate: string | null;
  status: string | null;
  sourceReference: string | null;
  sourceDocumentId: string | null;
  recordedById: string | null;
  notes: string | null;
  verificationStatus: EcosystemVerificationStatus;
  verifiedAt: string | null;
  verifiedById: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EcosystemRecordWriteInput {
  ecosystemType: EcosystemType;
  areaValue: string | null;
  areaUnit: string;
  recordKind: EcosystemRecordKind;
  observationDate: string | null;
  status?: string | null;
  sourceReference?: string | null;
  notes?: string | null;
}

export type EcosystemRecordUpdateInput =
  Omit<Partial<EcosystemRecordWriteInput>, "recordKind"> & {
    recordKind?: EcosystemRecordKindValue;
  };

export interface EcosystemRecordListFilters {
  mpa_id?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function invalidResponse(message: string, code: string): ApiError {
  return new ApiError(message, { code });
}

function assertEcosystemRecord(value: unknown): asserts value is EcosystemRecordDto {
  if (
    !isRecord(value)
    || typeof value.ecosystem_record_id !== "string"
    || typeof value.mpa_id !== "string"
    || typeof value.mpa_name !== "string"
    || !["mangrove", "seagrass", "coral-reef"].includes(String(value.ecosystem_type))
    || !(value.area_value === null || (
      typeof value.area_value === "string"
      && Number.isFinite(Number(value.area_value))
      && Number(value.area_value) >= 0
    ))
    || typeof value.area_unit !== "string"
    || !(value.record_kind === null || value.record_kind === "baseline" || value.record_kind === "monitoring")
    || !isNullableString(value.observation_date)
    || !isNullableString(value.status)
    || !isNullableString(value.source_reference)
    || !isNullableString(value.source_document_id)
    || !isNullableString(value.recorded_by_id)
    || !isNullableString(value.notes)
    || !(value.verification_status === "unreviewed" || value.verification_status === "verified")
    || !isNullableString(value.verified_at)
    || !isNullableString(value.verified_by_id)
    || typeof value.created_at !== "string"
    || typeof value.updated_at !== "string"
  ) {
    throw invalidResponse(
      "The server returned an invalid ecosystem record.",
      "INVALID_ECOSYSTEM_RECORD",
    );
  }
}

function mapEcosystemRecord(dto: EcosystemRecordDto): EcosystemRecord {
  assertEcosystemRecord(dto);
  return {
    id: dto.ecosystem_record_id,
    mpaId: dto.mpa_id,
    mpaName: dto.mpa_name,
    ecosystemType: dto.ecosystem_type,
    areaValue: dto.area_value,
    areaUnit: dto.area_unit,
    recordKind: dto.record_kind,
    observationDate: dto.observation_date,
    status: dto.status,
    sourceReference: dto.source_reference,
    sourceDocumentId: dto.source_document_id,
    recordedById: dto.recorded_by_id,
    notes: dto.notes,
    verificationStatus: dto.verification_status,
    verifiedAt: dto.verified_at,
    verifiedById: dto.verified_by_id,
    createdAt: dto.created_at,
    updatedAt: dto.updated_at,
  };
}

interface EcosystemPageDto {
  count: number;
  next: string | null;
  previous: string | null;
  results: EcosystemRecordDto[];
}

function assertPage(value: unknown): asserts value is EcosystemPageDto {
  if (
    !isRecord(value)
    || typeof value.count !== "number"
    || !Number.isInteger(value.count)
    || value.count < 0
    || !isNullableString(value.next)
    || !isNullableString(value.previous)
    || !Array.isArray(value.results)
  ) {
    throw invalidResponse(
      "The server returned invalid ecosystem pagination data.",
      "INVALID_ECOSYSTEM_PAGINATION",
    );
  }
  value.results.forEach(assertEcosystemRecord);
}

export async function listEcosystemRecords(
  filters: EcosystemRecordListFilters = {},
  signal?: AbortSignal,
): Promise<{ count: number; results: EcosystemRecord[] }> {
  const firstUrl = new URL(`${apiBaseUrl}/ecosystems/`);
  if (filters.mpa_id?.trim()) firstUrl.searchParams.set("mpa_id", filters.mpa_id.trim());
  firstUrl.searchParams.set("page", "1");
  firstUrl.searchParams.set("page_size", "100");
  const apiPath = new URL(apiBaseUrl).pathname.replace(/\/+$/, "");
  const pathFor = (url: URL) => `${url.pathname.slice(apiPath.length)}${url.search}`;
  const first = await api.get<unknown>(pathFor(firstUrl), { signal });
  assertPage(first);
  const results = [...first.results];
  const ids = new Set(results.map((record) => record.ecosystem_record_id));
  let next = first.next;
  let expectedPage = 2;
  while (next) {
    if (signal?.aborted) throw new DOMException("The request was aborted.", "AbortError");
    const nextUrl = new URL(next, apiBaseUrl);
    const page = Number(nextUrl.searchParams.get("page"));
    if (!Number.isInteger(page) || page !== expectedPage) {
      throw invalidResponse(
        "The server returned invalid ecosystem pagination data.",
        "INVALID_ECOSYSTEM_PAGINATION",
      );
    }
    expectedPage += 1;
    const pageUrl = new URL(firstUrl);
    pageUrl.searchParams.set("page", String(page));
    const response = await api.get<unknown>(pathFor(pageUrl), { signal });
    assertPage(response);
    if (response.count !== first.count) {
      throw invalidResponse(
        "Ecosystem data changed while loading pages. Please retry.",
        "ECOSYSTEM_PAGINATION_CHANGED",
      );
    }
    for (const record of response.results) {
      if (ids.has(record.ecosystem_record_id)) {
        throw invalidResponse(
          "Ecosystem data changed while loading pages. Please retry.",
          "ECOSYSTEM_PAGINATION_CHANGED",
        );
      }
      ids.add(record.ecosystem_record_id);
      results.push(record);
    }
    next = response.next;
  }
  if (results.length !== first.count) {
    throw invalidResponse(
      "The server returned an incomplete ecosystem record list.",
      "INCOMPLETE_ECOSYSTEM_LIST",
    );
  }
  return { count: first.count, results: results.map(mapEcosystemRecord) };
}

function writePayload(input: EcosystemRecordUpdateInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if ("ecosystemType" in input) payload.ecosystem_type = input.ecosystemType;
  if ("areaValue" in input) payload.area_value = input.areaValue;
  if ("areaUnit" in input) payload.area_unit = input.areaUnit;
  if ("recordKind" in input) payload.record_kind = input.recordKind;
  if ("observationDate" in input) payload.observation_date = input.observationDate;
  if ("status" in input) payload.status = input.status ?? null;
  if ("sourceReference" in input) payload.source_reference = input.sourceReference ?? null;
  if ("notes" in input) payload.notes = input.notes ?? null;
  return payload;
}

export async function createEcosystemRecord(
  mpaId: string,
  input: EcosystemRecordWriteInput,
): Promise<EcosystemRecord> {
  if (!mpaId.trim()) throw invalidResponse("An MPA ID is required.", "INVALID_MPA_ID");
  const response = await api.post<unknown>(
    `/mpas/${encodeURIComponent(mpaId)}/ecosystems/`,
    writePayload(input),
  );
  assertEcosystemRecord(response);
  if (response.mpa_id !== mpaId) {
    throw invalidResponse(
      "The server returned an ecosystem record for a different MPA.",
      "INVALID_ECOSYSTEM_OWNERSHIP",
    );
  }
  return mapEcosystemRecord(response);
}

export async function updateEcosystemRecord(
  recordId: string,
  input: EcosystemRecordUpdateInput,
): Promise<EcosystemRecord> {
  if (!recordId.trim()) {
    throw invalidResponse("An ecosystem record ID is required.", "INVALID_ECOSYSTEM_RECORD_ID");
  }
  const response = await api.patch<unknown>(
    `/ecosystems/${encodeURIComponent(recordId)}/`,
    writePayload(input),
  );
  assertEcosystemRecord(response);
  if (response.ecosystem_record_id !== recordId) {
    throw invalidResponse(
      "The server returned a different ecosystem record.",
      "INVALID_ECOSYSTEM_RECORD",
    );
  }
  return mapEcosystemRecord(response);
}

async function ecosystemVerificationCommand(recordId: string, action: "verify" | "unverify"): Promise<EcosystemRecord> {
  if (!recordId.trim()) {
    throw invalidResponse("An ecosystem record ID is required.", "INVALID_ECOSYSTEM_RECORD_ID");
  }
  const response = await api.post<unknown>(`/ecosystems/${encodeURIComponent(recordId)}/${action}/`, {});
  assertEcosystemRecord(response);
  if (response.ecosystem_record_id !== recordId) {
    throw invalidResponse("The server returned a different ecosystem record.", "INVALID_ECOSYSTEM_RECORD");
  }
  return mapEcosystemRecord(response);
}

/** Admin only. Marks a complete, sourced, hectare-based record as verified (immutable until returned). */
export function verifyEcosystemRecord(recordId: string): Promise<EcosystemRecord> {
  return ecosystemVerificationCommand(recordId, "verify");
}

/** Admin only. Returns a verified record to unreviewed so it can be edited again. */
export function unverifyEcosystemRecord(recordId: string): Promise<EcosystemRecord> {
  return ecosystemVerificationCommand(recordId, "unverify");
}
