import { api, apiBaseUrl } from "./client.ts";
import { ApiError } from "./errors.ts";
import type { MPA } from "../data/mockData.ts";
import type { GisExtent } from "../lib/gisArea.ts";

export interface BackendMpaDto {
  id: string;
  name: string;
  short_name?: string | null;
  mpa_type: string;
  sitio?: string | null;
  barangay: string | null;
  municipality?: string | null;
  province?: string | null;
  declared_area_ha?: string | number | null;
  status: "active" | "pending" | "review" | "archived";
  date_established: string | null;
  archived: boolean;
  archived_at: string | null;
  component_count: number;
  location_description?: string | null;
  public_description?: string | null;
  public_history?: string | null;
  archive_reason?: string | null;
  created_at?: string;
  updated_at?: string;
  primary_ordinance_status?: "available" | "linked" | "ambiguous";
  primary_ordinance?: {
    id: string;
    number: string;
    title: string;
  } | null;
  /** Server-calculated current-only extent; absent from older backends. */
  calculated_extent?: {
    area_ha: number | null;
    complete: boolean;
    boundary_version_ids: string[];
  } | null;
}

export interface PaginatedMpaResponse {
  count: number;
  next: string | null;
  previous: string | null;
  results: BackendMpaDto[];
}

export interface MpaListFilters {
  status?: BackendMpaDto["status"];
  lifecycle_status?: "active" | "archived";
  mpa_type?: string;
  barangay?: string;
  search?: string;
  ordering?: "name" | "-name";
}

export interface MpaListOptions extends MpaListFilters {
  page?: number;
  page_size?: number;
  signal?: AbortSignal;
}

/** Every whole-MPA classification the backend recognises (an existing record may hold any of them). */
export const SUPPORTED_MPA_TYPES = [
  "locally-managed",
  "nipas-seascape",
  "marine sanctuary",
  "marine reserve",
] as const;

/**
 * POL-01: the project's adopted whole-MPA classification framework. Only these are offered for new records and new classification
 * assignments (registration, editing, Staff proposals); an existing record's recorded value is kept until an authorized person changes it.
 */
export const ASSIGNABLE_MPA_TYPES = [
  "locally-managed",
  "nipas-seascape",
] as const;

export interface MpaMetadataInput {
  name: string;
  mpaType: string;
  shortName?: string | null;
  sitio?: string | null;
  barangay?: string | null;
  municipality?: string | null;
  province?: string | null;
  declaredAreaHa?: number | null;
  locationDescription?: string | null;
  dateEstablished?: string | null;
  publicDescription?: string | null;
  publicHistory?: string | null;
}

function isOptionalNullableString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === "string";
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isPrimaryOrdinance(value: unknown): value is NonNullable<BackendMpaDto["primary_ordinance"]> {
  return Boolean(
    value &&
    typeof value === "object" &&
    "id" in value &&
    typeof value.id === "string" &&
    "number" in value &&
    typeof value.number === "string" &&
    "title" in value &&
    typeof value.title === "string",
  );
}

