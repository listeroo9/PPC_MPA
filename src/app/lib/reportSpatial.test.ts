import assert from "node:assert/strict";
import test from "node:test";

import type { MPA, MpaSpatialComponent } from "../data/mockData.ts";
import { calculatedAreaText, reportSpatialFor, type BoundaryLoadState } from "./reportSpatial.ts";

const square = (x: number, y: number, size: number): [number, number][] => [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]];
const ORD = { id: "ord-1", number: "Ordinance No. 340", title: "Chicken Island Marine Sanctuary Ordinance" };
const component = (id: string, extra: Partial<MpaSpatialComponent> = {}): MpaSpatialComponent => ({
  id, mpaId: "m1", name: id, displayOrder: 0, status: "active",
  geometry: { type: "MultiPolygon", polygons: [{ exterior: square(118.7, 9.7, 0.01) }] },
  boundaryVersions: [{ id: `${id}-bv`, componentId: id, status: "current", verificationStatus: "verified", geometry: { type: "MultiPolygon", polygons: [{ exterior: square(118.7, 9.7, 0.01) }] }, sourceOrdinance: ORD, sourceOrdinanceId: ORD.id } as never],
  ...extra,
});
const mpa = (components: MpaSpatialComponent[]): MPA => ({
  id: "m1", name: "Chicken Island", type: "marine sanctuary", ordinanceNumber: "", dateEstablished: "", area: Number.NaN, coordinates: [], barangay: "",
  status: "active", ecosystems: { mangrove: Number.NaN, seagrass: Number.NaN, coralReef: Number.NaN }, spatialComponents: components,
}) as MPA;
const loaded: (state?: BoundaryLoadState) => (id: string) => BoundaryLoadState = (state = "loaded") => () => state;

test("nothing is counted or measured before the components load, and a failed load is unavailable (never the legacy fallback)", () => {
  const legacy = mpa([]);
  const loading = reportSpatialFor(legacy, { kind: "loading" }, loaded());
  assert.deepEqual([loading.status, loading.componentLabel, loading.areaState, loading.provenance], ["loading", "Loading", "loading", ""]);
  const failed = reportSpatialFor(legacy, { kind: "unavailable" }, loaded());
  assert.deepEqual([failed.status, failed.componentLabel, failed.areaState], ["unavailable", "Unavailable", "unavailable"]);
  for (const result of [loading, failed]) assert.doesNotMatch(result.componentLabel, /1 active \(1 top-level, 0 nested\)/);
});

test("zero components is stated only when the load established it", () => {
  const empty = reportSpatialFor(mpa([]), { kind: "loaded", count: 0 }, loaded());
  assert.equal(empty.componentLabel, "No active components recorded");
  assert.equal(calculatedAreaText(empty, String), "Not available (no active components)");
  assert.equal(empty.areaHa, undefined, "no zero area is invented");
});

test("loaded components: actual counts and hierarchy, the server extent, and each recorded source (prefix not doubled)", () => {
  const core = component("Core Zone", { establishingOrdinance: ORD, sourceOrdinanceId: ORD.id });
  const reef = component("Reef Zone", { parentComponentId: "Core Zone", displayOrder: 1, boundaryVersions: [{ id: "r-bv", componentId: "Reef Zone", status: "current", verificationStatus: "verified", geometry: { type: "MultiPolygon", polygons: [] } } as never] });
  const retired = component("Old Zone", { status: "retired", displayOrder: 2 });
  // The server measured the current-only union of the active top-level component's current version ("Core Zone-bv").
  const record = { ...mpa([core, reef, retired]), gisExtent: { areaHa: 125.61502686304152, complete: true, boundaryVersionIds: ["Core Zone-bv"] } };
  const result = reportSpatialFor(record, { kind: "loaded", count: 3 }, loaded());
  assert.equal(result.componentLabel, "2 active (1 top-level, 1 nested)");
  assert.deepEqual(result.counts, { active: 2, topLevel: 1, nested: 1 }, "the counts behind the label");
  assert.equal(result.areaState, "value");
  assert.equal(result.areaHa, 125.61502686304152, "the server-calculated extent, never a client calculation");
  assert.equal(calculatedAreaText(result, (value) => value.toFixed(3)), "125.615 ha");
  // R1: a server extent of other versions (stale) or no server extent is "not available", never an estimate.
  const stale = reportSpatialFor({ ...record, gisExtent: { ...record.gisExtent, boundaryVersionIds: ["older-bv"] } }, { kind: "loaded", count: 3 }, loaded());
  assert.deepEqual([stale.areaState, stale.areaHa], ["notAvailable", undefined]);
  const missing = reportSpatialFor(mpa([core, reef, retired]), { kind: "loaded", count: 3 }, loaded());
  assert.deepEqual([missing.areaState, missing.areaHa], ["notAvailable", undefined]);
  assert.deepEqual(result.components.map((item) => [item.name, item.hierarchy]), [["Core Zone", "top-level"], ["Reef Zone", "nested in Core Zone"]]);
  assert.equal(result.components[0].established, "Ordinance No. 340 — Chicken Island Marine Sanctuary Ordinance");
  assert.equal(result.components[1].established, "no establishing source recorded", "a retrieved component without a source");
  assert.equal(result.components[1].currentBoundary, "no source recorded");
  assert.doesNotMatch(result.provenance, /Ordinance No\. Ordinance No\./);
  assert.doesNotMatch(result.provenance, /Old Zone/, "retired components are not listed");
});

