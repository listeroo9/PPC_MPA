import type { MpaMetadataInput } from "../api/mpas.ts";

/**
 * Phase 2E-D: the MPA metadata a record "Save Changes" may send. The record form edits only these fields; the backend PATCH is a
 * true partial update (only the fields sent are written), so a field the user did not change is never sent.
 *
 * `dateEstablished` is sent only when the user changed it (a cleared date is sent as null, an untouched one is never sent).
 *
 * Deliberately NOT here, because the record form has no control for them and must never overwrite them:
 * - `locationDescription` (free text, edited with the full "Edit MPA metadata" dialog). The record save used to rebuild it from
 *   sitio, municipality and province, overwriting a hand-written description.
 * - `publicDescription`, `publicHistory` (also only in the metadata dialog).
 * Legal rules, ecosystem coverage and spatial data have their own workflows and are not MPA metadata.
 */
export interface RecordMetadataSource {
  name: string;
  shortName?: string | null;
  sitio?: string | null;
  barangay?: string | null;
  municipality?: string | null;
  province?: string | null;
  declaredAreaHa?: number | null;
  managementType?: string | null;
  dateEstablished?: string | null;
}

export type RecordMetadataChanges = Partial<Pick<MpaMetadataInput,
  "name" | "mpaType" | "shortName" | "sitio" | "barangay" | "municipality" | "province" | "declaredAreaHa" | "dateEstablished">>;

/** Trimmed text, with blank (and the form's "Unknown" barangay placeholder) meaning "no value". */
function text(value: string | null | undefined, placeholder?: string): string | null {
  const trimmed = (value ?? "").trim();
  if (!trimmed || (placeholder && trimmed === placeholder)) return null;
  return trimmed;
}

function area(value: number | null | undefined): number | null {
  return value === undefined || value === null || !Number.isFinite(value) ? null : value;
}

/**
 * The fields whose value the user changed in the record form, compared after the same normalisation the save used to apply. An
 * unchanged form yields `{}` (no MPA PATCH at all). The MPA type is sent only when the classification itself was changed, exactly as
 * before (an existing non-classification type such as "marine sanctuary" is otherwise kept).
 */
export function recordMetadataChanges(original: RecordMetadataSource, edited: RecordMetadataSource): RecordMetadataChanges {
  const changes: RecordMetadataChanges = {};
  const editedName = text(edited.name);
  if (editedName !== null && editedName !== text(original.name)) changes.name = editedName;
  const pairs: Array<[keyof RecordMetadataChanges & ("shortName" | "sitio" | "barangay" | "municipality" | "province"), string | undefined]> = [
    ["shortName", undefined],
    ["sitio", undefined],
    ["barangay", "Unknown"],
    ["municipality", undefined],
    ["province", undefined],
  ];
  for (const [field, placeholder] of pairs) {
    const before = text(original[field], placeholder);
    const after = text(edited[field], placeholder);
    if (before !== after) changes[field] = after;
  }
  const beforeArea = area(original.declaredAreaHa);
  const afterArea = area(edited.declaredAreaHa);
  if (beforeArea !== afterArea) changes.declaredAreaHa = afterArea;
  // "", null and undefined all mean "not recorded", so they never count as a change between each other
  const beforeDate = text(original.dateEstablished);
  const afterDate = text(edited.dateEstablished);
  if (beforeDate !== afterDate) changes.dateEstablished = afterDate;
  if ((edited.managementType ?? null) !== (original.managementType ?? null)) {
    changes.mpaType = edited.managementType || "locally-managed";
  }
  return changes;
}
