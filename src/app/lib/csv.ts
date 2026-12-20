/**
 * The single CSV serializer for Analytics & Reports exports (every single-report CSV and every file in the Comprehensive ZIP).
 *
 * - Every cell is quoted; embedded quotes are doubled; embedded line breaks are kept inside the quoted cell (RFC 4180).
 * - Formula-injection protection: a text cell that a spreadsheet could evaluate as a formula is written with a leading apostrophe
 *   ('), so it opens as text. A cell is protected when its first character after any leading whitespace or control characters is
 *   `=`, `+`, `-` or `@` (or their full-width forms), or when it starts with a tab or carriage return.
 * - Real numbers (JavaScript numbers, and strings that are strictly a plain decimal number such as "-12.5" or "12345.6789") are
 *   never altered, so negative values and full precision are preserved. Dates ("2026-01-10"), ISO timestamps, UUIDs and other text
 *   that does not start with a trigger character are unchanged.
 * - Only the exported text is changed; stored values are never modified.
 *
 * Known limitations: the protective apostrophe is visible in tools that do not treat it as a text marker (plain text editors,
 * some importers); text such as "+63 912 345 6789" or "-- note" is protected and therefore gains the apostrophe; spreadsheet
 * applications may still display long numbers with limited precision (a spreadsheet limit; the CSV text keeps every digit).
 */

/** A strictly numeric string: optional sign, digits, optional fraction, optional exponent. Nothing else (no spaces, no formulas). */
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
/** Characters a spreadsheet may treat as the start of a formula (ASCII and full-width forms). */
const FORMULA_TRIGGERS = new Set(["=", "+", "-", "@", "\uFF1D", "\uFF0B", "\uFF0D", "\uFF20"]);
/** Leading characters that are skipped before checking for a trigger: whitespace and C0/C1 control characters. */
const LEADING_IGNORABLE = /^[\s\u0000-\u001F\u007F-\u009F\u00A0\u2000-\u200B\u2028\u2029\u202F\u205F\u3000\uFEFF]*/;

/** True when the text would be protected with a leading apostrophe. */
export function isFormulaLike(text: string): boolean {
  if (text === "" || PLAIN_NUMBER.test(text)) return false;
  if (text.startsWith("\t") || text.startsWith("\r")) return true;
  const rest = text.replace(LEADING_IGNORABLE, "");
  return rest !== "" && FORMULA_TRIGGERS.has(rest[0]);
}

/** The text of one cell before quoting: numbers as written by JavaScript, null/undefined as empty, formula-like text protected. */
export function csvCellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "bigint") return value.toString();
  const text = String(value);
  return isFormulaLike(text) ? `'${text}` : text;
}

/** One quoted CSV cell. */
export function csvCell(value: unknown): string {
  return `"${csvCellText(value).replace(/"/g, '""')}"`;
}

/** A complete CSV document (header row first), rows separated by LF; no byte-order mark (see `csvFileText`). */
export function serializeCsv(headers: readonly unknown[], rows: readonly (readonly unknown[])[]): string {
  return [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
}

/** The CSV text as saved: a UTF-8 byte-order mark first, so spreadsheet tools read accented names (ñ) correctly. */
export function csvFileText(headers: readonly unknown[], rows: readonly (readonly unknown[])[]): string {
  return `\uFEFF${serializeCsv(headers, rows)}`;
}
