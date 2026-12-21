import assert from "node:assert/strict";
import test from "node:test";
import { extractPdfPages, extractPdfText, pdfPageSizes } from "../test-utils/pdfExtract.ts";
import { nodePdfToolkit } from "../test-utils/pdfToolkitNode.ts";
import { componentsNote, LONG_MPA_NAME, LONG_ORDINANCE_TITLE, NARRATIVE, reportFixture, SYMBOLS, UNBROKEN, type FixtureScenario } from "../test-utils/reportPdfFixtures.ts";
import { fitColumnWidths, PDF_MARGIN, ReportPdf, type PdfToolkit } from "./pdfLayout.ts";
import type { ReportType } from "./reportIntegrity.ts";
import { conciseLegalReference, modelHasSubstitutions, renderReportPdf, SUBSTITUTION_NOTICE } from "./reportPdfDocument.ts";

/**
 * REPORT-03B layout regression: real PDFs for all six report types and five fixture scenarios. Every drawn text line is recorded
 * with its page, position and measured width (exact font metrics), so the tests check geometry, not only the extracted text.
 */

const TYPES: ReportType[] = ["comprehensive", "management", "effectiveness", "field", "ecosystem", "ordinance"];
const SCENARIOS: FixtureScenario[] = ["normal", "stress", "empty", "unicode", "partial"];
const A4 = { short: 595.28, long: 841.89 };

interface DrawnLine { page: number; text: string; left: number; right: number; baseline: number; pageWidth: number; pageHeight: number; size: number }

/** The Node toolkit with doc.text recorded (alignment and multi-line calls resolved to one entry per line). */
function recordingToolkit(lines: DrawnLine[]): PdfToolkit {
  const base = nodePdfToolkit();
  function Recording(this: unknown, ...args: unknown[]) {
    const doc = new (base.jsPDF as unknown as new (...a: unknown[]) => InstanceType<typeof base.jsPDF>)(...args);
    const text = doc.text.bind(doc) as (...a: unknown[]) => unknown;
    type RecordedText = (value: unknown, x: number, y: number, options?: { align?: string }, ...rest: unknown[]) => unknown;
    (doc as unknown as { text: RecordedText }).text = (value, x, y, options, ...rest) => {
      const size = doc.getFontSize();
      const entries = Array.isArray(value) ? value.map(String) : String(value).split("\n");
      entries.forEach((entry, index) => {
        const width = doc.getTextWidth(entry);
        const left = options?.align === "right" ? x - width : options?.align === "center" ? x - width / 2 : x;
        lines.push({ page: doc.getCurrentPageInfo().pageNumber, text: entry, left, right: left + width, baseline: y + index * size * doc.getLineHeightFactor(), pageWidth: doc.internal.pageSize.getWidth(), pageHeight: doc.internal.pageSize.getHeight(), size });
      });
      return text(value, x, y, options, ...rest);
    };
    return doc;
  }
  return { ...base, jsPDF: Recording as unknown as PdfToolkit["jsPDF"] };
}

const rendered = new Map<string, { bytes: Buffer; lines: DrawnLine[]; ms: number }>();
function render(type: ReportType, scenario: FixtureScenario) {
  const key = `${scenario}-${type}`;
  if (!rendered.has(key)) {
    const lines: DrawnLine[] = [];
    const started = performance.now();
    const doc = renderReportPdf(reportFixture(type, scenario), recordingToolkit(lines));
    rendered.set(key, { bytes: Buffer.from(doc.output("arraybuffer")), lines, ms: performance.now() - started });
  }
  return rendered.get(key)!;
}
const isHeaderOrFooter = (line: DrawnLine) => line.baseline < 70 || line.baseline > line.pageHeight - 60;
const normalize = (value: string) => value.replace(/\s+/g, " ").trim();

test("column widths follow their proportions but never go below a column's widest word", () => {
  assert.deepEqual(fitColumnWidths([1, 1], [10, 10], 200), [100, 100]);
  const widths = fitColumnWidths([1, 3], [120, 10], 200);
  assert.equal(Math.round(widths[0]), 120, "a narrow column is raised to its minimum");
  assert.equal(Math.round(widths[0] + widths[1]), 200, "the total is kept");
  assert.deepEqual(fitColumnWidths([1, 1], [300, 100], 200).map(Math.round), [150, 50], "impossible minimums are scaled together");
});

