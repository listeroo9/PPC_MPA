import { api, apiBaseUrl } from "./client.ts";
import { ApiError } from "./errors.ts";
import type {
  MpaBoundaryVersion,
  MpaCoordinateSource,
  MpaOrdinanceReference,
  MpaSpatialComponent,
  MpaSpatialGeometry,
  MpaSpatialPolygon,
} from "../data/mockData.ts";
import type { VerificationStatus } from "../lib/ordinanceImport.ts";
import { gisAreaFromApi } from "../lib/gisArea.ts";

export type SpatialComponentStatus = "active" | "retired";
export type BoundaryVersionStatus = "draft" | "pending" | "current" | "historical" | "rejected";
export type BoundaryVerificationStatus = VerificationStatus | null;

export interface OrdinanceReferenceDto {
  ordinance_id: string;
  ordinance_number: string;
  title: string;
}

export interface SpatialComponentDto {
  component_id: string;
  mpa_id: string;
  name: string;
  component_type: string;
  parent_component_id: string | null;
  display_order: number;
  status: SpatialComponentStatus;
  retired_at: string | null;
  retirement_reason: string | null;
  establishing_ordinance: OrdinanceReferenceDto | null;
}

export interface SpatialComponentDetailDto extends SpatialComponentDto {
  zone_name: string | null;
  site_name: string | null;
  boundary_description: string | null;
  created_at: string;
  updated_at: string;
}

export interface SpatialComponentCreateInput {
  name: string;
  componentType: string;
  parentComponentId?: string | null;
  displayOrder: number;
  zoneName?: string | null;
  siteName?: string | null;
  boundaryDescription?: string | null;
}

export type SpatialComponentUpdateInput = Partial<SpatialComponentCreateInput>;

export interface BoundaryHistoryDto {
  boundary_version_id: string;
  spatial_component_id: string;
  status: BoundaryVersionStatus;
  verification_status: BoundaryVerificationStatus;
  effective_date: string | null;
  source_ordinance: OrdinanceReferenceDto | null;
  declared_area_ha: string | null;
  coordinate_source?: MpaCoordinateSource | null;
  reviewer_id: string | null;
  reviewer_name: string | null;
  reviewed_at: string | null;
  verification_note: string | null;
  source_checked: boolean | null;
  /** Draft owner (present from Phase 2B). */
  created_by_id?: string | null;
  created_at: string;
  updated_at: string;
}

export type GeoJsonGeometryDto =
  | { type: "Polygon"; coordinates: number[][][] }
  | { type: "MultiPolygon"; coordinates: number[][][][] };

export interface BoundaryDetailDto extends BoundaryHistoryDto {
  geometry: GeoJsonGeometryDto | null;
  /** PostGIS area of exactly this version's geometry (hectares); null when it cannot be measured; absent from older backends. */
  calculated_area_ha?: number | null;
}

export interface BoundaryDraftInput {
  geometry?: GeoJsonGeometryDto;
  sourceOrdinanceId?: string | null;
  effectiveDate?: string | null;
  declaredAreaHa?: string | null;
  coordinateSource?: MpaCoordinateSource | null;
}

export interface PaginatedSpatialResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

const COMPONENT_STATUSES: SpatialComponentStatus[] = ["active", "retired"];
const BOUNDARY_STATUSES: BoundaryVersionStatus[] = ["draft", "pending", "current", "historical", "rejected"];
const VERIFICATION_STATUSES: VerificationStatus[] = ["unreviewed", "reviewed", "verified", "rejected", "unresolved"];

