import assert from "node:assert/strict";
import test from "node:test";
import type { MPA } from "../data/mockData.ts";
import { syncOrdinanceForMpa } from "./ordinanceMpaSync.ts";
import { sourceOnlyCoordinateSource } from "./spatialSourceDisplay.ts";
import { planManualSpatialSave } from "./manualRecordSavePlan.ts";
import {
  buildManualMpaSpatialFields,
  buildMpaSpatialComponent,
  createManualBoundaryComponentDraft,
  evaluateManualBoundaryComponent,
  getParentBoundaryAvailability,
  getManualBoundaryPreviewCoordinates,
  hasManualBoundaryInput,
  hydrateManualBoundaryComponentDrafts,
  preferredBoundaryVersionForDisplay,
  reactivateManualBoundaryComponent,
  removeManualBoundaryComponent,
  reorderManualBoundaryComponent,
} from "./manualMpaSpatial.ts";
import {
  estimateMpaSpatialExtentAreaHa,
  validateMpaSpatialComponents,
} from "./mpaSpatialComponents.ts";

test("read-only boundary selection prefers current geometry and otherwise uses the newest recorded version", () => {
  const component = makeStoredComponent("A", 0);
  const draft = {
    id: "A-draft",
    spatialComponentId: "A",
    geometry: component.geometry,
    status: "draft" as const,
    createdAt: "2025-02-01T00:00:00Z",
  };
  const olderDraft = { ...draft, id: "A-old-draft", createdAt: "2025-01-01T00:00:00Z" };
  const current = {
    ...draft,
    id: "A-current",
    status: "current" as const,
    createdAt: "2024-01-01T00:00:00Z",
  };

  assert.equal(preferredBoundaryVersionForDisplay({ boundaryVersions: [olderDraft, draft] })?.id, "A-draft");
  assert.equal(preferredBoundaryVersionForDisplay({ boundaryVersions: [current, draft] })?.id, "A-current");
});

test("parent boundary availability requires a Current version and reports the recorded parent state", () => {
  const component = makeStoredComponent("parent", 0);
  const draft = {
    id: "parent-draft",
    spatialComponentId: component.id,
    geometry: component.geometry,
    status: "draft" as const,
    verificationStatus: "unreviewed" as const,
  };
  const current = {
    ...draft,
    id: "parent-current",
    status: "current" as const,
    verificationStatus: "verified" as const,
  };

  assert.deepEqual(getParentBoundaryAvailability(undefined), {
    hasCurrentBoundary: false,
    statusLabel: "No recorded boundary",
  });
  assert.deepEqual(getParentBoundaryAvailability({ boundaryVersions: [draft] }), {
    hasCurrentBoundary: false,
    statusLabel: "Draft / Unreviewed",
  });
  assert.deepEqual(getParentBoundaryAvailability({ boundaryVersions: [draft, current] }), {
    hasCurrentBoundary: true,
    statusLabel: "Current / Verified",
  });
});

const calculateArea = (coordinates: [number, number][]) => coordinates.length;

function makeEditableMpa(changes: Partial<MPA> = {}): MPA {
  return {
    id: "mpa-edit",
    name: "Editable MPA",
    type: "core",
    ordinanceNumber: "ORD-EDIT",
    dateEstablished: "2020-01-01",
    area: 10,
    coordinates: [[9, 118], [9, 118.1], [9.1, 118], [9, 118]],
    barangay: "Test",
    status: "active",
    ecosystems: { mangrove: 1, seagrass: 2, coralReef: 3 },
    ...changes,
  };
}

function makeStoredComponent(id: string, order: number, offset = 0, parentComponentId?: string) {
  return {
    id,
    mpaId: "mpa-edit",
    name: id,
    componentType: "reef",
    parentComponentId,
    displayOrder: order,
    geometry: {
      type: "MultiPolygon" as const,
      polygons: [{
        exterior: [
          [118 + offset, 9],
          [118.1 + offset, 9],
          [118 + offset, 9.1],
          [118 + offset, 9],
        ] as [number, number][],
      }],
    },
    declaredAreaHa: order + 2,
    gisArea: { areaHa: order + 3, geometryKey: "stored-geometry" },
    sourceOrdinanceId: "ord-325",
    geometryStatus: "verified" as const,
    verificationStatus: "verified" as const,
  };
}

