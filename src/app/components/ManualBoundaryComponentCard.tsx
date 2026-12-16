import { UnresolvedSpatialSource } from "./UnresolvedSpatialSource";
import { memo, useState } from "react";
import { Plus, X } from "lucide-react";
import { recordedBoundaryArea, recordedBoundaryVersionForDisplay, type ManualBoundaryComponentDraft, type ManualBoundaryComponentEvaluation } from "../lib/manualMpaSpatial";
import { decimalToDdm, decimalToDms, formatDdm, formatDms, hasManualCoordinateInput, type CoordinateDisplayFormat, type ManualCoordinateFormat, type ProjectedCoordinateSettings } from "../lib/manualCoordinates";
import { formatArea } from "../lib/formatArea";
import { estimateAccuracySuffix } from "../lib/gisArea";
import { boundaryStatusLabel, verificationStatusLabel } from "../lib/boundaryStatusLabels";
import { spatialComponentTypeLabel, SUPPORTED_SPATIAL_COMPONENT_TYPES } from "../lib/spatialComponentTypes.ts";
import { getParentApplyDependency, type ParentBoundaryOption } from "../lib/parentApplyDependency.ts";
import { InlineAlert } from "./ds/InlineAlert";
import { FieldErrorText } from "./ds/Field";
import { invalidControlProps } from "../lib/guidedValidation";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { NativeSelect } from "./ui/native-select";

interface ManualBoundaryComponentCardProps {
  component: ManualBoundaryComponentDraft;
  evaluation: ManualBoundaryComponentEvaluation;
  parentComponents: ParentBoundaryOption[];
  index: number;
  componentCount: number;
  hasChildren: boolean;
  blockingChildNames?: string[];
  revisionOnly?: boolean;
  readOnly?: boolean;
  isAdmin?: boolean;
  allowDirectApply?: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  inputClass: string;
  onChange: (componentId: string, patch: Partial<ManualBoundaryComponentDraft>) => void;
  onCoordinateChange: (componentId: string, rowId: string, field: string, value: string) => void;
  onAddPoint: (componentId: string) => void;
  onRemovePoint: (componentId: string, rowId: string) => void;
  onMove: (componentId: string, direction: "up" | "down") => void;
  onRequestRemove: (componentId: string) => void;
  onEditDraft?: (componentId: string, versionId: string) => void;
  onSubmitDraft?: (componentId: string, versionId: string) => void;
  /** Current user: Staff may edit/submit only drafts they created; Admins may act on any draft. */
  currentUserId?: string;
  onApplyDraft?: (componentId: string, versionId: string) => void;
  /** Inline required-field messages, shown after a blocked save (lib/guidedValidation). */
  nameError?: string;
  typeError?: string;
}

const formatLabels: Record<ManualCoordinateFormat, string> = {
  "geographic-decimal": "Decimal Degrees (DD)",
  "geographic-dms": "Degrees Minutes Seconds (DMS)",
  "geographic-ddm": "Degrees Decimal Minutes (DDM)",
  "projected-xy": "UTM / Projected Coordinates",
  "textual-boundary": "Other / As Written in Source",
};

const displayLabels: Record<CoordinateDisplayFormat, string> = {
  original: "Original",
  decimal: "Decimal Degrees",
  dms: "DMS",
  ddm: "DDM",
  projected: "Source CRS / Projected",
};

