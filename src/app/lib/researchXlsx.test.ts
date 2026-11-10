import assert from "node:assert/strict";
import test from "node:test";
import { ResearchDataError } from "./researchExport.ts";
import {
  XLSX_MAX_CELL_CHARS,
  buildXlsx,
  countIllegalInSheets,
  countIllegalXmlChars,
  type SheetSpec,
} from "./researchXlsx.ts";
import { assertWellFormed, unzipWorkbook } from "./researchXlsx.testing.ts";

function sheetOf(parts: Record<string, string>, index: number): string {
  return parts[`xl/worksheets/sheet${index}.xml`];
}

const BASIC: SheetSpec[] = [
  { name: "Data", columns: ["id", "name", "score", "active", "note"], rows: [["00123", "Reef", 12.5, true, null], ["1e5", "Bay & <Sea>", 0, false, "multi\nline"]] },
  { name: "About", columns: ["Item", "Value"], rows: [["Dataset", "Test"]] },
];

test("workbook is a valid package with well-formed parts, the expected sheets and styles", async () => {
  const parts = unzipWorkbook(await buildXlsx(BASIC));
  assert.deepEqual(Object.keys(parts).sort(), ["[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]);
  for (const [name, xml] of Object.entries(parts)) assertWellFormed(xml, name);
  assert.match(parts["xl/workbook.xml"], /<sheet name="Data" sheetId="1" r:id="rId1"\/><sheet name="About" sheetId="2" r:id="rId2"\/>/);
  assert.match(parts["[Content_Types].xml"], /sheet2\.xml/);
  assert.match(parts["xl/styles.xml"], /quotePrefix="1"/);
  assert.match(sheetOf(parts, 1), /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/);
  assert.match(sheetOf(parts, 1), /tabSelected="1"/);
  assert.equal(/tabSelected/.test(sheetOf(parts, 2)), false, "only the first sheet is selected");
});

test("cells are typed: ids stay strings, numbers numeric, booleans boolean, nulls omitted", async () => {
  const xml = sheetOf(unzipWorkbook(await buildXlsx(BASIC)), 1);
  assert.match(xml, /<c r="A2" t="inlineStr"><is><t xml:space="preserve">00123<\/t><\/is><\/c>/, "leading-zero id is text");
  assert.match(xml, /<c r="A3" t="inlineStr"><is><t xml:space="preserve">1e5<\/t><\/is><\/c>/, "1e5 is text, never scientific notation");
  assert.match(xml, /<c r="C2"><v>12\.5<\/v><\/c>/);
  assert.match(xml, /<c r="C3"><v>0<\/v><\/c>/);
  assert.match(xml, /<c r="D2" t="b"><v>1<\/v><\/c>/);
  assert.match(xml, /<c r="D3" t="b"><v>0<\/v><\/c>/);
  assert.equal(/r="E2"/.test(xml), false, "null = no cell (blank)");
  assert.match(xml, /Bay &amp; &lt;Sea&gt;/);
  assert.match(xml, /multi\nline/, "newlines are preserved");
  assert.equal(xml.includes("<f>") || xml.includes("<f "), false, "no formula elements");
});

test("very long ids and big integers are kept as given when they are strings", async () => {
  const sheets: SheetSpec[] = [{ name: "D", columns: ["id"], rows: [["12345678901234567890"], ["67670f75-7876-548a-972d-5958fbddb417"]] }];
  const xml = sheetOf(unzipWorkbook(await buildXlsx(sheets)), 1);
  assert.match(xml, />12345678901234567890</);
  assert.match(xml, />67670f75-7876-548a-972d-5958fbddb417</);
  assert.equal(/<c r="A2"><v>/.test(xml), false);
});

test("formula-like text is never a formula and keeps its exact visible text (quotePrefix text style)", async () => {
  const payloads = ["=cmd|' /C calc'!A0", "+SUM(1,1)", "-2+3", "@SUM(A1)", "\t=1+1", "\r=1+1", "  =1+1", '=HYPERLINK("http://evil.example","x")', "=1+1\n=2+2"];
  const sheets: SheetSpec[] = [{ name: "Payloads", columns: ["value"], rows: payloads.map((value) => [value]) }];
  const parts = unzipWorkbook(await buildXlsx(sheets));
  const xml = sheetOf(parts, 1);
  assertWellFormed(xml);
  assert.equal(/<f[ >]/.test(xml), false, "no <f> element anywhere");
  const cells = [...xml.matchAll(/<c r="A(\d+)"([^>]*)><is><t xml:space="preserve">([\s\S]*?)<\/t><\/is><\/c>/g)].filter((m) => m[1] !== "1");
  assert.equal(cells.length, payloads.length);
  cells.forEach((match, index) => {
    assert.match(match[2], /s="2"/, `payload ${index} uses the text style`);
    assert.match(match[2], /t="inlineStr"/);
    const visible = match[3].replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#13;/g, "\r").replace(/&amp;/g, "&");
    assert.equal(visible, payloads[index], `payload ${index} round-trips unchanged`);
  });
  assert.match(parts["xl/styles.xml"], /numFmtId="49"[^>]*quotePrefix="1"/);
  // Ordinary text is not given the text style; the header is bold.
  const plain = sheetOf(unzipWorkbook(await buildXlsx([{ name: "P", columns: ["h"], rows: [["Reef -1"], ["a=b"], ["email@example.com"]] }])), 1);
  assert.equal((plain.match(/ s="2"/g) ?? []).length, 0);
  assert.match(plain, /<c r="A1" s="1" t="inlineStr">/);
});

test("illegal XML control characters are replaced with U+FFFD and counted, never written raw", async () => {
  const dirty = "a\u0000b\u000Bc\u001Fd\uD800e\uDC00f";
  assert.equal(countIllegalXmlChars(dirty), 5);
  assert.equal(countIllegalXmlChars("clean\ttext\nline\rok 😀"), 0, "tab, newline, CR and valid surrogate pairs are fine");
  const sheets: SheetSpec[] = [{ name: "C", columns: ["v"], rows: [[dirty], ["ok"]] }];
  assert.equal(countIllegalInSheets(sheets), 5);
  const xml = sheetOf(unzipWorkbook(await buildXlsx(sheets)), 1);
  assertWellFormed(xml);
  assert.match(xml, />a�b�c�d�e�f</);
});

test("limits fail closed and produce no workbook: cell length, rows, total cells, bytes, bad values and names", async () => {
  const fails = async (promise: Promise<unknown>, kind: string) => {
    await assert.rejects(promise, (error: unknown) => error instanceof ResearchDataError && error.kind === kind);
  };
  await fails(buildXlsx([{ name: "L", columns: ["v"], rows: [["x".repeat(XLSX_MAX_CELL_CHARS + 1)]] }]), "too_large");
  const ok = await buildXlsx([{ name: "L", columns: ["v"], rows: [["x".repeat(XLSX_MAX_CELL_CHARS)]] }]);
  assert.ok(ok.length > 0, "exactly the cell limit is allowed");
  await fails(buildXlsx([{ name: "L", columns: ["v"], rows: Array.from({ length: 10 }, () => ["a"]) }], { maxTotalCells: 5 }), "too_large");
  await fails(buildXlsx(BASIC, { maxBytes: 100 }), "too_large");
  await fails(buildXlsx([{ name: "N", columns: ["v"], rows: [[Number.NaN]] }]), "invalid_response");
  await fails(buildXlsx([{ name: "N", columns: ["v"], rows: [[Infinity]] }]), "invalid_response");
  await fails(buildXlsx([{ name: "N", columns: ["v"], rows: [[{} as unknown as string]] }]), "invalid_response");
  await fails(buildXlsx([{ name: "bad/name", columns: [], rows: [] }]), "export_failed");
  await fails(buildXlsx([{ name: "x".repeat(32), columns: [], rows: [] }]), "export_failed");
  await fails(buildXlsx([{ name: "A", columns: [], rows: [] }, { name: "a", columns: [], rows: [] }]), "export_failed");
  await fails(buildXlsx([]), "export_failed");
});

test("headers, empty sheets, widths and column letters beyond Z", async () => {
  const columns = Array.from({ length: 28 }, (_, i) => `c${i}`);
  const sheets: SheetSpec[] = [{ name: "Wide", columns, rows: [columns.map((_, i) => i)] }, { name: "Empty", columns: ["a", "b"], rows: [] }];
  const parts = unzipWorkbook(await buildXlsx(sheets));
  for (const [name, xml] of Object.entries(parts)) assertWellFormed(xml, name);
  assert.match(sheetOf(parts, 1), /<c r="AA1" s="1" t="inlineStr">/);
  assert.match(sheetOf(parts, 1), /<c r="AB2"><v>27<\/v><\/c>/);
  assert.match(sheetOf(parts, 1), /<col min="1" max="1" width="/);
  assert.match(sheetOf(parts, 2), /<row r="1">/);
  assert.equal((sheetOf(parts, 2).match(/<row /g) ?? []).length, 1, "an empty sheet has only its header row");
});