function withDecimalCoordinates(
  draft: ReturnType<typeof createManualBoundaryComponentDraft>,
  offset = 0,
) {
  const values: [string, string][] = [
    [`118.${offset}0`, "9.0"],
    [`118.${offset}1`, "9.0"],
    [`118.${offset}0`, "9.1"],
  ];
  return {
    ...draft,
    name: draft.name || `Component ${draft.displayOrder + 1}`,
    coordinateRows: draft.coordinateRows.map((row, index) => ({
      ...row,
      longitude: values[index]?.[0] || "",
      latitude: values[index]?.[1] || "",
    })),
  };
}

test("manual component drafts have stable independent IDs, three starter rows, and safe ordering", () => {
  const first = createManualBoundaryComponentDraft(0);
  const second = createManualBoundaryComponentDraft(1);
  assert.notEqual(first.id, second.id);
  assert.equal(first.coordinateRows.length, 3);
  assert.equal(first.coordinateFormat, "geographic-decimal");

  const reordered = reorderManualBoundaryComponent([first, second], second.id, "up");
  assert.deepEqual(reordered.map((draft) => draft.id), [second.id, first.id]);
  assert.deepEqual(reordered.map((draft) => draft.displayOrder), [0, 1]);
  assert.deepEqual(removeManualBoundaryComponent([first], first.id), [first]);
  assert.deepEqual(removeManualBoundaryComponent([first, second], first.id).map((draft) => draft.id), [second.id]);
});

test("an empty coordinate editor remains a valid metadata-only component without boundary provenance", () => {
  const draft = {
    ...createManualBoundaryComponentDraft(0),
    name: "Main reserve",
    componentType: "reserve",
  };
  assert.equal(hasManualBoundaryInput(draft), false);

  const evaluation = evaluateManualBoundaryComponent(draft);
  assert.equal(evaluation.error, undefined);
  const [component] = buildManualMpaSpatialFields([evaluation], "mpa-test").spatialComponents;
  assert.deepEqual(component.geometry.polygons, []);
  assert.equal(component.coordinateSource, undefined);
});

test("edit hydration preserves all explicit component identities and metadata without mutating the MPA", () => {
  const components = [makeStoredComponent("A", 0), makeStoredComponent("B", 1, 0.2, "A")];
  const mpa = makeEditableMpa({ spatialComponents: components });
  const before = structuredClone(mpa);
  const drafts = hydrateManualBoundaryComponentDrafts(mpa);

  assert.deepEqual(drafts.map((draft) => draft.id), ["A", "B"]);
  assert.equal(drafts[1].parentComponentId, "A");
  assert.equal(drafts[1].declaredAreaHa, "3");
  assert.equal(drafts[1].sourceOrdinanceId, "ord-325");
  assert.deepEqual(drafts[1].originalComponent?.gisArea, { areaHa: 4, geometryKey: "stored-geometry" });
  assert.deepEqual(mpa, before);
});

test("removing a persisted component retires it and preserves identity, boundary history, and provenance", () => {
  const original = {
    ...makeStoredComponent("A", 0),
    boundaryVersions: [
      {
        id: "A-v1",
        spatialComponentId: "A",
        geometry: makeStoredComponent("A", 0).geometry,
        sourceOrdinanceId: "ord-original",
        status: "historical" as const,
      },
      {
        id: "A-v2",
        spatialComponentId: "A",
        geometry: makeStoredComponent("A", 0, 0.1).geometry,
        sourceOrdinanceId: "ord-revision",
        status: "current" as const,
      },
    ],
  };
  const drafts = hydrateManualBoundaryComponentDrafts(makeEditableMpa({ spatialComponents: [original, makeStoredComponent("B", 1)] }));
  const removed = removeManualBoundaryComponent(drafts, "A");
  assert.equal(removed.length, 2);
  const retiredDraft = removed.find((draft) => draft.id === "A")!;
  assert.equal(retiredDraft.status, "retired");
  const saved = buildManualMpaSpatialFields(
    removed.map((draft) => evaluateManualBoundaryComponent(draft)),
    "mpa-edit",
  ).spatialComponents.find((component) => component.id === "A")!;
  assert.equal(saved.id, "A");
  assert.equal(saved.status, "retired");
  assert.equal(saved.sourceOrdinanceId, "ord-325");
  assert.deepEqual(saved.boundaryVersions, original.boundaryVersions);
  assert.equal(saved.boundaryVersions?.[0].sourceOrdinanceId, "ord-original");
  assert.equal(saved.boundaryVersions?.[1].sourceOrdinanceId, "ord-revision");
});