test("every report type renders in every scenario: A4 pages, no text outside the page or margins, no blank pages", () => {
  for (const scenario of SCENARIOS) {
    for (const type of TYPES) {
      const { bytes, lines } = render(type, scenario);
      const sizes = pdfPageSizes(bytes);
      for (const [width, height] of sizes) {
        const portrait = Math.abs(width - A4.short) < 1 && Math.abs(height - A4.long) < 1;
        const landscape = Math.abs(width - A4.long) < 1 && Math.abs(height - A4.short) < 1;
        assert.ok(portrait || landscape, `${scenario}/${type}: A4 page (${width} x ${height})`);
      }
      for (const line of lines) {
        const where = `${scenario}/${type} p${line.page} "${line.text.slice(0, 40)}"`;
        assert.ok(line.left >= PDF_MARGIN - 0.6, `${where}: inside the left margin (${line.left.toFixed(1)})`);
        assert.ok(line.right <= line.pageWidth - PDF_MARGIN + 0.6, `${where}: inside the right margin (${line.right.toFixed(1)} > ${(line.pageWidth - PDF_MARGIN).toFixed(1)})`);
        if (!isHeaderOrFooter(line)) {
          // glyph tops (about 0.8 em above the baseline) stay below the header rule at 65 pt
          assert.ok(line.baseline - 0.8 * line.size >= 66, `${where}: below the header band (${line.baseline.toFixed(1)})`);
          assert.ok(line.baseline <= line.pageHeight - 64, `${where}: above the footer band (${line.baseline.toFixed(1)})`);
        }
      }
      for (let page = 1; page <= sizes.length; page += 1) {
        assert.ok(lines.some((line) => line.page === page && !isHeaderOrFooter(line)), `${scenario}/${type}: page ${page} has content`);
        const footer = lines.filter((line) => line.page === page && line.baseline > line.pageHeight - 60).map((line) => line.text);
        assert.ok(footer.includes(`Page ${page} of ${sizes.length}`), `${scenario}/${type}: page ${page} is numbered`);
      }
    }
  }
});

test("the text is searchable, complete and free of the design reference's demonstration labels", () => {
  for (const scenario of SCENARIOS) {
    for (const type of TYPES) {
      const text = extractPdfText(render(type, scenario).bytes);
      assert.doesNotMatch(text, /NORMAL SAMPLE|LONG-TITLE SAMPLE|REPORT-03A|Fictitious data/, `${scenario}/${type}`);
      assert.match(text, /PUERTO PRINCESA/);
      assert.match(text, /Generated 20 Dec 2026, 17:42, Philippine time \(Asia\/Manila, UTC\+8\)/, `${scenario}/${type}: Manila generation time`);
      assert.match(normalize(text), /Assessment year: all years \(no date filter is applied to any section\)/);
    }
  }
  const stress = normalize(extractPdfText(render("ordinance", "stress").bytes));
  assert.ok(stress.includes(normalize(LONG_ORDINANCE_TITLE)), "a long ordinance title is printed in full, without ellipsis");
  assert.ok(stress.includes("City Ordinance No. 2026-123, Series of 2026"));
  assert.ok(stress.replace(/\s+/g, "").includes(UNBROKEN.repeat(3)), "an unbroken string is kept in full (broken only where it must be)");
  assert.doesNotMatch(stress, /…/, "no ellipsis in the legal register");
});

test("no page ends with a heading or a table header: each is kept with its first content", () => {
  for (const scenario of SCENARIOS) {
    for (const type of TYPES) {
      const { lines } = render(type, scenario);
      const pages = new Set(lines.map((line) => line.page));
      for (const page of pages) {
        const body = lines.filter((line) => line.page === page && !isHeaderOrFooter(line));
        if (!body.length) continue;
        const lastBaseline = Math.max(...body.map((line) => line.baseline));
        const last = body.filter((line) => Math.abs(line.baseline - lastBaseline) < 1);
        // 13 pt section headings, 8.6 pt table headers, 21 pt titles
        assert.ok(!last.some((line) => [13, 8.6, 21].includes(line.size)), `${scenario}/${type} page ${page} ends with "${last.map((line) => line.text).join(" | ")}"`);
      }
    }
  }
});

