import type { PdfToolkit } from "./pdfLayout";
import regularFontUrl from "../../assets/fonts/NotoSansReport-Regular.ttf?url";
import boldFontUrl from "../../assets/fonts/NotoSansReport-Bold.ttf?url";

/**
 * Loads what PDF generation needs only when a PDF is downloaded: jsPDF, jspdf-autotable and the two report font files (emitted
 * as hashed assets, fetched on first use and then kept for the session). A failed load is not cached, so a retry loads again.
 */
let pending: Promise<PdfToolkit> | null = null;

async function fontBase64(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The report font could not be loaded (${response.status}).`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

export function loadPdfToolkit(): Promise<PdfToolkit> {
  pending ??= Promise.all([import("jspdf"), import("jspdf-autotable"), fontBase64(regularFontUrl), fontBase64(boldFontUrl)])
    .then(([{ jsPDF }, { autoTable }, regular, bold]) => ({ jsPDF, autoTable, fonts: { regular, bold } }))
    .catch((error: unknown) => { pending = null; throw error; });
  return pending;
}