test("a proposed Staff retirement changes only the submitted snapshot", () => {
  const component = {
    ...makeStoredComponent("A", 0),
    boundaryVersions: [{
      id: "A-current",
      spatialComponentId: "A",
      geometry: makeStoredComponent("A", 0).geometry,
      sourceOrdinanceId: "ord-revision",
      status: "current" as const,
    }],
  };
  const persistedMpa = makeEditableMpa({ spatialComponents: [component, makeStoredComponent("B", 1)] });
  const drafts = hydrateManualBoundaryComponentDrafts(persistedMpa);
  const proposedDrafts = removeManualBoundaryComponent(drafts, "A");
  const proposedMpa = buildManualMpaSpatialFields(
    proposedDrafts.map((draft) => evaluateManualBoundaryComponent(draft)),
    persistedMpa.id,
  );

  assert.equal(persistedMpa.spatialComponents?.find((item) => item.id === "A")?.status, undefined);
  assert.equal(proposedMpa.spatialComponents.find((item) => item.id === "A")?.status, "retired");
  assert.equal(proposedMpa.spatialComponents.find((item) => item.id === "A")?.boundaryVersions?.[0].status, "current");
});

test("retirement blocks active children, allows retired children, and safely reactivates", () => {
  const parent = makeStoredComponent("A", 0);
  const child = makeStoredComponent("B", 1, 0, "A");
  const drafts = hydrateManualBoundaryComponentDrafts(makeEditableMpa({ spatialComponents: [parent, child] }));
  assert.deepEqual(removeManualBoundaryComponent(drafts, "A"), drafts);
  const retiredChild = drafts.map((draft) => draft.id === "B" ? { ...draft, status: "retired" as const } : draft);
  const retiredParent = removeManualBoundaryComponent(retiredChild, "A");
  assert.equal(retiredParent.find((draft) => draft.id === "A")?.status, "retired");
  assert.equal(retiredParent.find((draft) => draft.id === "B")?.status, "retired");
  assert.deepEqual(reactivateManualBoundaryComponent(retiredParent, "B"), retiredParent);
  const activeParent = reactivateManualBoundaryComponent(retiredParent, "A");
  const reactivatedChild = reactivateManualBoundaryComponent(activeParent, "B");
  assert.equal(reactivatedChild.find((draft) => draft.id === "A")?.status, "active");
  assert.equal(reactivatedChild.find((draft) => draft.id === "B")?.status, "active");
});

test("removing an unsaved component still removes it instead of creating a retired record", () => {
  const existing = createManualBoundaryComponentDraft(0);
  const added = createManualBoundaryComponentDraft(1);
  const remaining = removeManualBoundaryComponent([existing, added], added.id);
  assert.deepEqual(remaining.map((draft) => draft.id), [existing.id]);
});

test("metadata-only edit keeps component geometry and ID unchanged", () => {
  const original = makeStoredComponent("A", 0);
  const mpa = makeEditableMpa({ spatialComponents: [original] });
  const draft = { ...hydrateManualBoundaryComponentDrafts(mpa)[0], name: "Renamed reserve" };
  const evaluation = evaluateManualBoundaryComponent(draft);
  const saved = buildManualMpaSpatialFields([evaluation], mpa.id).spatialComponents[0];

  assert.equal(saved.id, "A");
  assert.equal(saved.name, "Renamed reserve");
  assert.deepEqual(saved.geometry, original.geometry);
  // Unchanged geometry keeps the server value that was measured on it.
  assert.deepEqual(saved.gisArea, original.gisArea);
  assert.equal(saved.geometryStatus, "verified");
  assert.equal(saved.verificationStatus, "verified");
});

