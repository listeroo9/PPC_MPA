import {
  declaredAreaSourcePayload,
  mapMpaMetadataInput,
  mapMpaMetadataPatch,
  ASSIGNABLE_MPA_TYPES,
  type BackendMpaDto,
  type DeclaredAreaSourceInput,
  type MpaMetadataInput,
} from "../api/mpas.ts";
import type { ApprovalRequestSummary, ApprovalSubmission } from "../api/approvals.ts";
import { ApiError } from "../api/errors.ts";
import type { MPA } from "../data/mockData.ts";
import { MPA_FIELD_LABELS } from "./approvalReview.ts";
import { changedFields, proposalRefused, type SafeguardExtras } from "./proposalSafeguards.ts";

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
/**
 * POL-03: same-field conflicts. A field the user changed whose stored value has ALSO changed since the dialog was opened (it differs
 * from what the dialog displayed and from the user's new value) would otherwise be overwritten silently. Returns those fields' API
 * names. Untouched fields are never compared: they are not part of `changes`, so another user's edit to them is never proposed back.
 *
 * This is a client-side check against a record read just before the save, not server-enforced concurrency control: a change made
 * between that read and the write is not detected here (for a Staff proposal the server's stale-proposal check still refuses approval
 * of a proposal whose MPA changed after submission).
 */
export function mpaMetadataConflicts(
  displayed: MpaMetadataInput,
  current: Record<string, unknown>,
  changes: Partial<MpaMetadataInput>,
): string[] {
  const before = mpaMetadataBaseline(displayed);
  const proposed = mapMpaMetadataPatch(changes);
  return Object.keys(proposed).filter((field) =>
    field in changedFields({ [field]: before[field] }, { [field]: current[field] })
    && field in changedFields({ [field]: current[field] }, { [field]: proposed[field] }));
}

/** Refuses the save when `mpaMetadataConflicts` finds any, naming the fields so the user can refresh and reconsider them. */
export function assertNoMpaMetadataConflicts(
  displayed: MpaMetadataInput,
  current: Record<string, unknown>,
  changes: Partial<MpaMetadataInput>,
): void {
  const conflicts = mpaMetadataConflicts(displayed, current, changes);
  if (conflicts.length === 0) return;
  const names = conflicts.map((field) => MPA_FIELD_LABELS[field] ?? field).join(", ");
  throw new ApiError(
    `${names} ${conflicts.length === 1 ? "was" : "were"} changed by someone else after you opened this form, so nothing was sent. Your entries are kept. The MPA list is being refreshed: close this form and open it again to review the current ${conflicts.length === 1 ? "value" : "values"}.`,
    // 409, like the server's own conflicts, so the pages pass it through unchanged; the pages start the list refresh the message names.
    { status: 409, code: "MPA_METADATA_CONFLICT" },
  );
}

/**
 * The metadata values an existing MPA record displays (blank optional fields as null): the baseline a changed-only save compares
 * against and the "displayed" side of the same-field conflict check. Moved here from the retired MpaMetadataDialog (POL-03).
 */
export function metadataInputFor(mpa: MPA | null): MpaMetadataInput {
  const textOrNull = (value: string | null | undefined) => (value ?? "").trim() || null;
  return {
    name: (mpa?.name ?? "").trim(),
    mpaType: mpa?.type ?? ASSIGNABLE_MPA_TYPES[0],
    shortName: textOrNull(mpa?.shortName),
    municipality: textOrNull(mpa?.municipality),
    province: textOrNull(mpa?.province),
    sitio: textOrNull(mpa?.sitio),
    barangay: textOrNull(mpa?.barangay),
    locationDescription: textOrNull(mpa?.locationDescription),
    dateEstablished: mpa?.dateEstablished || null,
    publicDescription: textOrNull(mpa?.publicDescription),
    publicHistory: textOrNull(mpa?.publicHistory),
    declaredAreaHa: mpa?.declaredAreaHa === undefined || mpa?.declaredAreaHa === null ? null : Number(mpa.declaredAreaHa),
  };
}

/** What the shared metadata submission needs from its page: the API calls and the page's safeguard-prompt runner. */
export interface MpaMetadataSubmitDeps {
  getMpa: (id: string) => Promise<unknown>;
  runSafeguarded: <T>(attempt: (extras: SafeguardExtras) => Promise<T>, options?: { mpaId?: string | null }) => Promise<T>;
  submitApprovalRequest: (submission: ApprovalSubmission) => Promise<ApprovalRequestSummary>;
  updateMpaFields: (id: string, changes: Partial<MpaMetadataInput>, options: { declaredAreaSource?: DeclaredAreaSourceInput }) => Promise<BackendMpaDto>;
}

export type MpaMetadataSubmitResult =
  | { kind: "proposed"; request: ApprovalRequestSummary }
  | { kind: "saved"; mpa: BackendMpaDto };

/**
 * POL-03: the one MPA metadata submission used by every editor of an existing MPA (the record form in full or metadata scope, on the Map
 * Editor and the Ordinances page), for Admin and Staff:
 * 1. the same-field conflict check against the record read just before the write (`onConflict` lets the page refresh its list);
 * 2. Staff: one `mpa/update` proposal with the changed fields, the optional reason and, when the declared area changes, the
 *    declared-area source collected by the safeguard prompt; Admin: the changed-only PATCH with the same safeguard.
 * The caller computes `changes` (changed-only) and refuses an empty change set before calling.
 */
export async function submitMpaMetadataChanges(options: {
  mpaId: string;
  displayed: MpaMetadataInput;
  changes: Partial<MpaMetadataInput>;
  proposal: boolean;
  reason?: string;
  deps: MpaMetadataSubmitDeps;
  onConflict?: () => void;
}): Promise<MpaMetadataSubmitResult> {
  const { mpaId, displayed, changes, proposal, deps } = options;
  let current: Record<string, unknown>;
  try {
    current = (await deps.getMpa(mpaId)) as Record<string, unknown>;
  } catch (error) {
    // Nothing has been written yet: a failed pre-read is a definite "not sent", never an ambiguous write.
    throw new ApiError(
      `The current MPA record could not be read before saving, so nothing was sent: ${error instanceof Error ? error.message : "unknown error"}`,
      { status: error instanceof ApiError ? error.status : undefined, code: "MPA_METADATA_PRECHECK_FAILED" },
    );
  }
  try {
    assertNoMpaMetadataConflicts(displayed, current, changes);
  } catch (error) {
    if (error instanceof ApiError && error.code === "MPA_METADATA_CONFLICT") options.onConflict?.();
    throw error;
  }
  if (!proposal) {
    const mpa = await deps.runSafeguarded(
      (extras) => deps.updateMpaFields(mpaId, changes, { declaredAreaSource: extras.areaSource }),
      { mpaId },
    );
    return { kind: "saved", mpa };
  }
  const reason = options.reason?.trim() ?? "";
  const payload = mapMpaMetadataPatch(changes);
  try {
    const request = await deps.runSafeguarded((extras) => deps.submitApprovalRequest({
      request_type: "mpa",
      action: "update",
      target_mpa_id: mpaId,
      proposed_payload: {
        ...payload,
        ...(extras.areaSource ? { declared_area_source: declaredAreaSourcePayload(extras.areaSource) } : {}),
      },
      ...(reason ? { reason } : {}),
    }), { mpaId });
    return { kind: "proposed", request };
  } catch (error) {
    throw proposalRefused(error);
  }
}
