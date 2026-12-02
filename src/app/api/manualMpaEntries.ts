import { api } from "./client.ts";
import { ApiError } from "./errors.ts";
import type { MPA } from "../data/mockData.ts";

export interface ManualMpaEntryResult {
  mpaId: string;
  ordinanceId: string;
  componentIds: Record<string, string>;
}

function assertManualMpaEntryResult(value: unknown): asserts value is {
  mpa_id: string;
  ordinance_id: string;
  component_ids: Record<string, string>;
} {
  if (
    !value
    || typeof value !== "object"
    || !("mpa_id" in value)
    || typeof value.mpa_id !== "string"
    || !("ordinance_id" in value)
    || typeof value.ordinance_id !== "string"
    || !("component_ids" in value)
    || !value.component_ids
    || typeof value.component_ids !== "object"
    || Array.isArray(value.component_ids)
    || !Object.values(value.component_ids).every((id) => typeof id === "string")
  ) {
    throw new ApiError("The server returned an invalid Manual MPA entry response.", {
      code: "INVALID_MANUAL_MPA_ENTRY_RESPONSE",
    });
  }
}

function toGeoJson(component: NonNullable<MPA["spatialComponents"]>[number]) {
  if (!component.geometry.polygons.length) return null;
  return {
    type: "MultiPolygon",
    coordinates: component.geometry.polygons.map((polygon) => [
      polygon.exterior,
      ...(polygon.holes || []),
    ]),
  };
}

function rulesFromMpa(mpa: MPA) {
  const details = mpa.ordinanceDetails;
  if (!details) return [];
  const groups = [
    ["permitted", details.permittedActivities],
    ["prohibited", details.prohibitedActivities],
    ["conditional", details.restrictions],
    ["penalty", details.penalties],
  ] as const;
  return groups.flatMap(([ruleType, entries]) => entries
    .filter((entry) => Boolean(entry.name?.trim() || entry.offense?.trim() || entry.description.trim()))
    .map((entry) => ({
      rule_type: ruleType,
      rule_label: (entry.name || entry.offense || "").trim(),
      description: entry.description.trim(),
      scope_type: "entire_mpa",
      icon_key: entry.iconKey || null,
      ...(ruleType === "penalty" && entry.amount !== undefined
        ? { penalty_amount: entry.amount }
        : {}),
      ...(ruleType === "penalty" && entry.penaltyCurrency
        ? { penalty_currency: entry.penaltyCurrency }
        : {}),
    })));
}

/** The manual MPA entry payload; also the proposed_payload of a Staff `mpa/create` proposal (never with apply_immediately). */
export function buildManualMpaEntryPayload(
  mpa: MPA,
  applyImmediatelyComponentIds: readonly string[] = [],
  options: { confirmDistinctMpa?: boolean } = {},
): Record<string, unknown> {
  const details = mpa.ordinanceDetails;
  if (!details?.ordinanceNumber || !details.title || !details.issuingBody) {
    throw new ApiError("Ordinance number, title, and issuing body are required.", {
      code: "MANUAL_MPA_ORDINANCE_FIELDS_REQUIRED",
    });
  }

  const ecosystems = [
    ["Mangrove", "mangrove", mpa.ecosystems.mangrove],
    ["Seagrass", "seagrass", mpa.ecosystems.seagrass],
    ["Coral reef", "coral-reef", mpa.ecosystems.coralReef],
  ] as const;
  const applyImmediately = new Set(applyImmediatelyComponentIds);
  const components = (mpa.spatialComponents || []).map((component) => ({
    client_key: component.id,
    parent_client_key: component.parentComponentId || null,
    name: component.name || "",
    component_type: component.componentType || "",
    display_order: component.displayOrder,
    declared_area_ha: component.declaredAreaHa ?? null,
    geometry: toGeoJson(component),
    coordinate_source: component.coordinateSource ?? null,
    apply_immediately: applyImmediately.has(component.id),
  }));
  const payload = {
    mpa: {
      name: mpa.name,
      short_name: mpa.shortName ?? null,
      mpa_type: mpa.managementType || mpa.type,
      sitio: mpa.sitio ?? null,
      barangay: mpa.barangay === "Unknown" ? null : mpa.barangay || null,
      municipality: mpa.municipality ?? null,
      province: mpa.province ?? null,
      location_description: [mpa.sitio, mpa.municipality, mpa.province]
        .filter((part) => part?.trim())
        .join(", ") || null,
      declared_area_ha: mpa.declaredAreaHa ?? null,
      // the MPA's documented establishment date (MEAT age eligibility); null when not documented, never another date
      date_established: mpa.dateEstablished?.trim() || null,
    },
    ordinance: {
      ordinance_number: details.ordinanceNumber,
      title: details.title,
      issuing_body: details.issuingBody,
      source_reference: details.relatedLegalBasis ?? null,
      ...(details.ordinanceId ? { existing_ordinance_id: details.ordinanceId } : {}),
      confirm_distinct_instrument: details.confirmDistinctInstrument === true,
      // UX-11B: recorded on a new ordinance; for a linked existing one the server refuses a value that differs from its record
      date_enacted: details.dateEnacted?.trim() || null,
      effectivity_date: details.effectivityDate?.trim() || null,
    },
    adoption_date: details.adoptionDate ?? null,
    approval_date: details.approvalDate ?? details.dateApproved ?? null,
    components,
    ecosystems: ecosystems
      .filter(([label]) => (mpa.ecosystemsProtected || []).includes(label))
      .map(([, ecosystemType, areaValue]) => ({
        ecosystem_type: ecosystemType,
        area_value: Number.isFinite(areaValue) ? areaValue : null,
        area_unit: "hectares",
      })),
    rules: rulesFromMpa(mpa),
    // Only after the user confirmed a possible duplicate MPA (the server named it); never sent otherwise.
    ...(options.confirmDistinctMpa ? { confirm_distinct_mpa: true } : {}),
  };
  return payload;
}

export async function createManualMpaEntry(
  mpa: MPA,
  applyImmediatelyComponentIds: readonly string[] = [],
  options: { confirmDistinctMpa?: boolean } = {},
): Promise<ManualMpaEntryResult> {
  const payload = buildManualMpaEntryPayload(mpa, applyImmediatelyComponentIds, options);
  const response = await api.post<unknown>("/manual-mpa-entries/", payload);
  assertManualMpaEntryResult(response);
  return {
    mpaId: response.mpa_id,
    ordinanceId: response.ordinance_id,
    componentIds: response.component_ids,
  };
}