test("editing coordinates of a component with multiple polygons or holes is blocked safely", () => {
  const original = {
    ...makeStoredComponent("A", 0),
    geometry: {
      type: "MultiPolygon" as const,
      polygons: [
        {
          exterior: [
            [118, 9], [118.1, 9], [118, 9.1], [118, 9],
          ] as [number, number][],
          holes: [[
            [118.01, 9.01], [118.02, 9.01], [118.01, 9.02], [118.01, 9.01],
          ] as [number, number][]],
        },
        {
          exterior: [
            [118.2, 9], [118.3, 9], [118.2, 9.1], [118.2, 9],
          ] as [number, number][],
        },
      ],
    },
  };
  const mpa = makeEditableMpa({ spatialComponents: [original] });
  const hydrated = hydrateManualBoundaryComponentDrafts(mpa)[0];
  const metadataEdit = evaluateManualBoundaryComponent({ ...hydrated, name: "Renamed" });
  const saved = buildManualMpaSpatialFields([metadataEdit], mpa.id).spatialComponents[0];
  assert.equal(metadataEdit.error, undefined);
  assert.deepEqual(saved.geometry, original.geometry);

  const coordinateEdit = {
    ...hydrated,
    coordinateRows: hydrated.coordinateRows.map((row, index) => index === 1
      ? { ...row, longitude: "118.15" }
      : row),
  };
  const blocked = evaluateManualBoundaryComponent(coordinateEdit);
  assert.match(blocked.error || "", /multiple polygons or holes/i);
  assert.deepEqual(
    buildManualMpaSpatialFields([blocked], mpa.id).spatialComponents[0].geometry,
    original.geometry,
  );
});

test("editing only component B leaves component A and C identities and geometry intact", () => {
  const components = [makeStoredComponent("A", 0), makeStoredComponent("B", 1, 0.2), makeStoredComponent("C", 2, 0.4)];
  const drafts = hydrateManualBoundaryComponentDrafts(makeEditableMpa({ spatialComponents: components }));
  const editedB = {
    ...drafts[1],
    coordinateRows: drafts[1].coordinateRows.map((row, index) => index === 1
      ? { ...row, longitude: "118.35" }
      : row),
  };
  const evaluations = [drafts[0], editedB, drafts[2]].map((draft) => evaluateManualBoundaryComponent(draft));
  const saved = buildManualMpaSpatialFields(evaluations, "mpa-edit").spatialComponents;

  assert.equal(saved[1].id, "B");
  assert.notDeepEqual(saved[1].geometry, components[1].geometry);
  assert.deepEqual(saved[0].geometry, components[0].geometry);
  assert.deepEqual(saved[2].geometry, components[2].geometry);
  assert.deepEqual(saved.map((component) => component.id), ["A", "B", "C"]);
});

test("renaming and reordering components preserve their stable IDs", () => {
  const mpa = makeEditableMpa({ spatialComponents: [makeStoredComponent("A", 0), makeStoredComponent("B", 1)] });
  const drafts = hydrateManualBoundaryComponentDrafts(mpa);
  const renamed = { ...drafts[0], name: "New name" };
  const reordered = reorderManualBoundaryComponent([renamed, drafts[1]], "B", "up");

  assert.deepEqual(reordered.map((draft) => draft.id), ["B", "A"]);
  assert.equal(reordered[1].name, "New name");
  assert.deepEqual(validateMpaSpatialComponents("mpa-edit", reordered.map((draft) =>
    buildManualMpaSpatialFields([evaluateManualBoundaryComponent(draft)], "mpa-edit").spatialComponents[0],
  )), []);
});

test("legacy single and multi-ring records hydrate as unresolved projections without storage migration", () => {
  const legacy = makeEditableMpa({
    multiPolygonRings: [
      [[9, 118], [9, 118.1], [9.1, 118], [9, 118]],
      [[9.2, 118.2], [9.2, 118.3], [9.3, 118.2], [9.2, 118.2]],
    ],
  });
  const before = structuredClone(legacy);
  const [draft] = hydrateManualBoundaryComponentDrafts(legacy);
  const evaluation = evaluateManualBoundaryComponent(draft);
  const preview = getManualBoundaryPreviewCoordinates([evaluation]);
  const saved = buildManualMpaSpatialFields([evaluation], legacy.id).spatialComponents[0];

  assert.equal(draft.name, "");
  assert.equal(draft.originalComponent?.compatibility?.interpretation, "ambiguous-multiple-rings");
  assert.equal(draft.coordinatesReconstructed, true);
  assert.equal(preview?.length, 2);
  assert.deepEqual(legacy, before);
  assert.equal(saved.geometry.polygons.length, 2);
  assert.equal("compatibility" in saved, false);
});

