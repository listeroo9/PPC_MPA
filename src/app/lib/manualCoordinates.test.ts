import test from "node:test";
import assert from "node:assert/strict";
import proj4 from "proj4";
import { decimalToDdm, decimalToDms, ddmToDecimal, dmsToDecimal, parseManualCoordinateRows, type ManualCoordinateRow } from "./manualCoordinates.ts";

const row = (values: Partial<ManualCoordinateRow> = {}): ManualCoordinateRow => ({
  id: "point-1",
  longitude: "",
  latitude: "",
  longitudeDegrees: "",
  longitudeMinutes: "",
  longitudeSeconds: "",
  longitudeDirection: "E",
  latitudeDegrees: "",
  latitudeMinutes: "",
  latitudeSeconds: "",
  latitudeDirection: "N",
  longitudeDdmDegrees: "",
  longitudeDdmMinutes: "",
  longitudeDdmDirection: "E",
  latitudeDdmDegrees: "",
  latitudeDdmMinutes: "",
  latitudeDdmDirection: "N",
  easting: "",
  northing: "",
  ...values,
});

test("DMS input preserves source text and normalizes to [latitude, longitude]", () => {
  const rows = [
    row({ longitudeDegrees: "118", longitudeMinutes: "42", longitudeSeconds: "36", latitudeDegrees: "9", latitudeMinutes: "43", latitudeSeconds: "48" }),
    row({ id: "point-2", longitudeDegrees: "118", longitudeMinutes: "42", longitudeSeconds: "0", latitudeDegrees: "9", latitudeMinutes: "43", latitudeSeconds: "0" }),
    row({ id: "point-3", longitudeDegrees: "118", longitudeMinutes: "41", longitudeSeconds: "0", latitudeDegrees: "9", latitudeMinutes: "42", latitudeSeconds: "0" }),
  ];
  const parsed = parseManualCoordinateRows(rows, "geographic-dms");
  assert.equal(parsed.error, "");
  assert.deepEqual(parsed.coordinates[0], [9.73, 118.71]);
  assert.equal(parsed.sourcePoints[0].sourceLongitude, `118° 42' 36\" E`);
  assert.equal(parsed.sourcePoints[0].longitudeDms?.seconds, 36);
});

test("invalid DMS minutes reject the entire polygon", () => {
  const rows = [
    row({ longitudeDegrees: "118", longitudeMinutes: "60", longitudeSeconds: "0", latitudeDegrees: "9", latitudeMinutes: "43", latitudeSeconds: "0" }),
    row({ id: "point-2", longitudeDegrees: "118", longitudeMinutes: "42", longitudeSeconds: "0", latitudeDegrees: "9", latitudeMinutes: "43", latitudeSeconds: "0" }),
    row({ id: "point-3", longitudeDegrees: "118", longitudeMinutes: "41", longitudeSeconds: "0", latitudeDegrees: "9", latitudeMinutes: "42", latitudeSeconds: "0" }),
  ];
  const parsed = parseManualCoordinateRows(rows, "geographic-dms");
  assert.match(parsed.error, /minutes must be between 0 and 59/);
  assert.deepEqual(parsed.coordinates, []);
});

test("a malformed non-empty DD row prevents partial geometry", () => {
  const rows = [
    row({ longitude: "118.71", latitude: "9.73" }),
    row({ id: "point-2", longitude: "118.712", latitude: "9.73" }),
    row({ id: "point-3", longitude: "118.712", latitude: "9.728" }),
    row({ id: "point-4", longitude: "", latitude: "9.728" }),
  ];
  const parsed = parseManualCoordinateRows(rows, "geographic-decimal");
  assert.match(parsed.error, /Complete longitude and latitude/);
  assert.deepEqual(parsed.coordinates, []);
});

test("negative hemispheres and DMS display rounding are deterministic", () => {
  assert.equal(dmsToDecimal(1, 30, 0, "W"), -1.5);
  assert.equal(dmsToDecimal(1, 30, 0, "S"), -1.5);
  assert.deepEqual(decimalToDms(12 + 59 / 60 + 59.9999 / 3600, "latitude"), {
    degrees: 13,
    minutes: 0,
    seconds: 0,
    hemisphere: "N",
  });
});

test("DD input preserves entered strings and stores numeric WGS84 pairs", () => {
  const rows = [
    row({ longitude: "118.71000", latitude: "9.73000" }),
    row({ id: "point-2", longitude: "118.712", latitude: "9.73" }),
    row({ id: "point-3", longitude: "118.712", latitude: "9.728" }),
  ];
  const parsed = parseManualCoordinateRows(rows, "geographic-decimal");
  assert.equal(parsed.error, "");
  assert.deepEqual(parsed.coordinates[0], [9.73, 118.71]);
  assert.equal(parsed.sourcePoints[0].sourceLongitude, "118.71000");
  assert.equal(parsed.sourcePoints[0].sourceLatitude, "9.73000");
});

