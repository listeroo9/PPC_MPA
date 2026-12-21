import type { jsPDF } from "jspdf";
import type { autoTable as AutoTable, CellHookData, CellInput, RowInput, Styles } from "jspdf-autotable";
import { preparePdfText } from "./pdfText.ts";

/**
 * The shared PDF layout engine of Analytics & Reports (REPORT-03B). It knows nothing about MPAs: lib/reportPdfDocument.ts
 * decides what each report contains; this module decides how it is laid out.
 *
 * - A4 in points, portrait or landscape per page; every page break (including the ones jspdf-autotable makes inside a table)
 *   keeps the orientation of the section being drawn.
 * - One embedded Unicode font (Noto Sans Report, Regular and Bold; see scripts/report-font/) used for drawing and for every
 *   measurement, so wrapping and row heights are computed with the exact glyph widths. All text passes through preparePdfText.
 * - Tables are drawn by jspdf-autotable: rows grow with their wrapped content, a row taller than the space left moves to the
 *   next page (and is split only if it is taller than a whole page), and the table header repeats on every page.
 * - Column widths follow the given proportions but never go below the widest ordinary word of the column, so words are not
 *   broken; only an unbroken string wider than its column is broken.
 * - The running header and footer ("Page X of Y") are drawn last, on every page, in bands the content never enters.
 */

export interface PdfToolkit {
  jsPDF: typeof jsPDF;
  autoTable: typeof AutoTable;
  /** Base64 TrueType data of the report font. */
  fonts: { regular: string; bold: string };
}

type Rgb = [number, number, number];
export type Orientation = "portrait" | "landscape";

export const PDF_FONT = "NotoSansReport";
export const PDF_COLORS = {
  navy: [18, 51, 74] as Rgb,
  body: [27, 51, 65] as Rgb,
  muted: [68, 93, 107] as Rgb,
  teal: [0, 108, 105] as Rgb,
  zebra: [241, 246, 247] as Rgb,
  rule: [201, 217, 221] as Rgb,
  callout: [229, 243, 240] as Rgb,
  white: [255, 255, 255] as Rgb,
};
/** 43 pt is about 15.2 mm. */
/** A4 portrait width in points (210 mm). */
const A4_PORTRAIT_WIDTH = 595.28;
export const PDF_MARGIN = 43;
const CONTENT_TOP = 80;
const FIRST_TITLE_TOP = 76;
const FOOTER_RULE_FROM_BOTTOM = 55;
const CONTENT_BOTTOM_FROM_BOTTOM = 67;
const LINE_FACTOR = 1.35;
const CELL_PADDING = { top: 7, bottom: 7, left: 7, right: 7 };
const HEAD_PADDING = { top: 8, bottom: 8, left: 7, right: 7 };
export const PDF_SIZES = { title: 21, heading: 13, tableHead: 8.6, body: 9.5, small: 9, footer: 8, recordKicker: 11, recordTitle: 10.5 };

export interface ColumnSpec {
  header: string;
  /** Relative width (proportions within the table width). */
  weight: number;
  align?: "left" | "right";
  /** Bold body text (row labels, MPA names). */
  emphasis?: boolean;
  /** Keep each line of a cell unbroken when it fits (dates, short figures): the column is at least that wide. */
  nowrap?: boolean;
}

/** A cell with a bold first part and regular further lines (for example an MPA name, its barangay and its status). */
export interface RichCell { primary: string; secondary: string[] }
export type TableCell = string | number | RichCell;

export interface TableSpec {
  columns: ColumnSpec[];
  rows: TableCell[][];
  /** Shown as one full-width row when there are no rows. */
  emptyMessage: string;
  fontSize?: number;
}

export interface RecordFact { label: string; value: string }
export interface RecordBlockSpec {
  kicker: string;
  aside?: string;
  title: string;
  facts: RecordFact[];
  effect: RecordFact;
}

export interface DocumentFrame {
  /** First header line (place identification). */
  identity: string;
  /** The configured system name (second header line, wrapped when long). */
  systemName: string;
  /** Right side of the header on every page. */
  reportTitle: string;
  /** Left side of the footer on every page. */
  footerNote: string;
}

function isRich(cell: TableCell): cell is RichCell {
  return typeof cell === "object" && cell !== null;
}

/**
 * Column widths from proportions, raised to each column's minimum (its widest ordinary word); the extra width is taken from
 * the other columns in proportion. If the minimums alone exceed the table width, they are scaled down together.
 */
