import { useEffect, useRef } from "react";
import type { MPA, MpaSpatialComponent, Ordinance } from "../data/mockData";
import { formatArea } from "../lib/formatArea";
import { componentLabelFromDisplayOrder, getMpaSpatialComponents } from "../lib/mpaSpatialComponents";
import { resolvePublishedBoundaryVersion } from "../lib/boundaryPublication";
import { boundaryStatusLabel, verificationStatusLabel } from "../lib/boundaryStatusLabels";
import { spatialComponentTypeLabel } from "../lib/spatialComponentTypes";
import { AccordionContent, AccordionItem, AccordionTrigger } from "./ui/accordion";

interface MpaBoundaryComponentsSectionProps {
  mpa: MPA;
  ordinances: Ordinance[];
  selectedComponentId?: string | null;
  onComponentSelect?: (componentId: string) => void;
  authenticatedDetails?: boolean;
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
  onComponentSelect,
  authenticatedDetails = false,
}: MpaBoundaryComponentsSectionProps) {
  const explicitComponents = mpa.spatialComponents && mpa.spatialComponents.length > 0
    ? getMpaSpatialComponents(mpa)
    : [];
  const activeComponents = explicitComponents.filter((component) => component.status !== "retired");
  const retiredComponents = explicitComponents.filter((component) => component.status === "retired");
  const componentRowsRef = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    if (!selectedComponentId) return;
    const row = componentRowsRef.current.get(selectedComponentId);
    if (!row) return;
    const frame = window.requestAnimationFrame(() => row.scrollIntoView({ behavior: "smooth", block: "nearest" }));
    return () => window.cancelAnimationFrame(frame);
  }, [selectedComponentId]);

  if (activeComponents.length === 0 && (!authenticatedDetails || retiredComponents.length === 0)) return null;

  return (
    <AccordionItem value="boundary-components" className="border-slate-700">
      <AccordionTrigger className="text-slate-100 hover:text-white hover:no-underline">Boundary Components</AccordionTrigger>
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
            const areaHa = component.calculatedAreaHa;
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
                    ? "border-teal-400 bg-teal-950/70 ring-2 ring-teal-400/70"
                    : "border-slate-700 bg-slate-900 hover:border-slate-500"
                }`}
              >
                <span className="flex items-start gap-2">
                  {label && <span className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-slate-700 px-1 text-xs font-bold text-white">{label}</span>}
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-white">{componentTitle(component)}</span>
                    {component.componentType && <span className="mt-0.5 block text-xs text-slate-400">{spatialComponentTypeLabel(component.componentType)}</span>}
                    <span className="mt-1 block text-xs text-slate-300">
                      {areaHa !== undefined ? `Calculated area: ${formatArea(areaHa)} ha` : "Calculated area not available"}
                      {declaredAreaHa !== undefined ? ` · Declared: ${formatArea(declaredAreaHa)} ha` : ""}
                    </span>
                    {parent && <span className="mt-1 block text-xs text-slate-400">Within {componentTitle(parent)}</span>}
                    {establishedBy
                      ? <span className="mt-1 block text-xs text-slate-400">Established by: {establishedBy}</span>
                      : authenticatedDetails && component.sourceOrdinanceId
                        ? <span className="mt-1 block text-xs text-slate-400">Establishing ordinance ID: {component.sourceOrdinanceId}</span>
                        : null}
                    {currentVersion?.sourceOrdinanceId
                      ? currentBoundarySource
                        ? <span className="mt-1 block text-xs text-slate-400">Current boundary source: {currentBoundarySource}</span>
                        : authenticatedDetails
                          ? <span className="mt-1 block text-xs text-slate-400">Current boundary source ID: {currentVersion.sourceOrdinanceId}</span>
                          : <span className="mt-1 block text-xs text-slate-400">Current boundary source ordinance recorded</span>
                      : null}
                    <span className="mt-1 block text-xs text-slate-400">
                      {authenticatedDetails ? "Current operational boundary" : "Current boundary"}{currentVersion?.effectiveDate ? ` · effective ${currentVersion.effectiveDate}` : ""}
                      {authenticatedDetails && historicalCount > 0 ? ` · ${historicalCount} earlier version${historicalCount === 1 ? "" : "s"} retained` : ""}
                    </span>
                    {authenticatedDetails && component.coordinateSource && (
                      <span className="mt-1 block text-xs text-slate-400">
                        Coordinate source: {component.coordinateSource.coordinateSourceType}
                      </span>
                    )}
                    {authenticatedDetails && (
                      <span className="mt-1 block text-xs text-slate-400">
                        Boundary verification: {currentVersion
                          ? currentVersion.verificationStatus || "Verification status not recorded (legacy)"
                          : "Unavailable for legacy geometry"}
                        {currentVersion?.verificationReviewedByName ? ` · reviewed by ${currentVersion.verificationReviewedByName}` : ""}
                      </span>
                    )}
                    {authenticatedDetails && currentVersion && publishedBoundary.version?.id !== currentVersion.id && (
                      <span className="mt-1 block text-xs text-amber-200">
                        Publicly published boundary: {publishedBoundary.geometry
                          ? `${versionLabel(publishedBoundary.version?.id)} — ${publishedBoundary.verificationState === "verified" ? "Verified" : "Verification status not recorded"}`
                          : "No publicly published boundary"}
                      </span>
                    )}
                  </span>
                </span>
                </button>
                {authenticatedDetails && versionHistory.length > 0 && (
                  <details className="rounded border border-slate-700 bg-slate-950/70 p-2">
                    <summary className="cursor-pointer text-xs font-medium text-slate-300">Boundary verification history ({versionHistory.length})</summary>
                    <div className="mt-2 space-y-2">
                      {versionHistory.map((version) => {
                        const sourceLabel = ordinanceLabel(ordinances, version.sourceOrdinanceId);
                        return (
                          <div key={version.id} className="rounded border border-slate-800 p-2 text-xs text-slate-300">
                            <p className="font-medium">
                              {boundaryStatusLabel(version.status)}
                              {" · Verification: "}
                              {version.status === "pending" ? "Awaiting review" : verificationStatusLabel(version.verificationStatus)}
                            </p>
                            {sourceLabel
                              ? <p className="mt-1">Source: {sourceLabel}</p>
                              : version.sourceOrdinanceId
                                ? <p className="mt-1 text-amber-300">Unresolved source ordinance ID: {version.sourceOrdinanceId}</p>
                                : <p className="mt-1 text-amber-300">Source ordinance not recorded</p>}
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
        {authenticatedDetails && retiredComponents.length > 0 && <details className="mt-4 rounded-md border border-amber-800/60 bg-amber-950/20 p-3">
          <summary className="cursor-pointer text-sm font-medium text-amber-200">Retired components ({retiredComponents.length})</summary>
          <div className="mt-2 space-y-2" aria-label="Retired boundary components">
            {retiredComponents.map((component) => {
              const lastBoundary = component.boundaryVersions?.find((version) => version.status === "current");
              const historicalCount = component.boundaryVersions?.filter((version) => version.status === "historical").length || 0;
              const versions = [...(component.boundaryVersions || [])]
                .sort((left, right) => (right.createdAt || "").localeCompare(left.createdAt || ""));
              const establishedBy = ordinanceLabel(ordinances, component.sourceOrdinanceId);
              return <div key={component.id} className="rounded-md border border-amber-900/60 bg-slate-950/60 p-3 text-sm text-slate-200">
                <p className="font-medium">{componentTitle(component)} <span className="text-xs text-amber-300">Retired</span></p>
                <p className="mt-1 text-xs text-slate-400">
                  Last recorded boundary{lastBoundary?.effectiveDate ? ` · effective ${lastBoundary.effectiveDate}` : ""}
                  {historicalCount ? ` · ${historicalCount} earlier version${historicalCount === 1 ? "" : "s"} retained` : ""}
                </p>
                {establishedBy && <p className="mt-1 text-xs text-slate-400">Established by: {establishedBy}</p>}
                {authenticatedDetails && lastBoundary?.sourceOrdinanceId && <p className="mt-1 text-xs text-slate-400">Last boundary source ordinance ID: {lastBoundary.sourceOrdinanceId}</p>}
                {authenticatedDetails && component.coordinateSource && <p className="mt-1 text-xs text-slate-400">Last coordinate source: {component.coordinateSource.coordinateSourceType}</p>}
                {authenticatedDetails && versions.length > 0 && (
                  <details className="mt-2 rounded border border-amber-900/60 p-2">
                    <summary className="cursor-pointer text-xs">Verification history ({versions.length})</summary>
                    <div className="mt-2 space-y-2">
                      {versions.map((version) => (
                        <div key={version.id} className="rounded border border-amber-900/40 p-2 text-xs">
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