test("a first table row taller than a page starts under its heading and continues on the next page", () => {
  for (const type of ["ecosystem", "comprehensive"] as ReportType[]) {
    const model = reportFixture(type, "normal");
    const rows = model.ecosystems!.rows.map((row) => [...row]);
    rows[0][7] = Array.from({ length: 12 }, () => NARRATIVE).join("\n");
    const lines: DrawnLine[] = [];
    renderReportPdf({ ...model, ecosystems: { ...model.ecosystems!, rows } }, recordingToolkit(lines));
    const heading = lines.find((line) => line.text === "Ecosystem records" && line.size === 13)!;
    const nextBody = lines.filter((line) => !isHeaderOrFooter(line) && (line.page > heading.page || (line.page === heading.page && line.baseline > heading.baseline)) && line.size !== 8.6)[0];
    assert.equal(nextBody.page, heading.page, `${type}: the first row starts on the heading's page ("${nextBody.text}")`);
    const pages = new Set(lines.filter((line) => line.text.includes(NARRATIVE.split(" ")[0])).map((line) => line.page));
    assert.ok(pages.size > 1, `${type}: the tall row continues across pages`);
  }
});

test("the same text wraps identically in every row, the first row included (REPORT-01 L8)", () => {
  const lines: DrawnLine[] = [];
  const pdf = new ReportPdf(recordingToolkit(lines), { identity: "PUERTO PRINCESA", systemName: "System", reportTitle: "Test", footerNote: "Test" }, "portrait");
  pdf.table({
    columns: [{ header: "MPA", weight: 1, emphasis: true }, { header: "Rich", weight: 1 }, { header: "Notes", weight: 2 }],
    rows: [0, 1, 2].map((row) => [LONG_MPA_NAME, { primary: LONG_MPA_NAME, secondary: ["Recorded detail line"] }, `Row ${row}`]),
    emptyMessage: "",
  });
  pdf.finish();
  for (const column of [0, 1]) {
    const cellLines = lines.filter((line) => line.page === 1 && !isHeaderOrFooter(line) && line.size === 9.5 && LONG_MPA_NAME.includes(line.text.trim()) && line.text.trim().length > 0);
    const columnLeft = Math.min(...cellLines.map((line) => line.left)) + (column === 1 ? 1 : 0);
    const inColumn = cellLines.filter((line) => column === 0 ? Math.abs(line.left - columnLeft) < 1 : line.left > columnLeft + 20);
    const rows: string[][] = [];
    for (const line of inColumn) {
      if (LONG_MPA_NAME.startsWith(line.text.trim())) rows.push([]);
      rows[rows.length - 1].push(line.text.trim());
    }
    assert.equal(rows.length, 3, `column ${column}: three rows`);
    for (const row of rows) assert.deepEqual(row, rows[0], `column ${column}: identical line breaks in every row`);
    assert.equal(normalize(rows[0].join(" ")), normalize(LONG_MPA_NAME), `column ${column}: the whole name is drawn`);
  }
});

test("ordinary words are never broken across lines", () => {
  const cases: [ReportType, string][] = [
    ["field", NARRATIVE],
    ["management", LONG_MPA_NAME],
    ["ordinance", LONG_ORDINANCE_TITLE],
    ["comprehensive", LONG_ORDINANCE_TITLE],
    ["ecosystem", "Western Philippines University – Palawan Council for Sustainable Development joint seagrass monitoring transect survey, 2025 dry season"],
    ["effectiveness", "Maria Clara de los Santos-Villanueva (fixture)"],
  ];
  for (const [type, phrase] of cases) {
    const words = new Set(render(type, "stress").lines.flatMap((line) => line.text.split(/\s+/)));
    for (const word of phrase.split(/\s+/)) assert.ok(words.has(word), `${type}: "${word}" is drawn whole`);
  }
});

test("long tables continue across pages with their header repeated and the orientation kept", () => {
  const { bytes, lines } = render("field", "stress");
  const sizes = pdfPageSizes(bytes);
  assert.ok(sizes.length > 5, "a large dataset spans several pages");
  assert.ok(sizes.every(([width, height]) => width > height), "the field report stays landscape on every continuation page");
  for (let page = 2; page <= sizes.length; page += 1) {
    const texts = lines.filter((line) => line.page === page).map((line) => line.text);
    for (const header of ["MPA", "Occurred", "Violation", "Status", "Priority", "Location"]) assert.ok(texts.includes(header), `page ${page} repeats the "${header}" header`);
  }
  const text = normalize(extractPdfText(bytes));
  assert.ok(text.includes(normalize(NARRATIVE)), "a multi-paragraph narrative is kept in full");
  assert.ok(text.replace(/\s+/g, "").includes(UNBROKEN), "an unbroken location string is kept in full");
});