function assertBackendMpaDto(dto: unknown): asserts dto is BackendMpaDto {
  const objectDto = dto && typeof dto === "object" ? dto : undefined;
  const hasPrimaryOrdinanceStatus = Boolean(
    objectDto && "primary_ordinance_status" in objectDto,
  );
  const hasPrimaryOrdinance = Boolean(
    objectDto && "primary_ordinance" in objectDto,
  );
  const primaryOrdinanceStatus = objectDto && "primary_ordinance_status" in objectDto
    ? objectDto.primary_ordinance_status
    : undefined;
  const primaryOrdinance = objectDto && "primary_ordinance" in objectDto
    ? objectDto.primary_ordinance
    : undefined;
  if (
    !dto ||
    typeof dto !== "object" ||
    !("id" in dto) ||
    typeof dto.id !== "string" ||
    !("name" in dto) ||
    typeof dto.name !== "string" ||
    ("short_name" in dto && !isOptionalNullableString(dto.short_name)) ||
    !("mpa_type" in dto) ||
    typeof dto.mpa_type !== "string" ||
    ("sitio" in dto && !isOptionalNullableString(dto.sitio)) ||
    !("status" in dto) ||
    typeof dto.status !== "string" ||
    !["active", "pending", "review", "archived"].includes(dto.status) ||
    !("archived" in dto) ||
    typeof dto.archived !== "boolean" ||
    !("component_count" in dto) ||
    typeof dto.component_count !== "number" ||
    !Number.isInteger(dto.component_count) ||
    dto.component_count < 0 ||
    !("barangay" in dto) ||
    !isNullableString(dto.barangay) ||
    !("date_established" in dto) ||
    !isNullableString(dto.date_established) ||
    !("archived_at" in dto) ||
    !isNullableString(dto.archived_at) ||
    ("municipality" in dto && !isOptionalNullableString(dto.municipality)) ||
    ("province" in dto && !isOptionalNullableString(dto.province)) ||
    ("declared_area_ha" in dto
      && dto.declared_area_ha !== null
      && ((typeof dto.declared_area_ha !== "number"
        && typeof dto.declared_area_ha !== "string")
        || !Number.isFinite(Number(dto.declared_area_ha)))) ||
    ("archive_reason" in dto && !isOptionalNullableString(dto.archive_reason)) ||
    ("location_description" in dto && !isOptionalNullableString(dto.location_description)) ||
    ("public_description" in dto && !isOptionalNullableString(dto.public_description)) ||
    ("public_history" in dto && !isOptionalNullableString(dto.public_history)) ||
    ("created_at" in dto && !isOptionalString(dto.created_at)) ||
    ("updated_at" in dto && !isOptionalString(dto.updated_at))
    || (hasPrimaryOrdinanceStatus
      && !["available", "linked", "ambiguous"].includes(String(primaryOrdinanceStatus)))
    || (hasPrimaryOrdinance
      && primaryOrdinance !== null
      && !isPrimaryOrdinance(primaryOrdinance))
    || (primaryOrdinanceStatus === "linked"
      && !isPrimaryOrdinance(primaryOrdinance))
    || ((primaryOrdinanceStatus === "available"
      || primaryOrdinanceStatus === "ambiguous")
      && primaryOrdinance !== null
      && primaryOrdinance !== undefined)
  ) {
    throw new ApiError("The server returned an invalid MPA response.", {
      code: "INVALID_MPA_RESPONSE",
    });
  }
}

/** Accepts only a well-formed extent; anything else is treated as not calculated (never repaired or estimated). */
export function mapCalculatedExtent(value: unknown): GisExtent | undefined {
  if (!value || typeof value !== "object") return undefined;
  const extent = value as Record<string, unknown>;
  const areaHa = extent.area_ha;
  if (!(areaHa === null || (typeof areaHa === "number" && Number.isFinite(areaHa) && areaHa >= 0))) return undefined;
  if (typeof extent.complete !== "boolean") return undefined;
  const ids = extent.boundary_version_ids;
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) return undefined;
  return { areaHa: areaHa as number | null, complete: extent.complete, boundaryVersionIds: [...ids] as string[] };
}

export function mapBackendMpa(dto: BackendMpaDto): MPA {
  assertBackendMpaDto(dto);

  return {
    id: dto.id,
    name: dto.name,
    shortName: dto.short_name ?? undefined,
    type: dto.mpa_type,
    ordinanceNumber: "",
    dateEstablished: dto.date_established ?? "",
    area: Number.NaN,
    coordinates: [],
    barangay: dto.barangay ?? "",
    sitio: dto.sitio ?? undefined,
    municipality: dto.municipality ?? undefined,
    province: dto.province ?? undefined,
    declaredAreaHa: dto.declared_area_ha == null
      ? undefined
      : Number(dto.declared_area_ha),
    status: dto.status,
    archived: dto.archived,
    archivedAt: dto.archived_at ?? undefined,
    archiveReason: dto.archive_reason ?? undefined,
    componentCount: dto.component_count,
    locationDescription: dto.location_description ?? undefined,
    publicDescription: dto.public_description ?? undefined,
    publicHistory: dto.public_history ?? undefined,
    primaryOrdinanceStatus: dto.primary_ordinance_status ?? "unknown",
    primaryOrdinance: dto.primary_ordinance ?? undefined,
    createdAt: dto.created_at,
    updatedAt: dto.updated_at,
    gisExtent: mapCalculatedExtent(dto.calculated_extent),
    ecosystems: {
      mangrove: Number.NaN,
      seagrass: Number.NaN,
      coralReef: Number.NaN,
    },
  };
}