test("edit hydration restores DMS, DDM, and projected source row formats", () => {
  const base = makeStoredComponent("DMS", 0);
  const mpa = makeEditableMpa({
    spatialComponents: [
      {
        ...base,
        coordinateSource: {
          coordinateSourceType: "geographic-dms",
          crsVerification: "verified",
          verification: "reviewed",
          points: [{
            pointNumber: 1, sourceLongitude: "118° 0' 0\" E", sourceLatitude: "9° 0' 0\" N",
            longitudeDms: { degrees: 118, minutes: 0, seconds: 0, hemisphere: "E" },
            latitudeDms: { degrees: 9, minutes: 0, seconds: 0, hemisphere: "N" },
            rawCells: ["118", "0", "0", "E", "9", "0", "0", "N"],
          }],
        },
      },
      {
        ...makeStoredComponent("DDM", 1, 0.2),
        coordinateSource: {
          coordinateSourceType: "geographic-ddm",
          crsVerification: "verified",
          verification: "reviewed",
          points: [{
            pointNumber: 1, longitudeDdm: { degrees: 118, decimalMinutes: 1, hemisphere: "E" },
            latitudeDdm: { degrees: 9, decimalMinutes: 1, hemisphere: "N" },
            rawCells: ["118", "1", "E", "9", "1", "N"],
          }],
        },
      },
      {
        ...makeStoredComponent("XY", 2, 0.4),
        coordinateSource: {
          coordinateSourceType: "projected-xy",
          datum: "WGS84",
          projection: "UTM",
          gridZone: "51N",
          hemisphere: "north",
          epsgCode: "32651",
          unitsType: "meters",
          crsVerification: "verified",
          verification: "reviewed",
          points: [{ pointNumber: 1, rawX: "500000", rawY: "1000000" }],
        },
      },
    ],
  });
  const drafts = hydrateManualBoundaryComponentDrafts(mpa);

  assert.deepEqual(drafts.map((draft) => draft.coordinateFormat), ["geographic-dms", "geographic-ddm", "projected-xy"]);
  assert.equal(drafts[0].coordinateRows[0].longitudeSeconds, "0");
  assert.equal(drafts[1].coordinateRows[0].longitudeDdmMinutes, "1");
  assert.equal(drafts[2].coordinateRows[0].easting, "500000");
  assert.equal(drafts[2].projectedSettings.epsgCode, "32651");
});

test("each component saves separate polygon geometry, CRS metadata, and source ordinance reference", () => {
  const first = withDecimalCoordinates(createManualBoundaryComponentDraft(0));
  const second = {
    ...withDecimalCoordinates(createManualBoundaryComponentDraft(1), 2),
    coordinateFormat: "geographic-dms" as const,
    coordinateRows: createManualBoundaryComponentDraft(1).coordinateRows.map((row, index) => ({
      ...row,
      longitudeDegrees: "118",
      longitudeMinutes: String(index),
      longitudeSeconds: "0",
      latitudeDegrees: "9",
      latitudeMinutes: String(index),
      latitudeSeconds: "0",
    })),
    sourceOrdinanceId: "ordinance-source-2",
    name: "Outer reef",
  };
  const evaluations = [first, second].map((draft) => evaluateManualBoundaryComponent(draft));
  assert.ok(evaluations.every((evaluation) => !evaluation.error));
  const fields = buildManualMpaSpatialFields(evaluations, "mpa-test");

  assert.equal(fields.spatialComponents.length, 2);
  assert.notEqual(fields.spatialComponents[0].id, fields.spatialComponents[1].id);
  assert.deepEqual(fields.spatialComponents.map((component) => component.displayOrder), [0, 1]);
  assert.equal(fields.spatialComponents[0].geometry.polygons.length, 1);
  assert.equal(fields.spatialComponents[1].geometry.polygons.length, 1);
  assert.deepEqual(fields.spatialComponents[0].geometry.polygons[0].exterior[0], [118, 9]);
  assert.deepEqual(fields.spatialComponents[1].coordinateSource?.coordinateSourceType, "geographic-dms");
  assert.equal(fields.spatialComponents[1].sourceOrdinanceId, "ordinance-source-2");
  assert.equal(fields.spatialComponents[1].name, "Outer reef");
  assert.equal(fields.coordinateSource, undefined);
  assert.equal(fields.multiPolygonRings?.length, 2);
  // A pre-save extent is never stored as the record's area (only the server measures saved geometry).
  assert.ok(Number.isNaN(fields.area));
  assert.ok((estimateMpaSpatialExtentAreaHa(fields.spatialComponents) || 0) > 0);
});