test("a recorded source without details is distinguished from no recorded source; boundary states are truthful", () => {
  const recordedOnly = component("Zone A", { sourceOrdinanceId: "ord-9" });
  const result = reportSpatialFor(mpa([recordedOnly]), { kind: "loaded", count: 1 }, loaded());
  assert.equal(result.components[0].established, "a recorded ordinance whose details are unavailable");
  const pending = reportSpatialFor(mpa([component("Zone B")]), { kind: "loaded", count: 1 }, loaded("loading"));
  assert.equal(pending.areaState, "loading");
  assert.equal(pending.components[0].currentBoundary, "current boundary loading");
  const failed = reportSpatialFor(mpa([component("Zone C")]), { kind: "loaded", count: 1 }, loaded("unavailable"));
  assert.equal(failed.areaState, "unavailable");
  assert.equal(failed.areaHa, undefined);
  assert.equal(failed.components[0].currentBoundary, "current boundary unavailable");
  const none = reportSpatialFor(mpa([component("Zone D", { boundaryVersions: [], geometry: { type: "MultiPolygon", polygons: [] } })]), { kind: "loaded", count: 1 }, loaded("none"));
  assert.equal(none.components[0].currentBoundary, "no current boundary");
  assert.equal(none.areaState, "notAvailable", "incomplete geometry gives no total, as the existing calculation defines");
});