export async function listMpas(options: MpaListOptions = {}): Promise<PaginatedMpaResponse> {
  const { signal, page = 1, page_size = 100, ...filters } = options;
  const query = new URLSearchParams();
  query.set("page", String(page));
  query.set("page_size", String(Math.min(Math.max(1, page_size), 100)));
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value.trim() !== "") query.set(key, value.trim());
  });
  const response = await api.get<unknown>(`/mpas/?${query.toString()}`, { signal });
  if (
    !response ||
    typeof response !== "object" ||
    !("count" in response) ||
    typeof response.count !== "number" ||
    !Number.isInteger(response.count) ||
    response.count < 0 ||
    !("results" in response) ||
    !Array.isArray(response.results) ||
    !("next" in response) ||
    !isNullableString(response.next) ||
    !("previous" in response) ||
    !isNullableString(response.previous)
  ) {
    throw new ApiError("The server returned invalid MPA pagination data.", {
      code: "INVALID_MPA_PAGINATION",
    });
  }
  const results: BackendMpaDto[] = response.results.map((result: unknown) => {
    assertBackendMpaDto(result);
    return result;
  });
  return {
    count: response.count,
    next: response.next,
    previous: response.previous,
    results,
  };
}

export async function listAllMpas(
  options: MpaListFilters & { signal?: AbortSignal } = {},
): Promise<{ count: number; results: BackendMpaDto[] }> {
  const { signal, ...filters } = options;
  const firstPage = await listMpas({ ...filters, page: 1, page_size: 100, signal });
  const results = [...firstPage.results];
  let next = firstPage.next;
  let expectedPage = 2;
  const seenIds = new Set(results.map((result) => result.id));
  while (next) {
    if (signal?.aborted) throw new DOMException("The request was aborted.", "AbortError");
    const pageUrl = new URL(next, apiBaseUrl);
    const page = Number(pageUrl.searchParams.get("page"));
    if (!Number.isInteger(page) || page !== expectedPage) {
      throw new ApiError("The server returned invalid MPA pagination data.", {
        code: "INVALID_MPA_PAGINATION",
      });
    }
    expectedPage += 1;
    const response = await listMpas({ ...filters, page, page_size: 100, signal });
    if (response.count !== firstPage.count) {
      throw new ApiError("MPA data changed while loading pages. Please retry.", {
        code: "MPA_PAGINATION_CHANGED",
      });
    }
    for (const result of response.results) {
      if (seenIds.has(result.id)) {
        throw new ApiError("MPA data changed while loading pages. Please retry.", {
          code: "MPA_PAGINATION_CHANGED",
        });
      }
      seenIds.add(result.id);
      results.push(result);
    }
    next = response.next;
  }
  if (results.length !== firstPage.count) {
    throw new ApiError("The server returned an incomplete MPA list. Please retry.", {
      code: "INCOMPLETE_MPA_LIST",
    });
  }
  return { count: firstPage.count, results };
}

export async function getMpa(id: string, signal?: AbortSignal): Promise<BackendMpaDto> {
  if (!id.trim()) {
    throw new ApiError("An MPA ID is required.", { code: "INVALID_MPA_ID" });
  }
  const dto = await api.get<unknown>(`/mpas/${encodeURIComponent(id)}/`, { signal });
  assertBackendMpaDto(dto);
  mapBackendMpa(dto);
  return dto;
}

/** Justification and legal source required when `declared_area_ha` changes (Admin edits and Staff proposals). */
export interface DeclaredAreaSourceInput {
  justification: string;
  sourceOrdinanceId?: string | null;
  sourceReference?: string | null;
}

export function declaredAreaSourcePayload(source: DeclaredAreaSourceInput): Record<string, unknown> {
  return {
    justification: source.justification.trim(),
    ...(source.sourceOrdinanceId ? { source_ordinance_id: source.sourceOrdinanceId } : {}),
    ...(source.sourceReference?.trim() ? { source_reference: source.sourceReference.trim() } : {}),
  };
}

export function mapMpaMetadataInput(
  input: MpaMetadataInput,
  includeOmittedFields: boolean,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    name: input.name,
    mpa_type: input.mpaType,
  };
  const optionalFields: [keyof MpaMetadataInput, string][] = [
    ["shortName", "short_name"],
    ["sitio", "sitio"],
    ["barangay", "barangay"],
    ["municipality", "municipality"],
    ["province", "province"],
    ["declaredAreaHa", "declared_area_ha"],
    ["locationDescription", "location_description"],
    ["dateEstablished", "date_established"],
    ["publicDescription", "public_description"],
    ["publicHistory", "public_history"],
  ];
  optionalFields.forEach(([inputKey, apiKey]) => {
    const value = input[inputKey];
    if (includeOmittedFields || value !== undefined) {
      payload[apiKey] = value ?? null;
    }
  });
  return payload;
}