test("one reserve with five ordinance-linked sanctuaries keeps only the reserve in MPA extent area", () => {
  const coordinateDraft = (
    displayOrder: number,
    name: string,
    points: Array<[string, string]>,
  ) => ({
    ...createManualBoundaryComponentDraft(displayOrder),
    name,
    sourceOrdinanceId: "ordinance-325",
    coordinateRows: createManualBoundaryComponentDraft(displayOrder).coordinateRows.map((row, index) => ({
      ...row,
      longitude: points[index][0],
      latitude: points[index][1],
    })),
  });
  const reserve = coordinateDraft(0, "Overall Marine Reserve", [
    ["118", "9"],
    ["118.1", "9"],
    ["118", "9.1"],
  ]);
  const sanctuaryNames = [
    "Martafe Fish Sanctuary",
    "Malipien Reef I",
    "Malipien Reef II",
    "St. Paul Rock / Batang-batang",
    "Peodat Island",
  ];
  const sanctuaries = sanctuaryNames.map((name, index) => {
    const offset = (index + 1) / 1000;
    return {
      ...coordinateDraft(index + 1, name, [
        [`118.${String(10 + index).padStart(3, "0")}`, `9.${String(10 + index).padStart(3, "0")}`],
        [`118.${String(20 + index).padStart(3, "0")}`, `9.${String(10 + index).padStart(3, "0")}`],
        [`118.${String(10 + index).padStart(3, "0")}`, `9.${String(20 + index).padStart(3, "0")}`],
      ]),
      parentComponentId: reserve.id,
      sourceOrdinanceId: "ordinance-325",
      declaredAreaHa: String(offset),
    };
  });
  const evaluations = [reserve, ...sanctuaries].map((draft) => evaluateManualBoundaryComponent(draft));
  const fields = buildManualMpaSpatialFields(evaluations, "mpa-test");

  assert.equal(fields.spatialComponents.length, 6);
  assert.deepEqual(fields.spatialComponents.slice(1).map((component) => component.parentComponentId), Array(5).fill(reserve.id));
  assert.deepEqual(fields.spatialComponents.map((component) => component.sourceOrdinanceId), Array(6).fill("ordinance-325"));
  // New, unsaved geometry: no server value; each component is shown as a labelled estimate.
  assert.ok(fields.spatialComponents.every((component) => component.gisArea === undefined));
  assert.ok(evaluations.every((evaluation) => evaluation.boundaryArea?.kind === "estimate" && evaluation.boundaryArea.areaHa > 0));
  assert.ok(Number.isNaN(fields.area));
  assert.equal(fields.multiPolygonRings?.length, 1);
});

test("valid component exteriors are previewed together without promoting unresolved sources", () => {
  const first = withDecimalCoordinates(createManualBoundaryComponentDraft(0));
  const second = withDecimalCoordinates(createManualBoundaryComponentDraft(1), 2);
  const unresolved = {
    ...createManualBoundaryComponentDraft(2),
    name: "Textual boundary",
    coordinateFormat: "textual-boundary" as const,
    rawCoordinateText: "From the northern point, follow the reef edge.",
  };
  const evaluations = [first, second, unresolved].map((draft) => evaluateManualBoundaryComponent(draft));
  const preview = getManualBoundaryPreviewCoordinates(evaluations);

  assert.equal(preview?.length, 2);
  assert.deepEqual(preview?.[0][0], [9, 118]);
  assert.deepEqual(preview?.[1][0], [9, 118.2]);
  assert.equal(evaluations[2].isSourceOnly, true);

  const fields = buildManualMpaSpatialFields(evaluations, "mpa-test");
  assert.equal(fields.spatialComponents[2].geometry.polygons.length, 0);
  assert.equal(fields.spatialComponents[2].geometryStatus, "needs-review");
  assert.equal(fields.spatialComponents[2].verificationStatus, "unresolved");
  assert.equal(fields.spatialComponents[2].coordinateSource?.rawCoordinateText, unresolved.rawCoordinateText);
  assert.equal(Number.isNaN(fields.area), true);
});

