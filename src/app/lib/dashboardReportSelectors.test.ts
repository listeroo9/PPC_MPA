import assert from "node:assert/strict";
import test from "node:test";
import type { MPA, MpaSpatialComponent, Ordinance, OrdinanceRelationship } from "../data/mockData.ts";
import type { EffectivenessAssessment } from "./effectivenessStorage.ts";
import {
  aggregateEcosystemCoverage,
  currentMpaAreaHa,
  declaredMpaAreaHa,
  filterMpasByLifecycle,
  getDashboardAggregates,
  linkedOrdinancesForMpa,
  resolveMpaLegalBasis,
  summarizeMpaSpatialStructure,
} from "./dashboardReportSelectors.ts";

const mpa = (changes: Partial<MPA> = {}): MPA => ({
  id: "mpa-1",
  name: "Test MPA",
  type: "core",
  ordinanceNumber: "LEGACY-FIRST-ONLY",
  dateEstablished: "2020-01-01",
  area: 900,
  coordinates: [[9, 118], [9, 118.01], [9.01, 118.01], [9, 118]],
  barangay: "Test",
  status: "active",
  ecosystems: { mangrove: 1, seagrass: 2, coralReef: 3 },
  ...changes,
});

const component = (
  id: string,
  geometry: MpaSpatialComponent["geometry"],
  changes: Partial<MpaSpatialComponent> = {},
): MpaSpatialComponent => ({
  id,
  mpaId: "mpa-1",
  displayOrder: 0,
  geometry,
  ...changes,
});

const polygon = (width: number) => ({
  type: "MultiPolygon" as const,
  polygons: [{ exterior: [[118, 9], [118 + width, 9], [118 + width, 9 + width], [118, 9 + width], [118, 9]] as [number, number][] }],
});

const ordinance = (id: string, number: string, changes: Partial<Ordinance> = {}): Ordinance => ({
  id,
  number,
  title: `Title ${number}`,
  dateEnacted: "2020-01-01",
  mpaId: "mpa-1",
  summary: "",
  isActive: true,
  isAmended: false,
  isRepealed: false,
  isReplaced: false,
  ...changes,
});

const relationship = (sourceOrdinanceId: string, targetOrdinanceId: string, type: OrdinanceRelationship["type"]): OrdinanceRelationship => ({
  id: `${sourceOrdinanceId}-${targetOrdinanceId}`,
  sourceOrdinanceId,
  targetOrdinanceId,
  type,
});

const assessment = (id: string, overall: number, status: EffectivenessAssessment["status"] = "Reviewed"): EffectivenessAssessment => ({
  id,
  mpaId: "mpa-1",
  mpaName: "Test MPA",
  reportingFrequency: "Annual",
  reportingPeriod: "2025",
  year: 2025,
  quarter: 1,
  assessmentDate: "2025-01-01",
  submittedBy: "staff",
  submittedByName: "Staff",
  status,
  notes: "",
  scores: { management: overall, enforcement: overall, community: overall, ecological: overall },
  overall,
});

test("Dashboard MPA total and lifecycle counts derive from its supplied persisted records", () => {
  const saved = [mpa(), mpa({ id: "archived", status: "archived" }), mpa({ id: "review", status: "review" })];
  const result = getDashboardAggregates(saved, [], []);
  assert.equal(result.totalMpas, 3);
  assert.equal(result.activeCount, 1);
  assert.equal(result.archivedCount, 1);
  assert.equal(result.pendingCount, 1);
});

test("current MPA area uses current top-level component versions and excludes retired and nested components", () => {
  const current = polygon(0.01);
  const historical = polygon(0.05);
  const parent = component("parent", historical, {
    boundaryVersions: [
      { id: "old", spatialComponentId: "parent", geometry: historical, status: "historical" },
      { id: "current", spatialComponentId: "parent", geometry: current, status: "current" },
    ],
  });
  const nested = component("child", polygon(0.2), { parentComponentId: parent.id });
  const retiredTop = component("retired", polygon(0.3), { status: "retired" });
  // The server measured the current-only union of active top-level components (here: the parent's current version).
  const record = mpa({
    spatialComponents: [parent, nested, retiredTop],
    gisExtent: { areaHa: 0.4321, complete: true, boundaryVersionIds: ["current"] },
  });
  assert.equal(currentMpaAreaHa(record), 0.4321);
  const summary = summarizeMpaSpatialStructure(record);
  assert.equal(summary.currentAreaHa, 0.4321);
  // A server extent of another version set, or an incomplete one, is never reported.
  assert.equal(summarizeMpaSpatialStructure({ ...record, gisExtent: { areaHa: 0.4321, complete: true, boundaryVersionIds: ["old"] } }).currentAreaHa, undefined);
  assert.equal(currentMpaAreaHa({ ...record, gisExtent: { areaHa: null, complete: false, boundaryVersionIds: [] } }), undefined);
  assert.equal(summary.activeComponents, 2);
  assert.equal(summary.topLevelComponents, 1);
  assert.equal(summary.nestedComponents, 1);
});