test("the headline total: complete only when every MPA is measured, labelled partial for legitimate gaps, none on a technical failure", async () => {
  const { calculatedAreaTotal, calculatedAreaTotalNote, calculatedAreaTotalText } = await import("./reportSpatial.ts");
  const fmt = (value: number) => value.toFixed(3);
  const value = (areaHa: number) => ({ areaState: "value" as const, areaHa });
  const complete = calculatedAreaTotal([value(21.829012), value(5.512345)]);
  assert.deepEqual(complete, { kind: "complete", total: 2, measured: 2, areaHa: 21.829012 + 5.512345 });
  assert.equal(calculatedAreaTotalText(complete, fmt), "27.341 ha");
  assert.equal(calculatedAreaTotalNote(complete), "");

  const partial = calculatedAreaTotal([value(10), { areaState: "noComponents" }, { areaState: "notAvailable" }]);
  assert.equal(partial.kind, "partial");
  assert.equal(calculatedAreaTotalText(partial, fmt), "10.000 ha (partial: 1 of 3 MPAs)");
  assert.equal(calculatedAreaTotalNote(partial), "Partial: not a complete total. Not included: 1 MPA with no active components, 1 MPA without a complete set of current boundaries.");

  // a technical failure (or a pending load) gives no total at all, never the sum of the MPAs that loaded
  const failed = calculatedAreaTotal([value(10), { areaState: "unavailable" }]);
  assert.deepEqual(failed, { kind: "unavailable", total: 2, failed: 1 });
  assert.equal(calculatedAreaTotalText(failed, fmt), "Unavailable");
  assert.match(calculatedAreaTotalNote(failed), /could not be loaded for 1 MPA; no total is given/);
  assert.equal(calculatedAreaTotal([value(10), { areaState: "loading" }, { areaState: "unavailable" }]).kind, "loading");

  const none = calculatedAreaTotal([{ areaState: "noComponents" }, { areaState: "notAvailable" }]);
  assert.equal(none.kind, "none");
  assert.equal(calculatedAreaTotalText(none, fmt), "Not available");
  assert.equal(calculatedAreaTotalText(calculatedAreaTotal([]), fmt), "Not available");
  assert.equal(calculatedAreaTotalNote(calculatedAreaTotal([])), "");
  // binary floating-point noise is removed from the sum, real digits are kept
  const noisy = calculatedAreaTotal([value(21.829012), value(11.123456), value(12.123456), value(14.123456)]);
  assert.equal(noisy.kind === "complete" ? noisy.areaHa : undefined, 59.19938);
  assert.equal((calculatedAreaTotal([value(1234567.891234), value(0.000001)]) as { areaHa: number }).areaHa, 1234567.891235);
  // large totals too (the stress fixture: one 1,234,567.891234 ha MPA plus 60 MPAs of 10 + i + 0.123456 ha)
  const stress = [value(1234567.891234), ...Array.from({ length: 60 }, (_, i) => value(Number((10 + i + 0.123456).toFixed(6))))];
  const exactMicro = stress.reduce((sum, item) => sum + BigInt(Math.round(item.areaHa * 1e6)), 0n);
  assert.equal((calculatedAreaTotal(stress) as { areaHa: number }).areaHa, Number(exactMicro) / 1e6);
  assert.equal((calculatedAreaTotal([value(1e-7), value(2e-7)]) as { areaHa: number }).areaHa, 3e-7, "exponent forms keep their digits");
});

test("REPORT-05B: each source is also given as data, matching the unchanged complete text; stated conditions are never swapped", () => {
  const AMENDING = { id: "ord-2", number: "512", title: "An Ordinance Amending the Chicken Island Boundaries" };
  const revised = component("Core Zone", { establishingOrdinance: ORD, sourceOrdinanceId: ORD.id, boundaryVersions: [{ id: "c-bv", componentId: "Core Zone", status: "current", verificationStatus: "verified", geometry: { type: "MultiPolygon", polygons: [] }, sourceOrdinance: AMENDING, sourceOrdinanceId: AMENDING.id } as never] });
  const unsourced = component("Reef Zone", { displayOrder: 1, boundaryVersions: [{ id: "r-bv", componentId: "Reef Zone", status: "current", verificationStatus: "verified", geometry: { type: "MultiPolygon", polygons: [] } } as never] });
  const result = reportSpatialFor(mpa([revised, unsourced]), { kind: "loaded", count: 2 }, loaded());
  const [core, reef] = result.components;
  assert.deepEqual(core.establishedSource, { kind: "ordinance", ordinance: ORD });
  assert.deepEqual(core.currentBoundarySource, { kind: "ordinance", ordinance: AMENDING }, "the boundary version's own source, not the establishing ordinance");
  assert.equal(core.established, "Ordinance No. 340 — Chicken Island Marine Sanctuary Ordinance");
  assert.equal(core.currentBoundary, "Ordinance No. 512 — An Ordinance Amending the Chicken Island Boundaries");
  assert.deepEqual(reef.establishedSource, { kind: "stated", text: "no establishing source recorded" });
  assert.deepEqual(reef.currentBoundarySource, { kind: "stated", text: "no source recorded" });
  for (const [state, text] of [["loading", "current boundary loading"], ["unavailable", "current boundary unavailable"], ["none", "no current boundary"]] as const) {
    const other = reportSpatialFor(mpa([component("Zone", { establishingOrdinance: ORD, sourceOrdinanceId: ORD.id, boundaryVersions: [] })]), { kind: "loaded", count: 1 }, loaded(state));
    assert.deepEqual(other.components[0].currentBoundarySource, { kind: "stated", text }, `${state}: never the establishing ordinance`);
    assert.equal(other.components[0].currentBoundary, text);
  }
  assert.match(result.provenance, /established by Ordinance No\. 340 — Chicken Island Marine Sanctuary Ordinance; current boundary source: Ordinance No\. 512 — /, "print/CSV provenance keeps complete references");
});
