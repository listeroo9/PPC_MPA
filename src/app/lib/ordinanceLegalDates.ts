/**
 * Ordinance adoption and approval dates as stored (UX-11B). They are role-tagged rows (`ordinance_dates`); historical rows may use an
 * older role name for the same legal fact. These helpers only READ: every stored row stays as recorded (its role name, provenance and
 * verification are never rewritten), different recorded values are never merged into one, and no date is ever taken from another
 * legal date (enactment, effectivity) or invented.
 */

export type LegalDateRole = "adoption" | "approval";

/** Stored role names recognised for each legal date: the current name first, then historical aliases (as the backend recognises them). */
export const LEGAL_DATE_ROLE_NAMES: Record<LegalDateRole, readonly string[]> = {
  adoption: ["adoption", "adopted"],
  approval: ["approval", "approved", "mayor_approved"],
};

/** One recorded date value with every stored role name it was recorded under. */
export interface RecordedLegalDate {
  value: string;
  roles: string[];
}

/** All stored dates for a legal date role (aliases included), grouped by value and ordered by date; empty when none is recorded. */
export function recordedLegalDates(
  dateRoles: ReadonlyArray<{ role: string; value: string }> | null | undefined,
  role: LegalDateRole,
): RecordedLegalDate[] {
  const names = LEGAL_DATE_ROLE_NAMES[role];
  const byValue = new Map<string, string[]>();
  for (const row of dateRoles ?? []) {
    const stored = row.role.trim();
    const value = row.value?.trim();
    if (!value || !names.includes(stored.toLowerCase())) continue;
    const roles = byValue.get(value) ?? [];
    if (!roles.includes(stored)) roles.push(stored);
    byValue.set(value, roles);
  }
  return [...byValue.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([value, roles]) => ({ value, roles }));
}

/** The single recorded value, or "" when none is recorded or the recorded values differ (a conflict is never resolved by picking one). */
export function singleRecordedDate(dates: readonly RecordedLegalDate[]): string {
  return dates.length === 1 ? dates[0].value : "";
}

/**
 * How the recorded dates read: the date alone under its current role name; a historical role name is named ("recorded as “adopted”");
 * several different recorded values are all listed and flagged. `undefined` when nothing is recorded.
 */
export function recordedLegalDateText(dates: readonly RecordedLegalDate[], role: LegalDateRole): string | undefined {
  if (dates.length === 0) return undefined;
  const parts = dates.map(({ value, roles }) => {
    const others = roles.filter((name) => name.toLowerCase() !== role);
    if (others.length === 0) return value;
    const names = others.map((name) => `“${name}”`).join(", ");
    return `${value} (${others.length === roles.length ? "recorded as" : "also recorded as"} ${names})`;
  });
  return dates.length > 1 ? `${parts.join("; ")} — the recorded dates differ` : parts[0];
}