test("effectiveness and incident aggregates respond to current persisted inputs", () => {
  const before = getDashboardAggregates([mpa()], [assessment("a", 70)], [{ status: "Open", priority: "LOW" }]);
  const after = getDashboardAggregates([mpa()], [assessment("a", 70), assessment("b", 90, "Submitted")], [
    { status: "Open", priority: "LOW" },
    { status: "Investigating", priority: "HIGH" },
    { status: "Open", priority: null },
  ]);
  assert.equal(before.effectivenessAverage, 70);
  assert.equal(after.effectivenessAverage, 70);
  assert.equal(after.reviewedAssessments.length, 1);
  assert.equal(before.openIncidents.length, 1);
  assert.equal(after.openIncidents.length, 3);
  assert.equal(after.highPriorityIncidents.length, 1);
});

test("ecosystem aggregation uses recorded MPA values and reports missing categories honestly", () => {
  const totals = aggregateEcosystemCoverage([
    mpa(),
    mpa({ id: "second", ecosystems: { mangrove: 4.5, seagrass: 6, coralReef: 8.25 } }),
  ]);
  assert.deepEqual(totals, { mangrove: 5.5, seagrass: 8, coralReef: 11.25 });
  assert.deepEqual(aggregateEcosystemCoverage([]), { mangrove: undefined, seagrass: undefined, coralReef: undefined });
});

test("two independent linked ordinances remain distinct and resolve as ambiguous", () => {
  const records = [ordinance("a", "A"), ordinance("b", "B")];
  assert.equal(linkedOrdinancesForMpa("mpa-1", records).length, 2);
  assert.equal(resolveMpaLegalBasis("mpa-1", records, []).resolution.status, "ambiguous");
});

test("amendment basis is reported with the base ordinance and amendment", () => {
  const records = [ordinance("a", "A"), ordinance("b", "B")];
  const result = resolveMpaLegalBasis("mpa-1", records, [relationship("b", "a", "amends")]);
  assert.equal(result.label, "A, as amended by B");
});

test("replacement is resolved and repeal without successor is not presented as replacement", () => {
  const records = [ordinance("a", "A"), ordinance("b", "B")];
  assert.equal(resolveMpaLegalBasis("mpa-1", records, [relationship("b", "a", "replaces")]).label, "B");
  assert.equal(resolveMpaLegalBasis("mpa-1", records, [relationship("b", "a", "repeals")]).label, "B; repealed with no successor");
});

test("ambiguous basis remains ambiguous regardless of ordinance array order", () => {
  const records = [ordinance("a", "A"), ordinance("b", "B")];
  const first = resolveMpaLegalBasis("mpa-1", records, []).label;
  const reversed = resolveMpaLegalBasis("mpa-1", [...records].reverse(), []).label;
  assert.equal(first, "Ambiguous legal basis: A, B");
  assert.equal(reversed, "Ambiguous legal basis: B, A");
});

test("retired ordinances remain linked history but do not become current candidates", () => {
  const retired = ordinance("a", "A", { isActive: false, isRetired: true });
  assert.equal(linkedOrdinancesForMpa("mpa-1", [retired]).length, 1);
  assert.equal(resolveMpaLegalBasis("mpa-1", [retired], []).resolution.status, "no-active-ordinance");
});

test("calculated and declared area remain distinct, with declared coverage not inferred", () => {
  const spatial = component("c1", polygon(0.01), { declaredAreaHa: 5.25 });
  const other = component("c2", polygon(0.02), { declaredAreaHa: 2.5 });
  // Component declared areas are never summed into a whole-MPA declaration: no official MPA value means "Not recorded".
  const record = mpa({ declaredAreaHa: undefined, spatialComponents: [spatial, other] });
  assert.equal(declaredMpaAreaHa(record), undefined);
  assert.equal(record.spatialComponents?.[0].declaredAreaHa, 5.25, "the component's own declared area is preserved");
  // The officially recorded MPA value is used as recorded, even when components carry their own values.
  const official = mpa({ declaredAreaHa: 70, spatialComponents: [spatial, other] });
  assert.equal(declaredMpaAreaHa(official), 70);
  assert.notEqual(currentMpaAreaHa(official), declaredMpaAreaHa(official));
  assert.equal(declaredMpaAreaHa(mpa()), undefined);
  for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, -1, null]) {
    assert.equal(declaredMpaAreaHa(mpa({ declaredAreaHa: invalid as never })), undefined, String(invalid));
  }
});

test("archive filtering supports Active, Archived, and All without dropping historical MPAs", () => {
  const records = [mpa(), mpa({ id: "archived", status: "archived" }), mpa({ id: "pending", status: "pending" })];
  assert.deepEqual(filterMpasByLifecycle(records, "active").map((record) => record.id), ["mpa-1"]);
  assert.deepEqual(filterMpasByLifecycle(records, "archived").map((record) => record.id), ["archived"]);
  assert.equal(filterMpasByLifecycle(records, "all").length, 3);
});

test("legacy MPA without explicit components: no client calculation, only a server extent when one exists", () => {
  const record = mpa({ spatialComponents: undefined, area: 9876 });
  assert.equal(currentMpaAreaHa(record), undefined);
  assert.equal(currentMpaAreaHa({ ...record, gisExtent: { areaHa: 12.5, complete: true, boundaryVersionIds: [] } }), 12.5);
  const summary = summarizeMpaSpatialStructure(record);
  assert.equal(summary.activeComponents, 1);
  assert.equal(summary.topLevelComponents, 1);
});