test("the Comprehensive report: chapters in their orientation and a contents list with the right page numbers", () => {
  for (const scenario of SCENARIOS) {
    const { bytes } = render("comprehensive", scenario);
    const pages = extractPdfPages(bytes);
    const sizes = pdfPageSizes(bytes);
    const text = normalize(pages.map((page) => page.join(" ")).join(" "));
    const expected: [string, "portrait" | "landscape"][] = [["MPA monitoring", "landscape"], ["Management effectiveness", "portrait"], ["Field operations and ecosystem records", "landscape"], ["Ordinance register", "portrait"]];
    for (const [title, orientation] of expected) {
      const match = new RegExp(`${title} Page (\\d+)`).exec(text);
      assert.ok(match, `${scenario}: "${title}" is in the contents`);
      const page = Number(match[1]);
      assert.equal(pages[page - 1][0], title, `${scenario}: "${title}" starts page ${page}`);
      const [width, height] = sizes[page - 1];
      assert.equal(width > height ? "landscape" : "portrait", orientation, `${scenario}: "${title}" is ${orientation}`);
    }
    assert.equal(pages[0].includes("Report contents"), true, `${scenario}: the contents list is on page 1`);
  }
});

test("missing and empty information is stated, never drawn as an empty table or a zero", () => {
  const empty = normalize(TYPES.map((type) => extractPdfText(render(type, "empty").bytes)).join(" "));
  for (const message of ["No MPAs match the selected filters.", "No reviewed assessments in scope.", "No approved field incidents for the MPAs in scope.", "No ecosystem records for the MPAs in scope.", "No ordinances linked to the MPAs in scope."]) {
    assert.ok(empty.includes(message), `empty: "${message}"`);
  }
  const partial = normalize(extractPdfText(render("field", "partial").bytes));
  assert.match(partial, /Calculated area Unavailable [^.]*\. Spatial data is optional for this report\./, "an unavailable optional figure is labelled");
  assert.match(partial, /Reviewed assessments Loading/, "a loading optional figure is labelled");
  const normal = normalize(extractPdfText(render("management", "normal").bytes));
  assert.match(normal, /Calculated area 54\.992 ha \(partial: 4 of 5 MPAs\)/, "a partial total says so beside its value");
  assert.match(normal, /Partial: not a complete total\./);
  assert.match(normal, /Arreceffi Island Brgy\. Binduyan Active · Marine Sanctuary Not available 10\.250 ha/, "calculated and declared areas stay in their own columns");
  assert.match(normal, /Santo Niño Marine Reserve Brgy\. Sta\. Lucía Active · Marine Sanctuary 14\.123 ha Not recorded/, "a missing declared area is Not recorded, never a component sum");
});

test("REPORT-05B components table: ordinance headings whole, concise citations, complete fallback references and the note", () => {
  for (const type of ["management", "comprehensive"] as const) {
    const section = type === "management" ? "Linked legal history" : "Ordinance register";
    for (const scenario of SCENARIOS) {
      const { bytes, lines } = render(type, scenario);
      const text = normalize(extractPdfText(bytes));
      const where = `${scenario}/${type}`;
      assert.doesNotMatch(text, /Established by|Current boundary source(?! ordinance)/, `${where}: the former headings are gone`);
      if (scenario === "empty") { assert.doesNotMatch(text, /Ordinance numbers refer to/, `${where}: no note without citations`); continue; }
      // each heading is drawn whole or wrapped between words, never clipped or broken inside a word
      const header = lines.filter((line) => /^(Establishing|ordinance|Current|boundary|source|Current boundary source ordinance|Establishing ordinance)( |$)/.test(line.text));
      assert.ok(header.length, `${where}: headings drawn`);
      assert.match(text, /MPA Component and hierarchy Establishing ordinance Current boundary source ordinance/, `${where}: both headings complete and in order`);
      assert.match(text, /Site 1 and Site 4 \(top-level\) Ordinance No\. 2004-10 Ordinance No\. 2004-10/, `${where}: a concise citation, once per column`);
      assert.ok(text.includes(normalize(componentsNote(section, scenario === "stress"))), `${where}: the note names the ${section}`);
      const page = (needle: string) => extractPdfPages(bytes).findIndex((lines) => normalize(lines.join(" ")).includes(needle));
      assert.ok(page("Ordinance numbers refer to") >= page("Spatial components and sources"), `${where}: the note follows the table`);
    }
  }
  // fallbacks keep the complete reference: the exceptionally long title and the distinguishing metadata, across pages if needed
  const stress = normalize(extractPdfText(render("management", "stress").bytes));
  assert.ok(stress.includes(`Unnumbered ordinance — ${normalize(LONG_ORDINANCE_TITLE)}`), "an unnumbered ordinance keeps its full title");
  assert.ok(stress.includes(`Ordinance No. 1990-01 — ${normalize(LONG_ORDINANCE_TITLE)}`), "an ordinance absent from the register keeps its full title");
  assert.ok(stress.includes("Ordinance No. 2010-15 — An Ordinance Establishing the Sanctuary (Sangguniang Panlungsod, enacted 01 Mar 2010)"), "a duplicate number keeps title and recorded metadata");
});