function invalidResponse(message: string, code: string): ApiError {
  return new ApiError(message, { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isOptionalNullableString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === "string";
}

function isNullableBoolean(value: unknown): value is boolean | null {
  return value === null || typeof value === "boolean";
}

function isOrdinanceReference(value: unknown): value is OrdinanceReferenceDto | null {
  return value === null || (
    isRecord(value)
    && typeof value.ordinance_id === "string"
    && typeof value.ordinance_number === "string"
    && typeof value.title === "string"
  );
}

function isCoordinateSource(value: unknown): value is MpaCoordinateSource | null {
  if (value === null) return true;
  return isRecord(value)
    && typeof value.coordinateSourceType === "string"
    && typeof value.crsVerification === "string"
    && typeof value.verification === "string"
    && Array.isArray(value.points)
    && value.points.every(isRecord);
}

function assertComponentDto(value: unknown): asserts value is SpatialComponentDto {
  if (
    !isRecord(value)
    || typeof value.component_id !== "string"
    || typeof value.mpa_id !== "string"
    || typeof value.name !== "string"
    || typeof value.component_type !== "string"
    || !isNullableString(value.parent_component_id)
    || typeof value.display_order !== "number"
    || !Number.isInteger(value.display_order)
    || value.display_order < 0
    || typeof value.status !== "string"
    || !COMPONENT_STATUSES.includes(value.status as SpatialComponentStatus)
    || !isNullableString(value.retired_at)
    || !isNullableString(value.retirement_reason)
    || !isOrdinanceReference(value.establishing_ordinance)
  ) {
    throw invalidResponse("The server returned an invalid spatial component.", "INVALID_SPATIAL_COMPONENT");
  }
}

function assertComponentDetailDto(value: unknown): asserts value is SpatialComponentDetailDto {
  assertComponentDto(value);
  if (
    !isRecord(value)
    || !isNullableString(value.zone_name)
    || !isNullableString(value.site_name)
    || !isNullableString(value.boundary_description)
    || typeof value.created_at !== "string"
    || typeof value.updated_at !== "string"
  ) {
    throw invalidResponse("The server returned invalid spatial component details.", "INVALID_SPATIAL_COMPONENT");
  }
}

function assertBoundaryHistoryDto(value: unknown): asserts value is BoundaryHistoryDto {
  if (
    !isRecord(value)
    || typeof value.boundary_version_id !== "string"
    || typeof value.spatial_component_id !== "string"
    || typeof value.status !== "string"
    || !BOUNDARY_STATUSES.includes(value.status as BoundaryVersionStatus)
    || !(value.verification_status === null
      || (typeof value.verification_status === "string"
        && VERIFICATION_STATUSES.includes(value.verification_status as VerificationStatus)))
    || !isNullableString(value.effective_date)
    || !isOrdinanceReference(value.source_ordinance)
    || !isNullableString(value.declared_area_ha)
    || ("coordinate_source" in value && !isCoordinateSource(value.coordinate_source))
    || !isNullableString(value.reviewer_id)
    || !isNullableString(value.reviewer_name)
    || !isNullableString(value.reviewed_at)
    || !isNullableString(value.verification_note)
    || !isNullableBoolean(value.source_checked)
    || typeof value.created_at !== "string"
    || typeof value.updated_at !== "string"
    || ("created_by_id" in value && !isNullableString(value.created_by_id))
  ) {
    throw invalidResponse("The server returned an invalid boundary version.", "INVALID_BOUNDARY_VERSION");
  }
}

function assertGeoJsonGeometry(value: unknown): asserts value is GeoJsonGeometryDto {
  if (!isRecord(value) || !Array.isArray(value.coordinates)) {
    throw invalidResponse("The server returned invalid boundary geometry.", "INVALID_BOUNDARY_GEOMETRY");
  }
  const polygons = value.type === "Polygon"
    ? [value.coordinates]
    : value.type === "MultiPolygon"
      ? value.coordinates
      : null;
  if (!polygons) {
    throw invalidResponse("The server returned an unsupported boundary geometry type.", "INVALID_BOUNDARY_GEOMETRY");
  }
  for (const polygon of polygons) {
    if (!Array.isArray(polygon) || polygon.length === 0) {
      throw invalidResponse("The server returned invalid boundary geometry.", "INVALID_BOUNDARY_GEOMETRY");
    }
    for (const ring of polygon) {
      if (!Array.isArray(ring) || ring.length < 4) {
        throw invalidResponse("The server returned an invalid boundary ring.", "INVALID_BOUNDARY_GEOMETRY");
      }
      for (const position of ring) {
        if (
          !Array.isArray(position)
          || position.length !== 2
          || typeof position[0] !== "number"
          || typeof position[1] !== "number"
          || !Number.isFinite(position[0])
          || !Number.isFinite(position[1])
          || position[0] < -180
          || position[0] > 180
          || position[1] < -90
          || position[1] > 90
        ) {
          throw invalidResponse("The server returned an invalid GeoJSON coordinate.", "INVALID_BOUNDARY_GEOMETRY");
        }
      }
    }
  }
}

export function parseGeoJsonGeometry(value: unknown): GeoJsonGeometryDto {
  assertGeoJsonGeometry(value);
  return value;
}

export function mapMpaGeometryToGeoJson(geometry: MpaSpatialGeometry): GeoJsonGeometryDto {
  if (geometry.type !== "MultiPolygon" || !Array.isArray(geometry.polygons)) {
    throw invalidResponse("Boundary geometry is invalid.", "INVALID_BOUNDARY_GEOMETRY");
  }
  const coordinates: number[][][][] = geometry.polygons.map((polygon) => [
    polygon.exterior.map(([longitude, latitude]) => [longitude, latitude]),
    ...(polygon.holes ?? []).map((ring) =>
      ring.map(([longitude, latitude]) => [longitude, latitude]),
    ),
  ]);
  const result: GeoJsonGeometryDto = { type: "MultiPolygon", coordinates };
  assertGeoJsonGeometry(result);
  return result;
}

function assertBoundaryDetailDto(value: unknown): asserts value is BoundaryDetailDto {
  assertBoundaryHistoryDto(value);
  if (!isRecord(value) || !("geometry" in value)) {
    throw invalidResponse("The server returned invalid boundary details.", "INVALID_BOUNDARY_VERSION");
  }
  if (value.geometry !== null) {
    assertGeoJsonGeometry(value.geometry);
  }
  if (value.declared_area_ha !== null && !Number.isFinite(Number(value.declared_area_ha))) {
    throw invalidResponse("The server returned an invalid declared boundary area.", "INVALID_BOUNDARY_VERSION");
  }
}

function mapPaginated<T>(
  value: unknown,
  assertItem: (item: unknown) => asserts item,
): PaginatedSpatialResponse<T> {
  if (
    !isRecord(value)
    || typeof value.count !== "number"
    || !Number.isInteger(value.count)
    || value.count < 0
    || !isNullableString(value.next)
    || !isNullableString(value.previous)
    || !Array.isArray(value.results)
  ) {
    throw invalidResponse("The server returned invalid spatial pagination data.", "INVALID_SPATIAL_PAGINATION");
  }
  const results = value.results.map((item: unknown) => {
    assertItem(item);
    return item as T;
  });
  return { count: value.count, next: value.next, previous: value.previous, results };
}

async function listAll<T>(
  path: string,
  assertItem: (item: unknown) => asserts item,
  signal?: AbortSignal,
): Promise<T[]> {
  const first = mapPaginated<T>(await api.get<unknown>(path, { signal }), assertItem);
  const results = [...first.results];
  const seenIds = new Set(results.map((item) => {
    const record = item as Record<string, unknown>;
    return String(record.component_id ?? record.boundary_version_id);
  }));
  let next = first.next;
  let expectedPage = 2;
  while (next) {
    if (signal?.aborted) throw new DOMException("The request was aborted.", "AbortError");
    const pageUrl = new URL(next, apiBaseUrl);
    const page = Number(pageUrl.searchParams.get("page"));
    if (!Number.isInteger(page) || page !== expectedPage) {
      throw invalidResponse("The server returned invalid spatial pagination data.", "INVALID_SPATIAL_PAGINATION");
    }
    expectedPage += 1;
    const nextPage = new URL(path, apiBaseUrl);
    nextPage.searchParams.set("page", String(page));
    nextPage.searchParams.set("page_size", "100");
    const apiPath = new URL(apiBaseUrl).pathname.replace(/\/+$/, "");
    const requestPath = `${nextPage.pathname.slice(apiPath.length)}${nextPage.search}`;
    const response = mapPaginated<T>(await api.get<unknown>(requestPath, { signal }), assertItem);
    if (response.count !== first.count) {
      throw invalidResponse("Spatial data changed while loading pages. Please retry.", "SPATIAL_PAGINATION_CHANGED");
    }
    for (const item of response.results) {
      const record = item as Record<string, unknown>;
      const id = String(record.component_id ?? record.boundary_version_id);
      if (seenIds.has(id)) {
        throw invalidResponse("Spatial data changed while loading pages. Please retry.", "SPATIAL_PAGINATION_CHANGED");
      }
      seenIds.add(id);
      results.push(item);
    }
    next = response.next;
  }
  if (results.length !== first.count) {
    throw invalidResponse("The server returned an incomplete spatial list.", "INCOMPLETE_SPATIAL_LIST");
  }
  return results;
}

export function mapSpatialComponent(dto: SpatialComponentDto): MpaSpatialComponent {
  assertComponentDto(dto);
  const establishingOrdinance: MpaOrdinanceReference | undefined = dto.establishing_ordinance
    ? {
      id: dto.establishing_ordinance.ordinance_id,
      number: dto.establishing_ordinance.ordinance_number,
      title: dto.establishing_ordinance.title,
    }
    : undefined;
  return {
    id: dto.component_id,
    mpaId: dto.mpa_id,
    name: dto.name,
    componentType: dto.component_type,
    parentComponentId: dto.parent_component_id ?? undefined,
    displayOrder: dto.display_order,
    status: dto.status,
    geometry: { type: "MultiPolygon", polygons: [] },
    sourceOrdinanceId: dto.establishing_ordinance?.ordinance_id,
    retiredAt: dto.retired_at ?? undefined,
    retirementReason: dto.retirement_reason ?? undefined,
    establishingOrdinance,
  };
}

function mapGeometry(geometry: GeoJsonGeometryDto | null): MpaSpatialGeometry {
  if (geometry === null) return { type: "MultiPolygon", polygons: [] };
  assertGeoJsonGeometry(geometry);
  const sourcePolygons = geometry.type === "Polygon"
    ? [geometry.coordinates]
    : geometry.coordinates;
  const polygons: MpaSpatialPolygon[] = sourcePolygons.map((rings) => ({
    exterior: rings[0].map(([longitude, latitude]) => [longitude, latitude]),
    ...(rings.length > 1
      ? { holes: rings.slice(1).map((ring) => ring.map(([longitude, latitude]) => [longitude, latitude])) }
      : {}),
  }));
  return { type: "MultiPolygon", polygons };
}

export function mapBoundaryDetail(dto: BoundaryDetailDto): MpaBoundaryVersion {
  assertBoundaryDetailDto(dto);
  const sourceOrdinance: MpaOrdinanceReference | undefined = dto.source_ordinance
    ? {
      id: dto.source_ordinance.ordinance_id,
      number: dto.source_ordinance.ordinance_number,
      title: dto.source_ordinance.title,
    }
    : undefined;
  const geometry = mapGeometry(dto.geometry ?? null);
  return {
    id: dto.boundary_version_id,
    spatialComponentId: dto.spatial_component_id,
    geometry,
    // Measured by the server on this version's own geometry; invalid values are treated as unavailable.
    gisArea: gisAreaFromApi(dto.calculated_area_ha, geometry),
    coordinateSource: dto.coordinate_source ?? undefined,
    declaredAreaHa: dto.declared_area_ha === null ? undefined : Number(dto.declared_area_ha),
    sourceOrdinanceId: dto.source_ordinance?.ordinance_id,
    sourceOrdinance,
    effectiveDate: dto.effective_date ?? undefined,
    status: dto.status,
    verificationStatus: dto.verification_status,
    sourceChecked: dto.source_checked,
    verificationReviewedBy: dto.reviewer_id ?? undefined,
    verificationReviewedByName: dto.reviewer_name ?? undefined,
    verificationReviewedAt: dto.reviewed_at ?? undefined,
    verificationNote: dto.verification_note ?? undefined,
    ...(dto.created_by_id ? { createdBy: dto.created_by_id } : {}),
    createdAt: dto.created_at,
    updatedAt: dto.updated_at,
  };
}

export async function listMpaComponents(
  mpaId: string,
  options: { lifecycle_status?: SpatialComponentStatus; signal?: AbortSignal } = {},
): Promise<SpatialComponentDto[]> {
  if (!mpaId.trim()) throw invalidResponse("An MPA ID is required.", "INVALID_MPA_ID");
  const query = new URLSearchParams({ page: "1", page_size: "100" });
  if (options.lifecycle_status) query.set("lifecycle_status", options.lifecycle_status);
  const components = await listAll<SpatialComponentDto>(`/mpas/${encodeURIComponent(mpaId)}/components/?${query}`, assertComponentDto, options.signal);
  if (components.some((component) => component.mpa_id !== mpaId)) {
    throw invalidResponse("The server returned a component linked to a different MPA.", "INVALID_SPATIAL_COMPONENT");
  }
  return components;
}

export function mapSpatialComponentInput(
  input: SpatialComponentCreateInput | SpatialComponentUpdateInput,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if ("name" in input) payload.name = input.name;
  if ("componentType" in input) payload.component_type = input.componentType;
  if ("parentComponentId" in input) {
    payload.parent_component_id = input.parentComponentId ?? null;
  }
  if ("displayOrder" in input) payload.display_order = input.displayOrder;
  if ("zoneName" in input) payload.zone_name = input.zoneName ?? null;
  if ("siteName" in input) payload.site_name = input.siteName ?? null;
  if ("boundaryDescription" in input) {
    payload.boundary_description = input.boundaryDescription ?? null;
  }
  return payload;
}

/** Admin direct component edits that remove a public MPA from the public map need the server-named MPA acknowledged. */
export interface ComponentWriteOptions {
  publicVisibilityAcknowledgement?: { mpaId: string };
}

function acknowledgementPayload(options: ComponentWriteOptions): Record<string, unknown> {
  return options.publicVisibilityAcknowledgement
    ? { public_visibility_acknowledgement: { mpa_id: options.publicVisibilityAcknowledgement.mpaId } }
    : {};
}

export async function createComponent(
  mpaId: string,
  input: SpatialComponentCreateInput,
  options: ComponentWriteOptions = {},
): Promise<SpatialComponentDetailDto> {
  if (!mpaId.trim()) {
    throw invalidResponse("An MPA ID is required to create a component.", "INVALID_MPA_ID");
  }
  const dto = await api.post<unknown>(
    `/mpas/${encodeURIComponent(mpaId)}/components/`,
    { ...mapSpatialComponentInput(input), ...acknowledgementPayload(options) },
  );
  assertComponentDetailDto(dto);
  if (dto.mpa_id !== mpaId) {
    throw invalidResponse("The server returned a component for a different MPA.", "INVALID_SPATIAL_COMPONENT");
  }
  return dto;
}

export async function updateComponent(
  componentId: string,
  input: SpatialComponentUpdateInput,
  options: ComponentWriteOptions = {},
): Promise<SpatialComponentDetailDto> {
  if (!componentId.trim()) {
    throw invalidResponse("A component ID is required.", "INVALID_COMPONENT_ID");
  }
  const dto = await api.patch<unknown>(
    `/components/${encodeURIComponent(componentId)}/`,
    { ...mapSpatialComponentInput(input), ...acknowledgementPayload(options) },
  );
  assertComponentDetailDto(dto);
  if (dto.component_id !== componentId) {
    throw invalidResponse("The server returned a different component ID.", "INVALID_SPATIAL_COMPONENT");
  }
  return dto;
}

/** Admin-only direct lifecycle changes (Phase 2E-H). Staff request the same changes through `submitApprovalRequest`. */
export async function retireComponent(
  componentId: string,
  reason: string,
  options: ComponentWriteOptions = {},
): Promise<void> {
  if (!componentId.trim()) throw invalidResponse("A component ID is required.", "INVALID_COMPONENT_ID");
  if (!reason.trim()) throw invalidResponse("A reason is required to retire a component.", "LIFECYCLE_REASON_REQUIRED");
  await api.post<unknown>(`/components/${encodeURIComponent(componentId)}/retire/`, { reason: reason.trim(), ...acknowledgementPayload(options) });
}

export async function reactivateComponent(
  componentId: string,
  reason?: string,
  options: ComponentWriteOptions = {},
): Promise<void> {
  if (!componentId.trim()) throw invalidResponse("A component ID is required.", "INVALID_COMPONENT_ID");
  await api.post<unknown>(
    `/components/${encodeURIComponent(componentId)}/reactivate/`,
    { ...(reason?.trim() ? { reason: reason.trim() } : {}), ...acknowledgementPayload(options) },
  );
}

export async function getComponent(
  componentId: string,
  signal?: AbortSignal,
): Promise<SpatialComponentDetailDto> {
  if (!componentId.trim()) throw invalidResponse("A component ID is required.", "INVALID_COMPONENT_ID");
  const response = await api.get<unknown>(`/components/${encodeURIComponent(componentId)}/`, { signal });
  assertComponentDetailDto(response);
  if (response.component_id !== componentId) {
    throw invalidResponse("The server returned a different spatial component.", "INVALID_SPATIAL_COMPONENT");
  }
  return response;
}

export async function listBoundaryVersions(
  componentId: string,
  signal?: AbortSignal,
): Promise<BoundaryHistoryDto[]> {
  if (!componentId.trim()) throw invalidResponse("A component ID is required.", "INVALID_COMPONENT_ID");
  const history = await listAll<BoundaryHistoryDto>(`/components/${encodeURIComponent(componentId)}/boundaries/?page=1&page_size=100`, assertBoundaryHistoryDto, signal);
  if (history.some((version) => version.spatial_component_id !== componentId)) {
    throw invalidResponse("The server returned a boundary version for a different component.", "INVALID_BOUNDARY_VERSION");
  }
  return history;
}

export async function getCurrentBoundary(
  componentId: string,
  signal?: AbortSignal,
): Promise<BoundaryDetailDto> {
  if (!componentId.trim()) throw invalidResponse("A component ID is required.", "INVALID_COMPONENT_ID");
  const response = await api.get<unknown>(`/components/${encodeURIComponent(componentId)}/current-boundary/`, { signal });
  assertBoundaryDetailDto(response);
  if (response.status !== "current" || response.spatial_component_id !== componentId) {
    throw invalidResponse("The server returned a boundary that is not current for this component.", "INVALID_CURRENT_BOUNDARY");
  }
  return response;
}

export async function getBoundaryVersion(
  boundaryVersionId: string,
  signal?: AbortSignal,
): Promise<BoundaryDetailDto> {
  if (!boundaryVersionId.trim()) throw invalidResponse("A boundary version ID is required.", "INVALID_BOUNDARY_VERSION_ID");
  const response = await api.get<unknown>(`/boundaries/${encodeURIComponent(boundaryVersionId)}/`, { signal });
  assertBoundaryDetailDto(response);
  if (response.boundary_version_id !== boundaryVersionId) {
    throw invalidResponse("The server returned a different boundary version.", "INVALID_BOUNDARY_VERSION");
  }
  return response;
}

export async function listMpaComponentsWithBoundaryVersions(
  mpaId: string,
  signal?: AbortSignal,
): Promise<MpaSpatialComponent[]> {
  const componentDtos = await listMpaComponents(mpaId, { signal });
  return Promise.all(componentDtos.map(async (componentDto) => {
    const component = mapSpatialComponent(componentDto);
    const history = await listBoundaryVersions(component.id, signal);
    const boundaryVersions = await Promise.all(history.map(async (version) => {
      const detail = await getBoundaryVersion(version.boundary_version_id, signal);
      if (detail.spatial_component_id !== component.id) {
        throw invalidResponse(
          "The server returned a boundary version for a different component.",
          "INVALID_BOUNDARY_VERSION",
        );
      }
      return mapBoundaryDetail(detail);
    }));
    return { ...component, boundaryVersions };
  }));
}

function mapBoundaryDraftInput(input: BoundaryDraftInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (input.geometry !== undefined) payload.geometry = input.geometry;
  if ("sourceOrdinanceId" in input) {
    payload.source_ordinance_id = input.sourceOrdinanceId ?? null;
  }
  if ("effectiveDate" in input) payload.effective_date = input.effectiveDate ?? null;
  if ("declaredAreaHa" in input) {
    payload.declared_area_ha = input.declaredAreaHa ?? null;
  }
  if ("coordinateSource" in input) {
    payload.coordinate_source = input.coordinateSource ?? null;
  }
  return payload;
}

export async function createBoundaryDraft(
  componentId: string,
  input: BoundaryDraftInput & { geometry: GeoJsonGeometryDto },
): Promise<BoundaryDetailDto> {
  if (!componentId.trim()) throw invalidResponse("A component ID is required.", "INVALID_COMPONENT_ID");
  const response = await api.post<unknown>(
    `/components/${encodeURIComponent(componentId)}/boundaries/`,
    mapBoundaryDraftInput(input),
  );
  assertBoundaryDetailDto(response);
  if (
    response.spatial_component_id !== componentId
    || response.status !== "draft"
    || !response.geometry
  ) {
    throw invalidResponse("The server returned an invalid boundary draft.", "INVALID_BOUNDARY_VERSION");
  }
  return response;
}

export async function updateBoundaryDraft(
  boundaryVersionId: string,
  input: BoundaryDraftInput,
): Promise<BoundaryDetailDto> {
  if (!boundaryVersionId.trim()) {
    throw invalidResponse("A boundary version ID is required.", "INVALID_BOUNDARY_VERSION_ID");
  }
  const response = await api.patch<unknown>(
    `/boundaries/${encodeURIComponent(boundaryVersionId)}/`,
    mapBoundaryDraftInput(input),
  );
  assertBoundaryDetailDto(response);
  if (response.boundary_version_id !== boundaryVersionId || response.status !== "draft") {
    throw invalidResponse("The server returned a non-editable boundary version.", "INVALID_BOUNDARY_VERSION");
  }
  return response;
}

function assertAppliedBoundary(
  response: unknown,
  componentId?: string,
): asserts response is BoundaryDetailDto {
  assertBoundaryDetailDto(response);
  if (
    response.status !== "current"
    || response.verification_status !== "verified"
    || !response.geometry
    || (componentId && response.spatial_component_id !== componentId)
  ) {
    throw invalidResponse(
      "The server did not return the applied current boundary.",
      "INVALID_APPLIED_BOUNDARY",
    );
  }
}

export async function applyBoundaryAsAdmin(
  componentId: string,
  input: BoundaryDraftInput & { geometry: GeoJsonGeometryDto },
): Promise<BoundaryDetailDto> {
  if (!componentId.trim()) throw invalidResponse("A component ID is required.", "INVALID_COMPONENT_ID");
  const response = await api.post<unknown>(
    `/components/${encodeURIComponent(componentId)}/boundaries/apply/`,
    mapBoundaryDraftInput(input),
  );
  assertAppliedBoundary(response, componentId);
  return response;
}

export async function applyBoundaryDraftAsAdmin(
  boundaryVersionId: string,
  input: BoundaryDraftInput,
): Promise<BoundaryDetailDto> {
  if (!boundaryVersionId.trim()) {
    throw invalidResponse("A boundary version ID is required.", "INVALID_BOUNDARY_VERSION_ID");
  }
  const response = await api.post<unknown>(
    `/boundaries/${encodeURIComponent(boundaryVersionId)}/apply/`,
    mapBoundaryDraftInput(input),
  );
  assertAppliedBoundary(response);
  if (response.boundary_version_id !== boundaryVersionId) {
    throw invalidResponse("The server applied a different boundary version.", "INVALID_APPLIED_BOUNDARY");
  }
  return response;
}

export async function submitBoundaryDraft(
  boundaryVersionId: string,
): Promise<{ approvalRequestId: string; boundaryVersionId: string }> {
  if (!boundaryVersionId.trim()) {
    throw invalidResponse("A boundary version ID is required.", "INVALID_BOUNDARY_VERSION_ID");
  }
  const response = await api.post<unknown>(
    `/boundaries/${encodeURIComponent(boundaryVersionId)}/submit/`,
    {},
  );
  if (
    !isRecord(response)
    || typeof response.approval_request_id !== "string"
    || response.request_type !== "mpa_boundary"
    || response.action !== "update"
    || response.status !== "pending"
    || response.target_boundary_version_id !== boundaryVersionId
  ) {
    throw invalidResponse("The server returned an invalid boundary approval request.", "INVALID_APPROVAL_REQUEST");
  }
  return {
    approvalRequestId: response.approval_request_id,
    boundaryVersionId,
  };
}
