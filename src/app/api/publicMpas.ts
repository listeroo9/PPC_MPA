import { api } from "./client.ts";
import { ApiError } from "./errors.ts";
import type { MPA, MpaSpatialComponent, MpaSpatialGeometry, MpaSpatialPolygon, MpaSpatialPosition } from "../data/mockData.ts";
import { gisAreaFromApi } from "../lib/gisArea.ts";

type GeoJsonGeometryDto = {
  type: "Polygon" | "MultiPolygon";
  coordinates: unknown;
};

interface PublicMpaComponentDto {
  id: string;
  name: string;
  component_type: string;
  parent_component_id: string | null;
  display_order: number;
  geometry: GeoJsonGeometryDto;
  /** PostGIS area of exactly `geometry` (hectares); null when it cannot be measured; absent from older backends. */
  calculated_area_ha?: number | null;
  /** Declared (legal/source) area of the published version, as a decimal string; null when none is recorded; absent from older backends. */
  declared_area_ha?: string | number | null;
}

interface PublicMpaDto {
  id: string;
  name: string;
  mpa_type: string;
  barangay: string | null;
  status: "active";
  date_established: string | null;
  public_description: string | null;
  public_history: string | null;
  area_ha: number;
  /** The MPA record's officially recorded declared area (decimal string); null when none is recorded; absent from older backends. */
  declared_area_ha?: string | number | null;
  geometry: GeoJsonGeometryDto;
  spatial_components: PublicMpaComponentDto[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseRing(value: unknown): MpaSpatialPosition[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const positions: MpaSpatialPosition[] = [];
  for (const position of value) {
    if (
      !Array.isArray(position)
      || position.length !== 2
      || typeof position[0] !== "number"
      || !Number.isFinite(position[0])
      || typeof position[1] !== "number"
      || !Number.isFinite(position[1])
    ) return undefined;
    positions.push([position[0], position[1]]);
  }
  return positions;
}

function parsePolygon(value: unknown): MpaSpatialPolygon | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const rings = value.map(parseRing);
  if (rings.some((ring) => ring === undefined)) return undefined;
  return {
    exterior: rings[0]!,
    ...(rings.length > 1 ? { holes: rings.slice(1) as MpaSpatialPosition[][] } : {}),
  };
}

function parseGeometry(value: unknown): MpaSpatialGeometry | undefined {
  if (!isRecord(value) || !Array.isArray(value.coordinates)) return undefined;
  const rawPolygons = value.type === "Polygon" ? [value.coordinates] : value.coordinates;
  if (value.type !== "Polygon" && value.type !== "MultiPolygon") return undefined;
  const polygons = rawPolygons.map(parsePolygon);
  if (polygons.length === 0 || polygons.some((polygon) => polygon === undefined)) return undefined;
  return { type: "MultiPolygon", polygons: polygons as MpaSpatialPolygon[] };
}

function assertComponent(value: unknown): asserts value is PublicMpaComponentDto {
  if (
    !isRecord(value)
    || typeof value.id !== "string"
    || typeof value.name !== "string"
    || typeof value.component_type !== "string"
    || !(value.parent_component_id === null || typeof value.parent_component_id === "string")
    || typeof value.display_order !== "number"
    || !Number.isInteger(value.display_order)
    || !parseGeometry(value.geometry)
  ) {
    throw new ApiError("The server returned an invalid public MPA component.", {
      code: "INVALID_PUBLIC_MPA",
    });
  }
}

function assertPublicMpa(value: unknown): asserts value is PublicMpaDto {
  if (
    !isRecord(value)
    || typeof value.id !== "string"
    || typeof value.name !== "string"
    || typeof value.mpa_type !== "string"
    || !(value.barangay === null || typeof value.barangay === "string")
    || value.status !== "active"
    || !(value.date_established === null || typeof value.date_established === "string")
    || !(value.public_description === null || typeof value.public_description === "string")
    || !(value.public_history === null || typeof value.public_history === "string")
    || typeof value.area_ha !== "number"
    || !Number.isFinite(value.area_ha)
    || value.area_ha < 0
    || !parseGeometry(value.geometry)
    || !Array.isArray(value.spatial_components)
  ) {
    throw new ApiError("The server returned an invalid public MPA response.", {
      code: "INVALID_PUBLIC_MPA",
    });
  }
  value.spatial_components.forEach(assertComponent);
}

/**
 * A declared (legal) area as recorded, or undefined: missing, null, non-numeric, non-finite and negative values are rejected (never
 * shown, never read as zero). It is never derived from the calculated area or from other records.
 */
export function declaredAreaFromApi(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  if (typeof value === "string" && value.trim() === "") return undefined;
  const hectares = Number(value);
  return Number.isFinite(hectares) && hectares >= 0 ? hectares : undefined;
}

function mapComponent(dto: PublicMpaComponentDto, mpaId: string): MpaSpatialComponent {
  const geometry = parseGeometry(dto.geometry);
  if (!geometry) {
    throw new ApiError("The server returned invalid public MPA geometry.", {
      code: "INVALID_PUBLIC_MPA",
    });
  }
  return {
    id: dto.id,
    mpaId,
    status: "active",
    name: dto.name,
    componentType: dto.component_type,
    parentComponentId: dto.parent_component_id ?? undefined,
    displayOrder: dto.display_order,
    geometry,
    // Measured by the server on this exact published geometry; an invalid value is treated as unavailable, never repaired.
    gisArea: gisAreaFromApi(dto.calculated_area_ha, geometry),
    // Kept separate from the calculated area: shown beside it, never instead of it.
    declaredAreaHa: declaredAreaFromApi(dto.declared_area_ha),
  };
}

export function mapPublicMpa(dto: PublicMpaDto): MPA {
  assertPublicMpa(dto);
  const geometry = parseGeometry(dto.geometry);
  if (!geometry) {
    throw new ApiError("The server returned invalid public MPA geometry.", {
      code: "INVALID_PUBLIC_MPA",
    });
  }
  return {
    id: dto.id,
    name: dto.name,
    type: dto.mpa_type,
    ordinanceNumber: "",
    dateEstablished: dto.date_established ?? "",
    area: dto.area_ha,
    declaredAreaHa: declaredAreaFromApi(dto.declared_area_ha),
    coordinates: [],
    barangay: dto.barangay ?? "",
    status: "active",
    publicDescription: dto.public_description ?? undefined,
    publicHistory: dto.public_history ?? undefined,
    ecosystems: {
      mangrove: Number.NaN,
      seagrass: Number.NaN,
      coralReef: Number.NaN,
    },
    spatialComponents: dto.spatial_components.map((component) => mapComponent(component, dto.id)),
  };
}

export async function listPublicMpas(signal?: AbortSignal): Promise<MPA[]> {
  const response = await api.get<unknown>("/public/mpas/", {
    authenticated: false,
    signal,
  });
  if (!Array.isArray(response)) {
    throw new ApiError("The server returned an invalid public MPA list.", {
      code: "INVALID_PUBLIC_MPA",
    });
  }
  return response.map((item) => {
    assertPublicMpa(item);
    return mapPublicMpa(item);
  });
}
