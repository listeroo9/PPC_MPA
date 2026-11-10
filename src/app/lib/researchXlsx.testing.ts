import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";

/** Test-only helpers: read back what the minimal XLSX writer produced. Not imported by application code. */

/** Minimal XML well-formedness check (balanced tags, valid entities, single root). */
export function assertWellFormed(xml: string, part = "part"): void {
  const body = xml.replace(/^<\?xml[^?]*\?>\s*/, "");
  const stack: string[] = [];
  let roots = 0;
  const tokens = body.match(/<[^>]+>|[^<]+/g) ?? [];
  for (const token of tokens) {
    if (token.startsWith("<")) {
      if (token.startsWith("</")) {
        const name = token.slice(2, -1).trim();
        assert.equal(stack.pop(), name, `${part}: mismatched </${name}>`);
      } else if (token.endsWith("/>")) {
        if (stack.length === 0) roots += 1;
      } else {
        const name = token.slice(1).split(/[\s>]/)[0];
        if (stack.length === 0) roots += 1;
        stack.push(name);
      }
    } else {
      assert.equal(/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(token), false, `${part}: bad entity in text`);
      assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(token), false, `${part}: illegal control character`);
    }
  }
  assert.equal(stack.length, 0, `${part}: unclosed tags`);
  assert.equal(roots, 1, `${part}: exactly one root`);
}

export function unzipWorkbook(bytes: Uint8Array): Record<string, string> {
  const files = unzipSync(bytes);
  return Object.fromEntries(Object.entries(files).map(([name, data]) => [name, strFromU8(data)]));
}

const unescapeXml = (text: string) =>
  text.replace(/&#13;/g, "\r").replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)![0];
  return [...letters].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

export type ReadCell = string | number | boolean | null;
export interface ReadSheet { name: string; header: string[]; rows: ReadCell[][] }

/** Parse every sheet: header row + data rows (missing cells are null; inline strings stay strings, `t="b"` booleans, others numbers). */
export function readWorkbook(bytes: Uint8Array): ReadSheet[] {
  const parts = unzipWorkbook(bytes);
  for (const [name, xml] of Object.entries(parts)) assertWellFormed(xml, name);
  const names = [...parts["xl/workbook.xml"].matchAll(/<sheet name="([^"]*)"/g)].map((match) => unescapeXml(match[1]));
  return names.map((name, index) => {
    const xml = parts[`xl/worksheets/sheet${index + 1}.xml`];
    const table: ReadCell[][] = [];
    for (const rowMatch of xml.matchAll(/<row r="(\d+)">([\s\S]*?)<\/row>/g)) {
      const row: ReadCell[] = [];
      for (const cell of rowMatch[2].matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cell[2];
        const inner = cell[3] ?? "";
        let value: ReadCell;
        if (/t="inlineStr"/.test(attrs)) value = unescapeXml(/<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? "");
        else if (/t="b"/.test(attrs)) value = /<v>1<\/v>/.test(inner);
        else value = Number(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1]);
        row[columnIndex(cell[1])] = value;
      }
      table.push(Array.from(row, (value) => value ?? null).concat(Array(Math.max(0, 0)).fill(null)));
    }
    const [header, ...rows] = table;
    const width = (header ?? []).length;
    return {
      name,
      header: (header ?? []) as string[],
      rows: rows.map((row) => Array.from({ length: width }, (_, i) => row[i] ?? null)),
    };
  });
}

export function sheetByName(sheets: ReadSheet[], name: string): ReadSheet {
  const found = sheets.find((sheet) => sheet.name === name);
  assert.ok(found, `sheet ${name} exists (have ${sheets.map((sheet) => sheet.name).join(", ")})`);
  return found;
}
