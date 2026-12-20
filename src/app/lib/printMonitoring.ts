import { ordinanceNumberLabel } from "./ordinanceNumber.ts";

/**
 * REPORT-04C: the concise MPA monitoring table of the printed Analytics tab (Print analytics and Ctrl+P). The printout is a
 * monitoring summary: component counts and current legal references only. Component names, spatial provenance, full ordinance
 * titles and the complete legal history are not repeated in it; they stay in the on-screen Details dialog, the MPA Management
 * Summary and Comprehensive MPA Report PDFs and the CSV/ZIP exports. Nothing here changes a legal or spatial determination: the
 * lines restate the backend resolution and the spatial summary already shown on screen.
 */

export type PrintLegalState = "current" | "amended" | "ambiguous" | "repealed" | "replaced" | "none";

export interface PrintOrdinance {
  id: string;
  number: string | null | undefined;
  title: string | null | undefined;
}

export interface PrintLegalInput {
  status: "loading" | "unavailable" | "ready";
  state?: PrintLegalState;
  currentOrdinanceId?: string | null;
  amendmentOrdinanceId?: string | null;
  candidateCount?: number;
  ordinances?: readonly PrintOrdinance[];
  /** The full resolved basis already shown elsewhere; used as is for the states whose text carries no ordinance title. */
  basis: string;
}

/**
 * The complete recorded title of an unnumbered ordinance referenced in the cell. It prints once, in a full-width row under the
 * MPA's monitoring row, so a long title does not fill the narrow Legal basis column. The role is the resolver's own wording.
 */
export interface PrintLegalDetail {
  role: string;
  title: string;
}

export interface PrintLegalSummary {
  /** Reference lines under the standing (the standing itself is printed separately). */
  lines: string[];
  /** Unnumbered ordinances referenced in `lines` that have a recorded title (none for ambiguous candidates). */
  details: PrintLegalDetail[];
  /** Linked legal records, a plain count (no effect is inferred from it); null when the legal data is not loaded. */
  linkedRecords: number | null;
}

export const PRINT_MONITORING_NOTE =
  "This monitoring summary presents component counts and current legal references. For individual boundary components, spatial provenance and the complete ordinance history, consult Details for each MPA in Analytics & Reports, or the MPA Management Summary and Comprehensive MPA Report.";

/**
 * An ordinance as a compact reference: its number; without a number, "Unnumbered ordinance" (its recorded title is printed in
 * the full-width detail row); without either, an explicit missing-reference wording.
 */
export function printOrdinanceReference(ordinance: PrintOrdinance | undefined): string {
  if (!ordinance) return "Ordinance details unavailable";
  if ((ordinance.number ?? "").trim()) return ordinanceNumberLabel(ordinance.number);
  return (ordinance.title ?? "").trim() ? "Unnumbered ordinance" : "Unnumbered ordinance (no number or title recorded)";
}

/** The recorded title of an unnumbered ordinance, or null (numbered, missing, or without a title). */
function unnumberedTitle(ordinance: PrintOrdinance | undefined): string | null {
  if (!ordinance || (ordinance.number ?? "").trim()) return null;
  const title = (ordinance.title ?? "").trim();
  return title || null;
}

export function printLegalSummary(input: PrintLegalInput): PrintLegalSummary {
  if (input.status !== "ready") return { lines: [input.basis], details: [], linkedRecords: null };
  const ordinances = input.ordinances ?? [];
  const find = (id: string | null | undefined) => (id ? ordinances.find((item) => item.id === id) : undefined);
  const reference = (id: string | null | undefined) => printOrdinanceReference(find(id));
  const details: PrintLegalDetail[] = [];
  const seen = new Set<string>();
  const detail = (id: string | null | undefined, role: string) => {
    const title = unnumberedTitle(find(id));
    if (title && id && !seen.has(id)) { seen.add(id); details.push({ role, title }); }
  };
  let lines: string[];
  switch (input.state) {
    case "current":
      lines = [input.currentOrdinanceId ? reference(input.currentOrdinanceId) : "Current ordinance unavailable"];
      detail(input.currentOrdinanceId, "Current governing ordinance");
      break;
    case "amended":
      lines = input.currentOrdinanceId
        ? [reference(input.currentOrdinanceId), ...(input.amendmentOrdinanceId ? [`as amended by ${reference(input.amendmentOrdinanceId)}`] : [])]
        : ["Amended legal state; current ordinance unavailable"];
      if (input.currentOrdinanceId) {
        detail(input.currentOrdinanceId, "Current governing ordinance (as amended)");
        detail(input.amendmentOrdinanceId, "Latest amendment of the current governing ordinance");
      }
      break;
    case "ambiguous": {
      const count = input.candidateCount ?? 0;
      lines = [`${count} candidate ordinance${count === 1 ? "" : "s"}`, "Current legal basis undetermined."];
      break;
    }
    default:
      // repealed, replaced, none: the resolved basis names no ordinance title ("Repealed; no successor identified", …)
      lines = [input.basis];
  }
  return { lines, details, linkedRecords: ordinances.length };
}

/**
 * A detail row is kept on the same sheet as its monitoring row only while its titles are short enough to share a sheet
 * (about a third of an A4 sheet of full-width text). Longer titles flow from where the table already is: keeping a row
 * taller than a sheet "together" cannot succeed and only pushes the table to a new sheet, leaving the previous one half empty.
 */
export const PRINT_DETAIL_KEEP_LIMIT = 2500;
export function printDetailFlows(details: PrintLegalDetail[]): boolean {
  return details.reduce((total, detail) => total + detail.title.length, 0) > PRINT_DETAIL_KEEP_LIMIT;
}

export interface PrintComponentInput {
  status: "loading" | "unavailable" | "ready";
  componentLabel: string;
  counts?: { active: number; topLevel: number; nested: number };
}

/** Component counts, one per line; loading, unavailable and "no active components" keep their own wording (never a zero). */
export function printComponentLines(spatial: PrintComponentInput): string[] {
  if (spatial.status !== "ready" || !spatial.counts) return [spatial.componentLabel];
  const { active, topLevel, nested } = spatial.counts;
  return [`${active} active`, `${topLevel} top-level`, `${nested} nested`];
}
