import { CornerDownRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "./ui/button";
import { InlineAlert } from "./ds/InlineAlert";
import { StatusBadge } from "./ds/StatusBadge";
import { cn } from "./ui/utils";
import { useSpatial } from "../contexts/SpatialContext";
import type { MPA, MpaBoundaryVersion, MpaSpatialComponent } from "../data/mockData";
import { boundaryStatusLabel, verificationStatusLabel } from "../lib/boundaryStatusLabels";
import { parentApplyBlockedReason } from "../lib/parentApplyDependency";
import { spatialComponentTypeLabel } from "../lib/spatialComponentTypes";
import { resolveDisplayedArea } from "../lib/displayedArea";
import { formatArea } from "../lib/formatArea";
import { hasDisplayableSpatialSource, UnresolvedSpatialSource } from "./UnresolvedSpatialSource";
import { ComponentTypeMarker } from "./spatial/ComponentTypeMarker";
import type { MapColorMode } from "./spatial/MapColorModeSelector";

/** The server's PostGIS area of exactly this saved version's geometry (never an estimate, never the declared area). */
function calculatedAreaText(version: Pick<MpaBoundaryVersion, "geometry" | "gisArea">): string {
  const area = resolveDisplayedArea(version.geometry, version.gisArea, "saved");
  return area.kind === "calculated" ? `${formatArea(area.areaHa)} ha` : "Not available";
}

/** The declared legal area in the same 3-decimal hectare format as the calculated area. */
function declaredAreaText(value: number | string): string {
  const hectares = Number(value);
  return Number.isFinite(hectares) ? `${formatArea(hectares)} ha` : "Not available";
}

interface BackendSpatialDetailsProps {
  mpa: MPA;
  selectedComponentId?: string | null;
  onComponentSelect?: (componentId: string) => void;
  showAdminMapBoundaryStatus?: boolean;
  /** The map's active colouring: a component's colour swatch appears only while the polygons are coloured by component type. */
  colorMode?: MapColorMode;
  className?: string;
}

function verificationLabel(status: string | null | undefined): string {
  return verificationStatusLabel(status);
}

function sourceCheckLabel(sourceChecked: boolean | null | undefined): string {
  if (sourceChecked === true) return "Source checked";
  if (sourceChecked === false) return "Source not checked";
  return "Source check unknown";
}

/** Boundary lifecycle and verification are two different things, so they are shown as two separately labelled badges. */
function LifecycleAndVerification({ lifecycle, verification }: { lifecycle: string; verification?: string | null }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className="sr-only">Lifecycle:</span>
      <StatusBadge status={lifecycle} label={boundaryStatusLabel(lifecycle)} />
      {verification !== undefined && (
        <>
          <span className="sr-only">Verification:</span>
          <StatusBadge status={verification || "unreviewed"} label={verificationLabel(verification)} hideIcon />
        </>
      )}
    </span>
  );
}