export function fitColumnWidths(weights: number[], minimums: number[], total: number): number[] {
  const minimumSum = minimums.reduce((sum, value) => sum + value, 0);
  if (minimumSum >= total) return minimums.map((value) => (value / minimumSum) * total);
  const fixed = new Set<number>();
  let widths = weights.slice();
  for (let changed = true; changed;) {
    changed = false;
    const freeWeight = weights.reduce((sum, weight, index) => fixed.has(index) ? sum : sum + weight, 0);
    const freeTotal = total - [...fixed].reduce((sum, index) => sum + minimums[index], 0);
    widths = weights.map((weight, index) => fixed.has(index) ? minimums[index] : (weight / freeWeight) * freeTotal);
    widths.forEach((width, index) => {
      if (!fixed.has(index) && width < minimums[index] - 0.01) { fixed.add(index); changed = true; }
    });
  }
  return widths;
}

interface ContentsEntry { title: string; page: number; y: number }

export class ReportPdf {
  readonly doc: jsPDF;
  private readonly autoTable: typeof AutoTable;
  private readonly frame: DocumentFrame;
  private orientation: Orientation;
  private y = FIRST_TITLE_TOP;
  private substitutions = 0;
  private contents: ContentsEntry[] = [];
  /** The page the contents list was reserved on (undefined when there is none). */
  get contentsPage(): number | undefined { return this.contents[0]?.page; }
  private readonly sectionPages = new Map<string, number>();

  constructor(toolkit: PdfToolkit, frame: DocumentFrame, orientation: Orientation) {
    this.autoTable = toolkit.autoTable;
    this.orientation = orientation;
    const doc = new toolkit.jsPDF({ unit: "pt", format: "a4", orientation, compress: true });
    doc.addFileToVFS("NotoSansReport-Regular.ttf", toolkit.fonts.regular);
    doc.addFont("NotoSansReport-Regular.ttf", PDF_FONT, "normal");
    doc.addFileToVFS("NotoSansReport-Bold.ttf", toolkit.fonts.bold);
    doc.addFont("NotoSansReport-Bold.ttf", PDF_FONT, "bold");
    doc.setLineHeightFactor(LINE_FACTOR);
    // jspdf-autotable continues a table with a bare doc.addPage(), which would fall back to the first page's orientation.
    const addPage = doc.addPage.bind(doc);
    (doc as unknown as { addPage: (...args: unknown[]) => jsPDF }).addPage = (...args: unknown[]) =>
      args.length ? (addPage as (...a: unknown[]) => jsPDF)(...args) : addPage("a4", this.orientation);
    this.doc = doc;
    this.frame = { ...frame, systemName: this.text(frame.systemName), reportTitle: this.text(frame.reportTitle), footerNote: this.text(frame.footerNote), identity: this.text(frame.identity) };
  }

  // --- geometry
  get pageWidth() { return this.doc.internal.pageSize.getWidth(); }
  get pageHeight() { return this.doc.internal.pageSize.getHeight(); }
  get contentWidth() { return this.pageWidth - 2 * PDF_MARGIN; }
  private get bottomLimit() { return this.pageHeight - CONTENT_BOTTOM_FROM_BOTTOM; }
  private get atPageTop() { return this.y <= CONTENT_TOP + 0.5; }
  get pageNumber() { return this.doc.getCurrentPageInfo().pageNumber; }

  /** Text as drawn: normalized, characters the font lacks substituted (and counted). */
  text(value: unknown): string {
    const prepared = preparePdfText(value);
    this.substitutions += prepared.substitutions;
    return prepared.text;
  }

  private font(size: number, style: "normal" | "bold" = "normal", color: Rgb = PDF_COLORS.body) {
    this.doc.setFont(PDF_FONT, style);
    this.doc.setFontSize(size);
    this.doc.setTextColor(...color);
  }

  private wrap(text: string, width: number): string[] {
    return this.doc.splitTextToSize(text, width) as string[];
  }

  newPage(orientation: Orientation = this.orientation) {
    this.flushHeading(0);
    this.orientation = orientation;
    this.doc.addPage("a4", orientation);
    this.y = CONTENT_TOP;
  }

  /** Starts a new page unless `height` still fits below the current position. */
  ensureSpace(height: number) {
    if (this.y + height > this.bottomLimit && !this.atPageTop) this.newPage();
  }

  private pendingHeading: { text: string; keepWith: number } | null = null;

  private gap(points: number) {
    if (!this.atPageTop) this.y += points;
  }

