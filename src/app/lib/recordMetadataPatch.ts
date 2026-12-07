import type { MpaMetadataInput } from "../api/mpas.ts";

/**
 * Phase 2E-D / POL-03: the MPA metadata a record save or record proposal may send. The backend PATCH (and an `mpa/update` proposal) is a
 * true partial update, so a field the user did not change is never sent.
 *
 * `dateEstablished` is sent only when the user changed it (a cleared date is sent as null, an untouched one is never sent).
 *
 * POL-03: the record form now edits every MPA metadata field, so the former "Edit MPA metadata" dialog is no longer needed:
 * - `type` is the stored classification (all four supported values). It is compared with the stored value as text, with no default, so an
 *   untouched Marine Sanctuary / Marine Reserve / blank classification is never rewritten. `managementType` remains only for callers that
 *   pass no `type` (the two-way registration classification).
 * - `locationDescription`, `publicDescription`, `publicHistory` are compared only when the edited record carries them (a string; blank
 *   means cleared). A caller that does not pass them can never clear them. The record save used to rebuild the location description from
 *   sitio, municipality and province, overwriting a hand-written description: it is now only ever the user's own text.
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
  type?: string | null;
  dateEstablished?: string | null;
  locationDescription?: string | null;
  publicDescription?: string | null;
  publicHistory?: string | null;
}

export type RecordMetadataChanges = Partial<Pick<MpaMetadataInput,
  "name" | "mpaType" | "shortName" | "sitio" | "barangay" | "municipality" | "province" | "declaredAreaHa" | "dateEstablished"
  | "locationDescription" | "publicDescription" | "publicHistory">>;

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
 * unchanged form yields `{}` (no MPA PATCH at all). The MPA type is sent only when the classification itself was changed (an existing
 * Marine Sanctuary, Marine Reserve or unrecognised value is otherwise kept).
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
  for (const field of ["locationDescription", "publicDescription", "publicHistory"] as const) {
    const value = edited[field];
    if (typeof value !== "string") continue;
    const before = text(original[field]);
    const after = text(value);
    if (before !== after) changes[field] = after;
  }
  if (edited.type !== undefined) {
    // The stored classification: text to text, never defaulted. A blank choice is not a change (the classification cannot be cleared).
    const beforeType = text(original.type);
    const afterType = text(edited.type);
    if (afterType !== null && afterType !== beforeType) changes.mpaType = afterType;
  } else if ((edited.managementType ?? null) !== (original.managementType ?? null)) {
    changes.mpaType = edited.managementType || "locally-managed";
  }
  return changes;
}
