import {
  resolveProjectedCrs,
  transformProjectedCoordinateTable,
  type ImportedCoordinatePoint,
  type ImportedCoordinateTable,
  type ProjectedUnits,
  type SpatialSourceType,
  type VerificationStatus,
} from "./ordinanceImport.ts";

export type ManualCoordinateFormat = Extract<SpatialSourceType, "geographic-decimal" | "geographic-dms" | "geographic-ddm" | "projected-xy" | "textual-boundary">;
export type CoordinateDisplayFormat = "original" | "decimal" | "dms" | "ddm" | "projected";
export type Hemisphere = "E" | "W" | "N" | "S";

export interface ManualCoordinateRow {
  id: string;
  longitude: string;
  latitude: string;
  longitudeDegrees: string;
  longitudeMinutes: string;
  longitudeSeconds: string;
  longitudeDirection: "E" | "W";
  latitudeDegrees: string;
  latitudeMinutes: string;
  latitudeSeconds: string;
  latitudeDirection: "N" | "S";
  longitudeDdmDegrees: string;
  longitudeDdmMinutes: string;
  longitudeDdmDirection: "E" | "W";
  latitudeDdmDegrees: string;
  latitudeDdmMinutes: string;
  latitudeDdmDirection: "N" | "S";
  easting: string;
  northing: string;
}

export interface ProjectedCoordinateSettings {
  datum: string;
  projection: string;
  gridZone: string;
  hemisphere: "north" | "south" | "";
  epsgCode: string;
  unitsType: ProjectedUnits;
}

export interface ManualCoordinateSourceMetadata {
  coordinateSourceType: ManualCoordinateFormat;
  datum?: string;
  projection?: string;
  gridZone?: string;
  hemisphere?: "north" | "south";
  epsgCode?: string;
  unitsType?: ProjectedUnits;
  crsVerification: "verified" | "unresolved";
  verification: VerificationStatus;
  rawCoordinateText?: string;
  points: ImportedCoordinatePoint[];
}

export interface ParsedManualCoordinates {
  coordinates: [number, number][];
  sourcePoints: ImportedCoordinatePoint[];
  error: string;
  status: "valid" | "unresolved" | "invalid";
  sourceMetadata?: ManualCoordinateSourceMetadata;
}

export interface DmsCoordinate {
  degrees: number;
  minutes: number;
  seconds: number;
  hemisphere: Hemisphere;
}

export function hasManualCoordinateInput(row: ManualCoordinateRow, format: ManualCoordinateFormat): boolean {
  switch (format) {
    case "geographic-decimal": return Boolean(row.longitude.trim() || row.latitude.trim());
    case "geographic-dms": return Boolean(row.longitudeDegrees.trim() || row.longitudeMinutes.trim() || row.longitudeSeconds.trim() || row.latitudeDegrees.trim() || row.latitudeMinutes.trim() || row.latitudeSeconds.trim());
    case "geographic-ddm": return Boolean(row.longitudeDdmDegrees.trim() || row.longitudeDdmMinutes.trim() || row.latitudeDdmDegrees.trim() || row.latitudeDdmMinutes.trim());
    case "projected-xy": return Boolean(row.easting.trim() || row.northing.trim());
    case "textual-boundary": return false;
  }
}

export function dmsToDecimal(degrees: number, minutes: number, seconds: number, hemisphere: Hemisphere): number {
  const magnitude = degrees + minutes / 60 + seconds / 3600;
  const signed = hemisphere === "W" || hemisphere === "S" ? -magnitude : magnitude;
  return Number(signed.toFixed(12));
}

export interface DdmCoordinate {
  degrees: number;
  decimalMinutes: number;
  hemisphere: Hemisphere;
}

export function ddmToDecimal(degrees: number, decimalMinutes: number, hemisphere: Hemisphere): number {
  const magnitude = degrees + decimalMinutes / 60;
  const signed = hemisphere === "W" || hemisphere === "S" ? -magnitude : magnitude;
  return Number(signed.toFixed(12));
}