  // --- page and section titles
  /** The large title of a report (first page) or of a chapter, with its scope lines. */
  pageTitle(title: string, lines: string[]) {
    this.flushHeading(0);
    this.font(PDF_SIZES.title, "bold", PDF_COLORS.navy);
    for (const line of this.wrap(this.text(title), this.contentWidth)) {
      this.doc.text(line, PDF_MARGIN, this.y + PDF_SIZES.title * 0.98);
      this.y += PDF_SIZES.title * 1.25;
    }
    this.y += 4;
    this.font(PDF_SIZES.body, "normal", PDF_COLORS.muted);
    for (const line of lines.flatMap((entry) => this.wrap(this.text(entry), this.contentWidth))) {
      this.doc.text(line, PDF_MARGIN, this.y + PDF_SIZES.body);
      this.y += PDF_SIZES.body * LINE_FACTOR + 1.5;
    }
    this.y += 16;
  }

  /** A chapter starting on a new page (in its own orientation); listed in the contents. */
  chapter(title: string, lines: string[], orientation: Orientation) {
    this.newPage(orientation);
    this.y = FIRST_TITLE_TOP;
    this.sectionPages.set(title, this.pageNumber);
    this.pageTitle(title, lines);
  }

  /**
   * A section heading kept with what follows it: it is drawn by the next content call, which reserves room for its own start
   * (a table's header and first row, a note, the start of a record), or at least `keepWith` points, so a heading never ends a page.
   */
  heading(text: string, keepWith = 56) {
    this.flushHeading(0);
    this.pendingHeading = { text, keepWith };
  }

  private flushHeading(next: number) {
    const pending = this.pendingHeading;
    if (!pending) return;
    this.pendingHeading = null;
    const text = pending.text;
    this.font(PDF_SIZES.heading, "bold", PDF_COLORS.navy);
    const lines = this.wrap(this.text(text), this.contentWidth);
    const height = lines.length * PDF_SIZES.heading * 1.3;
    this.gap(12);
    const room = this.bottomLimit - CONTENT_TOP - height - 8;
    this.ensureSpace(height + 8 + Math.min(Math.max(pending.keepWith, next), room));
    if (!this.sectionPages.has(text)) this.sectionPages.set(text, this.pageNumber);
    this.font(PDF_SIZES.heading, "bold", PDF_COLORS.navy);
    for (const line of lines) {
      this.doc.text(line, PDF_MARGIN, this.y + PDF_SIZES.heading);
      this.y += PDF_SIZES.heading * 1.3;
    }
    this.y += 8;
  }

  // --- flowing text
  private flow(lines: string[], size: number, style: "normal" | "bold", color: Rgb, x: number) {
    const lineHeight = size * LINE_FACTOR;
    for (const line of lines) {
      if (this.y + lineHeight > this.bottomLimit) this.newPage();
      this.font(size, style, color);
      this.doc.text(line, x, this.y + size);
      this.y += lineHeight;
    }
  }

  /** Height a paragraph would take at the full content width (used to keep a heading with its note and table). */
  paragraphHeight(text: string, size: number = PDF_SIZES.body) {
    this.font(size);
    return preparePdfText(text).text.split("\n").flatMap((part) => this.wrap(part, this.contentWidth)).length * size * LINE_FACTOR;
  }

  /** Approximate height of a table's header row plus one single-line body row, for keep-with reservations. */
  static readonly TABLE_START_HEIGHT = PDF_SIZES.tableHead * LINE_FACTOR + HEAD_PADDING.top + HEAD_PADDING.bottom + PDF_SIZES.body * LINE_FACTOR + CELL_PADDING.top + CELL_PADDING.bottom;

  paragraph(text: string, options: { size?: number; color?: Rgb; gapBefore?: number; gapAfter?: number } = {}) {
    const size = options.size ?? PDF_SIZES.body;
    const paragraphs = this.text(text).split("\n");
    this.font(size, "normal", options.color ?? PDF_COLORS.body);
    const lines = paragraphs.flatMap((part) => this.wrap(part, this.contentWidth));
    this.flushHeading(Math.min(lines.length, 3) * size * LINE_FACTOR);
    this.gap(options.gapBefore ?? 0);
    this.font(size, "normal", options.color ?? PDF_COLORS.body);
    if (lines.length * size * LINE_FACTOR <= this.bottomLimit - CONTENT_TOP) this.ensureSpace(lines.length * size * LINE_FACTOR);
    this.flow(lines, size, "normal", options.color ?? PDF_COLORS.body, PDF_MARGIN);
    this.y += options.gapAfter ?? 6;
  }