test("invalid DMS seconds reject the entire polygon", () => {
  const rows = [
    row({ longitudeDegrees: "118", longitudeMinutes: "42", longitudeSeconds: "60", latitudeDegrees: "9", latitudeMinutes: "43", latitudeSeconds: "0" }),
    row({ id: "point-2", longitudeDegrees: "118", longitudeMinutes: "42", longitudeSeconds: "0", latitudeDegrees: "9", latitudeMinutes: "43", latitudeSeconds: "0" }),
    row({ id: "point-3", longitudeDegrees: "118", longitudeMinutes: "41", longitudeSeconds: "0", latitudeDegrees: "9", latitudeMinutes: "42", latitudeSeconds: "0" }),
  ];
  const parsed = parseManualCoordinateRows(rows, "geographic-dms");
  assert.match(parsed.error, /seconds must be between 0 and less than 60/);
  assert.deepEqual(parsed.coordinates, []);
});

test("DDM input preserves original components and normalizes to [latitude, longitude]", () => {
  const rows = [
    row({ longitudeDdmDegrees: "118", longitudeDdmMinutes: "42.6", latitudeDdmDegrees: "9", latitudeDdmMinutes: "43.8" }),
    row({ id: "point-2", longitudeDdmDegrees: "118", longitudeDdmMinutes: "42.72", latitudeDdmDegrees: "9", latitudeDdmMinutes: "43.8" }),
    row({ id: "point-3", longitudeDdmDegrees: "118", longitudeDdmMinutes: "42.72", latitudeDdmDegrees: "9", latitudeDdmMinutes: "43.68" }),
  ];
  const parsed = parseManualCoordinateRows(rows, "geographic-ddm");
  assert.equal(parsed.status, "valid");
  assert.deepEqual(parsed.coordinates[0], [9.73, 118.71]);
  assert.equal(parsed.sourcePoints[0].sourceLongitude, "118° 42.6' E");
  assert.equal(parsed.sourcePoints[0].longitudeDdm?.decimalMinutes, 42.6);
});

test("invalid DDM minutes reject geometry", () => {
  const rows = [
    row({ longitudeDdmDegrees: "118", longitudeDdmMinutes: "60", latitudeDdmDegrees: "9", latitudeDdmMinutes: "43" }),
    row({ id: "point-2", longitudeDdmDegrees: "118", longitudeDdmMinutes: "42", latitudeDdmDegrees: "9", latitudeDdmMinutes: "43" }),
    row({ id: "point-3", longitudeDdmDegrees: "118", longitudeDdmMinutes: "41", latitudeDdmDegrees: "9", latitudeDdmMinutes: "42" }),
  ];
  const parsed = parseManualCoordinateRows(rows, "geographic-ddm");
  assert.equal(parsed.status, "invalid");
  assert.match(parsed.error, /decimal minutes must be at least 0 and less than 60/);
  assert.deepEqual(parsed.coordinates, []);
});

test("DDM conversion and display rounding do not produce 60 minutes", () => {
  assert.equal(ddmToDecimal(118, 42.6, "E"), 118.71);
  assert.equal(ddmToDecimal(9, 43.8, "S"), -9.73);
  assert.deepEqual(decimalToDdm(12 + 59.99999 / 60, "latitude"), { degrees: 13, decimalMinutes: 0, hemisphere: "N" });
});

test("Ordinance 345 Point 1 parses as DDM decimal minutes with latitude first", () => {
  const rows = [
    row({
      longitudeDdmDegrees: "118",
      longitudeDdmMinutes: "59.22",
      longitudeDdmDirection: "E",
      latitudeDdmDegrees: "9",
      latitudeDdmMinutes: "59.15",
      latitudeDdmDirection: "N",
    }),
    row({
      id: "point-2",
      longitudeDdmDegrees: "118",
      longitudeDdmMinutes: "59.22",
      longitudeDdmDirection: "E",
      latitudeDdmDegrees: "10",
      latitudeDdmMinutes: "0",
      latitudeDdmDirection: "N",
    }),
    row({
      id: "point-3",
      longitudeDdmDegrees: "119",
      longitudeDdmMinutes: "0",
      longitudeDdmDirection: "E",
      latitudeDdmDegrees: "9",
      latitudeDdmMinutes: "59.15",
      latitudeDdmDirection: "N",
    }),
  ];
  const parsed = parseManualCoordinateRows(rows, "geographic-ddm");
  assert.equal(parsed.status, "valid");
  assert.deepEqual(parsed.coordinates[0], [9.985833333333, 118.987]);
  assert.equal(parsed.sourcePoints[0].sourceLatitude, "9° 59.15' N");
  assert.equal(parsed.sourcePoints[0].sourceLongitude, "118° 59.22' E");
  assert.equal(parsed.sourcePoints[0].latitudeDdm?.decimalMinutes, 59.15);
});