export function decimalToDms(value: number, axis: "longitude" | "latitude", precision = 3): DmsCoordinate {
  const direction: Hemisphere = axis === "longitude" ? value < 0 ? "W" : "E" : value < 0 ? "S" : "N";
  const scale = 10 ** precision;
  const totalSeconds = Math.round(Math.abs(value) * 3600 * scale);
  const secondsPerDegree = 3600 * scale;
  const secondsPerMinute = 60 * scale;
  const degrees = Math.floor(totalSeconds / secondsPerDegree);
  const remainder = totalSeconds - degrees * secondsPerDegree;
  const minutes = Math.floor(remainder / secondsPerMinute);
  const seconds = (remainder - minutes * secondsPerMinute) / scale;
  return { degrees, minutes, seconds, hemisphere: direction };
}

export function decimalToDdm(value: number, axis: "longitude" | "latitude", precision = 4): DdmCoordinate {
  const direction: Hemisphere = axis === "longitude" ? value < 0 ? "W" : "E" : value < 0 ? "S" : "N";
  const scale = 10 ** precision;
  const totalMinutes = Math.round(Math.abs(value) * 60 * scale);
  const degrees = Math.floor(totalMinutes / (60 * scale));
  const decimalMinutes = (totalMinutes - degrees * 60 * scale) / scale;
  return { degrees, decimalMinutes, hemisphere: direction };
}

function parseDmsAxis(degreesText: string, minutesText: string, secondsText: string, hemisphere: Hemisphere, axis: "longitude" | "latitude") {
  const degreesLabel = axis === "longitude" ? "Longitude" : "Latitude";
  if (!degreesText.trim() || !minutesText.trim() || !secondsText.trim()) return { error: `Complete degrees, minutes, and seconds for ${axis}.` };
  const degrees = Number(degreesText);
  const minutes = Number(minutesText);
  const seconds = Number(secondsText);
  const maxDegrees = axis === "longitude" ? 180 : 90;
  if (!Number.isInteger(degrees) || degrees < 0 || degrees > maxDegrees) return { error: `${degreesLabel} degrees must be between 0 and ${maxDegrees}.` };
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 59) return { error: "DMS minutes must be between 0 and 59." };
  if (!Number.isFinite(seconds) || seconds < 0 || seconds >= 60) return { error: "DMS seconds must be between 0 and less than 60." };
  if (degrees === maxDegrees && (minutes !== 0 || seconds !== 0)) return { error: `${degreesLabel} at ${maxDegrees} degrees must have zero minutes and seconds.` };
  const validHemisphere = axis === "longitude" ? hemisphere === "E" || hemisphere === "W" : hemisphere === "N" || hemisphere === "S";
  if (!validHemisphere) return { error: `Choose a valid ${axis} direction.` };
  return { value: dmsToDecimal(degrees, minutes, seconds, hemisphere), degrees, minutes, seconds };
}

function parseDdmAxis(degreesText: string, minutesText: string, hemisphere: Hemisphere, axis: "longitude" | "latitude") {
  const degreesLabel = axis === "longitude" ? "Longitude" : "Latitude";
  if (!degreesText.trim() || !minutesText.trim()) return { error: `Complete degrees and decimal minutes for ${axis}.` };
  const degrees = Number(degreesText);
  const decimalMinutes = Number(minutesText);
  const maxDegrees = axis === "longitude" ? 180 : 90;
  if (!Number.isInteger(degrees) || degrees < 0 || degrees > maxDegrees) return { error: `${degreesLabel} degrees must be between 0 and ${maxDegrees}.` };
  if (!Number.isFinite(decimalMinutes) || decimalMinutes < 0 || decimalMinutes >= 60) return { error: "DDM decimal minutes must be at least 0 and less than 60." };
  if (degrees === maxDegrees && decimalMinutes !== 0) return { error: `${degreesLabel} at ${maxDegrees} degrees must have zero minutes.` };
  const validHemisphere = axis === "longitude" ? hemisphere === "E" || hemisphere === "W" : hemisphere === "N" || hemisphere === "S";
  if (!validHemisphere) return { error: `Choose a valid ${axis} direction.` };
  return { value: ddmToDecimal(degrees, decimalMinutes, hemisphere), degrees, decimalMinutes };
}