test("projected source with unresolved CRS can be retained without inventing map geometry", () => {
  const draft = {
    ...createManualBoundaryComponentDraft(0),
    name: "Unresolved projected boundary",
    coordinateFormat: "projected-xy" as const,
    coordinateRows: createManualBoundaryComponentDraft(0).coordinateRows.map((row, index) => ({
      ...row,
      easting: String(500000 + index * 100),
      northing: String(1000000 + index * 100),
    })),
    projectedSettings: {
      datum: "Unknown datum",
      projection: "Unknown projection",
      gridZone: "Unknown zone",
      hemisphere: "north" as const,
      epsgCode: "999999",
      unitsType: "meters" as const,
    },
  };
  const evaluation = evaluateManualBoundaryComponent(draft);
  assert.equal(evaluation.parsed.status, "unresolved");
  assert.equal(evaluation.isSourceOnly, true);
  assert.equal(evaluation.parsed.sourcePoints.length, 3);

  const [component] = buildManualMpaSpatialFields([evaluation], "mpa-test").spatialComponents;
  assert.equal(component.geometry.polygons.length, 0);
  assert.equal(component.geometryStatus, "needs-review");
  assert.equal(component.coordinateSource?.coordinateSourceType, "projected-xy");
  assert.equal(component.coordinateSource?.epsgCode, "999999");
  assert.equal(component.coordinateSource?.crsVerification, "unresolved");
});

test("declared area remains separate from calculated coverage and invalid values block save", () => {
  const draft = {
    ...withDecimalCoordinates(createManualBoundaryComponentDraft(0)),
    declaredAreaHa: "4.25",
  };
  const evaluation = evaluateManualBoundaryComponent(draft);
  const [component] = buildManualMpaSpatialFields([evaluation], "mpa-test").spatialComponents;
  assert.equal(component.declaredAreaHa, 4.25);
  assert.equal(component.gisArea, undefined);
  assert.equal(evaluation.boundaryArea?.kind, "estimate");
  assert.notEqual(component.declaredAreaHa, evaluation.boundaryArea?.kind === "estimate" ? evaluation.boundaryArea.areaHa : undefined);

  const invalid = evaluateManualBoundaryComponent({ ...draft, declaredAreaHa: "-2" });
  assert.match(invalid.error || "", /zero or greater/);
});

test("spatial components survive JSON persistence and retain stable identities", () => {
  const evaluations = [
    evaluateManualBoundaryComponent(withDecimalCoordinates(createManualBoundaryComponentDraft(0))),
    evaluateManualBoundaryComponent(withDecimalCoordinates(createManualBoundaryComponentDraft(1), 2)),
  ];
  const fields = buildManualMpaSpatialFields(evaluations, "mpa-test");
  const savedAndLoaded = JSON.parse(JSON.stringify(fields)) as typeof fields;

  assert.deepEqual(savedAndLoaded.spatialComponents.map((component) => component.id), fields.spatialComponents.map((component) => component.id));
  assert.equal(JSON.stringify(savedAndLoaded.spatialComponents), JSON.stringify(fields.spatialComponents));
  assert.deepEqual(savedAndLoaded.multiPolygonRings, fields.multiPolygonRings);
});

test("ordinance publication, staff snapshots, and approval-style status copies retain component identity", () => {
  const evaluations = [
    evaluateManualBoundaryComponent(withDecimalCoordinates(createManualBoundaryComponentDraft(0))),
    evaluateManualBoundaryComponent(withDecimalCoordinates(createManualBoundaryComponentDraft(1), 2)),
  ];
  const spatialFields = buildManualMpaSpatialFields(evaluations, "mpa-flow-test");
  const mpa: MPA = {
    id: "mpa-flow-test",
    name: "Component flow test",
    type: "core",
    ordinanceNumber: "FLOW-1",
    legislation: "FLOW-1",
    dateEstablished: "",
    area: spatialFields.area,
    coordinates: spatialFields.coordinates,
    multiPolygonRings: spatialFields.multiPolygonRings,
    coordinateSource: spatialFields.coordinateSource,
    spatialComponents: spatialFields.spatialComponents,
    barangay: "Test",
    status: "pending",
    ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
    ordinanceDetails: {
      ordinanceNumber: "FLOW-1",
      permittedActivities: [],
      prohibitedActivities: [],
      restrictions: [],
      penalties: [],
    },
  };
  const published = syncOrdinanceForMpa({ ...mpa, status: "active" }, [], true).mpa;
  const staffDraft = { ...published, status: "pending" as const };
  const pendingRequestSnapshot = { ...staffDraft, status: "review" as const };
  const approvedSnapshot = { ...pendingRequestSnapshot, status: "active" as const };
  const restored = JSON.parse(JSON.stringify(approvedSnapshot)) as MPA;

  assert.equal(published.ordinanceDetails?.ordinanceId, "ord-mpa-flow-test");
  assert.deepEqual(restored.spatialComponents?.map((component) => component.id), spatialFields.spatialComponents.map((component) => component.id));
  assert.deepEqual(restored.spatialComponents, JSON.parse(JSON.stringify(spatialFields.spatialComponents)));
  assert.deepEqual(restored.multiPolygonRings, spatialFields.multiPolygonRings);
});

