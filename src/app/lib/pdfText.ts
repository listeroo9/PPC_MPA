import { REPORT_FONT_COVERAGE } from "./reportFontCoverage.ts";

/**
 * Text preparation for the PDF reports (lib/pdfLayout.ts). jsPDF draws each run in one embedded font with no per-glyph
 * fallback, so every string is checked against the report font's character map before it is measured or drawn:
 * - NFC normalization first (a decomposed "n" + combining tilde becomes "ñ");
 * - line breaks are kept; tabs and other control characters become spaces; invisible format characters the font lacks
 *   (zero-width space, joiners) are removed;
 * - a character the font lacks (an emoji, a script outside Latin, Greek and Cyrillic) is replaced by a visible code such as
 *   [U+1F600], never dropped silently or drawn as an empty box. Each replacement is counted so the document can say so.
 */

function covered(codePoint: number): boolean {
  let low = 0;
  let high = REPORT_FONT_COVERAGE.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const [first, last] = REPORT_FONT_COVERAGE[middle];
    if (codePoint < first) high = middle - 1;
    else if (codePoint > last) low = middle + 1;
    else return true;
  }
  return false;
}

export function isReportFontCovered(character: string): boolean {
  const codePoint = character.codePointAt(0);
  return codePoint !== undefined && covered(codePoint);
}

const FORMAT_CHARACTER = /^\p{Cf}$/u;
const CONTROL_CHARACTER = /^\p{Cc}$/u;

export function codePointLabel(character: string): string {
  return `[U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}]`;
}

export interface PdfTextResult {
  text: string;
  /** Characters the report font cannot draw, shown as a [U+XXXX] code. */
  substitutions: number;
}

export function preparePdfText(value: unknown): PdfTextResult {
  const source = value === null || value === undefined ? "" : String(value);
  const normalized = source.normalize("NFC").replace(/\r\n?/g, "\n");
  let text = "";
  let substitutions = 0;
  for (const character of normalized) { // by code point: an emoji's surrogate pair is one character
    if (character === "\n") { text += character; continue; }
    if (CONTROL_CHARACTER.test(character)) { text += " "; continue; }
    if (isReportFontCovered(character)) { text += character; continue; }
    if (FORMAT_CHARACTER.test(character)) continue; // invisible (zero-width space, joiners, direction marks)
    substitutions += 1;
    text += codePointLabel(character);
  }
  return { text, substitutions };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * A stored calendar date ("YYYY-MM-DD", optionally followed by a time) as "01 Feb 2026", read from its own parts (never through
 * a Date and the viewer's time zone, which could shift the day). Anything else ("Not recorded", an empty value) is returned as is.
 */
export function formatReportDate(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(text);
  if (!match) return text;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return text;
  return `${match[3]} ${MONTHS[month - 1]} ${match[1]}`;
}

/** The generation time printed on a report: Asia/Manila (UTC+8, no daylight saving), e.g. "20 Dec 2026, 17:42". */
export function manilaGeneratedAt(date: Date): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Manila", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.day} ${MONTHS[Number(parts.month) - 1]} ${parts.year}, ${parts.hour}:${parts.minute}`;
}
