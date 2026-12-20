import { readFileSync } from "node:fs";
import { jsPDF } from "jspdf";
import { autoTable } from "jspdf-autotable";
import type { PdfToolkit } from "../lib/pdfLayout.ts";

/** The PDF toolkit for Node tests and evidence scripts: the same jsPDF, autotable and font files the browser loads lazily. */
export function nodePdfToolkit(): PdfToolkit {
  const font = (name: string) => readFileSync(new URL(`../../assets/fonts/${name}`, import.meta.url)).toString("base64");
  return { jsPDF, autoTable, fonts: { regular: font("NotoSansReport-Regular.ttf"), bold: font("NotoSansReport-Bold.ttf") } };
}
