import assert from "node:assert/strict";
import test from "node:test";
import { closeQuietly, HANDED_OVER_TITLE, openPendingPdfTab, PdfTabRegistry, PREPARING_TITLE, showPdfInTab, type PdfTab } from "./reportPrint.ts";

/**
 * REPORT-04B: the "Print report (PDF)" tab flow.
 * Run: node --test --experimental-strip-types src/app/lib/reportPrint.test.ts
 */
const fakeTab = () => {
  const tab = { closed: false, closeCalls: 0, opener: {} as unknown, location: { href: "about:blank" }, document: { title: "", body: { textContent: "" as string | null } },
    close() { this.closeCalls += 1; this.closed = true; } };
  return tab;
};

test("the pending tab is opened with a preparing message; a blocked or throwing open gives null", () => {
  const tab = fakeTab();
  const calls: unknown[][] = [];
  assert.equal(openPendingPdfTab((...args) => { calls.push(args); return tab; }), tab);
  assert.deepEqual(calls, [["", "_blank"]]);
  assert.equal(tab.document.title, PREPARING_TITLE);
  assert.match(tab.document.body.textContent ?? "", /Preparing the PDF report/);
  assert.equal(openPendingPdfTab(() => null), null);
  assert.equal(openPendingPdfTab(() => { throw new Error("blocked"); }), null);
  // a tab whose document cannot be written still counts as opened
  const sealed = { ...fakeTab(), get document(): never { throw new Error("denied"); } } as unknown as PdfTab;
  assert.equal(openPendingPdfTab(() => sealed), sealed);
});

test("the PDF is shown in the open tab; no tab means blocked; a closed tab means cancelled", () => {
  const tab = fakeTab();
  assert.deepEqual(showPdfInTab(tab, "blob:pdf-1"), { kind: "opened" });
  assert.equal(tab.location.href, "blob:pdf-1");
  assert.equal(tab.opener, null);
  // if the browser downloads the PDF instead of showing it, the tab no longer says "preparing"
  assert.equal(tab.document.title, HANDED_OVER_TITLE);
  assert.match(tab.document.body.textContent ?? "", /downloaded it instead/);
  assert.deepEqual(showPdfInTab(null, "blob:pdf-2"), { kind: "blocked" });
  const closed = fakeTab();
  closed.close();
  assert.deepEqual(showPdfInTab(closed, "blob:pdf-3"), { kind: "cancelled" });
  assert.equal(closed.location.href, "about:blank");
});

test("closing never throws and closes an open tab once", () => {
  const tab = fakeTab();
  closeQuietly(tab);
  closeQuietly(tab);
  assert.equal(tab.closeCalls, 1);
  closeQuietly(null);
  closeQuietly({ get closed(): boolean { throw new Error("gone"); } } as unknown as PdfTab);
});

test("an object URL is revoked only after its tab is closed", () => {
  const revoked: string[] = [];
  const registry = new PdfTabRegistry((url) => revoked.push(url));
  const first = fakeTab();
  const second = fakeTab();
  registry.add("blob:1", first);
  registry.add("blob:2", second);
  assert.equal(registry.sweep(), 0);
  assert.deepEqual(revoked, []);
  first.close();
  assert.equal(registry.sweep(), 1);
  assert.deepEqual(revoked, ["blob:1"]);
  assert.equal(registry.size, 1);
  // a tab that can no longer be inspected is treated as closed
  registry.add("blob:3", { get closed(): boolean { throw new Error("gone"); } } as unknown as PdfTab);
  second.close();
  assert.equal(registry.sweep(), 2);
  assert.deepEqual(revoked, ["blob:1", "blob:2", "blob:3"]);
  assert.equal(registry.size, 0);
});