export const ManualBoundaryComponentCard = memo(function ManualBoundaryComponentCard({
  component,
  evaluation,
  parentComponents,
  index,
  componentCount,
  hasChildren,
  blockingChildNames = [],
  revisionOnly = false,
  readOnly = false,
  isAdmin = false,
  allowDirectApply = false,
  canMoveUp,
  canMoveDown,
  inputClass,
  nameError,
  typeError,
  onChange,
  onCoordinateChange,
  onAddPoint,
  onRemovePoint,
  onMove,
  onRequestRemove,
  onEditDraft,
  onSubmitDraft,
  currentUserId,
  onApplyDraft,
}: ManualBoundaryComponentCardProps) {
  const { coordinateFormat, coordinateRows, projectedSettings, rawCoordinateText } = component;
  const [coordinateDisplayFormat, setCoordinateDisplayFormat] = useState<CoordinateDisplayFormat>("decimal");
  const availableParents = parentComponents.filter((parent) => parent.id !== component.id);
  const hasEntries = Boolean(rawCoordinateText.trim())
    || Boolean(projectedSettings.datum || projectedSettings.projection || projectedSettings.gridZone || projectedSettings.hemisphere || projectedSettings.epsgCode)
    || coordinateRows.some((row) => hasManualCoordinateInput(row, coordinateFormat));
  const hasBoundaryInput = coordinateFormat === "textual-boundary"
    ? Boolean(rawCoordinateText.trim())
    : coordinateRows.some((row) => hasManualCoordinateInput(row, coordinateFormat));
  const parsed = evaluation.parsed;
  const sourcePoints = parsed.sourcePoints;
  const displayAs = component.displayAs;
  const sourceOnly = evaluation.isSourceOnly;
  const existingTypeIsLegacy = Boolean(component.componentType)
    && !SUPPORTED_SPATIAL_COMPONENT_TYPES.includes(
      component.componentType as typeof SUPPORTED_SPATIAL_COMPONENT_TYPES[number],
    );

  const updateProjected = (field: keyof ProjectedCoordinateSettings, value: string) => {
    onChange(component.id, { projectedSettings: { ...projectedSettings, [field]: value } });
  };

  if (readOnly) {
    const recordedBoundary = component.originalComponent
      ? recordedBoundaryVersionForDisplay(component.originalComponent)
      : undefined;
    const source = recordedBoundary?.coordinateSource
      || component.originalComponent?.coordinateSource
      || component.originalComponent?.compatibility?.inheritedCoordinateSource;
    const hasOriginalCoordinates = Boolean(source?.rawCoordinateText || source?.points.length);
    const hasVerifiedProjectedSource = source?.coordinateSourceType === "projected-xy"
      && source.crsVerification === "verified"
      && source.verification === "verified";
    const coordinates = recordedBoundary?.geometry.polygons.flatMap((polygon) => {
      const ring = polygon.exterior;
      const isClosed = ring.length > 1
        && ring[0][0] === ring[ring.length - 1][0]
        && ring[0][1] === ring[ring.length - 1][1];
      return (isClosed ? ring.slice(0, -1) : ring).map(([longitude, latitude]) => ({
        longitude,
        latitude,
      }));
    }) ?? [];
    const pointCount = source?.points.length || coordinates.length;
    // The recorded boundary's own geometry: passing the component (with its versions) would let the current version's geometry replace it.
    const recordedArea = recordedBoundaryArea(recordedBoundary);
    const verificationLabel = verificationStatusLabel(recordedBoundary?.verificationStatus);
    const statusLabel = recordedBoundary
      ? `${boundaryStatusLabel(recordedBoundary.status)} / ${verificationLabel}`
      : "No recorded boundary";
    const currentBoundary = component.originalComponent?.boundaryVersions
      ?.find((version) => version.status === "current");
    const boundaryVersions = component.originalComponent?.boundaryVersions ?? [];
    const parentDependency = getParentApplyDependency(component.parentComponentId, availableParents);
    const applyBlockedMessageId = `${component.id}-apply-parent-dependency`;

    return (
      <article className="space-y-3 rounded-sm border border-line bg-surface-raised p-3" aria-label={`Boundary component ${index + 1}`}>
        <header className="border-b border-line pb-2">
          <h4 className="text-sm font-bold text-fg">{component.name || component.componentType || `Boundary component ${index + 1}`}</h4>
          {component.componentType && <p className="text-xs text-fg-secondary">{spatialComponentTypeLabel(component.componentType)}</p>}
          {parentDependency && (
            <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-xs text-fg-secondary" aria-label="Parent dependency">
              <dt className="font-semibold">Parent Component</dt>
              <dd>{parentDependency.parentName}</dd>
              <dt className="font-semibold">Parent Boundary</dt>
              <dd>{parentDependency.parentBoundaryStatus}</dd>
            </dl>
          )}
        </header>
        <section aria-label={`Recorded boundary for component ${index + 1}`} className="space-y-1">
          <h5 className="text-xs font-semibold text-fg-secondary">Recorded Boundary</h5>
          <p className="text-xs text-fg-secondary">Status: {statusLabel}</p>
          {recordedBoundary && (
            <p className="text-xs text-fg-secondary">{pointCount} recorded boundary points</p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h5 className="text-xs font-semibold text-fg-secondary">Coordinates</h5>
            <div className="flex items-center gap-2">
              <Label htmlFor={`${component.id}-read-only-display-format`} className="text-xs text-fg-secondary">Display As</Label>
              <Select value={coordinateDisplayFormat} onValueChange={(value) => setCoordinateDisplayFormat(value as CoordinateDisplayFormat)}>
                <SelectTrigger id={`${component.id}-read-only-display-format`} className="h-8 w-36"><SelectValue /></SelectTrigger>
                <SelectContent className="manual-mpa-select-content">
                  <SelectItem value="decimal">DD</SelectItem>
                  <SelectItem value="dms">DMS</SelectItem>
                  <SelectItem value="ddm">DDM</SelectItem>
                  {hasOriginalCoordinates && <SelectItem value="original">Original</SelectItem>}
                  {hasVerifiedProjectedSource && <SelectItem value="projected">UTM / Projected</SelectItem>}
                </SelectContent>
              </Select>
            </div>
          </div>
          {coordinateDisplayFormat === "original" && source?.rawCoordinateText
            ? <p className="whitespace-pre-wrap font-mono text-xs text-fg">{source.rawCoordinateText}</p>
            : coordinates.length > 0 ? coordinates.map((point, pointIndex) => (
            <p key={`${component.id}-${pointIndex}`} className="font-mono text-xs text-fg">
              {coordinateDisplayFormat === "dms"
                ? `${pointIndex + 1}. ${formatDms(decimalToDms(point.latitude, "latitude"))}, ${formatDms(decimalToDms(point.longitude, "longitude"))}`
                : coordinateDisplayFormat === "ddm"
                  ? `${pointIndex + 1}. ${formatDdm(decimalToDdm(point.latitude, "latitude"))}, ${formatDdm(decimalToDdm(point.longitude, "longitude"))}`
                  : coordinateDisplayFormat === "original"
                    ? `${pointIndex + 1}. ${source?.points[pointIndex]?.sourceLatitude || "Not recorded"}, ${source?.points[pointIndex]?.sourceLongitude || "Not recorded"}`
                    : coordinateDisplayFormat === "projected"
                      ? `${pointIndex + 1}. Easting ${source?.points[pointIndex]?.rawX ?? source?.points[pointIndex]?.x ?? "Not recorded"} · Northing ${source?.points[pointIndex]?.rawY ?? source?.points[pointIndex]?.y ?? "Not recorded"}`
                      : `${pointIndex + 1}. ${point.latitude.toFixed(6)}, ${point.longitude.toFixed(6)}`}
            </p>
          )) : <p className="text-sm text-fg-secondary">No recorded boundary coordinates.</p>}
          {coordinates.length === 0 && <UnresolvedSpatialSource source={source} hasGeometry={false} />}
        </section>
        <p className="text-xs text-fg-secondary">
          Current Authoritative Boundary: {currentBoundary
            ? `${boundaryStatusLabel(currentBoundary.status)} / ${verificationStatusLabel(currentBoundary.verificationStatus)}`
            : "Not yet established"}
        </p>
        {boundaryVersions.length > 1 && (
          <div className="text-xs text-fg-secondary">
            <p className="font-semibold">Boundary History</p>
            {boundaryVersions.map((version) => (
              <p key={version.id}>
                {boundaryStatusLabel(version.status)} / {verificationStatusLabel(version.verificationStatus)}
              </p>
            ))}
          </div>
        )}
        <p className="text-xs text-fg-secondary">
          Calculated Recorded Boundary Area: {recordedArea.kind === "calculated" ? `${formatArea(recordedArea.areaHa)} ha` : "Not available"}
        </p>
        {(recordedBoundary?.declaredAreaHa !== undefined || component.declaredAreaHa !== "") && (
          <p className="text-xs text-fg-secondary">Declared Component Area: {recordedBoundary?.declaredAreaHa !== undefined
            ? `${formatArea(recordedBoundary.declaredAreaHa)} ha`
            : `${formatArea(Number(component.declaredAreaHa))} ha`}</p>
        )}
        {recordedBoundary?.status === "draft" && recordedBoundary.id && !isAdmin
          && !(recordedBoundary.createdBy && recordedBoundary.createdBy === currentUserId) && (
          <p className="text-xs text-fg-secondary" role="status">
            Boundary draft by another user. Only its author or an Admin can edit or submit it.
          </p>
        )}
        {recordedBoundary?.status === "draft" && recordedBoundary.id
          && (isAdmin || (Boolean(recordedBoundary.createdBy) && recordedBoundary.createdBy === currentUserId)) && (
          <div className="flex flex-wrap gap-2">
            {onEditDraft && (
              <Button type="button" size="sm" variant="secondary" onClick={() => onEditDraft(component.id, recordedBoundary.id)}>
                {isAdmin ? "Edit Boundary" : "Edit Draft Boundary"}
              </Button>
            )}
            {isAdmin && onApplyDraft && (
              <Button
                type="button"
                size="sm"
                disabled={parentDependency?.blocked}
                aria-describedby={parentDependency?.blocked ? applyBlockedMessageId : undefined}
                onClick={() => onApplyDraft(component.id, recordedBoundary.id)}
              >
                Apply Boundary
              </Button>
            )}
            {!isAdmin && onSubmitDraft && (
              <Button type="button" size="sm" onClick={() => onSubmitDraft(component.id, recordedBoundary.id)}>
                Submit Boundary for Approval
              </Button>
            )}
            {isAdmin && onApplyDraft && parentDependency?.blocked && (
              <p id={applyBlockedMessageId} role="status" className="basis-full text-xs text-warning">
                {parentDependency.message}
              </p>
            )}
          </div>
        )}
      </article>
    );
  }

  return (
    <article className="space-y-3 rounded-sm border border-line bg-surface-raised p-3" aria-label={`Boundary component ${index + 1}`}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
        <div>
          <h4 className="text-sm font-bold text-fg">Component {index + 1}</h4>
          <p className="text-xs text-fg-secondary">Its geometry and source details are saved independently.</p>
        </div>
        {!revisionOnly && <div className="flex items-center gap-1">
          <Button type="button" variant="secondary" size="sm" disabled={!canMoveUp} aria-label={`Move up component ${index + 1}`} onClick={() => onMove(component.id, "up")}>Move up</Button>
          <Button type="button" variant="secondary" size="sm" disabled={!canMoveDown} aria-label={`Move down component ${index + 1}`} onClick={() => onMove(component.id, "down")}>Move down</Button>
          {/* POL-06: a recorded component is retired only through the dedicated lifecycle action (reason, audit, Staff approval); the record
              save never persisted an in-form retirement, nor the removal of a legacy compatibility projection (its geometry stays recorded).
              Only an unsaved new component can be removed from the entry. */}
          {!component.originalComponent && <Button type="button" variant="ghost" size="icon" disabled={componentCount <= 1 || hasChildren} aria-label={`Remove component ${index + 1}`} onClick={() => onRequestRemove(component.id)}><X className="size-4" /></Button>}
        </div>}
      </header>
      {hasChildren && <p className="rounded-sm border border-warning-line bg-warning-bg px-3 py-2 text-xs text-warning">
        Resolve child components before removing this component: {blockingChildNames.join(", ") || "unassign or retire its children"}.
      </p>}
      {component.originalComponent?.compatibility && (
        <p className="rounded-sm border border-warning-line bg-warning-bg px-3 py-2 text-xs text-warning">
          Legacy geometry is shown as one unresolved component{component.originalComponent.compatibility.interpretation === "ambiguous-multiple-rings" ? " with multiple polygon parts" : ""}. It is not migrated until this record is explicitly saved. No component name or parent relationship is inferred.
        </p>
      )}
      {component.coordinatesReconstructed && (
        <p className="rounded-sm border border-warning-line bg-warning-bg px-3 py-2 text-xs text-warning">
          Source coordinate rows were unavailable. Coordinates are reconstructed from stored geometry in decimal degrees, not presented as the original source notation.
        </p>
      )}
      {!revisionOnly && component.originalComponent && (
        <label className="flex items-start gap-2 rounded-sm border border-warning-line bg-warning-bg p-2 text-xs text-warning">
          <Checkbox
            checked={Boolean(component.isCurrentVersionCorrection)}
            onCheckedChange={(checked) => onChange(component.id, { isCurrentVersionCorrection: checked === true })}
            aria-label={`Treat component ${index + 1} spatial edits as a correction`}
          />
          <span>
            Treat coordinate, provenance, or declared-area edits as a data-entry correction to the current version. Use this only to correct an existing entry; legal boundary changes must use Revise Boundary.
          </span>
        </label>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {!revisionOnly && (
          <>
            <div className="space-y-1">
              <Label htmlFor={`${component.id}-name`}>Component Name<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
              <Input id={`${component.id}-name`} required {...invalidControlProps(`${component.id}-name`, nameError)} className={inputClass} value={component.name} onChange={(event) => onChange(component.id, { name: event.target.value })} placeholder="e.g. North reef" />
              <FieldErrorText id={`${component.id}-name`} error={nameError} />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${component.id}-type`}>Component Role / Zone Type<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
              <NativeSelect id={`${component.id}-type`} required value={component.componentType} {...invalidControlProps(`${component.id}-type`, typeError)} onChange={(event) => onChange(component.id, { componentType: event.target.value })} className={`${inputClass} w-full`}>
                {!component.componentType && <option value="">Select a role / zone type</option>}
                {existingTypeIsLegacy && <option value={component.componentType}>{component.componentType} (existing type)</option>}
                {SUPPORTED_SPATIAL_COMPONENT_TYPES.map((type) => <option key={type} value={type}>{spatialComponentTypeLabel(type)}</option>)}
              </NativeSelect>
              <FieldErrorText id={`${component.id}-type`} error={typeError} />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${component.id}-parent`}>Parent Boundary</Label>
              <Select value={component.parentComponentId || "none"} onValueChange={(value) => onChange(component.id, { parentComponentId: value === "none" ? "" : value })}>
                <SelectTrigger id={`${component.id}-parent`} className={inputClass}><SelectValue /></SelectTrigger>
                <SelectContent className="manual-mpa-select-content">
                  <SelectItem value="none">MPA extent / no parent</SelectItem>
                  {availableParents.map((parent) => <SelectItem key={parent.id} value={parent.id}>{parent.name}</SelectItem>)}
                </SelectContent>
              </Select>
              {hasChildren && <p className="text-xs text-fg-secondary">Move or unassign child components before removing this parent.</p>}
            </div>
          </>
        )}
        <div className="space-y-1">
          <Label htmlFor={`${component.id}-format`}>Coordinate format</Label>
          <Select value={coordinateFormat} onValueChange={(value) => onChange(component.id, { coordinateFormat: value as ManualCoordinateFormat, displayAs: "original" })}>
            <SelectTrigger id={`${component.id}-format`} className={inputClass} disabled={hasEntries}><SelectValue /></SelectTrigger>
            <SelectContent className="manual-mpa-select-content">
              {Object.entries(formatLabels).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
            </SelectContent>
          </Select>
          {hasEntries && <p className="text-xs text-fg-secondary">Clear this component's coordinate/source values before changing formats.</p>}
        </div>
        {!revisionOnly && <div className="space-y-1">
          <Label htmlFor={`${component.id}-declared-area`}>Declared Component Area (ha)</Label>
          <Input id={`${component.id}-declared-area`} type="number" min="0" step="0.0001" className={inputClass} value={component.declaredAreaHa} onChange={(event) => onChange(component.id, { declaredAreaHa: event.target.value })} />
        </div>}
      </div>
      {allowDirectApply && (
        <label className="flex items-start gap-2 rounded-sm border border-info-line bg-info-bg p-2 text-xs text-info">
          <Checkbox
            checked={component.applyImmediately === true}
            onCheckedChange={(checked) => onChange(component.id, { applyImmediately: checked === true })}
            aria-label={`Apply ${component.name || "boundary"} as current when saving`}
          />
          <span>Apply Boundary as Current / Verified when saving this MPA. Leave unchecked to save it as a Draft.</span>
        </label>
      )}

      {coordinateFormat === "projected-xy" ? (
        <div className="grid gap-3 rounded-sm border border-line bg-surface p-3 sm:grid-cols-3">
          <div className="space-y-1"><Label htmlFor={`${component.id}-datum`}>Datum</Label><Input id={`${component.id}-datum`} className={inputClass} value={projectedSettings.datum} onChange={(event) => updateProjected("datum", event.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor={`${component.id}-projection`}>Projection / CRS</Label><Input id={`${component.id}-projection`} className={inputClass} value={projectedSettings.projection} onChange={(event) => updateProjected("projection", event.target.value)} placeholder="e.g. UTM" /></div>
          <div className="space-y-1"><Label htmlFor={`${component.id}-zone`}>Grid / zone</Label><Input id={`${component.id}-zone`} className={inputClass} value={projectedSettings.gridZone} onChange={(event) => updateProjected("gridZone", event.target.value)} placeholder="e.g. 51N" /></div>
          <div className="space-y-1"><Label htmlFor={`${component.id}-hemisphere`}>Hemisphere</Label><Select value={projectedSettings.hemisphere} onValueChange={(value) => updateProjected("hemisphere", value)}><SelectTrigger id={`${component.id}-hemisphere`} className={inputClass}><SelectValue placeholder="Select" /></SelectTrigger><SelectContent className="manual-mpa-select-content"><SelectItem value="north">North</SelectItem><SelectItem value="south">South</SelectItem></SelectContent></Select></div>
          <div className="space-y-1"><Label htmlFor={`${component.id}-epsg`}>EPSG code</Label><Input id={`${component.id}-epsg`} className={inputClass} value={projectedSettings.epsgCode} onChange={(event) => updateProjected("epsgCode", event.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor={`${component.id}-units`}>Coordinate units</Label><Select value={projectedSettings.unitsType} onValueChange={(value) => updateProjected("unitsType", value)}><SelectTrigger id={`${component.id}-units`} className={inputClass}><SelectValue /></SelectTrigger><SelectContent className="manual-mpa-select-content"><SelectItem value="unresolved">Select units</SelectItem><SelectItem value="meters">Meters</SelectItem><SelectItem value="feet">Feet</SelectItem></SelectContent></Select></div>
        </div>
      ) : null}
      {coordinateFormat === "textual-boundary" ? (
        <div className="space-y-2 rounded-sm border border-line bg-surface p-3">
          <Label htmlFor={`${component.id}-source-text`}>Raw spatial description / coordinate text</Label>
          <textarea id={`${component.id}-source-text`} rows={3} className="w-full rounded-sm border border-line-strong px-3 py-2 text-sm" value={rawCoordinateText} onChange={(event) => onChange(component.id, { rawCoordinateText: event.target.value })} placeholder="Encode the source boundary description exactly as written." />
          <div className="grid gap-2 sm:grid-cols-3">
            {(["datum", "projection", "gridZone"] as const).map((field) => <Input key={field} aria-label={`${field} source notes`} className={inputClass} value={projectedSettings[field]} onChange={(event) => updateProjected(field, event.target.value)} placeholder={`${field === "gridZone" ? "Grid / zone" : field} notes`} />)}
          </div>
          <p className="text-xs text-warning">This source is preserved but cannot yet be applied to the map.</p>
        </div>
      ) : null}

      {coordinateFormat !== "textual-boundary" && (
        <div className="space-y-2 rounded-sm border border-line bg-surface p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-fg">{coordinateFormat === "projected-xy" ? "Projected source points" : "Boundary points"}</p>
            <Button type="button" variant="secondary" size="sm" onClick={() => onAddPoint(component.id)}><Plus className="mr-1 size-3" />Add row</Button>
          </div>
          {coordinateRows.map((row, rowIndex) => (
            <div key={row.id} className="space-y-2 border-b border-line py-2 last:border-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-fg-secondary">Point {rowIndex + 1}</span>
                <Button type="button" variant="ghost" size="icon" disabled={coordinateRows.length <= 3} aria-label={`Remove point ${rowIndex + 1}`} onClick={() => onRemovePoint(component.id, row.id)}><X className="size-3" /></Button>
              </div>
              {coordinateFormat === "geographic-decimal" && <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1"><Label htmlFor={`${row.id}-latitude`}>Latitude</Label><Input id={`${row.id}-latitude`} aria-label={`Point ${rowIndex + 1} latitude`} className={inputClass} inputMode="decimal" value={row.latitude} onChange={(event) => onCoordinateChange(component.id, row.id, "latitude", event.target.value)} placeholder="Latitude" /></div>
                <div className="space-y-1"><Label htmlFor={`${row.id}-longitude`}>Longitude</Label><Input id={`${row.id}-longitude`} aria-label={`Point ${rowIndex + 1} longitude`} className={inputClass} inputMode="decimal" value={row.longitude} onChange={(event) => onCoordinateChange(component.id, row.id, "longitude", event.target.value)} placeholder="Longitude" /></div>
              </div>}
              {coordinateFormat === "projected-xy" && <div className="grid gap-2 sm:grid-cols-2">
                <Input aria-label={`Point ${rowIndex + 1} easting`} className={inputClass} inputMode="decimal" value={row.easting} onChange={(event) => onCoordinateChange(component.id, row.id, "easting", event.target.value)} placeholder="Easting" />
                <Input aria-label={`Point ${rowIndex + 1} northing`} className={inputClass} inputMode="decimal" value={row.northing} onChange={(event) => onCoordinateChange(component.id, row.id, "northing", event.target.value)} placeholder="Northing" />
              </div>}
              {(coordinateFormat === "geographic-dms" || coordinateFormat === "geographic-ddm") && (["latitude", "longitude"] as const).map((axis) => {
                const isLongitude = axis === "longitude";
                const fieldPrefix = coordinateFormat === "geographic-dms"
                  ? isLongitude ? "longitude" : "latitude"
                  : isLongitude ? "longitudeDdm" : "latitudeDdm";
                const degreeField = `${fieldPrefix}Degrees`;
                const minuteField = `${fieldPrefix}Minutes`;
                const directionField = coordinateFormat === "geographic-dms"
                  ? isLongitude ? "longitudeDirection" : "latitudeDirection"
                  : isLongitude ? "longitudeDdmDirection" : "latitudeDdmDirection";
                const degreeValue = row[degreeField as keyof typeof row] as string;
                const minuteValue = row[minuteField as keyof typeof row] as string;
                const directionValue = row[directionField as keyof typeof row] as string;
                const secondsField = `${fieldPrefix}Seconds`;
                const secondsValue = coordinateFormat === "geographic-dms" ? row[secondsField as keyof typeof row] as string : "";
                const directions = isLongitude ? ["E", "W"] : ["N", "S"];
                return <div key={axis} className="space-y-1">
                  <p className="text-xs font-medium text-fg-secondary">{isLongitude ? "Longitude" : "Latitude"}</p>
                  <div className={`grid ${coordinateFormat === "geographic-dms" ? "grid-cols-4" : "grid-cols-3"} gap-2`}>
                    <Input aria-label={`Point ${rowIndex + 1} ${axis} degrees`} className={inputClass} inputMode="decimal" value={degreeValue} onChange={(event) => onCoordinateChange(component.id, row.id, degreeField, event.target.value)} placeholder="Degrees" />
                    <Input aria-label={`Point ${rowIndex + 1} ${axis} ${coordinateFormat === "geographic-ddm" ? "decimal minutes" : "minutes"}`} className={inputClass} inputMode="decimal" value={minuteValue} onChange={(event) => onCoordinateChange(component.id, row.id, minuteField, event.target.value)} placeholder={coordinateFormat === "geographic-ddm" ? "Decimal minutes" : "Minutes"} />
                    {coordinateFormat === "geographic-dms" && <Input aria-label={`Point ${rowIndex + 1} ${axis} seconds`} className={inputClass} inputMode="decimal" value={secondsValue} onChange={(event) => onCoordinateChange(component.id, row.id, secondsField, event.target.value)} placeholder="Seconds" />}
                    <Select value={directionValue} onValueChange={(value) => onCoordinateChange(component.id, row.id, directionField, value)}><SelectTrigger aria-label={`Point ${rowIndex + 1} ${axis} direction`} className={inputClass}><SelectValue /></SelectTrigger><SelectContent className="manual-mpa-select-content">{directions.map((direction) => <SelectItem key={direction} value={direction}>{direction}</SelectItem>)}</SelectContent></Select>
                  </div>
                </div>;
              })}
            </div>
          ))}
        </div>
      )}

      {evaluation.error && <InlineAlert tone="warning" role="alert" className="py-2">{evaluation.error}</InlineAlert>}
      {parsed.error && hasBoundaryInput && !evaluation.error && !sourceOnly && <InlineAlert tone="warning" role="alert" className="py-2">{parsed.error}</InlineAlert>}
      {(parsed.status === "valid" || sourceOnly) && (
        <div className="grid gap-2 rounded-sm border border-line bg-surface p-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
          <div className="space-y-1"><Label htmlFor={`${component.id}-display-format`}>Display as</Label><Select value={displayAs} onValueChange={(value) => onChange(component.id, { displayAs: value as CoordinateDisplayFormat })}><SelectTrigger id={`${component.id}-display-format`} className={inputClass}><SelectValue /></SelectTrigger><SelectContent className="manual-mpa-select-content">{Object.entries(displayLabels).filter(([value]) => value !== "projected" || coordinateFormat === "projected-xy").map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-1 text-xs text-fg-secondary">
            <p className="font-semibold">{sourceOnly ? "Source coordinates — unresolved" : "WGS84 coordinate display"}</p>
            {coordinateFormat === "textual-boundary" ? <p className="whitespace-pre-wrap">{rawCoordinateText}</p> : sourcePoints.map((point, pointIndex) => {
              const value = displayAs === "original"
                ? coordinateFormat === "projected-xy"
                  ? `Easting ${point.rawX}, Northing ${point.rawY}`
                  : `${point.sourceLongitude}, ${point.sourceLatitude}`
                : displayAs === "projected" && coordinateFormat === "projected-xy"
                  ? `Easting ${point.rawX}, Northing ${point.rawY} (${projectedSettings.epsgCode})`
                  : point.longitude !== undefined && point.latitude !== undefined
                    ? displayAs === "dms"
                      ? `${formatDms(decimalToDms(point.longitude, "longitude"))}, ${formatDms(decimalToDms(point.latitude, "latitude"))}`
                      : displayAs === "ddm"
                        ? `${formatDdm(decimalToDdm(point.longitude, "longitude"))}, ${formatDdm(decimalToDdm(point.latitude, "latitude"))}`
                        : `${point.longitude}, ${point.latitude}`
                    : "Unresolved — cannot display converted coordinates.";
              return <p key={`${component.id}-${pointIndex}`}>Point {point.pointNumber ?? pointIndex + 1}: {value}</p>;
            })}
          </div>
        </div>
      )}
      <p className="rounded-md border border-line bg-surface-raised px-3 py-2 text-sm text-fg-secondary">
        {!evaluation.boundaryArea
          ? "Calculated boundary area: Not available until three valid points are entered"
          : evaluation.boundaryArea.kind === "calculated"
            ? `Calculated boundary area: ${formatArea(evaluation.boundaryArea.areaHa)} ha`
            : evaluation.boundaryArea.kind === "estimate"
              ? `Estimated boundary area (not saved): ${formatArea(evaluation.boundaryArea.areaHa)} ha${estimateAccuracySuffix(evaluation.boundaryArea.accuracy)}`
              : "Calculated boundary area: Not available"}
      </p>
    </article>
  );
});