test("REPORT-05B register entries sharing a number and title print their identifying details; others stay compact", () => {
  for (const type of ["management", "comprehensive"] as const) {
    const model = reportFixture(type, "normal");
    const [first, second] = model.legal!.records;
    second.number = first.number;
    second.title = first.title;
    first.details = [{ label: "Issuing body", value: "Sangguniang Panlungsod" }, { label: "Enacted", value: "02 May 2018" }, { label: "Report reference", value: "R1" }];
    second.details = [{ label: "Issuing body", value: "Sangguniang Panlungsod" }, { label: "Report reference", value: "R2" }];
    const text = normalize(extractPdfText(Buffer.from(renderReportPdf(model, nodePdfToolkit()).output("arraybuffer"))));
    assert.ok(text.includes(`${normalize(first.title)} Issuing body: Sangguniang Panlungsod Enacted: 02 May 2018 Report reference: R1 Recorded legal status:`), `${type}: details precede the statuses`);
    assert.ok(text.includes("Issuing body: Sangguniang Panlungsod Report reference: R2 Recorded legal status:"), `${type}: nothing invented for a missing date`);
    assert.equal(text.match(/Issuing body:/g)?.length, 2, `${type}: only the two namesakes carry details`);
  }
  // the unchanged fixtures (no namesakes) print no identifying details at all
  for (const scenario of SCENARIOS) assert.doesNotMatch(normalize(extractPdfText(render("management", scenario).bytes)), /Issuing body:|Report reference:/);
});

test("REPORT-05C: \"Reading the register\" opens the register, on the page of its heading and the first record", () => {
  for (const type of ["management", "comprehensive", "ordinance"] as const) {
    for (const scenario of SCENARIOS) {
      const { lines } = render(type, scenario);
      const where = `${scenario}/${type}`;
      const model = reportFixture(type, scenario);
      const note = lines.find((line) => line.text === "Reading the register");
      assert.ok(note, `${where}: the note is drawn`);
      // the register's own heading (or chapter title): the last page that shows it (the contents page is drawn last, so not by order)
      const heading = lines.filter((line) => line.text === model.legal!.heading).sort((x, y) => x.page - y.page).pop()!;
      assert.equal(note.page, heading.page, `${where}: the note is on the page of the register heading`);
      assert.ok(note.baseline > heading.baseline, `${where}: below the heading`);
      const first = model.legal!.records[0];
      if (!first) continue;
      const kicker = lines.find((line) => line.text === first.number.split("\n")[0] && line.page >= note.page && line.size === 11);
      assert.ok(kicker, `${where}: first record drawn`);
      assert.equal(kicker.page, note.page, `${where}: the first record starts on the page of the note`);
      assert.ok(kicker.baseline > note.baseline, `${where}: the note precedes the first record`);
      // nothing of the register follows the final record but its closing rule: no page holds only the note
      const lastBody = lines.filter((line) => line.page === Math.max(...lines.map((item) => item.page)) && !isHeaderOrFooter(line));
      assert.ok(!lastBody.length || !lastBody.every((line) => line.text === "Reading the register" || model.legal!.note.includes(line.text)), `${where}: the last page is not the note alone`);
    }
  }
});