test("a persisted source-only draft (no polygon) hydrates as 'As Written in Source' with its raw text and notes, and an unchanged save plans no boundary write", () => {
  const source = {
    coordinateSourceType: "textual-boundary" as const, crsVerification: "unresolved" as const, verification: "unresolved" as const, points: [],
    rawCoordinateText: "Beginning at BLLM No. 1, CAD-800-D;\nN 81\u00b023\u2032 E, 201,904.32 m.",
    datum: "Not specified.", projection: "Quadrant bearings in meters.", gridZone: "CAD-800-D.",
  };
  const mpa = {
    id: "mpa-1", name: "Sabang Reef Fish Sanctuary", spatialComponents: [{
      id: "c-1", mpaId: "mpa-1", name: "Sabang Reef", componentType: "fish-sanctuary", status: "active" as const, displayOrder: 0,
      geometry: { type: "MultiPolygon" as const, polygons: [] },
      boundaryVersions: [{ id: "bv-1", spatialComponentId: "c-1", status: "draft" as const, geometry: { type: "MultiPolygon" as const, polygons: [] }, coordinateSource: source, declaredAreaHa: 39.2434, createdAt: "2026-11-10T00:00:00Z" }],
    }],
  } as unknown as Parameters<typeof hydrateManualBoundaryComponentDrafts>[0];
  const [draft] = hydrateManualBoundaryComponentDrafts(mpa);
  assert.equal(draft.coordinateFormat, "textual-boundary");
  assert.equal(draft.rawCoordinateText, source.rawCoordinateText);
  assert.deepEqual([draft.projectedSettings.datum, draft.projectedSettings.projection, draft.projectedSettings.gridZone], ["Not specified.", "Quadrant bearings in meters.", "CAD-800-D."]);
  assert.equal(draft.coordinatesReconstructed, false, "no decimal-degree reconstruction warning");

  const evaluation = evaluateManualBoundaryComponent(draft);
  assert.equal(evaluation.error, undefined, "opening the form produces no validation error");
  assert.equal(evaluation.isSourceOnly, true);
  const rebuilt = buildMpaSpatialComponent(evaluation, "mpa-1");
  assert.deepEqual(rebuilt.geometry.polygons, [], "geometry stays empty");
  // Nothing about the boundary changed, so the save plan writes no boundary version (and invents no coordinates).
  const plan = planManualSpatialSave(mpa.spatialComponents ?? [], [rebuilt]);
  assert.deepEqual(plan.changedBoundaryComponents, []);
  assert.deepEqual(plan.creationOrder, []);
});

test("the source-only helper never returns a source for a version that has geometry", () => {
  const polygon = { exterior: [[118, 9], [118.1, 9], [118.1, 9.1], [118, 9]] as [number, number][] };
  const source = { coordinateSourceType: "textual-boundary" as const, crsVerification: "unresolved" as const, verification: "unresolved" as const, points: [], rawCoordinateText: "text" };
  const version = (polygons: unknown[]) => ({ id: "bv", spatialComponentId: "c", status: "current" as const, geometry: { type: "MultiPolygon" as const, polygons }, coordinateSource: source });
  assert.equal(sourceOnlyCoordinateSource({ boundaryVersions: [version([polygon])] as never }), undefined);
  assert.equal(sourceOnlyCoordinateSource({ boundaryVersions: [version([])] as never })?.rawCoordinateText, "text");
  assert.equal(sourceOnlyCoordinateSource({ boundaryVersions: [] }), undefined);
});
