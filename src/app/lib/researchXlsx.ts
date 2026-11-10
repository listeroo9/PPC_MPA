import { ResearchDataError } from "./researchExport.ts";

/**
 * Deliberately minimal XLSX writer for Research exports.
 *
 * Supported: string, number and boolean cells; one bold header style; a text style (`quotePrefix`) for
 * strings that spreadsheet software could mistake for a formula; a frozen header row; column widths.
 * NOT supported on purpose (do not extend): formulas, merged cells, charts, macros, external links, data
 * validation, conditional formats, defined names, rich text. If this writer proves unreliable, replace it with a
 * maintained XLSX library rather than growing this file.
 *
 * Safety: every string is written as an explicit string cell (`t="inlineStr"`), never as a formula (`<f>` is
 * never emitted) or a number, so identifiers such as `00123`, `1e5` or long numeric ids are never coerced.
 * Strings starting with `=`, `+`, `-`, `@`, TAB or CR (also after leading whitespace) get the `quotePrefix` style
 * so Excel/LibreOffice keep them as text even when the cell is edited; the visible text is never altered.
 */

export type CellValue = string | number | boolean | null;

export interface SheetSpec {
  /** Static, trusted sheet name (<= 31 chars, no `[]:*?/\`). */
  name: string;
  columns: string[];
  rows: CellValue[][];
}

/** Excel's own limits. Exceeding any of them fails the export (nothing is truncated). */
export const XLSX_MAX_DATA_ROWS = 1_048_575;
export const XLSX_MAX_CELL_CHARS = 32_767;
/** Total non-empty cells per workbook (memory guard). */
export const XLSX_MAX_TOTAL_CELLS = 5_000_000;

export interface XlsxOptions {
  /** Maximum size of the generated workbook in bytes. */
  maxBytes?: number;
  maxTotalCells?: number;
}

const XML_ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const FORMULA_START = /^[\t\r]|^[\s]*[=+\-@]/;

/** Characters XML 1.0 cannot carry (replaced with U+FFFD in the workbook only). */
export function countIllegalXmlChars(value: string): number {
  return (value.match(XML_ILLEGAL) ?? []).length;
}

export function countIllegalInSheets(sheets: SheetSpec[]): number {
  let total = 0;
  for (const sheet of sheets) {
    for (const column of sheet.columns) total += countIllegalXmlChars(column);
    for (const row of sheet.rows) for (const cell of row) if (typeof cell === "string") total += countIllegalXmlChars(cell);
  }
  return total;
}

function escapeXml(value: string): string {
  return value
    .replace(XML_ILLEGAL, "�")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/\r/g, "&#13;");
}

function columnName(index: number): string {
  let n = index + 1;
  let name = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

const STYLE_DEFAULT = 0;
const STYLE_HEADER = 1;
const STYLE_TEXT = 2;

function stringCell(ref: string, value: string, header: boolean): string {
  if (value.length > XLSX_MAX_CELL_CHARS) throw new ResearchDataError("too_large");
  const style = header ? STYLE_HEADER : FORMULA_START.test(value) ? STYLE_TEXT : STYLE_DEFAULT;
  return `<c r="${ref}"${style ? ` s="${style}"` : ""} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

function validateSheetName(name: string): void {
  if (name.length === 0 || name.length > 31 || /[[\]:*?/\\]/.test(name)) throw new ResearchDataError("export_failed");
}

function sheetXml(sheet: SheetSpec, first: boolean, cellBudget: { used: number; max: number }): string {
  if (sheet.rows.length > XLSX_MAX_DATA_ROWS) throw new ResearchDataError("too_large");
  const widths = sheet.columns.map((column) => column.length);
  const rows: string[] = [];
  rows.push(`<row r="1">${sheet.columns.map((column, c) => stringCell(`${columnName(c)}1`, column, true)).join("")}</row>`);
  sheet.rows.forEach((row, index) => {
    const rowNumber = index + 2;
    const cells: string[] = [];
    row.forEach((value, c) => {
      if (value === null || value === undefined) return;
      const ref = `${columnName(c)}${rowNumber}`;
      cellBudget.used += 1;
      if (cellBudget.used > cellBudget.max) throw new ResearchDataError("too_large");
      if (typeof value === "string") {
        cells.push(stringCell(ref, value, false));
        if (index < 200) widths[c] = Math.max(widths[c] ?? 0, Math.min(value.length, 60));
      } else if (typeof value === "number") {
        if (!Number.isFinite(value)) throw new ResearchDataError("invalid_response");
        cells.push(`<c r="${ref}"><v>${String(value)}</v></c>`);
        if (index < 200) widths[c] = Math.max(widths[c] ?? 0, Math.min(String(value).length, 60));
      } else if (typeof value === "boolean") {
        cells.push(`<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`);
      } else {
        throw new ResearchDataError("invalid_response");
      }
    });
    rows.push(`<row r="${rowNumber}">${cells.join("")}</row>`);
  });
  const cols = widths
    .map((width, c) => `<col min="${c + 1}" max="${c + 1}" width="${Math.min(Math.max(width + 2, 8), 62)}" customWidth="1"/>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<sheetViews><sheetView workbookViewId="0"${first ? ' tabSelected="1"' : ""}>`
    + `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    + `<sheetFormatPr defaultRowHeight="15"/>`
    + (sheet.columns.length > 0 ? `<cols>${cols}</cols>` : "")
    + `<sheetData>${rows.join("")}</sheetData></worksheet>`;
}

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
  + `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
  + `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>`
  + `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>`
  + `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>`
  + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`
  + `<cellXfs count="3">`
  + `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`
  + `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>`
  + `<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" quotePrefix="1"/>`
  + `</cellXfs>`
  + `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>`
  + `</styleSheet>`;

/** Build a workbook. Throws ResearchDataError (nothing is returned) on any limit breach or malformed cell. */
export async function buildXlsx(sheets: SheetSpec[], options: XlsxOptions = {}): Promise<Uint8Array> {
  if (sheets.length === 0) throw new ResearchDataError("export_failed");
  const names = new Set<string>();
  for (const sheet of sheets) {
    validateSheetName(sheet.name);
    if (names.has(sheet.name.toLowerCase())) throw new ResearchDataError("export_failed");
    names.add(sheet.name.toLowerCase());
  }
  const cellBudget = { used: 0, max: options.maxTotalCells ?? XLSX_MAX_TOTAL_CELLS };
  const { zipSync, strToU8 } = await import("fflate");
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
      + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
      + `<Default Extension="xml" ContentType="application/xml"/>`
      + `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
      + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")
      + `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`
      + `</Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
      + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>`
      + `</Relationships>`,
    ),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
      + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
      + `<sheets>${sheets.map((sheet, i) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
      + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")
      + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
      + `</Relationships>`,
    ),
    "xl/styles.xml": strToU8(STYLES_XML),
  };
  sheets.forEach((sheet, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(sheet, i === 0, cellBudget));
  });
  const bytes = zipSync(files, { level: 6 });
  if (options.maxBytes !== undefined && bytes.length > options.maxBytes) throw new ResearchDataError("too_large");
  return bytes;
}
