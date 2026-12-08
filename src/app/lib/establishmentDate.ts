/**
 * POL-05: an MPA establishment date may be in the past or today, or left blank; it cannot be in the future.
 * The backend (`_validate_metadata` in apps/domain/services/mpas.py) is authoritative; this mirrors it for feedback.
 * A record that already holds a later date keeps it: only a new or changed value is checked, as on the backend.
 * "Today" is the Asia/Manila calendar date (the backend's TIME_ZONE and timezone.localdate()), whatever the
 * browser's own time zone, so both sides agree around midnight.
 */

export const ESTABLISHMENT_DATE_FUTURE_MESSAGE =
  "Date established cannot be in the future. Enter the documented date (today or earlier), or leave it blank if it is not recorded.";
export const ESTABLISHMENT_DATE_INVALID_MESSAGE = "Enter a valid date established (day, month and year), or leave it blank.";

export const ESTABLISHMENT_DATE_TIME_ZONE = "Asia/Manila";

const manilaCalendarDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: ESTABLISHMENT_DATE_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The Asia/Manila calendar date at `now`, as YYYY-MM-DD (the format of a native date input). */
export function manilaTodayIso(now: Date = new Date()): string {
  const parts = Object.fromEntries(manilaCalendarDate.formatToParts(now).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

/**
 * The error for an entered establishment date, or "" when it is valid.
 * `recorded` is the value the existing record already holds (edit only); an unchanged value is never refused.
 * `incomplete` is the input's `validity.badInput`: a partly typed native date reports an empty value, which must
 * not be mistaken for a deliberately blank (missing) date.
 */
export function establishmentDateError(
  value: string,
  recorded?: string | null,
  today: string = manilaTodayIso(),
  incomplete = false,
): string {
  const entered = value.trim();
  if (!entered) return incomplete ? ESTABLISHMENT_DATE_INVALID_MESSAGE : "";
  if (recorded && entered === recorded) return "";
  if (!isCalendarDate(entered)) return ESTABLISHMENT_DATE_INVALID_MESSAGE;
  return entered > today ? ESTABLISHMENT_DATE_FUTURE_MESSAGE : "";
}
