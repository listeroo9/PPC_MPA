import assert from "node:assert/strict";
import test from "node:test";
import { csvCell, csvCellText, csvFileText, isFormulaLike, serializeCsv } from "./csv.ts";

test("formula-like text is protected with a leading apostrophe, including after whitespace and control characters", () => {
  for (const value of ["=1+1", "+SUM(A1)", "-2+3", "@SUM(A1)", '=HYPERLINK("http://x","y")', "  =1+1", "\n=1+1", "\u0000=cmd", "\u00A0@x", "\uFF1D1+1", "\tabc", "\rabc", "-- remark", "+63 912 345 6789"]) {
    assert.equal(isFormulaLike(value), true, JSON.stringify(value));
    assert.equal(csvCellText(value), `'${value}`, JSON.stringify(value));
  }
});

test("numbers, negative numbers, full precision, dates, timestamps, identifiers and plain text are unchanged", () => {
  const unchanged = ["-12.5", "12345.6789", "21.829012", "0", "-0.0001", "1e-7", "+5", "2026-01-10", "2025-06-30T17:00:00Z", "30000000-0000-4000-8000-000000000001", "Santo Niño Reserve", "Not recorded", "a=b", "x - y", "", "12,345.679 ha"];
  for (const value of unchanged) {
    assert.equal(isFormulaLike(value), false, JSON.stringify(value));
    assert.equal(csvCellText(value), value, JSON.stringify(value));
  }
  assert.equal(csvCellText(-42.125), "-42.125");
  assert.equal(csvCellText(1234567.891234), "1234567.891234");
  assert.equal(csvCellText(0), "0");
  assert.equal(csvCellText(null), "");
  assert.equal(csvCellText(undefined), "");
  assert.equal(csvCellText(Number.NaN), "");
});

test("cells are quoted, quotes are doubled and multiline text stays inside its cell", () => {
  assert.equal(csvCell('He said "stop"'), '"He said ""stop"""');
  assert.equal(csvCell("First paragraph.\n\nSecond paragraph."), '"First paragraph.\n\nSecond paragraph."');
  assert.equal(csvCell('=A1&"x"'), `"'=A1&""x"""`);
  const csv = serializeCsv(["Name", "Value"], [["Line one\nLine two", -3.5], ["=1+1", "ok"]]);
  assert.equal(csv, '"Name","Value"\n"Line one\nLine two","-3.5"\n"\'=1+1","ok"');
});

test("the saved file starts with a UTF-8 byte-order mark", () => {
  const text = csvFileText(["MPA"], [["Santo Niño"]]);
  assert.equal(text.charCodeAt(0), 0xfeff);
  assert.equal(text.slice(1), '"MPA"\n"Santo Niño"');
});
