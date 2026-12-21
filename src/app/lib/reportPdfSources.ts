import { ordinanceNumberLabel } from "./ordinanceNumber.ts";
import { formatReportDate } from "./pdfText.ts";
import type { ReportSourceReference } from "./reportSpatial.ts";

export type { ReportSourceReference };

/**
 * REPORT-05B: the ordinance cells of the formal PDF's "Spatial components and sources" table. An ordinance is cited by its number
 * only when the reader can find it, unambiguously, in the same MPA's entries of the legal section of the same PDF ("Linked legal
 * history" / "Ordinance register"), where its full title, recorded legal status and Current Legal Effect are given. Matching is by
 * the actual ordinance id, never by number or title. Otherwise the complete recorded reference is kept. Only the PDF uses this:
 * print, CSV/ZIP exports and the screen keep the complete references of lib/reportSpatial.
 */

/** One ordinance of an MPA's entries in the PDF's legal section (the same records the section prints). */
export interface PdfRegisterOrdinance {
  id: string;
  number: string;
  title: string;
  issuingBody?: string | null;
  dateEnacted?: string | null;
}

/** Why a reference is given in full instead of by number. */
export type PdfSourceFallback = "unnumbered" | "duplicateNumber" | "notInRegister";

export interface PdfSourceCell {
  text: string;
  /** Set when the cell is an ordinance given in full. */
  fallback?: PdfSourceFallback;
  /** Set when the cell is a number-only citation: the register entry it resolves to. */
  registerId?: string;
}

const key = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** The recorded issuing body and enactment date (only those recorded: nothing is invented). */
function recordedDetails(entry: PdfRegisterOrdinance): string[] {
  return [entry.issuingBody?.trim() ?? "", entry.dateEnacted ? `enacted ${formatReportDate(entry.dateEnacted)}` : ""].filter(Boolean);
}

/** Same displayed number (or both unnumbered) and same title: only recorded details or a report reference can tell them apart. */
function sameIdentity(a: PdfRegisterOrdinance, b: PdfRegisterOrdinance): boolean {
  if (key(a.title) !== key(b.title)) return false;
  const numbered = Boolean(a.number.trim());
  if (numbered !== Boolean(b.number.trim())) return false;
  return !numbered || key(ordinanceNumberLabel(a.number)) === key(ordinanceNumberLabel(b.number));
}

/** The register entries of the same MPA that share this entry's number and title. */
const namesakes = (entry: PdfRegisterOrdinance, register: readonly PdfRegisterOrdinance[]) =>
  register.filter((item) => item.id !== entry.id && sameIdentity(item, entry));

/**
 * REPORT-05B refinement: report references ("R1", "R2", ...) for ordinances that share a number and title with another ordinance
 * of the same MPA when the recorded issuing body and enactment date do not tell every one of them apart: two are told apart only
 * by a detail recorded for both and different. Assigned in register order, one per ordinance id, for this report only: never a recorded number or a database id.
 */
export function pdfReportReferences(registers: ReadonlyMap<string, readonly PdfRegisterOrdinance[]>): Map<string, string> {
  const references = new Map<string, string>();
  for (const register of registers.values()) {
    for (const entry of register) {
      const group = [entry, ...namesakes(entry, register)];
      if (group.length < 2) continue;
      // told apart only by a detail recorded for both and different: a detail recorded for one of them alone tells nothing
      const toldApart = group.every((item) => item === entry || ([[entry.issuingBody, item.issuingBody], [entry.dateEnacted, item.dateEnacted]] as const)
        .some(([a, b]) => key(a) !== "" && key(b) !== "" && key(a) !== key(b)));
      if (!toldApart && !references.has(entry.id)) references.set(entry.id, `R${references.size + 1}`);
    }
  }
  return references;
}

/**
 * What identifies a register entry beyond its number and title: empty for an ordinance its number and title already identify;
 * otherwise its recorded issuing body and enactment date, and its report reference where those are not enough.
 */
export function pdfRegisterDetails(entry: PdfRegisterOrdinance, register: readonly PdfRegisterOrdinance[], references: ReadonlyMap<string, string>): { label: string; value: string }[] {
  if (!namesakes(entry, register).length) return [];
  const details: { label: string; value: string }[] = [];
  if (entry.issuingBody?.trim()) details.push({ label: "Issuing body", value: entry.issuingBody.trim() });
  if (entry.dateEnacted) details.push({ label: "Enacted", value: formatReportDate(entry.dateEnacted) });
  const reference = references.get(entry.id);
  if (reference) details.push({ label: "Report reference", value: reference });
  return details;
}

function distinguishing(entry: PdfRegisterOrdinance, references: ReadonlyMap<string, string>): string {
  const reference = references.get(entry.id);
  const parts = [...recordedDetails(entry), reference ? `report ref. ${reference}` : ""].filter(Boolean);
  return parts.length ? ` (${parts.join(", ")})` : "";
}

const full = (number: string, title: string) => `${ordinanceNumberLabel(number)} — ${title}`;

/**
 * One ordinance cell. `references` are the report references of the whole report (pdfReportReferences); when omitted they are
 * worked out from this register alone.
 */
