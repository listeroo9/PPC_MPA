import assert from "node:assert/strict";
import test from "node:test";
import { jsPDF } from "jspdf";
import { nodePdfToolkit } from "../test-utils/pdfToolkitNode.ts";
import { codePointLabel, formatReportDate, isReportFontCovered, manilaGeneratedAt, preparePdfText } from "./pdfText.ts";
import { REPORT_FONT_COVERAGE } from "./reportFontCoverage.ts";

test("the report font draws Filipino letters and the listed symbols", () => {
  for (const character of ["ñ", "Ñ", "₱", "≥", "≤", "°", "→", "←", "✓", "✗", "—", "“", "”", "…", "·", "é", "ü"]) {
    assert.ok(isReportFontCovered(character), `${character} is covered`);
  }
  assert.equal(isReportFontCovered("🐢"), false);
  assert.equal(isReportFontCovered("中"), false);
});

test("the generated coverage list matches both font files exactly", () => {
  const { fonts } = nodePdfToolkit();
  const listed = new Set(REPORT_FONT_COVERAGE.flatMap(([first, last]) => Array.from({ length: last - first + 1 }, (_, index) => first + index)));
  for (const [style, data] of [["normal", fonts.regular], ["bold", fonts.bold]] as const) {
    const doc = new jsPDF({ unit: "pt" });
    doc.addFileToVFS(`f-${style}.ttf`, data);
    doc.addFont(`f-${style}.ttf`, "Probe", style);
    const codeMap = (doc.internal as unknown as { getFont: (name: string, style: string) => { metadata: { cmap: { unicode: { codeMap: Record<string, number> } } } } })
      .getFont("Probe", style).metadata.cmap.unicode.codeMap;
    const mapped = new Set(Object.keys(codeMap).map(Number).filter((codePoint) => codeMap[codePoint] > 0));
    const missing = [...listed].filter((codePoint) => !mapped.has(codePoint));
    assert.deepEqual(missing, [], `${style}: every listed code point has a glyph`);
  }
});

test("text is normalized, kept by code point and never silently corrupted", () => {
  assert.deepEqual(preparePdfText("Santo Niño"), { text: "Santo Niño", substitutions: 0 }, "NFC: a decomposed ñ becomes one letter");
  assert.deepEqual(preparePdfText("Bahía 🐢 Reef"), { text: "Bahía [U+1F422] Reef", substitutions: 1 }, "an emoji (a surrogate pair) is one visible code");
  assert.deepEqual(preparePdfText("中文"), { text: "[U+4E2D][U+6587]", substitutions: 2 });
  assert.deepEqual(preparePdfText("a\tb\u0007c\r\nd\re"), { text: "a b c\nd\ne", substitutions: 0 }, "controls become spaces; line breaks are kept");
  assert.equal(preparePdfText("₱1,250.00 ≥ 30% ≤ 5 m 28°C A → B ✓").text, "₱1,250.00 ≥ 30% ≤ 5 m 28°C A → B ✓");
  assert.equal(preparePdfText('=HYPERLINK("x")').text, '=HYPERLINK("x")', "a PDF is not a spreadsheet: formula-like text is shown as written");
  assert.deepEqual(preparePdfText(null), { text: "", substitutions: 0 });
  assert.equal(preparePdfText(12.5).text, "12.5");
  assert.equal(codePointLabel("é"), "[U+00E9]");
  const invisible = "⁦";
  if (!isReportFontCovered(invisible)) assert.deepEqual(preparePdfText(`a${invisible}b`), { text: "ab", substitutions: 0 }, "an invisible format character is removed");
});

test("stored dates are shown from their own parts; other values are unchanged", () => {
  assert.equal(formatReportDate("2026-02-01"), "01 Feb 2026");
  assert.equal(formatReportDate("2025-09-30T23:30:00Z"), "30 Sep 2025", "the stored calendar date, never shifted by a time zone");
  assert.equal(formatReportDate("Not recorded"), "Not recorded");
  assert.equal(formatReportDate(""), "");
  assert.equal(formatReportDate(null), "");
  assert.equal(formatReportDate("2026-13-01"), "2026-13-01");
  assert.equal(formatReportDate("Reviewed 2025-08-02 — not calculable"), "Reviewed 2025-08-02 — not calculable", "only a whole date value is reformatted");
});

test("the generation time is Asia/Manila (UTC+8)", () => {
  assert.equal(manilaGeneratedAt(new Date("2026-12-31T16:05:00Z")), "01 Jan 2027, 00:05", "crosses midnight into the next year in Manila");
  assert.equal(manilaGeneratedAt(new Date("2026-09-15T01:00:00Z")), "15 Sep 2026, 09:00", "September is Sep (not Sept)");
});