export function BackendSpatialDetails({
  mpa,
  selectedComponentId,
  onComponentSelect,
  showAdminMapBoundaryStatus = false,
  colorMode,
  className,
}: BackendSpatialDetailsProps) {
  const {
    componentsByMpaId,
    componentLoading,
    componentErrors,
    currentBoundaries,
    boundaryLoading,
    boundaryErrors,
    boundaryHistory,
    adminDisplayBoundaries,
    historyLoading,
    historyErrors,
    componentDetails,
    detailLoading,
    detailErrors,
    getBoundaryHistory,
    getComponentDetail,
    getBoundaryDetail,
  } = useSpatial();
  const components = componentsByMpaId[mpa.id] ?? [];
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<Awaited<ReturnType<typeof getBoundaryDetail>> | null>(null);
  const [selectedVersionError, setSelectedVersionError] = useState<string | null>(null);
  const [versionLoading, setVersionLoading] = useState(false);
  const versionRequestRef = useRef<AbortController | null>(null);

  useEffect(() => {
    versionRequestRef.current?.abort();
    versionRequestRef.current = null;
    setSelectedVersionId(null);
    setSelectedVersion(null);
    setSelectedVersionError(null);
    setVersionLoading(false);
    if (!selectedComponentId) return;
    const controller = new AbortController();
    void getComponentDetail(selectedComponentId, controller.signal).catch(() => undefined);
    void getBoundaryHistory(selectedComponentId, controller.signal).catch(() => undefined);
    return () => controller.abort();
  }, [getBoundaryHistory, getComponentDetail, selectedComponentId]);

  useEffect(() => () => versionRequestRef.current?.abort(), []);

  // A component without a current boundary may still carry a source-only draft (the original text of an ordinance that gave no
  // coordinates). Load its history once so that preserved source is visible without first selecting the component.
  useEffect(() => {
    components.forEach((component) => {
      if (
        component.status !== "active"
        || component.id === selectedComponentId
        || currentBoundaries[component.id]
        || boundaryLoading[component.id]
        || boundaryErrors[component.id]
        || boundaryHistory[component.id] !== undefined
        || historyLoading[component.id]
        || historyErrors[component.id]
      ) return;
      void getBoundaryHistory(component.id).catch(() => undefined);
    });
  }, [boundaryErrors, boundaryHistory, boundaryLoading, components, currentBoundaries, getBoundaryHistory, historyErrors, historyLoading, selectedComponentId]);

  const childrenByParent = useMemo(() => {
    const result = new Map<string, MpaSpatialComponent[]>();
    components.forEach((component) => {
      if (!component.parentComponentId) return;
      const children = result.get(component.parentComponentId) ?? [];
      children.push(component);
      result.set(component.parentComponentId, children);
    });
    result.forEach((children) => children.sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id)));
    return result;
  }, [components]);
  const componentIds = useMemo(() => new Set(components.map((component) => component.id)), [components]);
  const visitedComponentIds = new Set<string>();

  const renderComponent = (component: MpaSpatialComponent, depth: number, ancestors: Set<string>) => {
    visitedComponentIds.add(component.id);
    const cycle = ancestors.has(component.id);
    const nextAncestors = new Set(ancestors).add(component.id);
    const boundary = currentBoundaries[component.id];
    const adminMapBoundary = adminDisplayBoundaries[component.id];
    const children = childrenByParent.get(component.id) ?? [];
    const selected = selectedComponentId === component.id;
    const noCurrent = !boundaryLoading[component.id] && !boundaryErrors[component.id] && component.status === "active" && !boundary;
    // Parent-first: a child's boundary can only become Current once its parent has a Current boundary.
    const parentBlocked = noCurrent && component.parentComponentId
      ? parentApplyBlockedReason({
        parentComponentId: component.parentComponentId,
        parent: components.find((item) => item.id === component.parentComponentId),
        parentCurrentBoundary: currentBoundaries[component.parentComponentId],
        parentBoundaryError: boundaryErrors[component.parentComponentId],
      })
      : undefined;
    return (
      <li key={component.id} className="space-y-1.5" data-component-depth={depth}>
        <div className={cn("flex items-start gap-1.5", depth > 0 && "ml-3 border-l border-line pl-3")}>
          {depth > 0 && <CornerDownRight className="mt-2.5 size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />}
          <div className="min-w-0 flex-1 space-y-1.5">
            {onComponentSelect ? (
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => onComponentSelect(component.id)}
                className={cn(
                  "flex w-full min-w-0 flex-col items-start gap-1 rounded-md border px-2.5 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-brand pointer-coarse:min-h-11",
                  selected ? "border-brand bg-selected" : "border-transparent hover:bg-hover",
                )}
              >
                <span className="flex w-full min-w-0 items-start justify-between gap-2">
                  <span className="min-w-0 break-words text-sm font-medium text-fg">{component.name || "Unnamed component"}</span>
                  {/* The badge's tint is translucent; on the selected row it would mix with the selection tint (4.25:1 in Light). An opaque
                      surface behind it keeps the badge exactly as it looks on an unselected row, in both themes. */}
                  {component.status && <span className="inline-flex shrink-0 rounded-md bg-surface"><StatusBadge status={component.status} /></span>}
                </span>
                <span className="flex items-center gap-1.5 text-xs text-fg-secondary" data-component-type={component.componentType ?? ""}>
                  <ComponentTypeMarker componentType={component.componentType} showSwatch={colorMode === "component-type"} />
                  <span className="sr-only">Component type: </span>
                  <span>
                    {component.componentType ? spatialComponentTypeLabel(component.componentType) : "Type not specified"}
                    {depth === 0 && children.length > 0 ? ` · ${children.length} child component${children.length === 1 ? "" : "s"}` : ""}
                  </span>
                </span>
              </button>
            ) : (
              <p className="py-1 text-sm font-medium text-fg">{component.name || "Unnamed component"}</p>
            )}
            <div className="space-y-1 pl-2.5 text-xs text-fg-secondary">
              {component.parentComponentId && !componentIds.has(component.parentComponentId) && (
                <p className="text-warning" role="status">Parent reference is unresolved: {component.parentComponentId}</p>
              )}
              {boundaryLoading[component.id] && <p role="status">Loading current boundary…</p>}
              {!boundaryLoading[component.id] && boundaryErrors[component.id] && (
                <p className="text-danger" role="alert">Current boundary unavailable: {boundaryErrors[component.id]}</p>
              )}
              {noCurrent && <p>No current boundary available</p>}
              {noCurrent && !selected && (() => {
                const draft = (boundaryHistory[component.id] ?? []).find((version) => version.status === "draft" && hasDisplayableSpatialSource(version.coordinate_source));
                return draft ? <UnresolvedSpatialSource source={draft.coordinate_source} hasGeometry={false} /> : null;
              })()}
              {parentBlocked && <p className="text-warning" role="note">Parent-first: {parentBlocked}</p>}
              {noCurrent && children.length > 0 && (
                <p className="text-warning" role="note">Child boundaries can only be applied after this parent has a Current boundary.</p>
              )}
              {boundary && (
                <>
                  <LifecycleAndVerification lifecycle="current" verification={boundary.verificationStatus} />
                  <p>Calculated GIS area: {calculatedAreaText(boundary)}</p>
                  {boundary.declaredAreaHa !== undefined && <p>Declared legal area: {declaredAreaText(boundary.declaredAreaHa)}</p>}
                  {boundary.sourceOrdinance && <p>Source ordinance: {boundary.sourceOrdinance.number} — {boundary.sourceOrdinance.title}</p>}
                </>
              )}
              {showAdminMapBoundaryStatus && adminMapBoundary && adminMapBoundary.status !== "current" && (
                <div className="space-y-1 rounded-md border border-line bg-surface-raised p-2">
                  <p>Shown on the Admin map: <StatusBadge status={adminMapBoundary.status} label={boundaryStatusLabel(adminMapBoundary.status)} /> (not current)</p>
                  {(() => {
                    const recordedArea = resolveDisplayedArea(adminMapBoundary.geometry, adminMapBoundary.gisArea, "saved");
                    return recordedArea.kind === "calculated"
                      ? <p>Calculated GIS area (recorded boundary): {formatArea(recordedArea.areaHa)} ha</p>
                      : null;
                  })()}
                </div>
              )}
            </div>
            {!cycle && children.length > 0 && (
              <ul className="space-y-1.5" aria-label={`Child components of ${component.name || "component"}`}>
                {children.map((child) => renderComponent(child, depth + 1, nextAncestors))}
              </ul>
            )}
            {cycle && <p className="text-xs text-warning">Component hierarchy contains a cycle.</p>}
          </div>
        </div>
      </li>
    );
  };

  const selectedHistory = selectedComponentId ? boundaryHistory[selectedComponentId] : undefined;
  const selectedComponent = components.find((component) => component.id === selectedComponentId);
  const selectedCurrentBoundary = selectedComponentId ? currentBoundaries[selectedComponentId] : undefined;

  const showBoundaryVersion = async (versionId: string) => {
    setSelectedVersionId(versionId);
    setSelectedVersion(null);
    setSelectedVersionError(null);
    setVersionLoading(true);
    versionRequestRef.current?.abort();
    const controller = new AbortController();
    versionRequestRef.current = controller;
    try {
      const detail = await getBoundaryDetail(versionId, controller.signal);
      if (!controller.signal.aborted) setSelectedVersion(detail);
    } catch (error) {
      if (!controller.signal.aborted) {
        setSelectedVersionError(error instanceof Error ? error.message : "Unable to load boundary version.");
      }
    } finally {
      if (!controller.signal.aborted) setVersionLoading(false);
    }
  };

  return (
    <section className={cn("space-y-4 p-4", className)} aria-label="Backend spatial data">
      <div>
        <h3 className="text-sm font-semibold text-fg">Spatial components &amp; boundary history</h3>
        <p className="mt-1 text-xs text-fg-secondary">Components are shown parent-first. Select one to review its boundary versions.</p>
      </div>
      {componentLoading[mpa.id] && <p className="text-sm text-fg-secondary" role="status">Loading backend components…</p>}
      {!componentLoading[mpa.id] && componentErrors[mpa.id] && (
        <InlineAlert tone="danger" role="alert" motion="enter">Components unavailable: {componentErrors[mpa.id]}</InlineAlert>
      )}
      {!componentLoading[mpa.id] && !componentErrors[mpa.id] && components.length === 0 && (
        <p className="text-sm text-fg-secondary">No spatial components returned by the backend.</p>
      )}
      {components.length > 0 && (
        <ul className="space-y-2" aria-label="Spatial components">
          {components.filter((component) => !component.parentComponentId).map((component) =>
            renderComponent(component, 0, new Set()),
          )}
          {components.filter((component) => !visitedComponentIds.has(component.id),
          ).map((component) => (
            <li key={`orphan-${component.id}`} className="rounded-md border border-warning-line bg-warning-bg p-2">
              <p className="text-xs font-semibold text-warning">Orphaned or cyclic component</p>
              <ul>{renderComponent(component, 0, new Set())}</ul>
            </li>
          ))}
        </ul>
      )}
      {selectedComponentId && (
        <div className="space-y-3 border-t border-line pt-4">
          <h4 className="text-sm font-semibold text-fg">Selected component</h4>
          {detailLoading[selectedComponentId] && <p className="text-xs text-fg-secondary" role="status">Loading component details…</p>}
          {detailErrors[selectedComponentId] && <InlineAlert tone="danger" role="alert" motion="enter">Component details unavailable: {detailErrors[selectedComponentId]}</InlineAlert>}
          {componentDetails[selectedComponentId] && (
            <div className="space-y-0.5 text-xs text-fg-secondary">
              {componentDetails[selectedComponentId].zone_name && <p>Zone: {componentDetails[selectedComponentId].zone_name}</p>}
              {componentDetails[selectedComponentId].site_name && <p>Site: {componentDetails[selectedComponentId].site_name}</p>}
              {componentDetails[selectedComponentId].boundary_description && <p>{componentDetails[selectedComponentId].boundary_description}</p>}
              <p>Created: {componentDetails[selectedComponentId].created_at} · Updated: {componentDetails[selectedComponentId].updated_at}</p>
              {componentDetails[selectedComponentId].establishing_ordinance && (
                <p>
                  Establishing ordinance: {componentDetails[selectedComponentId].establishing_ordinance.ordinance_number}
                  {" — "}{componentDetails[selectedComponentId].establishing_ordinance.title}
                </p>
              )}
              {componentDetails[selectedComponentId].retired_at && (
                <p>
                  Retired: {componentDetails[selectedComponentId].retired_at}
                  {componentDetails[selectedComponentId].retirement_reason
                    ? ` · ${componentDetails[selectedComponentId].retirement_reason}`
                    : ""}
                </p>
              )}
            </div>
          )}
          {boundaryLoading[selectedComponentId] && <p className="text-xs text-fg-secondary" role="status">Loading current boundary…</p>}
          {!selectedComponent && !componentLoading[mpa.id] && (
            <p className="text-xs text-warning" role="status">Selected component is not present in the loaded component list.</p>
          )}
          {!boundaryLoading[selectedComponentId] && !boundaryErrors[selectedComponentId] && !selectedCurrentBoundary && selectedComponent?.status === "retired" && (
            <p className="text-xs text-fg-secondary">Current-boundary lookup is not requested for retired components.</p>
          )}
          {!boundaryLoading[selectedComponentId] && !boundaryErrors[selectedComponentId] && !selectedCurrentBoundary && selectedComponent?.status === "active" && (
            <p className="text-xs text-fg-secondary">
              {selectedHistory?.some((version) => version.status === "draft")
                ? "No current authoritative boundary yet. A recorded draft is listed below."
                : "No current authoritative boundary available."}
            </p>
          )}
          {selectedCurrentBoundary && (
            <div className="space-y-1 rounded-md border border-line bg-surface-raised p-3 text-xs text-fg-secondary">
              <p className="font-medium text-fg">Current authoritative boundary <span className="font-mono text-fg-muted">{selectedCurrentBoundary.id}</span></p>
              <LifecycleAndVerification lifecycle="current" verification={selectedCurrentBoundary.verificationStatus} />
              {selectedCurrentBoundary.effectiveDate && <p>Effective: {selectedCurrentBoundary.effectiveDate}</p>}
              <p>{sourceCheckLabel(selectedCurrentBoundary.sourceChecked)}</p>
              <p>Calculated GIS area: {calculatedAreaText(selectedCurrentBoundary)}</p>
              {selectedCurrentBoundary.declaredAreaHa !== undefined && <p>Declared legal area: {declaredAreaText(selectedCurrentBoundary.declaredAreaHa)}</p>}
              {selectedCurrentBoundary.sourceOrdinance && (
                <p>Source ordinance: {selectedCurrentBoundary.sourceOrdinance.number} — {selectedCurrentBoundary.sourceOrdinance.title}</p>
              )}
              {selectedCurrentBoundary.geometry.polygons.length === 0 && (
                <p>No geometry is recorded on this current boundary version.</p>
              )}
            </div>
          )}
          <div className="space-y-2">
            <h5 className="text-xs font-semibold uppercase tracking-wide text-fg-secondary">Boundary versions</h5>
            {historyLoading[selectedComponentId] && <p className="text-xs text-fg-secondary" role="status">Loading boundary history…</p>}
            {historyErrors[selectedComponentId] && <InlineAlert tone="danger" role="alert" motion="enter">Boundary history unavailable: {historyErrors[selectedComponentId]}</InlineAlert>}
            {!historyLoading[selectedComponentId] && !historyErrors[selectedComponentId] && selectedHistory?.length === 0 && (
              <p className="text-xs text-fg-secondary">No boundary-version history available.</p>
            )}
            {selectedHistory && selectedHistory.length > 0 && (
              <ol className="space-y-2">
                {selectedHistory.map((version) => {
                  const secondary = version.status === "historical";
                  // The history list carries no geometry: a calculated area is shown only from a version detail already loaded here
                  // (the current boundary, or the version opened below), so a value is never paired with a version it did not measure.
                  const loadedDetail = selectedCurrentBoundary?.id === version.boundary_version_id
                    ? selectedCurrentBoundary
                    : selectedVersion?.id === version.boundary_version_id ? selectedVersion : undefined;
                  return (
                    <li
                      key={version.boundary_version_id}
                      data-version-status={version.status}
                      className={cn("space-y-1.5 rounded-md border p-2.5 text-xs", secondary ? "border-line text-fg-muted" : "border-line-strong bg-surface-raised text-fg-secondary")}
                    >
                      <LifecycleAndVerification lifecycle={version.status} verification={version.verification_status} />
                      {version.status === "current" && <p className="font-medium text-fg">This is the current boundary.</p>}
                      {version.effective_date && <p>Effective: {version.effective_date}</p>}
                      <p>Calculated GIS area: {loadedDetail ? calculatedAreaText(loadedDetail) : "open version details to load"}</p>
                      {version.declared_area_ha !== null && <p>Declared legal area: {declaredAreaText(version.declared_area_ha)}</p>}
                      <p>{sourceCheckLabel(version.source_checked)}</p>
                      <UnresolvedSpatialSource source={version.coordinate_source} hasGeometry={version.status === "current"} />
                      {version.source_ordinance && (
                        <p>Source ordinance: {version.source_ordinance.ordinance_number} — {version.source_ordinance.title}</p>
                      )}
                      {version.reviewer_name && <p>Reviewed by {version.reviewer_name}{version.reviewed_at ? ` · ${version.reviewed_at}` : ""}</p>}
                      {version.verification_note && <p>Review note: {version.verification_note}</p>}
                      <p>Created: {version.created_at} · Updated: {version.updated_at}</p>
                      <div className="flex flex-wrap items-center gap-x-4">
                        <Button
                          type="button"
                          size="sm"
                          variant="link"
                          className="h-auto px-0 py-1 pointer-coarse:min-h-11"
                          aria-pressed={selectedVersionId === version.boundary_version_id}
                          onClick={() => void showBoundaryVersion(version.boundary_version_id)}
                        >
                          View version details
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
            {selectedVersionId && (
              <div className="space-y-0.5 rounded-md border border-line p-3 text-xs text-fg-secondary" aria-live="polite">
                {versionLoading && <p role="status">Loading selected boundary version…</p>}
                {selectedVersionError && <p className="text-danger" role="alert">{selectedVersionError}</p>}
                {selectedVersion && (
                  <>
                    <p className="font-semibold text-fg">Boundary version {selectedVersion.id} · {boundaryStatusLabel(selectedVersion.status)}</p>
                    <p>Geometry: {selectedVersion.geometry.polygons.length ? `MultiPolygon with ${selectedVersion.geometry.polygons.length} polygon(s)` : "No geometry recorded"}</p>
                    <p>Verification: {verificationLabel(selectedVersion.verificationStatus)}</p>
                    {selectedVersion.effectiveDate && <p>Effective: {selectedVersion.effectiveDate}</p>}
                    <p>Calculated GIS area: {calculatedAreaText(selectedVersion)}</p>
                    {selectedVersion.declaredAreaHa !== undefined && <p>Declared legal area: {declaredAreaText(selectedVersion.declaredAreaHa)}</p>}
                    <p>{sourceCheckLabel(selectedVersion.sourceChecked)}</p>
                    <UnresolvedSpatialSource
                      source={selectedVersion.coordinateSource}
                      hasGeometry={selectedVersion.geometry.polygons.length > 0}
                    />
                    {selectedVersion.sourceOrdinance && (
                      <p>Source ordinance: {selectedVersion.sourceOrdinance.number} — {selectedVersion.sourceOrdinance.title}</p>
                    )}
                    {selectedVersion.verificationReviewedByName && (
                      <p>
                        Reviewed by {selectedVersion.verificationReviewedByName}
                        {selectedVersion.verificationReviewedAt ? ` · ${selectedVersion.verificationReviewedAt}` : ""}
                      </p>
                    )}
                    {selectedVersion.verificationNote && <p>Review note: {selectedVersion.verificationNote}</p>}
                    {selectedVersion.createdAt && <p>Created: {selectedVersion.createdAt}</p>}
                    {selectedVersion.updatedAt && <p>Updated: {selectedVersion.updatedAt}</p>}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