export async function createMpa(input: MpaMetadataInput): Promise<BackendMpaDto> {
  const dto = await api.post<unknown>("/mpas/", mapMpaMetadataInput(input, true));
  assertBackendMpaDto(dto);
  mapBackendMpa(dto);
  return dto;
}

const METADATA_API_KEYS: Record<keyof MpaMetadataInput, string> = {
  name: "name",
  mpaType: "mpa_type",
  shortName: "short_name",
  sitio: "sitio",
  barangay: "barangay",
  municipality: "municipality",
  province: "province",
  declaredAreaHa: "declared_area_ha",
  locationDescription: "location_description",
  dateEstablished: "date_established",
  publicDescription: "public_description",
  publicHistory: "public_history",
};

/** Only the fields present in `changes` (a field set to null clears it); nothing else is sent, so nothing else can be overwritten. */
export function mapMpaMetadataPatch(changes: Partial<MpaMetadataInput>): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  (Object.keys(changes) as (keyof MpaMetadataInput)[]).forEach((key) => {
    if (changes[key] === undefined) return;
    payload[METADATA_API_KEYS[key]] = changes[key];
  });
  return payload;
}

/**
 * Partial metadata update (Phase 2E-D): PATCH exactly the changed fields. The backend writes only the fields it receives and audits
 * them as the changed fields. Refuses an empty change set instead of sending a request the server would reject.
 */
export async function updateMpaFields(
  id: string,
  changes: Partial<MpaMetadataInput>,
  options: { declaredAreaSource?: DeclaredAreaSourceInput } = {},
): Promise<BackendMpaDto> {
  if (!id.trim()) {
    throw new ApiError("An MPA ID is required.", { code: "INVALID_MPA_ID" });
  }
  const payload = mapMpaMetadataPatch(changes);
  if (Object.keys(payload).length === 0) {
    throw new ApiError("No MPA metadata changes to save.", { code: "EMPTY_MPA_UPDATE" });
  }
  const dto = await api.patch<unknown>(
    `/mpas/${encodeURIComponent(id)}/`,
    {
      ...payload,
      ...(options.declaredAreaSource ? { declared_area_source: declaredAreaSourcePayload(options.declaredAreaSource) } : {}),
    },
  );
  assertBackendMpaDto(dto);
  mapBackendMpa(dto);
  return dto;
}

/** Admin-only direct lifecycle changes (Phase 2E-H). Staff request the same changes through `submitApprovalRequest`. */
export async function archiveMpa(id: string, reason: string): Promise<void> {
  if (!id.trim()) throw new ApiError("An MPA ID is required.", { code: "INVALID_MPA_ID" });
  if (!reason.trim()) throw new ApiError("A reason is required to archive an MPA.", { code: "LIFECYCLE_REASON_REQUIRED" });
  await api.post<unknown>(`/mpas/${encodeURIComponent(id)}/archive/`, { reason: reason.trim() });
}

export async function reactivateMpa(id: string, reason?: string): Promise<void> {
  if (!id.trim()) throw new ApiError("An MPA ID is required.", { code: "INVALID_MPA_ID" });
  await api.post<unknown>(`/mpas/${encodeURIComponent(id)}/reactivate/`, reason?.trim() ? { reason: reason.trim() } : {});
}

export async function updateMpa(
  id: string,
  input: MpaMetadataInput,
  options: { declaredAreaSource?: DeclaredAreaSourceInput } = {},
): Promise<BackendMpaDto> {
  if (!id.trim()) {
    throw new ApiError("An MPA ID is required.", { code: "INVALID_MPA_ID" });
  }
  const dto = await api.patch<unknown>(
    `/mpas/${encodeURIComponent(id)}/`,
    {
      ...mapMpaMetadataInput(input, false),
      ...(options.declaredAreaSource ? { declared_area_source: declaredAreaSourcePayload(options.declaredAreaSource) } : {}),
    },
  );
  assertBackendMpaDto(dto);
  mapBackendMpa(dto);
  return dto;
}
