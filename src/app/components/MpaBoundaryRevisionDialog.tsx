import { useEffect, useMemo, useState } from "react";
import type { MPA, MpaSpatialComponent, Ordinance } from "../data/mockData";
import type { UserRole } from "../contexts/AuthContext";
import { normalizeOrdinance } from "../data/mockData";
import { buildMpaSpatialComponent, createManualCoordinateRow, evaluateManualBoundaryComponent, hydrateManualBoundaryComponentDrafts, type ManualBoundaryComponentDraft } from "../lib/manualMpaSpatial";
import type { BoundaryRevisionInput } from "../lib/mpaBoundaryVersions";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { ManualBoundaryComponentCard } from "./ManualBoundaryComponentCard";

interface MpaBoundaryRevisionDialogProps {
  open: boolean;
  mpa: MPA;
  component: MpaSpatialComponent;
  isStaff: boolean;
  actorId?: string;
  role: UserRole;
  calculateArea: (coordinates: [number, number][]) => number;
  onCancel: () => void;
  onSave: (revision: BoundaryRevisionInput) => void;
}

function linkedOrdinances(mpaId: string): Ordinance[] {
  const raw = localStorage.getItem("mpa_ordinances");
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("The ordinance registry has an invalid format.");
  return parsed.map(normalizeOrdinance).filter((ordinance) => ordinance.mpaId === mpaId);
}

export function MpaBoundaryRevisionDialog({
  open,
  mpa,
  component,
  isStaff,
  actorId,
  role,
  calculateArea,
  onCancel,
  onSave,
}: MpaBoundaryRevisionDialogProps) {
  const [draft, setDraft] = useState<ManualBoundaryComponentDraft>(() =>
    hydrateManualBoundaryComponentDrafts({
      ...mpa,
      spatialComponents: [component],
    })[0],
  );
  const [ordinances, setOrdinances] = useState<Ordinance[]>([]);
  const [sourceOrdinanceId, setSourceOrdinanceId] = useState("");
  const [effectiveDate, setEffectiveDate] = useState("");
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    if (!open) return;
    try {
      setOrdinances(linkedOrdinances(mpa.id));
      setLoadError("");
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Unable to load the ordinance registry.");
    }
    setDraft(hydrateManualBoundaryComponentDrafts({
      ...mpa,
      spatialComponents: [component],
    })[0]);
    setSourceOrdinanceId("");
    setEffectiveDate("");
  }, [open, mpa, component]);

  const evaluation = useMemo(
    () => evaluateManualBoundaryComponent(draft, calculateArea, { allowGeometryChanges: true }),
    [draft, calculateArea],
  );
  const updateDraft = (componentId: string, patch: Partial<ManualBoundaryComponentDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
  };
  const updateCoordinate = (_componentId: string, rowId: string, field: string, value: string) => {
    setDraft((current) => ({
      ...current,
      coordinateRows: current.coordinateRows.map((row) => row.id === rowId
        ? { ...row, [field]: value }
        : row),
    }));
  };
  const addPoint = () => setDraft((current) => ({
    ...current,
    coordinateRows: [...current.coordinateRows, createManualCoordinateRow()],
  }));
  const removePoint = (_componentId: string, rowId: string) => setDraft((current) => ({
    ...current,
    coordinateRows: current.coordinateRows.length > 3
      ? current.coordinateRows.filter((row) => row.id !== rowId)
      : current.coordinateRows,
  }));
  const hasValidGeometry = evaluation.parsed.status === "valid"
    && evaluation.parsed.coordinates.length >= 3
    && !evaluation.error;

  const save = () => {
    if (!hasValidGeometry || !sourceOrdinanceId || !effectiveDate) return;
    const revisedComponent = buildMpaSpatialComponent(evaluation, mpa.id);
    onSave({
      geometry: revisedComponent.geometry,
      coordinateSource: revisedComponent.coordinateSource,
      calculatedAreaHa: revisedComponent.calculatedAreaHa,
      sourceOrdinanceId,
      effectiveDate,
      verificationStatus: "unreviewed",
      createdBy: actorId || role,
    });
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onCancel(); }}>
      <DialogContent className="max-h-[90vh] w-[96vw] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Revise Boundary — {component.name || "Spatial component"}</DialogTitle>
          <DialogDescription>
            This creates a separate boundary version. The current version remains active until an Admin approves a Staff request.
          </DialogDescription>
        </DialogHeader>
        {loadError && <p role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">{loadError}</p>}
        {!loadError && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="revision-ordinance">Supporting ordinance *</Label>
                <Select value={sourceOrdinanceId} onValueChange={setSourceOrdinanceId}>
                  <SelectTrigger id="revision-ordinance"><SelectValue placeholder="Select ordinance" /></SelectTrigger>
                  <SelectContent>
                    {ordinances.map((ordinance) => (
                      <SelectItem key={ordinance.id} value={ordinance.id}>
                        {ordinance.number} — {ordinance.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {ordinances.length === 0 && <p className="text-xs text-amber-800">No registered ordinance is linked to this MPA. Add or associate the legal instrument before revising the boundary.</p>}
              </div>
              <div className="space-y-1">
                <Label htmlFor="revision-effective-date">Effective date *</Label>
                <Input id="revision-effective-date" type="date" value={effectiveDate} onChange={(event) => setEffectiveDate(event.target.value)} />
              </div>
            </div>
            <ManualBoundaryComponentCard
              component={draft}
              evaluation={evaluation}
              parentComponents={[]}
              index={0}
              componentCount={1}
              hasChildren={false}
              revisionOnly
              canMoveUp={false}
              canMoveDown={false}
              inputClass="manual-mpa-input"
              onChange={updateDraft}
              onCoordinateChange={updateCoordinate}
              onAddPoint={addPoint}
              onRemovePoint={removePoint}
              onMove={() => {}}
              onRequestRemove={() => {}}
            />
          </>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
          <Button type="button" disabled={Boolean(loadError) || !hasValidGeometry || !sourceOrdinanceId || !effectiveDate} onClick={save}>
            {isStaff ? "Submit Revision for Approval" : "Publish Boundary Revision"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
