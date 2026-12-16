import { useEffect, useRef } from "react";
import type { MPA, MpaSpatialComponent, Ordinance } from "../data/mockData";
import { formatArea } from "../lib/formatArea";
import { componentLabelFromDisplayOrder, getMpaSpatialComponents } from "../lib/mpaSpatialComponents";
import { resolveDisplayedArea } from "../lib/displayedArea";
import { resolvePublishedBoundaryVersion } from "../lib/boundaryPublication";
import { boundaryStatusLabel, verificationStatusLabel } from "../lib/boundaryStatusLabels";
import { spatialComponentTypeLabel } from "../lib/spatialComponentTypes";
import { AccordionContent, AccordionItem, AccordionTrigger } from "./ui/accordion";
import { ComponentTypeMarker } from "./spatial/ComponentTypeMarker";
import type { MapColorMode } from "./spatial/MapColorModeSelector";

interface MpaBoundaryComponentsSectionProps {
  mpa: MPA;
  ordinances: Ordinance[];
  selectedComponentId?: string | null;
  /** Bumped on EVERY boundary click or tap on the map (even on the already selected component), so its card is revealed again. */
  revealRequest?: number;
  onComponentSelect?: (componentId: string) => void;
  authenticatedDetails?: boolean;
  /** The map's active colouring: the component-type colour swatch is shown only when it is what the polygons show. */
  colorMode?: MapColorMode;
}

function ordinanceLabel(ordinances: Ordinance[], ordinanceId?: string): string | undefined {
  if (!ordinanceId) return undefined;
  const ordinance = ordinances.find((item) => item.id === ordinanceId);
  return ordinance ? `${ordinance.number} — ${ordinance.title}${ordinance.isRetired ? " (Retired)" : ""}` : undefined;
}

function componentTitle(component: MpaSpatialComponent): string {
  return component.name?.trim()
    || (component.componentType ? spatialComponentTypeLabel(component.componentType) : "")
    || "Unnamed boundary area";
}

