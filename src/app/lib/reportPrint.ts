/**
 * REPORT-04B: "Print report (PDF)" opens the approved REPORT-03B PDF in a new browser tab, where the user prints it from the browser's
 * PDF viewer. No hidden frame and no automatic print dialog (unreliable across browsers and PDF viewers).
 *
 * - The tab is opened synchronously inside the click (before any await), or popup blockers refuse it; it shows a short "preparing"
 *   message until the PDF is ready, then navigates to the PDF's object URL.
 * - Blocked popup (no window): the caller downloads the PDF instead. Tab closed by the user while the PDF was prepared: cancelled.
 *   Generation failure: the preparing tab is closed, so no blank tab is left behind.
 * - An object URL is revoked only once its tab is closed (checked at the next print and when the page unmounts), never while the
 *   PDF may still be viewed or printed there. Every object URL ends with the application document anyway.
 */

/** The parts of a browser window this module uses (a structural type, so it can be tested without a DOM). */
export interface PdfTab {
  readonly closed: boolean;
  close(): void;
  location: { href: string };
  opener: unknown;
  document?: { title: string; body: { textContent: string | null } | null };
}

export type OpenTab = (url: string, target: string) => PdfTab | null;

export const PREPARING_TITLE = "Preparing PDF report…";
export const PREPARING_TEXT = "Preparing the PDF report. It opens here when it is ready; print it from the browser's PDF viewer.";
export const HANDED_OVER_TITLE = "PDF report";
export const HANDED_OVER_TEXT = "If the PDF report does not appear here, your browser downloaded it instead: open the downloaded file to print it. You can close this tab.";

/** Opens the tab that will show the PDF (call it synchronously in the click handler). Null when the browser blocked it. */
export function openPendingPdfTab(open: OpenTab): PdfTab | null {
  let tab: PdfTab | null = null;
  try {
    tab = open("", "_blank");
  } catch {
    return null;
  }
  if (!tab) return null;
  try {
    if (tab.document) {
      tab.document.title = PREPARING_TITLE;
      if (tab.document.body) tab.document.body.textContent = PREPARING_TEXT;
    }
  } catch {
    // the message is cosmetic: a browser that does not allow writing to the new tab still receives the PDF
  }
  return tab;
}

/** Closes a tab without throwing (a tab the user already closed, or one the browser no longer lets us reach). */
export function closeQuietly(tab: PdfTab | null) {
  try {
    if (tab && !tab.closed) tab.close();
  } catch {
    /* nothing to clean up */
  }
}

export type PdfTabOutcome =
  | { kind: "opened" }
  | { kind: "blocked" }
  | { kind: "cancelled" };

/** Shows the PDF in the pending tab: "opened", "blocked" (no tab: download instead) or "cancelled" (the tab was closed meanwhile). */
export function showPdfInTab(tab: PdfTab | null, url: string): PdfTabOutcome {
  if (!tab) return { kind: "blocked" };
  if (tab.closed) return { kind: "cancelled" };
  try {
    // a browser set to download PDFs leaves this page in place: it must not keep saying "preparing" (the PDF viewer replaces it)
    if (tab.document) {
      tab.document.title = HANDED_OVER_TITLE;
      if (tab.document.body) tab.document.body.textContent = HANDED_OVER_TEXT;
    }
  } catch {
    /* cosmetic only */
  }
  try {
    tab.location.href = url;
  } catch {
    return { kind: "cancelled" };
  }
  try {
    tab.opener = null; // the PDF tab needs no reference back to the application
  } catch {
    /* not every browser allows it */
  }
  return { kind: "opened" };
}

/** The object URLs of the PDF tabs opened from this page, each revoked only after its tab is closed. */
export class PdfTabRegistry {
  private entries: Array<{ url: string; tab: PdfTab }> = [];
  private readonly revoke: (url: string) => void;
  constructor(revoke: (url: string) => void) {
    this.revoke = revoke;
  }

  add(url: string, tab: PdfTab) {
    this.entries.push({ url, tab });
  }

  /** Revokes the URLs whose tab is closed; the others stay valid. Returns how many were revoked. */
  sweep(): number {
    const keep: typeof this.entries = [];
    let revoked = 0;
    for (const entry of this.entries) {
      let closed = true;
      try { closed = entry.tab.closed; } catch { closed = true; }
      if (closed) { this.revoke(entry.url); revoked += 1; } else keep.push(entry);
    }
    this.entries = keep;
    return revoked;
  }

  get size() {
    return this.entries.length;
  }
}

/** The user-facing messages of the print flow. */
export const PRINT_MESSAGES = {
  guidance: "Print report (PDF) opens the formatted PDF in a new tab; print it from the browser's PDF viewer. If the tab cannot open, the PDF is downloaded instead.",
  opened: "The PDF report opened in a new tab. Print it from the browser's PDF viewer (its Print button or Ctrl+P). If your browser downloads PDFs instead of showing them, open the downloaded file to print it.",
  blocked: "The browser blocked the new tab, so the PDF report was downloaded instead. Open the downloaded file and print it from your PDF viewer.",
  cancelled: "Printing was cancelled: the PDF tab was closed before the report was ready.",
  failed: "Unable to generate the PDF report for printing.",
} as const;