function rawDms(degrees: string, minutes: string, seconds: string, hemisphere: Hemisphere): string {
  return `${degrees}° ${minutes}' ${seconds}" ${hemisphere}`;
}

function rawDdm(degrees: string, minutes: string, hemisphere: Hemisphere): string {
  return `${degrees}° ${minutes}' ${hemisphere}`;
}

export function formatDms(value: DmsCoordinate, precision = 3): string {
  return `${value.degrees}° ${value.minutes}' ${value.seconds.toFixed(precision)}" ${value.hemisphere}`;
}

export function formatDdm(value: DdmCoordinate, precision = 4): string {
  return `${value.degrees}° ${value.decimalMinutes.toFixed(precision)}' ${value.hemisphere}`;
}

export interface ManualCoordinateParseOptions {
  projectedSettings?: ProjectedCoordinateSettings;
  rawCoordinateText?: string;
  sourceDatum?: string;
  sourceEpsgCode?: string;
}

function sourceMetadata(format: ManualCoordinateFormat, points: ImportedCoordinatePoint[], values: Partial<ManualCoordinateSourceMetadata> = {}): ManualCoordinateSourceMetadata {
  return {
    coordinateSourceType: format,
    crsVerification: "verified",
    verification: "verified",
    points,
    ...values,
  };
}

function invalidCoordinates(error: string, sourceMetadataValue?: ManualCoordinateSourceMetadata): ParsedManualCoordinates {
  return { coordinates: [], sourcePoints: [], error, status: "invalid", sourceMetadata: sourceMetadataValue };
}