test("legal records keep status, lifecycle and Current Legal Effect apart, without implying a ruling", () => {
  const text = normalize(extractPdfText(render("ordinance", "stress").bytes));
  assert.match(normalize(extractPdfText(render("ordinance", "normal").bytes)), /Ordinance No\. 1999-07 Pambato Reef An Ordinance Declaring the Pambato Reef Fish Sanctuary Recorded legal status: Repealed Administrative lifecycle: Active Current Legal Effect: Historical: recorded as repealed; not the current legal basis/);
  assert.match(text, /Recorded legal status: Amended Administrative lifecycle: Active Current Legal Effect: Current governing ordinance \(as amended\)/);
  assert.match(text, /Current Legal Effect: Ambiguous: more than one candidate governing ordinance; not determined/);
  assert.match(text, /Recorded legal status: Replaced Administrative lifecycle: Retired Current Legal Effect: Retired record \(administrative\); not the current legal basis/);
  assert.match(text, /Ordinance No\. 2026-201 \(continued\)/, "a record longer than a page continues with its number repeated");
  assert.match(text, /it is not a legal ruling/);
  assert.equal(conciseLegalReference({ status: "ready", state: "ambiguous", ordinanceLabel: "Ordinance No. 1", candidateCount: 2, basis: "x" }), "Ambiguous: 2 candidate ordinances; not determined", "an unresolved basis never reads as a bare number");
  assert.equal(conciseLegalReference({ status: "ready", state: "current", ordinanceLabel: "Ordinance No. 1", basis: "x" }), "Ordinance No. 1\nCurrent");
  assert.equal(conciseLegalReference({ status: "ready", state: "repealed", ordinanceLabel: "Ordinance No. 1", basis: "Repealed; no successor identified" }), "Repealed; no successor identified");
  assert.equal(conciseLegalReference({ status: "unavailable", ordinanceLabel: null, basis: "Backend legal data unavailable" }), "Backend legal data unavailable");
});

test("Filipino letters and symbols are drawn as text; unsupported characters are shown as codes and announced", () => {
  const text = normalize(extractPdfText(render("comprehensive", "unicode").bytes));
  assert.ok(text.includes(SYMBOLS), "ñ Ñ ₱ ≥ ≤ ° → ✓ ✗ are extracted exactly as written");
  assert.ok(text.includes("Laguna de Señora Peñafrancia"));
  assert.ok(text.includes("Bahía [U+1F422] Emoji Test"), "an emoji is shown as its code");
  assert.ok(text.includes(SUBSTITUTION_NOTICE), "the first page says that characters were substituted");
  assert.equal(modelHasSubstitutions(reportFixture("comprehensive", "normal")), false);
  assert.ok(!normalize(extractPdfText(render("comprehensive", "normal").bytes)).includes(SUBSTITUTION_NOTICE));
});

test("a configured system name too long for the header is shortened there only and stated in full on page 1", () => {
  const regular = render("management", "stress");
  assert.ok(!regular.lines.some((line) => line.text.startsWith("System: ")), "a two-line name needs no restatement");
  assert.ok(!regular.lines.some((line) => line.text.includes("…")), "the stress system name and footer fit without shortening");
  const extreme = `${"Puerto Princesa City Marine Protected Area Dynamic Management and Spatial Information System ".repeat(6)}End`;
  for (const type of ["ordinance", "field"] as ReportType[]) { // portrait and landscape first pages
    const lines: DrawnLine[] = [];
    const doc = renderReportPdf({ ...reportFixture(type, "normal"), systemName: extreme }, recordingToolkit(lines));
    const text = normalize(extractPdfText(Buffer.from(doc.output("arraybuffer"))));
    assert.ok(text.includes(`System: ${extreme}`), `${type}: the full name is on page 1`);
    const header = lines.filter((line) => line.baseline < 70);
    assert.ok(header.some((line) => line.text.endsWith("…")), `${type}: the header shortens it`);
    for (const line of header) {
      assert.ok(line.left >= PDF_MARGIN - 0.5 && line.right <= line.pageWidth - PDF_MARGIN + 0.5, `${type}: header text inside the margins`);
      assert.ok(line.size >= 6.5, `${type}: header text stays at least 6.5 pt`);
    }
    for (const page of new Set(header.map((line) => line.page))) {
      const name = header.filter((line) => line.page === page && line.left === 56);
      const title = header.filter((line) => line.page === page && line.left > 56 && line.text !== "PUERTO PRINCESA");
      for (const a of name) for (const b of title) assert.ok(a.right < b.left || Math.abs(a.baseline - b.baseline) > a.size, `${type} page ${page}: system name clear of the report title`);
    }
  }
});

test("generation time and size stay reasonable for a large dataset", () => {
  const { bytes, ms } = render("comprehensive", "stress");
  assert.ok(ms < 10_000, `stress comprehensive rendered in ${Math.round(ms)} ms`);
  assert.ok(bytes.length < 1_500_000, `stress comprehensive is ${bytes.length} bytes`);
});