test("DMS keeps seconds distinct from DDM decimal minutes", () => {
  const rows = [
    row({
      longitudeDegrees: "118",
      longitudeMinutes: "59",
      longitudeSeconds: "13.2",
      longitudeDirection: "E",
      latitudeDegrees: "9",
      latitudeMinutes: "59",
      latitudeSeconds: "9",
      latitudeDirection: "N",
    }),
    row({
      id: "point-2",
      longitudeDegrees: "118",
      longitudeMinutes: "59",
      longitudeSeconds: "13.2",
      latitudeDegrees: "10",
      latitudeMinutes: "0",
      latitudeSeconds: "0",
    }),
    row({
      id: "point-3",
      longitudeDegrees: "119",
      longitudeMinutes: "0",
      longitudeSeconds: "0",
      latitudeDegrees: "9",
      latitudeMinutes: "59",
      latitudeSeconds: "9",
    }),
  ];
  const parsed = parseManualCoordinateRows(rows, "geographic-dms");
  assert.equal(parsed.status, "valid");
  assert.deepEqual(parsed.coordinates[0], [9.985833333333, 118.987]);
  assert.equal(parsed.sourcePoints[0].latitudeDms?.seconds, 9);
  assert.equal(parsed.sourcePoints[0].longitudeDms?.seconds, 13.2);
});

test("blank extra coordinate rows are ignored and partially filled rows are invalid", () => {
  const rows = [
    row({ longitude: "118.71", latitude: "9.73" }),
    row({ id: "point-2", longitude: "118.712", latitude: "9.73" }),
    row({ id: "point-3", longitude: "118.712", latitude: "9.728" }),
    row({ id: "point-4" }),
  ];
  assert.equal(parseManualCoordinateRows(rows, "geographic-decimal").status, "valid");

  rows[3].latitude = "9.729";
  const partialRow = parseManualCoordinateRows(rows, "geographic-decimal");
  assert.equal(partialRow.status, "invalid");
  assert.match(partialRow.error, /Complete longitude and latitude for point 4/);
});

test("coordinate directions reject east-west latitude and north-south longitude", () => {
  const ddmRows = [
    row({
      longitudeDdmDegrees: "118",
      longitudeDdmMinutes: "59.22",
      longitudeDdmDirection: "N" as "E" | "W",
      latitudeDdmDegrees: "9",
      latitudeDdmMinutes: "59.15",
      latitudeDdmDirection: "E" as "N" | "S",
    }),
  ];
  assert.match(parseManualCoordinateRows(ddmRows, "geographic-ddm").error, /valid longitude direction/);

  const dmsRows = [
    row({
      longitudeDegrees: "118",
      longitudeMinutes: "59",
      longitudeSeconds: "13.2",
      longitudeDirection: "N" as "E" | "W",
      latitudeDegrees: "9",
      latitudeMinutes: "59",
      latitudeSeconds: "9",
      latitudeDirection: "E" as "N" | "S",
    }),
  ];
  assert.match(parseManualCoordinateRows(dmsRows, "geographic-dms").error, /valid longitude direction/);
});

test("explicit EPSG:32651 projected rows transform while preserving source values", () => {
  const [easting, northing] = proj4("EPSG:4326", "EPSG:32651", [118.71, 9.73]);
  const rows = [
    row({ easting: String(easting), northing: String(northing) }),
    row({ id: "point-2", easting: String(easting + 200), northing: String(northing) }),
    row({ id: "point-3", easting: String(easting + 200), northing: String(northing - 200) }),
  ];
  const settings = { datum: "WGS84", projection: "UTM", gridZone: "51N", hemisphere: "north" as const, epsgCode: "EPSG:32651", unitsType: "meters" as const };
  const parsed = parseManualCoordinateRows(rows, "projected-xy", { projectedSettings: settings });
  assert.equal(parsed.status, "valid");
  assert.ok(Math.abs(parsed.coordinates[0][0] - 9.73) < 1e-6);
  assert.ok(Math.abs(parsed.coordinates[0][1] - 118.71) < 1e-6);
  assert.equal(parsed.sourcePoints[0].rawX, String(easting));
  assert.equal(parsed.sourceMetadata?.epsgCode, "EPSG:32651");
});

test("projected rows without CRS stay unresolved and cannot generate geometry", () => {
  const rows = [row({ easting: "468000", northing: "1075000" }), row({ id: "point-2", easting: "468200", northing: "1075000" }), row({ id: "point-3", easting: "468200", northing: "1074800" })];
  const parsed = parseManualCoordinateRows(rows, "projected-xy", { projectedSettings: { datum: "", projection: "", gridZone: "", hemisphere: "", epsgCode: "", unitsType: "meters" } });
  assert.equal(parsed.status, "unresolved");
  assert.equal(parsed.sourcePoints[0].rawX, "468000");
  assert.deepEqual(parsed.coordinates, []);
});

test("Other source text is preserved as unresolved without map coordinates", () => {
  const rawText = "Beginning at the concrete monument beside the northern shoreline, then east along the reef edge.";
  const parsed = parseManualCoordinateRows([], "textual-boundary", { rawCoordinateText: rawText });
  assert.equal(parsed.status, "unresolved");
  assert.equal(parsed.sourceMetadata?.rawCoordinateText, rawText);
  assert.deepEqual(parsed.coordinates, []);
});