function parseProjectedRows(rows: ManualCoordinateRow[], options: ManualCoordinateParseOptions): ParsedManualCoordinates {
  const settings = options.projectedSettings;
  const activeRows = rows.map((row, index) => ({ row, index })).filter(({ row }) => hasManualCoordinateInput(row, "projected-xy"));
  if (!activeRows.length) return invalidCoordinates("Enter at least three projected coordinate points.");
  const points: ImportedCoordinatePoint[] = [];
  for (const { row, index } of activeRows) {
    if (!row.easting.trim() || !row.northing.trim()) return invalidCoordinates(`Complete easting and northing for point ${index + 1}.`);
    const easting = Number(row.easting);
    const northing = Number(row.northing);
    if (!Number.isFinite(easting) || !Number.isFinite(northing)) return invalidCoordinates(`Easting and northing for point ${index + 1} must be finite numbers.`);
    points.push({ pointNumber: index + 1, rawX: row.easting, rawY: row.northing, x: easting, y: northing, rawCells: [row.easting, row.northing], validation: "unresolved", verification: "unresolved" });
  }

  const metadataValues = {
    datum: settings?.datum || undefined,
    projection: settings?.projection || undefined,
    gridZone: settings?.gridZone || undefined,
    hemisphere: settings?.hemisphere || undefined,
    epsgCode: settings?.epsgCode || undefined,
    unitsType: settings?.unitsType,
  };
  const unresolvedMetadata = sourceMetadata("projected-xy", points, { ...metadataValues, crsVerification: "unresolved", verification: "unresolved" });
  if (!settings?.datum.trim() || !settings.projection.trim() || !settings.gridZone.trim() || !settings.hemisphere || !settings.epsgCode.trim() || (settings.unitsType !== "meters" && settings.unitsType !== "feet")) {
    return { coordinates: [], sourcePoints: points, error: "Coordinate reference system could not be determined. This coordinate is preserved but cannot yet be applied to the map.", status: "unresolved", sourceMetadata: unresolvedMetadata };
  }
  const crs = resolveProjectedCrs(settings.epsgCode);
  if (!crs.code || crs.error) {
    return { coordinates: [], sourcePoints: points, error: `Coordinate reference system could not be determined. ${crs.error || ""}`.trim(), status: "unresolved", sourceMetadata: unresolvedMetadata };
  }
  const normalizedZone = settings.gridZone.replace(/\s+/g, "").toUpperCase();
  const normalizedDatum = settings.datum.replace(/[\s-]+/g, "").toUpperCase();
  if (crs.code !== "EPSG:32651" || normalizedDatum !== "WGS84" || !/\bUTM\b/i.test(settings.projection) || normalizedZone !== "51N" || settings.hemisphere !== "north") {
    return { coordinates: [], sourcePoints: points, error: "Entered datum, projection, zone, and hemisphere must match a configured projected CRS. Coordinate reference system could not be determined.", status: "unresolved", sourceMetadata: unresolvedMetadata };
  }
  if (activeRows.length < 3) return invalidCoordinates("Enter at least three valid coordinate points to form a boundary.", unresolvedMetadata);

  const table: ImportedCoordinateTable = {
    id: "manual-projected-coordinates",
    coordinateSourceType: "projected-xy",
    datum: settings.datum,
    projection: settings.projection,
    gridZone: settings.gridZone,
    epsgCode: crs.code,
    rawCrsText: crs.code,
    unitsType: settings.unitsType,
    axisOrder: "x-easting-y-northing",
    crsVerification: "verified",
    points,
  };
  const transformed = transformProjectedCoordinateTable(table);
  if (transformed.transformationState !== "completed") {
    return { coordinates: [], sourcePoints: points, error: transformed.transformationWarning || "Projected coordinate transformation failed.", status: "invalid", sourceMetadata: sourceMetadata("projected-xy", points, { ...metadataValues, epsgCode: crs.code, crsVerification: "verified", verification: "rejected" }) };
  }
  const transformedPoints = transformed.points.map((point) => ({
    ...point,
    longitude: point.transformedLongitude,
    latitude: point.transformedLatitude,
    validation: "valid" as const,
    verification: "verified" as const,
  }));
  const coordinates = transformedPoints.map((point) => [point.transformedLatitude!, point.transformedLongitude!] as [number, number]);
  return { coordinates, sourcePoints: transformedPoints, error: "", status: "valid", sourceMetadata: sourceMetadata("projected-xy", transformedPoints, { ...metadataValues, epsgCode: crs.code, crsVerification: "verified", verification: "verified" }) };
}