export function MpaBoundaryComponentsSection({
  mpa,
  ordinances,
  selectedComponentId,
  revealRequest = 0,
  onComponentSelect,
  authenticatedDetails = false,
  colorMode,
}: MpaBoundaryComponentsSectionProps) {
  const explicitComponents = mpa.spatialComponents && mpa.spatialComponents.length > 0
    ? getMpaSpatialComponents(mpa)
    : [];
  const activeComponents = explicitComponents.filter((component) => component.status !== "retired");
  const retiredComponents = explicitComponents.filter((component) => component.status === "retired");
  const componentRowsRef = useRef(new Map<string, HTMLButtonElement>());

  // Reveal the selected component's card in the (scrolling) details panel. It runs for a new selection AND for every further boundary click
  // (revealRequest), and tries again after the accordion's expand animation, because a section the visitor collapsed has no rows until it opens.
  useEffect(() => {
    if (!selectedComponentId) return;
    const reveal = () => componentRowsRef.current.get(selectedComponentId)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    const frame = window.requestAnimationFrame(reveal);
    const afterExpand = window.setTimeout(reveal, 380);
    return () => { window.cancelAnimationFrame(frame); window.clearTimeout(afterExpand); };
  }, [selectedComponentId, revealRequest]);

  if (activeComponents.length === 0 && (!authenticatedDetails || retiredComponents.length === 0)) return null;

  return (
    <AccordionItem value="boundary-components" className="border-line-strong">
      <AccordionTrigger className="text-fg hover:text-fg hover:no-underline">Boundary Components</AccordionTrigger>
      <AccordionContent>
        <div className="space-y-2" aria-label="Boundary component list">
          {activeComponents.map((component) => {
            const label = componentLabelFromDisplayOrder(component.displayOrder);
            const currentVersion = component.boundaryVersions?.find((version) => version.status === "current");
            const historicalCount = component.boundaryVersions?.filter((version) => version.status === "historical").length || 0;
            const publishedBoundary = resolvePublishedBoundaryVersion(component);
            const orderedVersions = [...(component.boundaryVersions || [])]
              .sort((left, right) => (left.createdAt || "").localeCompare(right.createdAt || ""));
            const versionLabel = (versionId?: string) => {
              const index = versionId ? orderedVersions.findIndex((version) => version.id === versionId) : -1;
              return index >= 0 ? `Version ${index + 1}` : "Legacy geometry";
            };
            const parent = component.parentComponentId
              ? explicitComponents.find((item) => item.id === component.parentComponentId)
              : undefined;
            const isSelected = selectedComponentId === component.id;
            // The server value measured on exactly the geometry the map draws (keyed to it); never an estimate or a declared value.
            const displayedArea = resolveDisplayedArea(component.geometry, component.gisArea, "saved");
            const areaHa = displayedArea.kind === "calculated" ? displayedArea.areaHa : undefined;
            const declaredAreaHa = component.declaredAreaHa;
            const establishedBy = ordinanceLabel(ordinances, component.sourceOrdinanceId);
            const currentBoundarySource = ordinanceLabel(ordinances, currentVersion?.sourceOrdinanceId);
            const versionHistory = [...(component.boundaryVersions || [])]
              .sort((left, right) => (right.createdAt || "").localeCompare(left.createdAt || ""));

            return (
              <div key={component.id} className="space-y-2">
                <button
                type="button"
                ref={(element) => {
                  if (element) componentRowsRef.current.set(component.id, element);
                  else componentRowsRef.current.delete(component.id);
                }}
                data-component-id={component.id}
                aria-pressed={isSelected}
                onClick={() => onComponentSelect?.(component.id)}
                className={`block w-full rounded-md border p-3 text-left transition-colors ${
 isSelected
 ? "border-brand bg-selected ring-2 ring-brand"
 : "border-line-strong bg-surface hover:border-line-strong"
 }`}
              >
                <span className="flex items-start gap-2">
                  {label && <span className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-surface px-1 text-xs font-bold text-fg">{label}</span>}
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-fg">{componentTitle(component)}</span>
                    {/* The component's OWN stored type (symbol as on the map, colour while the map is coloured by component type); never the whole MPA's classification. */}
                    <span className="mt-0.5 flex items-center gap-1.5 text-xs text-fg-muted" data-component-type={component.componentType ?? ""}>
                      <ComponentTypeMarker componentType={component.componentType} showSwatch={colorMode === "component-type"} />
                      <span className="sr-only">Component type: </span><span>{component.componentType ? spatialComponentTypeLabel(component.componentType) : "Type not recorded"}</span>
                    </span>
                    <span className="mt-1 block text-xs text-fg-secondary">
                      {areaHa !== undefined ? `Calculated area: ${formatArea(areaHa)} ha` : "Calculated area not available"}
                      {declaredAreaHa !== undefined ? ` · Declared: ${formatArea(declaredAreaHa)} ha` : ""}
                    </span>
                    {parent && <span className="mt-1 block text-xs text-fg-muted">Within {componentTitle(parent)}</span>}
                    {establishedBy
                      ? <span className="mt-1 block text-xs text-fg-muted">Established by: {establishedBy}</span>
                      : authenticatedDetails && component.sourceOrdinanceId
                        ? <span className="mt-1 block text-xs text-fg-muted">Establishing ordinance ID: {component.sourceOrdinanceId}</span>
                        : null}
                    {currentVersion?.sourceOrdinanceId
                      ? currentBoundarySource
                        ? <span className="mt-1 block text-xs text-fg-muted">Current boundary source: {currentBoundarySource}</span>
                        : authenticatedDetails
                          ? <span className="mt-1 block text-xs text-fg-muted">Current boundary source ID: {currentVersion.sourceOrdinanceId}</span>
                          : <span className="mt-1 block text-xs text-fg-muted">Current boundary source ordinance recorded</span>
                      : null}
                    <span className="mt-1 block text-xs text-fg-muted">
                      {authenticatedDetails ? "Current operational boundary" : "Current boundary"}{currentVersion?.effectiveDate ? ` · effective ${currentVersion.effectiveDate}` : ""}
                      {authenticatedDetails && historicalCount > 0 ? ` · ${historicalCount} earlier version${historicalCount === 1 ? "" : "s"} retained` : ""}
                    </span>
                    {authenticatedDetails && component.coordinateSource && (
                      <span className="mt-1 block text-xs text-fg-muted">
                        Coordinate source: {component.coordinateSource.coordinateSourceType}
                      </span>
                    )}
                    {authenticatedDetails && (
                      <span className="mt-1 block text-xs text-fg-muted">
                        Boundary verification: {currentVersion
                          ? currentVersion.verificationStatus || "Verification status not recorded (legacy)"
                          : "Unavailable for legacy geometry"}
                        {currentVersion?.verificationReviewedByName ? ` · reviewed by ${currentVersion.verificationReviewedByName}` : ""}
                      </span>
                    )}
                    {authenticatedDetails && currentVersion && publishedBoundary.version?.id !== currentVersion.id && (
                      <span className="mt-1 block text-xs text-warning">
                        Publicly published boundary: {publishedBoundary.geometry
                          ? `${versionLabel(publishedBoundary.version?.id)} — ${publishedBoundary.verificationState === "verified" ? "Verified" : "Verification status not recorded"}`
                          : "No publicly published boundary"}
                      </span>
                    )}
                  </span>
                </span>
                </button>
                {authenticatedDetails && versionHistory.length > 0 && (
                  <details className="rounded border border-line-strong bg-surface p-2">
                    <summary className="cursor-pointer text-xs font-medium text-fg-secondary">Boundary verification history ({versionHistory.length})</summary>
                    <div className="mt-2 space-y-2">
                      {versionHistory.map((version) => {
                        const sourceLabel = ordinanceLabel(ordinances, version.sourceOrdinanceId);
                        return (
                          <div key={version.id} className="rounded border border-line-strong p-2 text-xs text-fg-secondary">
                            <p className="font-medium">
                              {boundaryStatusLabel(version.status)}
                              {" · Verification: "}
                              {version.status === "pending" ? "Awaiting review" : verificationStatusLabel(version.verificationStatus)}
                            </p>
                            {sourceLabel
                              ? <p className="mt-1">Source: {sourceLabel}</p>
                              : version.sourceOrdinanceId
                                ? <p className="mt-1 text-warning">Unresolved source ordinance ID: {version.sourceOrdinanceId}</p>
                                : <p className="mt-1 text-warning">Source ordinance not recorded</p>}
                            {version.effectiveDate && <p className="mt-1">Effective: {version.effectiveDate}</p>}
                            {version.verificationReviewedByName && (
                              <p className="mt-1">
                                Reviewed by {version.verificationReviewedByName}
                                {version.verificationReviewedAt ? ` · ${new Date(version.verificationReviewedAt).toLocaleString()}` : ""}
                              </p>
                            )}
                            {version.verificationNote && <p className="mt-1 break-words">Review note: {version.verificationNote}</p>}
                          </div>
                        );
                      })}
                    </div>
                  </details>
                )}
              </div>
            );
          })}
        </div>
        {authenticatedDetails && retiredComponents.length > 0 && <details className="mt-4 rounded-md border border-warning-line bg-warning-bg p-3">
          <summary className="cursor-pointer text-sm font-medium text-warning">Retired components ({retiredComponents.length})</summary>
          <div className="mt-2 space-y-2" aria-label="Retired boundary components">
            {retiredComponents.map((component) => {
              const lastBoundary = component.boundaryVersions?.find((version) => version.status === "current");
              const historicalCount = component.boundaryVersions?.filter((version) => version.status === "historical").length || 0;
              const versions = [...(component.boundaryVersions || [])]
                .sort((left, right) => (right.createdAt || "").localeCompare(left.createdAt || ""));
              const establishedBy = ordinanceLabel(ordinances, component.sourceOrdinanceId);
              return <div key={component.id} className="rounded-md border border-warning-line bg-surface p-3 text-sm text-fg-secondary">
                <p className="font-medium">{componentTitle(component)} <span className="text-xs text-warning">Retired</span></p>
                <p className="mt-1 text-xs text-fg-muted">
                  Last recorded boundary{lastBoundary?.effectiveDate ? ` · effective ${lastBoundary.effectiveDate}` : ""}
                  {historicalCount ? ` · ${historicalCount} earlier version${historicalCount === 1 ? "" : "s"} retained` : ""}
                </p>
                {establishedBy && <p className="mt-1 text-xs text-fg-muted">Established by: {establishedBy}</p>}
                {authenticatedDetails && lastBoundary?.sourceOrdinanceId && <p className="mt-1 text-xs text-fg-muted">Last boundary source ordinance ID: {lastBoundary.sourceOrdinanceId}</p>}
                {authenticatedDetails && component.coordinateSource && <p className="mt-1 text-xs text-fg-muted">Last coordinate source: {component.coordinateSource.coordinateSourceType}</p>}
                {authenticatedDetails && versions.length > 0 && (
                  <details className="mt-2 rounded border border-warning-line p-2">
                    <summary className="cursor-pointer text-xs">Verification history ({versions.length})</summary>
                    <div className="mt-2 space-y-2">
                      {versions.map((version) => (
                        <div key={version.id} className="rounded border border-warning-line p-2 text-xs">
                          <p className="font-medium">{boundaryStatusLabel(version.status)} · Verification: {version.status === "pending" ? "Awaiting review" : verificationStatusLabel(version.verificationStatus)}</p>
                          {version.verificationReviewedByName && <p className="mt-1">Reviewed by {version.verificationReviewedByName}{version.verificationReviewedAt ? ` · ${new Date(version.verificationReviewedAt).toLocaleString()}` : ""}</p>}
                          {version.verificationNote && <p className="mt-1 break-words">Review note: {version.verificationNote}</p>}
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </div>;
            })}
          </div>
        </details>}
      </AccordionContent>
    </AccordionItem>
  );
}