  /** A shaded note with a teal rule on its left; split across pages only if it is taller than a page. */
  callout(title: string, body: string, keepWith = 0) {
    const inner = this.contentWidth - 26;
    this.font(10, "bold", PDF_COLORS.teal);
    const titleLines = this.wrap(this.text(title), inner);
    this.font(PDF_SIZES.body, "normal", PDF_COLORS.body);
    const bodyLines = this.text(body).split("\n").flatMap((part) => this.wrap(part, inner));
    const items = [
      ...titleLines.map((line) => ({ line, size: 10, style: "bold" as const, color: PDF_COLORS.teal, height: 10 * 1.35 })),
      ...bodyLines.map((line) => ({ line, size: PDF_SIZES.body, style: "normal" as const, color: PDF_COLORS.body, height: PDF_SIZES.body * LINE_FACTOR + 0.5 })),
    ];
    const padding = 10;
    const total = items.reduce((sum, item) => sum + item.height, 0) + 2 * padding;
    // keepWith: room for what must follow on the same page (REPORT-05C: the start of the first register record), when it all fits
    const together = keepWith > 0 && total + 10 + keepWith <= this.bottomLimit - CONTENT_TOP ? total + 10 + keepWith : 0;
    this.flushHeading(together || Math.min(total, 2 * padding + 3 * PDF_SIZES.body * LINE_FACTOR + 15));
    this.gap(10);
    if (together) this.ensureSpace(together);
    else if (total <= this.bottomLimit - CONTENT_TOP) this.ensureSpace(total);
    let index = 0;
    while (index < items.length) {
      let end = index;
      let height = 2 * padding;
      while (end < items.length && (this.y + height + items[end].height <= this.bottomLimit || end === index)) { height += items[end].height; end += 1; }
      this.doc.setFillColor(...PDF_COLORS.callout);
      this.doc.rect(PDF_MARGIN, this.y, this.contentWidth, height, "F");
      this.doc.setFillColor(...PDF_COLORS.teal);
      this.doc.rect(PDF_MARGIN, this.y, 3, height, "F");
      let lineTop = this.y + padding;
      for (const item of items.slice(index, end)) {
        this.font(item.size, item.style, item.color);
        this.doc.text(item.line, PDF_MARGIN + 13, lineTop + item.size);
        lineTop += item.height;
      }
      this.y += height;
      index = end;
      if (index < items.length) this.newPage();
    }
    this.y += 10;
  }

  // --- tables
  private columnMinimum(column: ColumnSpec, cells: string[], available: number, fontSize: number): number {
    const limit = available * (column.nowrap ? 0.4 : 0.3);
    const widest = (texts: string[], size: number, style: "normal" | "bold", unit: RegExp) => {
      this.font(size, style);
      let max = 0;
      for (const text of texts) {
        for (const word of text.split(unit)) {
          if (!word) continue;
          const width = this.doc.getTextWidth(word);
          if (width <= limit && width > max) max = width;
        }
      }
      return max;
    };
    const style = column.emphasis ? "bold" : "normal";
    const head = widest([column.header], PDF_SIZES.tableHead, "bold", /\s+/) + HEAD_PADDING.left + HEAD_PADDING.right;
    const words = widest(cells, fontSize, style, /\s+/);
    const lines = column.nowrap ? widest(cells, fontSize, style, /\n/) : 0;
    const body = Math.max(words, lines) + CELL_PADDING.left + CELL_PADDING.right;
    return Math.max(head, body, 28) + 1;
  }

  /** Height of a table's header row plus its first body row (or its empty message), as autotable will draw them. */
  private tableStartHeight(spec: TableSpec, width: number) {
    const fontSize = spec.fontSize ?? PDF_SIZES.body;
    const plain = (value: unknown) => preparePdfText(value).text;
    const headers = spec.columns.map((column) => plain(column.header));
    const cellText = (cell: TableCell) => isRich(cell) ? [plain(cell.primary), ...cell.secondary.map(plain)].join("\n") : plain(cell);
    const rows = spec.rows.map((row) => row.map(cellText));
    const minimums = spec.columns.map((column, index) => this.columnMinimum({ ...column, header: headers[index], emphasis: Boolean(column.emphasis) || spec.rows.some((row) => isRich(row[index])) }, rows.map((row) => row[index] ?? ""), width, fontSize));
    const widths = fitColumnWidths(spec.columns.map((column) => column.weight), minimums, width);
    const lineCount = (text: string, cellWidth: number) => text.split("\n").reduce((sum, part) => sum + Math.max(1, this.wrap(part, cellWidth).length), 0);
    this.font(PDF_SIZES.tableHead, "bold");
    const headLines = Math.max(...headers.map((header, index) => lineCount(header, widths[index] - HEAD_PADDING.left - HEAD_PADDING.right)));
    const head = headLines * PDF_SIZES.tableHead * LINE_FACTOR + HEAD_PADDING.top + HEAD_PADDING.bottom;
    if (!rows.length) {
      this.font(PDF_SIZES.body);
      return head + lineCount(plain(spec.emptyMessage), width - 20) * PDF_SIZES.body * LINE_FACTOR + 22 + 2;
    }
    this.font(fontSize, "bold"); // bold is the wider style: a safe upper bound for every cell
    const firstLines = Math.max(...rows[0].map((text, index) => lineCount(text, widths[index] - CELL_PADDING.left - CELL_PADDING.right)));
    const full = head + firstLines * fontSize * LINE_FACTOR + CELL_PADDING.top + CELL_PADDING.bottom + 2;
    // a first row taller than a page is split across pages anyway: keep only the header and its first lines together
    if (full > this.bottomLimit - CONTENT_TOP - 40) return head + 3 * fontSize * LINE_FACTOR + CELL_PADDING.top + 2;
    return full;
  }

