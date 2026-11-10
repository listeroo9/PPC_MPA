/** Test-only fixtures with the exact Research API shapes (Phase 5A/6A/7B/8A serializers). */
export const MPA_ID = "67670f75-7876-548a-972d-5958fbddb417";
export function mpaRow(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, name: `MPA ${id}`, short_name: null, mpa_type: "marine reserve", sitio: null, barangay: "Binduyan", municipality: "Puerto Princesa",
    province: "Palawan", declared_area_ha: 70.5, location_description: null, status: "active", date_established: "2006-11-09",
    public_description: "Line 1\nLine 2", public_history: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-02-01T00:00:00Z",
    boundary: { available: true, calculated_area_ha: 21.8297, component_count: 1 }, ...extra,
  };
}

export function ordinanceRow(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, ordinance_number: "00123", title: `Ordinance ${id}`, issuing_body: "Council", summary: null, legal_status: "active",
    lifecycle_status: "active", retired_at: null, date_enacted: "2006-11-09", effectivity_date: null,
    dates: [{ id: `d-${id}`, role: "mayor_approved", date: "2006-11-09", source_document_id: null, source_page: null, verification_status: "verified" }],
    mpas: [{ id: MPA_ID, name: "Reef", mpa_type: "marine reserve", relationship_scope: "primary", is_primary: true, research_mpa_available: false }],
    declared_areas: [
      { id: `a-${id}`, area_name: "Zone", declared_value: 21.105, unit: "hectares", area_type: "declared", scope: null, component_id: "comp-1", component_name: "Martafe", source_document_id: "doc-1", source_page: 1, verification_status: "verified" },
      { id: `a2-${id}`, area_name: "Whole reserve", declared_value: 7000, unit: "hectares", area_type: "declared", scope: null, component_id: null, component_name: null, source_document_id: "doc-1", source_page: 2, verification_status: "unreviewed" },
    ],
    rules: [
      { id: `r-${id}`, rule_type: "prohibition", label: null, description: "No fishing", scope: null, applies_to: "entire_mpa", component_id: null, component_name: null, penalty_amount: 5000, penalty_currency: "PHP", source_document_id: "doc-1", source_page: 4, verification_status: "verified" },
      { id: `r2-${id}`, rule_type: "restriction", label: "Zone rule", description: "=1+1 is not a formula", scope: "zone", applies_to: "component", component_id: "comp-1", component_name: "Martafe", penalty_amount: null, penalty_currency: null, source_document_id: null, source_page: null, verification_status: "unreviewed" },
    ],
    relationships: [{ id: `rel-${id}`, direction: "incoming", relationship_type: "amends", effective_date: null, affected_section: "Sec. 3", source_page: null, verification_status: "unreviewed", related: { id: "other-id", ordinance_number: "9", title: "Other", legal_status: "active", lifecycle_status: "active" } }],
    source_documents: [{ id: "doc-1", document_type: "ordinance", page_count: 4, verification_status: "verified" }],
    ...extra,
  };
}

export function effectivenessRow(id: string) {
  return {
    id, assessment_date: "2024-06-01", status: "reviewed", reviewed_at: "2024-06-05T08:00:00Z",
    mpa: { id: MPA_ID, name: "Reef MPA", mpa_type: "locally-managed", date_established: "2010-01-01", research_mpa_available: true },
    result: {
      level_scores: { "1": 27, "2": 15, "3": 21, "4": 21 }, total_cumulative_score: 84, overall_rating: "Excellent",
      management_level_achieved: "Institutionalized", thresholds_satisfied: { "1": true, "2": true, "3": false, "4": true }, age_years: 14,
      management_focus_scores: { financing: { actual: 12, max: 12, percentage: 100, item_codes: ["1.4.3", "2.1.1"] }, iec: { actual: 5, max: 7, percentage: 71.42857142857143, item_codes: ["1.4.4"] } },
    },
    responses: Array.from({ length: 48 }, (_, index) => ({
      item_code: `1.1.${index + 1}`, sequence: index + 1, level_number: 1 + (index % 4), section_code: index === 0 ? null : "1.1", title: `Item ${index + 1}`,
      guide_question: "Is it in place?", max_points: 3, is_threshold: index % 5 === 0, actual_points: index === 1 ? null : 3,
    })),
  };
}

export function ecosystemRow(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, ecosystem_type: "mangrove", record_kind: "monitoring", observation_date: "2026-03-03", area_value: 18.4, area_unit: "hectares",
    verified_at: "2026-04-01T08:00:00Z", mpa: { id: MPA_ID, name: "Reef MPA", mpa_type: "locally-managed", research_mpa_available: true }, ...extra,
  };
}

export const severity = (counts: number[]) => ["low", "medium", "high", "critical", "unspecified"].map((name, i) => ({ severity: name, count: counts[i] }));
export function incidentRow(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, mpa: { id: MPA_ID, name: "St. Paul Bay Marine Reserve", mpa_type: "marine reserve", research_mpa_available: true },
    year: 2026, total_incidents: 3, breakdowns_suppressed: true, by_severity: null, by_resolution: null, ...extra,
  };
}

export function featureRow(id: string): { type: string; id: string; geometry: unknown; properties: Record<string, unknown> } {
  return {
    type: "Feature", id, geometry: { type: "Polygon", coordinates: [[[1, 2], [3, 4], [5, 6], [1, 2]]] },
    properties: {
      mpa_id: MPA_ID, mpa_name: "Reef", mpa_type: "marine reserve", component_id: id, component_name: "Core zone", component_type: "core",
      parent_component_id: null, display_order: 1, is_top_level: true, boundary_version_id: "bv-1", declared_area_ha: 12.5, calculated_area_ha: 12.7, effective_date: "2020-01-01",
    },
  };
}