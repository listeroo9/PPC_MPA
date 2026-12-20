import { inflateSync } from "node:zlib";

/**
 * Test-only text extraction for the PDFs jsPDF writes (REPORT-03B). With an embedded TrueType font jsPDF draws glyph ids as hex
 * strings (`<0041...> Tj`) through Identity-H, so the text is read back through each font's ToUnicode CMap. Handles FlateDecode
 * streams, Type0 fonts with ToUnicode, and plain literal strings for the standard fonts. Each Tj is returned as one line, in
 * drawing order, per page. It is deliberately small: it understands jsPDF's own output, not arbitrary PDFs.
 */

interface PdfObject { dict: string; stream?: Buffer }

function parseObjects(bytes: Buffer): Map<number, PdfObject> {
  const source = bytes.toString("latin1");
  const objects = new Map<number, PdfObject>();
  const pattern = /(\d+) 0 obj\s*([\s\S]*?)endobj/g;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const body = match[2];
    const streamAt = body.indexOf("stream");
    if (streamAt === -1 || !/\/Length\s+\d+/.test(body.slice(0, streamAt))) {
      objects.set(Number(match[1]), { dict: body });
      continue;
    }
    const dict = body.slice(0, streamAt);
    const length = Number(/\/Length\s+(\d+)/.exec(dict)?.[1] ?? 0);
    let start = match.index + match[0].indexOf(body) + streamAt + "stream".length;
    if (source[start] === "\r") start += 1;
    if (source[start] === "\n") start += 1;
    let stream = bytes.subarray(start, start + length);
    if (/\/FlateDecode/.test(dict)) stream = inflateSync(stream);
    objects.set(Number(match[1]), { dict, stream });
  }
  return objects;
}

function parseCMap(cmap: string): Map<number, string> {
  const map = new Map<number, string>();
  const hexText = (hex: string) => {
    let out = "";
    for (let index = 0; index + 4 <= hex.length; index += 4) out += String.fromCharCode(parseInt(hex.slice(index, index + 4), 16));
    return out;
  };
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) map.set(parseInt(pair[1], 16), hexText(pair[2]));
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const range of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]+>|\[[^\]]*\])/g)) {
      const first = parseInt(range[1], 16);
      const last = parseInt(range[2], 16);
      if (range[3].startsWith("[")) {
        [...range[3].matchAll(/<([0-9a-fA-F]+)>/g)].forEach((value, offset) => map.set(first + offset, hexText(value[1])));
      } else {
        const base = parseInt(range[3].slice(1, -1), 16);
        for (let code = first; code <= last; code += 1) map.set(code, String.fromCodePoint(base + code - first));
      }
    }
  }
  return map;
}

function unescapeLiteral(value: string): string {
  return value.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, code: string) => {
    const simple: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" };
    return simple[code] ?? String.fromCharCode(parseInt(code, 8));
  });
}

/** The drawn text of each page, one entry per drawn line (Tj), in drawing order. */
export function extractPdfPages(bytes: Buffer | Uint8Array): string[][] {
  const objects = parseObjects(Buffer.from(bytes));
  const ref = (dict: string, key: string) => {
    const match = new RegExp(`/${key}\\s+(\\d+) 0 R`).exec(dict);
    return match ? Number(match[1]) : undefined;
  };
  // font resource name -> glyph map (undefined for a simple font)
  const fonts = new Map<string, Map<number, string> | undefined>();
  for (const object of objects.values()) {
    const fontDict = /\/Font\s*<<([\s\S]*?)>>/.exec(object.dict)?.[1];
    if (!fontDict) continue;
    for (const entry of fontDict.matchAll(/\/(\w+)\s+(\d+) 0 R/g)) {
      const font = objects.get(Number(entry[2]));
      const toUnicode = font ? ref(font.dict, "ToUnicode") : undefined;
      const cmap = toUnicode !== undefined ? objects.get(toUnicode)?.stream : undefined;
      fonts.set(entry[1], font && /Identity-H/.test(font.dict) && cmap ? parseCMap(cmap.toString("latin1")) : undefined);
    }
  }
  const pagesRoot = [...objects.values()].find((object) => /\/Type\s*\/Pages\b/.test(object.dict));
  const kids = [...(/\/Kids\s*\[([^\]]*)\]/.exec(pagesRoot?.dict ?? "")?.[1] ?? "").matchAll(/(\d+) 0 R/g)].map((match) => Number(match[1]));
  return kids.map((id) => {
    const page = objects.get(id);
    const contents = page ? ref(page.dict, "Contents") : undefined;
    const stream = contents !== undefined ? objects.get(contents)?.stream?.toString("latin1") ?? "" : "";
    const lines: string[] = [];
    let font: Map<number, string> | undefined;
    const token = /\/(\w+)\s+[\d.]+\s+Tf|<([0-9A-Fa-f]*)>\s*Tj|\(((?:\\.|[^\\)])*)\)\s*Tj/g;
    for (let match = token.exec(stream); match; match = token.exec(stream)) {
      if (match[1] !== undefined) { font = fonts.get(match[1]); continue; }
      if (match[2] !== undefined) {
        let line = "";
        for (let index = 0; index + 4 <= match[2].length; index += 4) line += font?.get(parseInt(match[2].slice(index, index + 4), 16)) ?? "�";
        lines.push(line);
      } else if (match[3] !== undefined) {
        lines.push(unescapeLiteral(match[3]));
      }
    }
    return lines;
  });
}

/** Every page's lines joined with spaces (a wrapped cell reads as its words), pages separated by newlines. */
export function extractPdfText(bytes: Buffer | Uint8Array): string {
  return extractPdfPages(bytes).map((lines) => lines.join(" ")).join("\n");
}

/** Page sizes in points ([width, height]) from each page's MediaBox. */
export function pdfPageSizes(bytes: Buffer | Uint8Array): [number, number][] {
  const objects = parseObjects(Buffer.from(bytes));
  const pagesRoot = [...objects.values()].find((object) => /\/Type\s*\/Pages\b/.test(object.dict));
  const kids = [...(/\/Kids\s*\[([^\]]*)\]/.exec(pagesRoot?.dict ?? "")?.[1] ?? "").matchAll(/(\d+) 0 R/g)].map((match) => Number(match[1]));
  return kids.map((id) => {
    const box = /\/MediaBox\s*\[\s*([\d.\-]+)\s+([\d.\-]+)\s+([\d.\-]+)\s+([\d.\-]+)\s*\]/.exec(objects.get(id)?.dict ?? "");
    return box ? [Number(box[3]) - Number(box[1]), Number(box[4]) - Number(box[2])] : [0, 0];
  });
}
