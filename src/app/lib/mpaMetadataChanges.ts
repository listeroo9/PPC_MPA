import { mapMpaMetadataInput, type MpaMetadataInput } from "../api/mpas.ts";
import { changedFields } from "./proposalSafeguards.ts";

/**
 * Changed-only MPA metadata, shared by the Map Editor and the Ordinances page (UX-11).
 *
 * `mpaMetadataChanges` returns only the fields of a submitted metadata form that differ from a baseline record (API field names, as
 * the backend returns an MPA). The comparison is `changedFields`: blank, null and missing all mean "not recorded", whitespace is ignored
 * and numbers compare by value ("10.2500" equals 10.25), so an untouched field is never sent and a cleared one is sent as null.
 * Map the result with `mapMpaMetadataPatch` for a PATCH body or a Staff `mpa/update` proposal payload.
 */

const INPUT_KEYS: Record<string, keyof MpaMetadataInput> = {
  name: "name",
  mpa_type: "mpaType",
  short_name: "shortName",
  sitio: "sitio",
  barangay: "barangay",
  municipality: "municipality",
  province: "province",
  declared_area_ha: "declaredAreaHa",
  location_description: "locationDescription",
  date_established: "dateEstablished",
  public_description: "publicDescription",
  public_history: "publicHistory",
};

export function mpaMetadataChanges(baseline: Record<string, unknown>, metadata: MpaMetadataInput): Partial<MpaMetadataInput> {
  const changed = changedFields(baseline, mapMpaMetadataInput(metadata, false));
  const changes: Partial<MpaMetadataInput> = {};
  for (const [apiKey, value] of Object.entries(changed)) {
    const key = INPUT_KEYS[apiKey];
    if (key) (changes as Record<string, unknown>)[key] = value;
  }
  return changes;
}

/** A metadata form's values as an API-keyed baseline record, for comparing a later submission of the same form. */
export function mpaMetadataBaseline(metadata: MpaMetadataInput): Record<string, unknown> {
  return mapMpaMetadataInput(metadata, true);
}
