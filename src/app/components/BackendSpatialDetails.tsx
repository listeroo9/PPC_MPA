import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "./ui/button";
import { useSpatial } from "../contexts/SpatialContext";
import type { MPA, MpaSpatialComponent } from "../data/mockData";
import { boundaryStatusLabel, verificationStatusLabel } from "../lib/boundaryStatusLabels";
import { spatialComponentTypeLabel } from "../lib/spatialComponentTypes";

interface BackendSpatialDetailsProps {
  mpa: MPA;
  selectedComponentId?: string | null;
  onComponentSelect?: (componentId: string) => void;
  onEditDraft?: (boundaryVersionId: string) => void;
  showAdminMapBoundaryStatus?: boolean;
}

function verificationLabel(status: string | null | undefined): string {
  return verificationStatusLabel(status);
}

function sourceCheckLabel(sourceChecked: boolean | null | undefined): string {
  if (sourceChecked === true) return "Source checked";
  if (sourceChecked === false) return "Source not checked";
  return "Source check unknown";
}

export function BackendSpatialDetails({
  mpa,
  selectedComponentId,
  onComponentSelect,
  onEditDraft,
  showAdminMapBoundaryStatus = false,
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
    return (
      <li key={component.id} className="space-y-1">
        <div className="flex items-start gap-2" style={{ paddingLeft: `${depth * 12}px` }}>
          {onComponentSelect ? (
            <Button
              type="button"
              size="sm"
              variant={selectedComponentId === component.id ? "secondary" : "ghost"}
              className="h-auto min-h-8 flex-1 justify-start whitespace-normal px-2 py-1 text-left"
              onClick={() => onComponentSelect(component.id)}
            >
              <span>
                <span className="block font-medium">{component.name || "Unnamed component"}</span>
                <span className="block text-xs text-slate-500">
                  {component.componentType ? spatialComponentTypeLabel(component.componentType) : "Type not specified"} · {component.status || "Lifecycle unknown"}
                </span>
              </span>
            </Button>
          ) : (
            <span className="py-1 text-sm font-medium">{component.name || "Unnamed component"}</span>
          )}
        </div>
        {component.parentComponentId && !componentIds.has(component.parentComponentId) && (
          <p className="pl-2 text-xs text-amber-800" role="status">
            Parent reference is unresolved: {component.parentComponentId}
          </p>
        )}
        {boundaryLoading[component.id] && <p className="pl-2 text-xs text-slate-500" role="status">Loading current boundary…</p>}
        {!boundaryLoading[component.id] && boundaryErrors[component.id] && (
          <p className="pl-2 text-xs text-red-700" role="alert">Current boundary unavailable: {boundaryErrors[component.id]}</p>
        )}
        {!boundaryLoading[component.id] && !boundaryErrors[component.id] && component.status === "active" && !boundary && (
          <p className="pl-2 text-xs text-slate-600">No current boundary available</p>
        )}
        {boundary && (
        <div className="pl-2 text-xs text-slate-600">
          <p>
            Current · {verificationLabel(boundary.verificationStatus)}
            {boundary.declaredAreaHa !== undefined ? ` · Declared area ${boundary.declaredAreaHa} ha` : ""}
          </p>
          {boundary.sourceOrdinance && (
            <p>Source ordinance: {boundary.sourceOrdinance.number} — {boundary.sourceOrdinance.title}</p>
          )}
        </div>
        )}
        {showAdminMapBoundaryStatus && adminMapBoundary && adminMapBoundary.status !== "current" && (
          <div className="pl-2 text-xs text-amber-900">
            <p>Boundary shown on Admin map: {boundaryStatusLabel(adminMapBoundary.status)} (not current)</p>
            {adminMapBoundary.calculatedAreaHa !== undefined && (
              <p>Calculated Recorded Boundary Area: {adminMapBoundary.calculatedAreaHa} ha</p>
            )}
          </div>
        )}
        {!cycle && (childrenByParent.get(component.id) ?? []).length > 0 && (
          <ul className="space-y-1">{(childrenByParent.get(component.id) ?? []).map((child) =>
            renderComponent(child, depth + 1, nextAncestors),
          )}</ul>
        )}
        {cycle && <p className="pl-2 text-xs text-amber-800">Component hierarchy contains a cycle.</p>}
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
    <section className="space-y-3 rounded-md border border-slate-200 p-3" aria-label="Backend spatial data">
      <div>
        <h3 className="text-sm font-semibold">Spatial Components &amp; Boundary History</h3>
        <p className="text-xs text-slate-500">Review each component, its recorded boundary versions, and the current authoritative boundary.</p>
      </div>
      {componentLoading[mpa.id] && <p className="text-sm text-slate-500" role="status">Loading backend components…</p>}
      {!componentLoading[mpa.id] && componentErrors[mpa.id] && (
        <p className="text-sm text-red-700" role="alert">Components unavailable: {componentErrors[mpa.id]}</p>
      )}
      {!componentLoading[mpa.id] && !componentErrors[mpa.id] && components.length === 0 && (
        <p className="text-sm text-slate-600">No spatial components returned by the backend.</p>
      )}
      {components.length > 0 && (
        <ul className="space-y-1">
          {components.filter((component) => !component.parentComponentId).map((component) =>
            renderComponent(component, 0, new Set()),
          )}
          {components.filter((component) => !visitedComponentIds.has(component.id),
          ).map((component) => (
            <li key={`orphan-${component.id}`} className="rounded border border-amber-200 p-2">
              <p className="text-xs font-semibold text-amber-900">Orphaned or cyclic component</p>
              {renderComponent(component, 0, new Set())}
            </li>
          ))}
        </ul>
      )}
      {selectedComponentId && (
        <div className="space-y-2 border-t border-slate-200 pt-3">
          <h4 className="text-sm font-semibold">Selected component</h4>
          {detailLoading[selectedComponentId] && <p className="text-xs text-slate-500" role="status">Loading component details…</p>}
          {detailErrors[selectedComponentId] && <p className="text-xs text-red-700" role="alert">Component details unavailable: {detailErrors[selectedComponentId]}</p>}
          {componentDetails[selectedComponentId] && (
            <div className="text-xs text-slate-600">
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
          {boundaryLoading[selectedComponentId] && <p className="text-xs text-slate-500">Loading current boundary…</p>}
          {!selectedComponent && !componentLoading[mpa.id] && (
            <p className="text-xs text-amber-800" role="status">Selected component is not present in the loaded component list.</p>
          )}
          {!boundaryLoading[selectedComponentId] && !boundaryErrors[selectedComponentId] && !selectedCurrentBoundary && selectedComponent?.status === "retired" && (
            <p className="text-xs text-slate-600">Current-boundary lookup is not requested for retired components.</p>
          )}
          {!boundaryLoading[selectedComponentId] && !boundaryErrors[selectedComponentId] && !selectedCurrentBoundary && selectedComponent?.status === "active" && (
            <p className="text-xs text-slate-600">
              {selectedHistory?.some((version) => version.status === "draft")
                ? "No current authoritative boundary yet. A recorded draft is listed below."
                : "No current authoritative boundary available."}
            </p>
          )}
          {selectedCurrentBoundary && (
            <div className="text-xs text-slate-600">
              <p>Current Authoritative Boundary {selectedCurrentBoundary.id} · {boundaryStatusLabel("current")} · Verification: {verificationLabel(selectedCurrentBoundary.verificationStatus)}</p>
              {selectedCurrentBoundary.effectiveDate && <p>Effective: {selectedCurrentBoundary.effectiveDate}</p>}
              <p>{sourceCheckLabel(selectedCurrentBoundary.sourceChecked)}</p>
              {selectedCurrentBoundary.sourceOrdinance && (
                <p>Source ordinance: {selectedCurrentBoundary.sourceOrdinance.number} — {selectedCurrentBoundary.sourceOrdinance.title}</p>
              )}
              {selectedCurrentBoundary.geometry.polygons.length === 0 && (
                <p>No geometry is recorded on this current boundary version.</p>
              )}
            </div>
          )}
          {historyLoading[selectedComponentId] && <p className="text-xs text-slate-500" role="status">Loading boundary history…</p>}
          {historyErrors[selectedComponentId] && <p className="text-xs text-red-700" role="alert">Boundary history unavailable: {historyErrors[selectedComponentId]}</p>}
          {!historyLoading[selectedComponentId] && !historyErrors[selectedComponentId] && selectedHistory?.length === 0 && (
            <p className="text-xs text-slate-600">No boundary-version history available.</p>
          )}
          {selectedHistory && selectedHistory.length > 0 && (
            <ol className="space-y-2">
              {selectedHistory.map((version) => (
                <li key={version.boundary_version_id} className="rounded bg-slate-50 p-2 text-xs">
                  <p className="font-medium">
                    {boundaryStatusLabel(version.status)} · Verification: {verificationLabel(version.verification_status)}
                  </p>
                  {version.effective_date && <p>Effective: {version.effective_date}</p>}
                  {version.declared_area_ha !== null && <p>Declared area: {version.declared_area_ha} ha</p>}
                  <p>{sourceCheckLabel(version.source_checked)}</p>
                  {version.source_ordinance && (
                    <p>Source ordinance: {version.source_ordinance.ordinance_number} — {version.source_ordinance.title}</p>
                  )}
                  {version.reviewer_name && <p>Reviewed by {version.reviewer_name}{version.reviewed_at ? ` · ${version.reviewed_at}` : ""}</p>}
                  {version.verification_note && <p>Review note: {version.verification_note}</p>}
                  <p>Created: {version.created_at} · Updated: {version.updated_at}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="link"
                    className="h-auto px-0 py-1"
                    aria-pressed={selectedVersionId === version.boundary_version_id}
                    onClick={() => void showBoundaryVersion(version.boundary_version_id)}
                  >
                    View version details
                  </Button>
                  {version.status === "draft" && onEditDraft && (
                    <Button
                      type="button"
                      size="sm"
                      variant="link"
                      className="ml-3 h-auto px-0 py-1"
                      onClick={() => onEditDraft(version.boundary_version_id)}
                    >
                      Submit Boundary for Approval
                    </Button>
                  )}
                </li>
              ))}
            </ol>
          )}
          {selectedVersionId && (
            <div className="rounded border border-slate-200 p-2 text-xs" aria-live="polite">
              {versionLoading && <p role="status">Loading selected boundary version…</p>}
              {selectedVersionError && <p className="text-red-700" role="alert">{selectedVersionError}</p>}
              {selectedVersion && (
                <>
                  <p className="font-semibold">Boundary version {selectedVersion.id} · {selectedVersion.status}</p>
                  <p>Geometry: {selectedVersion.geometry.polygons.length ? `MultiPolygon with ${selectedVersion.geometry.polygons.length} polygon(s)` : "No geometry recorded"}</p>
                  <p>Verification: {verificationLabel(selectedVersion.verificationStatus)}</p>
                  {selectedVersion.effectiveDate && <p>Effective: {selectedVersion.effectiveDate}</p>}
                  {selectedVersion.declaredAreaHa !== undefined && <p>Declared area: {selectedVersion.declaredAreaHa} ha</p>}
                  <p>{sourceCheckLabel(selectedVersion.sourceChecked)}</p>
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
      )}
    </section>
  );
}