export function parseManualCoordinateRows(
  rows: ManualCoordinateRow[],
  format: ManualCoordinateFormat,
  options: ManualCoordinateParseOptions = {},
): ParsedManualCoordinates {
  if (format === "projected-xy") return parseProjectedRows(rows, options);
  if (format === "textual-boundary") {
    const raw = options.rawCoordinateText || "";
    const metadata = sourceMetadata("textual-boundary", [], {
      datum: options.projectedSettings?.datum || undefined,
      projection: options.projectedSettings?.projection || undefined,
      gridZone: options.projectedSettings?.gridZone || undefined,
      epsgCode: options.projectedSettings?.epsgCode || undefined,
      rawCoordinateText: raw,
      crsVerification: "unresolved",
      verification: "unresolved",
    });
    return { coordinates: [], sourcePoints: [], error: "Unresolved — spatial source preserved but cannot yet be mapped.", status: "unresolved", sourceMetadata: metadata };
  }

  const activeRows = rows.map((row, index) => ({ row, index })).filter(({ row }) => hasManualCoordinateInput(row, format));
  const coordinates: [number, number][] = [];
  const sourcePoints: ImportedCoordinatePoint[] = [];
  for (const { row, index } of activeRows) {
    if (format === "geographic-decimal") {
      if (!row.longitude.trim() || !row.latitude.trim()) return invalidCoordinates(`Complete longitude and latitude for point ${index + 1}.`);
      const longitude = Number(row.longitude);
      const latitude = Number(row.latitude);
      if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return invalidCoordinates("Longitude must be between -180 and 180.");
      if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return invalidCoordinates("Latitude must be between -90 and 90.");
      coordinates.push([latitude, longitude]);
      sourcePoints.push({ pointNumber: index + 1, sourceLongitude: row.longitude, sourceLatitude: row.latitude, longitude, latitude, validation: "valid", verification: "verified" });
      continue;
    }

    if (format === "geographic-dms") {
      const longitude = parseDmsAxis(row.longitudeDegrees, row.longitudeMinutes, row.longitudeSeconds, row.longitudeDirection, "longitude");
      if (longitude.error) return invalidCoordinates(`Point ${index + 1}: ${longitude.error}`);
      const latitude = parseDmsAxis(row.latitudeDegrees, row.latitudeMinutes, row.latitudeSeconds, row.latitudeDirection, "latitude");
      if (latitude.error) return invalidCoordinates(`Point ${index + 1}: ${latitude.error}`);
      const normalizedLongitude = longitude.value!;
      const normalizedLatitude = latitude.value!;
      coordinates.push([normalizedLatitude, normalizedLongitude]);
      sourcePoints.push({
        pointNumber: index + 1,
        sourceLongitude: rawDms(row.longitudeDegrees, row.longitudeMinutes, row.longitudeSeconds, row.longitudeDirection),
        sourceLatitude: rawDms(row.latitudeDegrees, row.latitudeMinutes, row.latitudeSeconds, row.latitudeDirection),
        longitude: normalizedLongitude,
        latitude: normalizedLatitude,
        longitudeDms: { degrees: longitude.degrees, minutes: longitude.minutes, seconds: longitude.seconds, hemisphere: row.longitudeDirection },
        latitudeDms: { degrees: latitude.degrees, minutes: latitude.minutes, seconds: latitude.seconds, hemisphere: row.latitudeDirection },
        rawCells: [row.longitudeDegrees, row.longitudeMinutes, row.longitudeSeconds, row.longitudeDirection, row.latitudeDegrees, row.latitudeMinutes, row.latitudeSeconds, row.latitudeDirection],
        validation: "valid",
        verification: "verified",
      });
      continue;
    }

    const longitude = parseDdmAxis(row.longitudeDdmDegrees, row.longitudeDdmMinutes, row.longitudeDdmDirection, "longitude");
    if (longitude.error) return invalidCoordinates(`Point ${index + 1}: ${longitude.error}`);
    const latitude = parseDdmAxis(row.latitudeDdmDegrees, row.latitudeDdmMinutes, row.latitudeDdmDirection, "latitude");
    if (latitude.error) return invalidCoordinates(`Point ${index + 1}: ${latitude.error}`);
    coordinates.push([latitude.value!, longitude.value!]);
    sourcePoints.push({
      pointNumber: index + 1,
      sourceLongitude: rawDdm(row.longitudeDdmDegrees, row.longitudeDdmMinutes, row.longitudeDdmDirection),
      sourceLatitude: rawDdm(row.latitudeDdmDegrees, row.latitudeDdmMinutes, row.latitudeDdmDirection),
      longitude: longitude.value,
      latitude: latitude.value,
      longitudeDdm: { degrees: longitude.degrees, decimalMinutes: longitude.decimalMinutes, hemisphere: row.longitudeDdmDirection },
      latitudeDdm: { degrees: latitude.degrees, decimalMinutes: latitude.decimalMinutes, hemisphere: row.latitudeDdmDirection },
      rawCells: [row.longitudeDdmDegrees, row.longitudeDdmMinutes, row.longitudeDdmDirection, row.latitudeDdmDegrees, row.latitudeDdmMinutes, row.latitudeDdmDirection],
      validation: "valid",
      verification: "verified",
    });
  }

  const metadata = sourceMetadata(format, sourcePoints, {
    datum: options.sourceDatum || "WGS84",
    epsgCode: options.sourceEpsgCode || "4326",
    crsVerification: "verified",
    verification: coordinates.length >= 3 ? "verified" : "unreviewed",
  });
  if (coordinates.length < 3) return invalidCoordinates("Enter at least three valid coordinate points to form a boundary.", metadata);
  return { coordinates, sourcePoints, error: "", status: "valid", sourceMetadata: metadata };
}