import { useEffect, useMemo, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { MPA, MpaBoundaryVersion, MpaSpatialGeometry, Ordinance } from "../data/mockData";
import type { MpaBoundaryRequest } from "../contexts/MpaContext";
import { getMpaSpatialApprovalReview, type BoundarySnapshot, type MpaSpatialChangeReview } from "../lib/mpaApprovalReview";
import { formatArea } from "../lib/formatArea";
import { normalizeOrdinance } from "../data/mockData";
import { AlertTriangle } from "lucide-react";
import { analyzeBoundaryVerificationReadiness } from "../lib/boundaryVerification";

function readOrdinances(): { ordinances: Ordinance[]; error?: string } {
  const stored = localStorage.getItem("mpa_ordinances");
  if (!stored) return { ordinances: [] };
  try {
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return { ordinances: [], error: "The ordinance registry is not a valid list. Source IDs are shown instead." };
    return { ordinances: parsed.map(normalizeOrdinance) };
  } catch {
    return { ordinances: [], error: "The ordinance registry could not be read. Source IDs are shown instead." };
  }
}

function ordinanceLabel(id: string | undefined, ordinances: Ordinance[]): string {
  if (!id) return "Not recorded";
  const ordinance = ordinances.find((item) => item.id === id);
  return ordinance ? `${ordinance.number} — ${ordinance.title}${ordinance.isRetired ? " (Retired)" : ""}` : `Record ID ${id}`;
}

function CoordinatePreview({
  geometry,
  label,
  color,
}: {
  geometry: MpaSpatialGeometry;
  label: string;
  color: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rings = geometry.polygons.flatMap((polygon) => [polygon.exterior, ...(polygon.holes || [])]);
  const supported = geometry.type === "MultiPolygon"
    && geometry.polygons.length > 0
    && rings.every((ring) => ring.length >= 3 && ring.every(([longitude, latitude]) =>
      Number.isFinite(longitude) && longitude >= -180 && longitude <= 180
      && Number.isFinite(latitude) && latitude >= -90 && latitude <= 90,
    ));

  useEffect(() => {
    if (!containerRef.current || !supported) return;
    const map = L.map(containerRef.current, {
      zoomControl: false,
      attributionControl: false,
      dragging: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
    });
    const layers: L.Polygon[] = geometry.polygons.map((polygon) => L.polygon(
      [polygon.exterior, ...(polygon.holes || [])].map((ring) => ring.map(([longitude, latitude]) => [latitude, longitude] as L.LatLngTuple)),
      { color, fillColor: color, fillOpacity: 0.35, weight: 2 },
    ).addTo(map));
    map.fitBounds(L.featureGroup(layers).getBounds().pad(0.2));
    return () => {
      map.remove();
    };
  }, [color, geometry, supported]);

  return (
    <div className="min-w-0">
      <p className="mb-2 text-sm font-semibold text-slate-800">{label}</p>
      {supported
        ? <div ref={containerRef} className="h-52 w-full overflow-hidden rounded-md border border-slate-200 bg-slate-100" aria-label={`${label} preview`} />
        : <div role="status" className="flex h-52 items-center justify-center rounded-md border border-amber-300 bg-amber-50 p-4 text-center text-sm text-amber-900">This boundary topology or coordinate data cannot be safely previewed.</div>}
    </div>
  );
}

function BoundaryMetadata({
  boundary,
  counts,
  ordinances,
}: {
  boundary?: BoundarySnapshot;
  counts?: MpaSpatialChangeReview["currentCounts"];
  ordinances: Ordinance[];
}) {
  if (!boundary) return <p className="text-sm text-slate-500">No boundary version available.</p>;
  const source = boundary.coordinateSource;
  const verificationStatus = boundary.verificationStatus === null
    ? "Verification unknown"
    : boundary.verificationStatus || (boundary.id ? "unreviewed" : "unavailable for legacy geometry");
  return (
    <div className="mt-3 space-y-2 text-xs text-slate-600">
      <p>Polygon parts: {counts?.polygonParts ?? 0} · Exterior vertices: {counts?.exteriorVertices ?? 0} · Holes: {counts?.holes ?? 0}</p>
      <p>Coordinate source: {source?.coordinateSourceType || "Not recorded"}{source?.epsgCode ? ` · EPSG:${source.epsgCode}` : ""}{source?.datum ? ` · ${source.datum}` : ""}{source?.gridZone ? ` · Zone ${source.gridZone}` : ""}</p>
      <p>CRS verification: {source?.crsVerification || "Not recorded"} · Source verification: {source?.verification || boundary.verificationStatus || "Not recorded"}</p>
      {source?.projection && <p>Projection: {source.projection}</p>}
      {source?.rawCoordinateText && <p className="break-words">Raw source: {source.rawCoordinateText}</p>}
      <p>Boundary source: {ordinanceLabel(boundary.sourceOrdinanceId, ordinances)}</p>
      {boundary.effectiveDate && <p>Effective date: {boundary.effectiveDate}</p>}
      <p>Boundary lifecycle: {boundary.status || "Legacy current geometry"} · Verification: {verificationStatus}</p>
      {boundary.sourceChecked !== undefined && (
        <p>
          Authoritative source checked: {boundary.sourceChecked === null ? "Unknown" : boundary.sourceChecked ? "Yes" : "No"}
        </p>
      )}
      {boundary.verificationReviewedByName && <p>Reviewed by: {boundary.verificationReviewedByName}{boundary.verificationReviewedAt ? ` · ${new Date(boundary.verificationReviewedAt).toLocaleString()}` : ""}</p>}
      {boundary.verificationNote && <p className="break-words">Verification note: {boundary.verificationNote}</p>}
      {boundary.id && <p>Version ID: {boundary.id}</p>}
    </div>
  );
}

function AreaComparison({ change }: { change: MpaSpatialChangeReview }) {
  if (change.kind === "component-retirement" || change.kind === "component-reactivation") {
    return (
      <div className="grid gap-3 rounded-md border border-slate-200 bg-white p-3 text-sm sm:grid-cols-2">
        <p>Current component area: <b>{change.currentAreaHa === undefined ? "Not available" : `${formatArea(change.currentAreaHa)} ha`}</b></p>
        <p>Component versions retained: <b>{change.versionCount}</b></p>
        <p className="sm:col-span-2">{change.isTopLevel
          ? `Current MPA extent: ${change.currentExtentHa === undefined ? "Not available" : `${formatArea(change.currentExtentHa)} ha`} · Proposed MPA extent: ${change.proposedExtentHa === undefined ? "Not available" : `${formatArea(change.proposedExtentHa)} ha`}`
          : "No change to MPA outer extent — this is a nested component."}</p>
      </div>
    );
  }
  return (
    <div className="grid gap-3 rounded-md border border-slate-200 bg-white p-3 text-sm sm:grid-cols-2">
      <p>Current calculated area: <b>{change.currentAreaHa === undefined ? "Not available" : `${formatArea(change.currentAreaHa)} ha`}</b></p>
      <p>Proposed calculated area: <b>{change.proposedAreaHa === undefined ? "Not available" : `${formatArea(change.proposedAreaHa)} ha`}</b></p>
      <p>Component area change: <b>{change.areaDifferenceHa === undefined ? "Not available" : `${change.areaDifferenceHa > 0 ? "+" : ""}${formatArea(change.areaDifferenceHa)} ha`}</b></p>
      <p>{change.isTopLevel
        ? `MPA extent: ${change.currentExtentHa === undefined ? "Not available" : `${formatArea(change.currentExtentHa)} ha`} current → ${change.proposedExtentHa === undefined ? "Not available" : `${formatArea(change.proposedExtentHa)} ha`} proposed`
        : "MPA extent unchanged — this is a nested component."}</p>
    </div>
  );
}

function ChangeDetail({
  change,
  mpaName,
  ordinances,
}: {
  change: MpaSpatialChangeReview;
  mpaName: string;
  ordinances: Ordinance[];
}) {
  const isRetirement = change.kind === "component-retirement";
  const isReactivation = change.kind === "component-reactivation";
  const title = isRetirement
    ? "Component Retirement"
    : isReactivation
      ? "Component Reactivation"
      : change.kind === "new-component"
        ? "New Spatial Component"
        : change.kind === "component-removed"
          ? "Component Removal"
          : "Boundary Revision";
  const proposedBoundaryLabel = change.kind === "new-component"
    ? "New Spatial Component Boundary"
    : isReactivation
        ? "Reactivated Component Boundary"
        : "Proposed Boundary Revision";
  const blockingReason = change.blockingReason;

  return (
    <section className="space-y-3 rounded-lg border border-slate-200 p-3 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-slate-950">{title}: {change.componentName}</p>
          <p className="mt-1 text-xs text-slate-600">
            {mpaName}
            {change.parentComponentName ? ` → ${change.parentComponentName}` : ""}
            {" → "}{change.componentName}
          </p>
          <p className="mt-1 text-xs text-slate-500">Component ID: {change.componentId}</p>
        </div>
        {change.stale && <span className="rounded bg-amber-100 px-2 py-1 text-xs font-medium text-amber-900">Stale baseline</span>}
      </div>

      {blockingReason && (
        <div role="alert" className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{blockingReason}</p>
        </div>
      )}

      {isRetirement ? (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            {change.currentBoundary && <CoordinatePreview geometry={change.currentBoundary.geometry} label="Current Approved Boundary" color="#0f766e" />}
            <div className="flex min-h-52 items-center justify-center rounded-md border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-sm text-slate-600">
              This request retires the component; no proposed polygon is created.
            </div>
          </div>
          <AreaComparison change={change} />
          <p className="text-sm">Established by: {ordinanceLabel(change.establishingOrdinanceId, ordinances)}</p>
          <BoundaryMetadata boundary={change.currentBoundary} counts={change.currentCounts} ordinances={ordinances} />
          <p className="text-xs text-slate-500">Boundary versions retained: {change.versionCount}</p>
        </>
      ) : change.kind === "component-removed" ? (
        <p className="text-sm text-slate-700">This proposal has no matching component in its submitted spatial data. Approval is blocked until component deletion review is available.</p>
      ) : (
        <>
          <div className="grid min-w-0 gap-4 md:grid-cols-2">
            {change.currentBoundary
              ? <CoordinatePreview geometry={change.currentBoundary.geometry} label="Current Approved Boundary" color="#0f766e" />
              : <div className="flex min-h-52 items-center justify-center rounded-md border border-dashed p-4 text-sm text-slate-500">No previous component boundary.</div>}
            {change.proposedBoundary
              ? <CoordinatePreview geometry={change.proposedBoundary.geometry} label={proposedBoundaryLabel} color="#ea580c" />
              : <div className="flex min-h-52 items-center justify-center rounded-md border border-dashed p-4 text-sm text-amber-900">The proposed component geometry is unavailable.</div>}
          </div>
          <AreaComparison change={change} />
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <p className="text-sm font-semibold">Current provenance</p>
              <p className="mt-1 text-sm">Established by: {ordinanceLabel(change.establishingOrdinanceId, ordinances)}</p>
              <BoundaryMetadata boundary={change.currentBoundary} counts={change.currentCounts} ordinances={ordinances} />
            </div>
            <div>
              <p className="text-sm font-semibold">Proposed provenance</p>
              <p className="mt-1 text-sm">Revision source: {ordinanceLabel(change.proposedSourceOrdinanceId, ordinances)}</p>
              <BoundaryMetadata boundary={change.proposedBoundary} counts={change.proposedCounts} ordinances={ordinances} />
            </div>
          </div>
        </>
      )}
      {isReactivation && <p className="text-sm text-teal-800">This reactivates the existing component; its ID and boundary history are retained.</p>}
    </section>
  );
}

export function MpaSpatialApprovalReview({
  request,
  currentMpa,
}: {
  request: MpaBoundaryRequest;
  currentMpa?: MPA;
}) {
  const review = useMemo(() => getMpaSpatialApprovalReview(request, currentMpa), [request, currentMpa]);
  const ordinanceState = useMemo(readOrdinances, []);
  const verificationReadiness = useMemo(() => {
    if (!request.boundaryRevision) return undefined;
    return analyzeBoundaryVerificationReadiness(
      request.mpa,
      request.boundaryRevision.componentId,
      request.boundaryRevision.versionId,
      ordinanceState.ordinances,
    );
  }, [request, ordinanceState.ordinances]);
  return (
    <div className="space-y-4">
      {ordinanceState.error && <p role="status" className="rounded-md bg-amber-50 p-2 text-xs text-amber-900">{ordinanceState.error}</p>}
      {review.blockingReasons.length > 0 && (
        <div role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-950">
          <p className="font-semibold">Approval is blocked by spatial validation:</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {review.blockingReasons.map((reason) => <li key={reason}>{reason}</li>)}
          </ul>
        </div>
      )}
      {review.warnings.length > 0 && (
        <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <p className="font-semibold">Spatial geometry notes:</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {review.warnings.map((warning) => <li key={warning}>{warning}</li>)}
          </ul>
        </div>
      )}
      {verificationReadiness && (
        <section className="space-y-2 rounded-md border border-slate-200 bg-white p-3 text-sm">
          <p className="font-semibold text-slate-950">Boundary verification readiness</p>
          <p>
            Geometry: <b>{verificationReadiness.geometryStatus === "valid" ? "Valid" : verificationReadiness.geometryStatus === "invalid" ? "Invalid" : "Unavailable"}</b>
            {" · "}Containment: <b>{verificationReadiness.containmentStatus === "valid" ? "Valid" : verificationReadiness.containmentStatus === "invalid" ? "Invalid" : "Unavailable"}</b>
            {" · "}Provenance: <b>{verificationReadiness.provenanceStatus}</b>
          </p>
          <p>
            Verification: <b>{verificationReadiness.version?.status === "pending"
              ? "Pending review"
              : verificationReadiness.version?.verificationStatus || "Unverified"}</b>
            {" · "}Source reference: <b>{verificationReadiness.sourceReferenceStatus}</b>
          </p>
          {verificationReadiness.calculatedAreaHa !== undefined && (
            <p>
              Declared area: {verificationReadiness.version?.declaredAreaHa === undefined ? "Not recorded" : `${formatArea(verificationReadiness.version.declaredAreaHa)} ha`}
              {" · "}Calculated area: {formatArea(verificationReadiness.calculatedAreaHa)} ha
              {verificationReadiness.areaDifferenceHa !== undefined ? ` · Difference: ${verificationReadiness.areaDifferenceHa > 0 ? "+" : ""}${formatArea(verificationReadiness.areaDifferenceHa)} ha` : ""}
            </p>
          )}
          {verificationReadiness.blockingReasons.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-red-800">
              {verificationReadiness.blockingReasons.map((reason) => <li key={reason}>{reason}</li>)}
            </ul>
          )}
          {verificationReadiness.warnings.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-amber-900">
              {verificationReadiness.warnings.map((warning) => <li key={warning}>{warning}</li>)}
            </ul>
          )}
          {verificationReadiness.eligible
            ? <p className="text-teal-800">Eligible for Admin verification. Warnings are advisory and do not block verification.</p>
            : <p className="text-red-800">Verification is blocked until the required geometry and source context are resolved.</p>}
        </section>
      )}
      {!review.changes.length && <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-600">No spatial component changes are included in this MPA request.</p>}
      {review.changes.map((change) => (
        <ChangeDetail key={`${change.kind}-${change.componentId}`} change={change} mpaName={request.mpa.name} ordinances={ordinanceState.ordinances} />
      ))}
    </div>
  );
}