  private drawTable(spec: TableSpec, x: number, width: number) {
    const fontSize = spec.fontSize ?? PDF_SIZES.body;
    const headers = spec.columns.map((column) => this.text(column.header));
    const prepared = spec.rows.map((row) => row.map((cell) => isRich(cell)
      ? { primary: this.text(cell.primary), secondary: cell.secondary.map((line) => this.text(line)) }
      : this.text(cell)));
    const cellText = (cell: string | RichCell) => isRich(cell) ? [cell.primary, ...cell.secondary].join("\n") : cell;
    // a column with rich cells draws their primary line in bold, so its words are measured in bold
    const boldColumn = (column: ColumnSpec, index: number) => Boolean(column.emphasis) || spec.rows.some((row) => isRich(row[index]));
    const minimums = spec.columns.map((column, index) =>
      this.columnMinimum({ ...column, header: headers[index], emphasis: boldColumn(column, index) }, prepared.map((row) => cellText(row[index] ?? "")), width, fontSize));
    const widths = fitColumnWidths(spec.columns.map((column) => column.weight), minimums, width);
    const rich = new Map<string, string>();
    const body: RowInput[] = prepared.length
      ? prepared.map((row, rowIndex) => row.map((cell, columnIndex): CellInput => {
        if (!isRich(cell)) return cell;
        rich.set(`${rowIndex}:${columnIndex}`, cell.primary);
        return { content: cellText(cell), styles: { fontStyle: "bold" } };
      }))
      : [[{ content: this.text(spec.emptyMessage), colSpan: spec.columns.length, styles: { fontStyle: "normal", fillColor: PDF_COLORS.zebra, fontSize: PDF_SIZES.body, cellPadding: { top: 11, bottom: 11, left: 10, right: 10 } } }]];
    const columnStyles: Record<string, Partial<Styles>> = {};
    spec.columns.forEach((column, index) => {
      columnStyles[index] = { cellWidth: widths[index], halign: column.align ?? "left", fontStyle: column.emphasis ? "bold" : "normal" };
    });
    const richLines = new Map<CellHookData["cell"], { lines: string[]; primaryCount: number }>();
    this.autoTable(this.doc, {
      head: [headers],
      body,
      startY: this.y,
      margin: { top: CONTENT_TOP, bottom: this.pageHeight - this.bottomLimit, left: x, right: this.pageWidth - x - width },
      tableWidth: width,
      theme: "plain",
      showHead: "everyPage",
      pageBreak: "auto",
      rowPageBreak: "avoid",
      styles: {
        font: PDF_FONT, fontSize, textColor: PDF_COLORS.body, cellPadding: CELL_PADDING, overflow: "linebreak", valign: "top",
        lineColor: PDF_COLORS.rule, lineWidth: { bottom: 0.4 }, fillColor: PDF_COLORS.white,
      },
      headStyles: { fillColor: PDF_COLORS.navy, textColor: PDF_COLORS.white, fontStyle: "bold", fontSize: PDF_SIZES.tableHead, cellPadding: HEAD_PADDING, lineWidth: 0 },
      alternateRowStyles: { fillColor: PDF_COLORS.zebra },
      columnStyles,
      didParseCell: (data) => {
        if (data.section === "head") data.cell.styles.halign = spec.columns[data.column.index]?.align ?? "left";
      },
      willDrawCell: (data) => {
        if (data.section !== "body") return;
        const primary = rich.get(`${data.row.index}:${data.column.index}`);
        if (primary === undefined) return;
        this.doc.setFont(PDF_FONT, "bold");
        this.doc.setFontSize(data.cell.styles.fontSize);
        const primaryLines = this.wrap(primary, data.cell.width - data.cell.padding("horizontal"));
        const lines = data.cell.text.slice();
        const firstFragment = lines[0] === primaryLines[0];
        richLines.set(data.cell, { lines, primaryCount: firstFragment ? primaryLines.length : 0 });
        data.cell.text = [];
      },
      didDrawCell: (data) => {
        const entry = richLines.get(data.cell);
        if (!entry) return;
        const size = data.cell.styles.fontSize;
        let baseline = data.cell.y + data.cell.padding("top") + size * (2 - 1.15);
        entry.lines.forEach((line, index) => {
          this.font(size, index < entry.primaryCount ? "bold" : "normal", index < entry.primaryCount ? PDF_COLORS.body : PDF_COLORS.muted);
          this.doc.text(line, data.cell.x + data.cell.padding("left"), baseline);
          baseline += size * LINE_FACTOR;
        });
      },
    });
    const finalY = (this.doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
    this.doc.setFillColor(...PDF_COLORS.rule);
    this.doc.rect(x, finalY, width, 0.6, "F");
    return finalY;
  }

  table(spec: TableSpec) {
    const start = this.tableStartHeight(spec, this.contentWidth);
    this.flushHeading(start + 2);
    this.gap(2);
    this.ensureSpace(start);
    this.y = this.drawTable(spec, PDF_MARGIN, this.contentWidth) + 10;
  }

  /** Short tables drawn next to each other (kept together on one page when they fit). */
  tablesSideBySide(specs: TableSpec[], gutter = 24) {
    const width = (this.contentWidth - gutter * (specs.length - 1)) / specs.length;
    const estimate = Math.max(...specs.map((spec) => 26 + Math.max(1, spec.rows.length) * 28));
    this.flushHeading(estimate + 2);
    this.gap(2);
    this.ensureSpace(estimate);
    const startPage = this.pageNumber;
    const top = this.y;
    let bottom = top;
    let lastPage = startPage;
    specs.forEach((spec, index) => {
      this.doc.setPage(startPage);
      this.y = top;
      bottom = Math.max(bottom, this.drawTable(spec, PDF_MARGIN + index * (width + gutter), width));
      lastPage = Math.max(lastPage, this.pageNumber);
    });
    this.doc.setPage(lastPage);
    this.y = bottom + 10;
  }

  // --- structured records (ordinances)
  /** The room recordBlock reserves for a record's start (the whole record when it fits a page), for keeping a note with it. */
  recordBlockStart(spec: RecordBlockSpec): number {
    return this.measureRecordBlock(spec).reserve;
  }

  private measureRecordBlock(spec: RecordBlockSpec) {
    const width = this.contentWidth;
    const kicker = this.text(spec.kicker);
    const aside = spec.aside ? this.text(spec.aside) : "";
    this.font(PDF_SIZES.recordKicker, "bold");
    const kickerLines = this.wrap(kicker, width);
    const kickerWidth = this.doc.getTextWidth(kickerLines[0] ?? "");
    this.font(PDF_SIZES.body);
    const asideInline = aside !== "" && kickerLines.length === 1 && kickerWidth + this.doc.getTextWidth(aside) + 18 <= width;
    const asideLines = aside && !asideInline ? this.wrap(aside, width) : [];
    this.font(PDF_SIZES.recordTitle, "bold");
    const titleLines = this.text(spec.title).split("\n").flatMap((part) => this.wrap(part, width));
    // labelled facts: as many "Label: value" pairs per line as fit
    this.font(PDF_SIZES.small, "bold");
    const facts = spec.facts.map((fact) => {
      const label = `${this.text(fact.label)}: `;
      const value = this.text(fact.value);
      this.font(PDF_SIZES.small, "normal");
      const labelWidth = this.doc.getTextWidth(label);
      this.font(PDF_SIZES.small, "bold");
      return { label, value, labelWidth, width: labelWidth + this.doc.getTextWidth(value) };
    });
    const factRows: typeof facts[] = [];
    for (const fact of facts) {
      const row = factRows[factRows.length - 1];
      if (row && row.reduce((sum, item) => sum + item.width + 22, 0) + fact.width <= width) row.push(fact);
      else factRows.push([fact]);
    }
    const effectLabel = `${this.text(spec.effect.label)}: `;
    this.font(PDF_SIZES.small, "bold");
    const effectLabelWidth = this.doc.getTextWidth(effectLabel);
    this.font(PDF_SIZES.small, "normal");
    const effectLines = this.wrap(this.text(spec.effect.value), width - effectLabelWidth);

    const kickerHeight = kickerLines.length * PDF_SIZES.recordKicker * 1.4;
    const titleLineHeight = PDF_SIZES.recordTitle * 1.35;
    const smallLineHeight = PDF_SIZES.small * 1.45;
    const heights = {
      head: 12 + kickerHeight + asideLines.length * PDF_SIZES.body * 1.35 + 4,
      titles: titleLines.length * titleLineHeight + 5,
      facts: factRows.length * smallLineHeight,
      effect: effectLines.length * smallLineHeight,
    };
    const total = heights.head + heights.titles + heights.facts + heights.effect + 10;
    const pageRoom = this.bottomLimit - CONTENT_TOP;
    const reserve = total <= pageRoom ? total : heights.head + 3 * titleLineHeight;
    return { width, kicker, aside, kickerLines, asideInline, asideLines, titleLines, factRows, effectLabel, effectLabelWidth, effectLines, titleLineHeight, smallLineHeight, reserve };
  }

  recordBlock(spec: RecordBlockSpec) {
    const { width, kicker, aside, kickerLines, asideInline, asideLines, titleLines, factRows, effectLabel, effectLabelWidth, effectLines, titleLineHeight, smallLineHeight, reserve } = this.measureRecordBlock(spec);
    this.flushHeading(reserve);
    this.ensureSpace(reserve);

    const drawHead = (continued: boolean) => {
      this.doc.setFillColor(...PDF_COLORS.rule);
      this.doc.rect(PDF_MARGIN, this.y, width, 0.7, "F");
      this.y += 12;
      this.font(PDF_SIZES.recordKicker, "bold", PDF_COLORS.teal);
      const lines = continued ? this.wrap(`${kicker} (continued)`, width) : kickerLines;
      lines.forEach((line, index) => this.doc.text(line, PDF_MARGIN, this.y + PDF_SIZES.recordKicker + index * PDF_SIZES.recordKicker * 1.4));
      if (asideInline) {
        this.font(PDF_SIZES.body, "normal", PDF_COLORS.muted);
        this.doc.text(aside, PDF_MARGIN + width, this.y + PDF_SIZES.recordKicker, { align: "right" });
      }
      this.y += lines.length * PDF_SIZES.recordKicker * 1.4;
      if (!continued) {
        for (const line of asideLines) {
          this.font(PDF_SIZES.body, "normal", PDF_COLORS.muted);
          this.doc.text(line, PDF_MARGIN, this.y + PDF_SIZES.body);
          this.y += PDF_SIZES.body * 1.35;
        }
      }
      this.y += 4;
    };
    const room = (height: number) => {
      if (this.y + height > this.bottomLimit) { this.newPage(); drawHead(true); }
    };
    drawHead(false);
    for (const line of titleLines) {
      room(titleLineHeight);
      this.font(PDF_SIZES.recordTitle, "bold", PDF_COLORS.navy);
      this.doc.text(line, PDF_MARGIN, this.y + PDF_SIZES.recordTitle);
      this.y += titleLineHeight;
    }
    this.y += 5;
    for (const row of factRows) {
      room(smallLineHeight);
      let x = PDF_MARGIN;
      for (const fact of row) {
        this.font(PDF_SIZES.small, "normal", PDF_COLORS.muted);
        this.doc.text(fact.label, x, this.y + PDF_SIZES.small);
        this.font(PDF_SIZES.small, "bold", PDF_COLORS.body);
        this.doc.text(fact.value, x + fact.labelWidth, this.y + PDF_SIZES.small);
        x += fact.width + 22;
      }
      this.y += smallLineHeight;
    }
    effectLines.forEach((line, index) => {
      room(smallLineHeight);
      if (index === 0) {
        this.font(PDF_SIZES.small, "bold", PDF_COLORS.body);
        this.doc.text(effectLabel, PDF_MARGIN, this.y + PDF_SIZES.small);
      }
      this.font(PDF_SIZES.small, "normal", PDF_COLORS.body);
      this.doc.text(line, PDF_MARGIN + effectLabelWidth, this.y + PDF_SIZES.small);
      this.y += smallLineHeight;
    });
    this.y += 10;
  }

  /** A closing rule after a list of record blocks. */
  rule() {
    this.flushHeading(0);
    this.doc.setFillColor(...PDF_COLORS.rule);
    this.doc.rect(PDF_MARGIN, this.y, this.contentWidth, 0.7, "F");
    this.y += 6;
  }

  // --- contents
  /** Reserves the contents list here; the page numbers are filled in by finish(). */
  reserveContents(titles: string[]) {
    if (!titles.length) return;
    this.heading("Report contents", titles.length * 16);
    this.flushHeading(0);
    for (const title of titles) {
      this.contents.push({ title: this.text(title), page: this.pageNumber, y: this.y });
      this.y += 16;
    }
    this.y += 6;
  }

  // --- completion
  private drawContents() {
    for (const entry of this.contents) {
      const page = this.sectionPages.get(entry.title);
      this.doc.setPage(entry.page);
      const right = PDF_MARGIN + Math.min(this.contentWidth, 420);
      this.font(PDF_SIZES.body, "normal", PDF_COLORS.body);
      this.doc.text(entry.title, PDF_MARGIN, entry.y + PDF_SIZES.body);
      const label = page ? `Page ${page}` : "Not included";
      this.doc.text(label, right, entry.y + PDF_SIZES.body, { align: "right" });
      const from = PDF_MARGIN + this.doc.getTextWidth(entry.title) + 6;
      const to = right - this.doc.getTextWidth(label) - 6;
      this.doc.setFillColor(...PDF_COLORS.rule);
      for (let dot = from; dot < to; dot += 4) this.doc.circle(dot, entry.y + PDF_SIZES.body - 1, 0.45, "F");
    }
  }

  /** The header's system-name lines for a page width: wrapped to at most two lines, shrunk to 6.5 pt, then shortened with "…". */
  private headerSystemName(width: number) {
    const right = width - PDF_MARGIN;
    this.font(PDF_SIZES.footer, "bold", PDF_COLORS.teal);
    const label = this.frame.reportTitle;
    const labelWidth = Math.min(this.doc.getTextWidth(label), width * 0.4);
    const labelLines = this.wrap(label, labelWidth + 0.5);
    const available = right - 56 - labelWidth - 18;
    let size = PDF_SIZES.footer;
    let lines: string[] = [];
    for (; size >= 6.5; size -= 0.5) {
      this.font(size);
      lines = this.wrap(this.frame.systemName, available);
      if (lines.length <= 2) break;
    }
    const shortened = lines.length > 2;
    if (shortened) {
      lines = lines.slice(0, 2);
      while (lines[1].length > 1 && this.doc.getTextWidth(`${lines[1]}…`) > available) lines[1] = lines[1].slice(0, -1);
      lines[1] = `${lines[1].trimEnd()}…`;
    }
    return { lines, size: Math.max(size, 6.5), labelLines, shortened };
  }

  /** True when the configured system name cannot be shown in full in the header of a portrait page (the narrowest); the caller then states it in full on page 1. */
  get systemNameShortened() { return this.headerSystemName(A4_PORTRAIT_WIDTH).shortened; }

  private drawHeader() {
    const width = this.pageWidth;
    const right = width - PDF_MARGIN;
    const { lines, size, labelLines } = this.headerSystemName(width);
    const top = lines.length > 1 ? 34 : 39;
    this.doc.setFillColor(...PDF_COLORS.teal);
    this.doc.rect(PDF_MARGIN, top - 7, 5, lines.length > 1 ? 31 : 22, "F");
    this.font(10, "bold", PDF_COLORS.navy);
    this.doc.text(this.frame.identity, 56, top);
    this.font(size, "normal", PDF_COLORS.muted);
    lines.forEach((line, index) => this.doc.text(line, 56, top + 11.5 + index * (size + 1.5)));
    this.font(PDF_SIZES.footer, "bold", PDF_COLORS.teal);
    labelLines.forEach((line, index) => this.doc.text(line, right, top + 1.5 + index * 10, { align: "right" }));
    this.doc.setFillColor(...PDF_COLORS.teal);
    this.doc.rect(PDF_MARGIN, 64, width - 2 * PDF_MARGIN, 1, "F");
  }

  private drawFooter(page: number, total: number) {
    const width = this.pageWidth;
    const height = this.pageHeight;
    this.doc.setFillColor(...PDF_COLORS.rule);
    this.doc.rect(PDF_MARGIN, height - FOOTER_RULE_FROM_BOTTOM, width - 2 * PDF_MARGIN, 0.7, "F");
    const pageLabel = `Page ${page} of ${total}`;
    this.font(PDF_SIZES.small, "bold", PDF_COLORS.navy);
    const pageWidth = this.doc.getTextWidth(pageLabel);
    this.doc.text(pageLabel, width - PDF_MARGIN, height - 37, { align: "right" });
    this.font(PDF_SIZES.footer, "normal", PDF_COLORS.muted);
    const available = width - 2 * PDF_MARGIN - pageWidth - 20;
    let note = this.frame.footerNote;
    if (this.doc.getTextWidth(note) > available) { // the footer repeats page-1 information; it is shortened, never wrapped into the margin
      while (note.length > 1 && this.doc.getTextWidth(`${note}…`) > available) note = note.slice(0, -1);
      note = `${note.trimEnd()}…`;
    }
    this.doc.text(note, PDF_MARGIN, height - 37);
  }

  /** Characters substituted so far (lib/pdfText preparePdfText). */
  get substitutionCount() { return this.substitutions; }

  /** Completes the document: contents page numbers, then header and footer on every page. */
  finish(): jsPDF {
    this.flushHeading(0);
    this.drawContents();
    const total = this.doc.getNumberOfPages();
    for (let page = 1; page <= total; page += 1) {
      this.doc.setPage(page);
      this.drawHeader();
      this.drawFooter(page, total);
    }
    return this.doc;
  }
}