export function pdfSourceCell(source: ReportSourceReference, register: readonly PdfRegisterOrdinance[] | undefined, references?: ReadonlyMap<string, string>): PdfSourceCell {
  if (source.kind === "stated") return { text: source.text };
  const reference = source.ordinance;
  const entries = register ?? [];
  const entry = entries.find((item) => item.id === reference.id);
  if (!entry) return { text: full(reference.number, reference.title), fallback: "notInRegister" };
  const refs = references ?? pdfReportReferences(new Map([["", entries]]));
  // a namesake (same number and title) is told apart by the details the register prints for both
  const namesake = namesakes(entry, entries).length > 0;
  if (!entry.number.trim()) {
    // "Unnumbered ordinance" identifies nothing: the title is the reference
    return { text: full(entry.number, entry.title) + (namesake ? distinguishing(entry, refs) : ""), fallback: "unnumbered" };
  }
  const label = ordinanceNumberLabel(entry.number);
  const clashes = entries.filter((item) => item.id !== entry.id && item.number.trim() && key(ordinanceNumberLabel(item.number)) === key(label));
  if (!clashes.length) return { text: label, registerId: entry.id };
  return { text: full(entry.number, entry.title) + (namesake ? distinguishing(entry, refs) : ""), fallback: "duplicateNumber" };
}

export interface PdfComponentSourceRow { mpa: string; component: string; established: string; boundarySource: string }

export interface PdfComponentSources {
  rows: PdfComponentSourceRow[];
  /** The monitoring table's citation of each MPA's governing ordinance (same order as the input; undefined where none). */
  governing: (string | undefined)[];
  /** The explanation under the table; absent when no ordinance is cited. */
  note?: string;
}

interface SourceMpa {
  mpaId: string;
  mpa: string;
  componentLabel: string;
  components: readonly { name: string; hierarchy: string; establishedSource: ReportSourceReference; currentBoundarySource: ReportSourceReference }[];
  /** The governing ordinance the MPA monitoring table cites, when there is one (cited by the same rules; counted in the note). */
  governing?: ReportSourceReference;
}

/**
 * The sentences the legal section adds when some of its entries carry identifying details (pdfRegisterDetails). The Ordinance
 * Report has no MPA tables (`citedInMpaTables` false), so it does not refer to them.
 */
export function pdfRegisterNote(details: boolean, references: boolean, citedInMpaTables = true): string {
  if (!details) return "";
  return "Where ordinances of the same MPA share a number and title, the recorded issuing body and enactment date are shown with each."
    + (references
      ? ` Where those are not recorded or are the same, a report reference (R1, R2, …), assigned in this report only, identifies each ordinance${citedInMpaTables ? " and is cited with it in the MPA tables" : ""}.`
      : "");
}

/** How a report reference is explained, under the components table and in the legal section. */
export const REPORT_REFERENCE_NOTE = (section: string) =>
  `A report reference (R1, R2, …) is assigned in this report only, where ordinances of the same MPA share a number and title and their recorded issuing body and enactment date do not tell them apart; the ${section} shows it with each of them.`;

const FALLBACK_CLAUSES: Record<PdfSourceFallback, (section: string) => string> = {
  unnumbered: () => "is unnumbered",
  duplicateNumber: () => "shares its number with another ordinance of the same MPA",
  notInRegister: (section) => `is not listed for that MPA in the ${section}`,
};

/**
 * The PDF rows and note. `registers` holds each MPA's entries of the legal section (by MPA id); `section` is that section's
 * heading. Without a legal section (`registers` undefined) every ordinance is given in full and no section is referred to.
 */
export function pdfComponentSources(mpas: readonly SourceMpa[], registers: ReadonlyMap<string, readonly PdfRegisterOrdinance[]> | undefined, section: string | undefined): PdfComponentSources {
  const fallbacks = new Set<PdfSourceFallback>();
  const references = registers ? pdfReportReferences(registers) : new Map<string, string>();
  let cited = 0;
  let shortened = 0;
  let referenced = false;
  const cell = (mpaId: string, source: ReportSourceReference) => {
    const result = registers && section
      ? pdfSourceCell(source, registers.get(mpaId) ?? [], references)
      : source.kind === "ordinance" ? { text: full(source.ordinance.number, source.ordinance.title) } : { text: source.text };
    if (source.kind === "ordinance") cited += 1;
    if ("registerId" in result && result.registerId) shortened += 1;
    if ("fallback" in result && result.fallback) fallbacks.add(result.fallback);
    if (source.kind === "ordinance" && result.text.includes(`report ref. ${references.get(source.ordinance.id)})`)) referenced = true;
    return result.text;
  };
  const rows = mpas.flatMap((mpa) => mpa.components.length
    ? mpa.components.map((component) => ({
      mpa: mpa.mpa,
      component: `${component.name} (${component.hierarchy})`,
      established: cell(mpa.mpaId, component.establishedSource),
      boundarySource: cell(mpa.mpaId, component.currentBoundarySource),
    }))
    : [{ mpa: mpa.mpa, component: mpa.componentLabel, established: "Not applicable", boundarySource: "Not applicable" }]);
  const governing = mpas.map((mpa) => mpa.governing ? cell(mpa.mpaId, mpa.governing) : undefined);
  if (!cited || !registers || !section) return { rows, governing };
  const sentences = [
    shortened
      ? `Ordinance numbers refer to the ${section} of this report, which gives each ordinance linked to the MPA with its full title, recorded legal status and Current Legal Effect.`
      : `The ${section} of this report gives each ordinance linked to the MPA with its full title, recorded legal status and Current Legal Effect.`,
  ];
  if (fallbacks.size) {
    const clauses = (["unnumbered", "duplicateNumber", "notInRegister"] as const).filter((kind) => fallbacks.has(kind)).map((kind) => FALLBACK_CLAUSES[kind](section));
    const list = clauses.length > 1 ? `${clauses.slice(0, -1).join(", ")} or ${clauses[clauses.length - 1]}` : clauses[0];
    sentences.push(`The complete reference is given where the ordinance ${list}.`);
  }
  if (referenced) sentences.push(REPORT_REFERENCE_NOTE(section));
  return { rows, governing, note: sentences.join(" ") };
}
