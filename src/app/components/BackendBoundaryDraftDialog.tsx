import { useEffect, useMemo, useState } from "react";
import { listOrdinances, type OrdinanceSummary } from "../api/ordinances.ts";
import {
  mapMpaGeometryToGeoJson,
  parseGeoJsonGeometry,
  type BoundaryDraftInput,
} from "../api/spatial.ts";
import type { MPA, MpaBoundaryVersion, MpaSpatialComponent } from "../data/mockData";
import { getApiErrorMessage } from "../api/errors.ts";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";

interface BackendBoundaryDraftDialogProps {
  open: boolean;
  mpa: MPA;
  component: MpaSpatialComponent;
  currentBoundary: MpaBoundaryVersion | null;
  draft: MpaBoundaryVersion | null;
  onOpenChange: (open: boolean) => void;
  onSave: (input: BoundaryDraftInput, draftId?: string) => Promise<MpaBoundaryVersion>;
  onSubmit: (draftId: string) => Promise<void>;
  onDraftSaved: (draft: MpaBoundaryVersion) => void;
}

function geometryText(version: MpaBoundaryVersion | null): string {
  if (!version || version.geometry.polygons.length === 0) return "";
  return JSON.stringify(mapMpaGeometryToGeoJson(version.geometry), null, 2);
}

export function BackendBoundaryDraftDialog({
  open,
  mpa,
  component,
  currentBoundary,
  draft,
  onOpenChange,
  onSave,
  onSubmit,
  onDraftSaved,
}: BackendBoundaryDraftDialogProps) {
  const [geometry, setGeometry] = useState("");
  const [sourceOrdinanceId, setSourceOrdinanceId] = useState("");
  const [effectiveDate, setEffectiveDate] = useState("");
  const [declaredAreaHa, setDeclaredAreaHa] = useState("");
  const [ordinances, setOrdinances] = useState<OrdinanceSummary[]>([]);
  const [ordinanceError, setOrdinanceError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [dirty, setDirty] = useState(false);

  const sourceOrdinanceOptions = useMemo(() => {
    if (!draft?.sourceOrdinanceId || ordinances.some((item) => item.id === draft.sourceOrdinanceId)) {
      return ordinances;
    }
    return [
      {
        id: draft.sourceOrdinanceId,
        number: draft.sourceOrdinance?.number ?? draft.sourceOrdinanceId,
        title: draft.sourceOrdinance?.title ?? "Existing source ordinance",
        issuingBody: "",
        legalStatus: "active" as const,
        lifecycleStatus: "active" as const,
        dateEnacted: null,
        effectivityDate: null,
      },
      ...ordinances,
    ];
  }, [draft, ordinances]);

  useEffect(() => {
    if (!open) return;
    const seedVersion = draft ?? currentBoundary;
    setGeometry(geometryText(seedVersion));
    setSourceOrdinanceId(draft?.sourceOrdinanceId ?? "");
    setEffectiveDate(draft?.effectiveDate ?? "");
    setDeclaredAreaHa(draft?.declaredAreaHa === undefined ? "" : String(draft.declaredAreaHa));
    setError(null);
    setDirty(false);
    setOrdinanceError(null);
    setOrdinances([]);
    const controller = new AbortController();
    void listOrdinances({ mpa_id: mpa.id, lifecycle_status: "active" }, controller.signal)
      .then((response) => setOrdinances(response.results))
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setOrdinanceError(getApiErrorMessage(cause));
      });
    return () => controller.abort();
  }, [component.id, currentBoundary, draft, mpa.id, open]);

  const change = (setter: (value: string) => void) => (value: string) => {
    setter(value);
    setDirty(true);
    setError(null);
  };

  const handleSave = async () => {
    setError(null);
    try {
      const parsedGeometry = parseGeoJsonGeometry(JSON.parse(geometry));
      const payload: BoundaryDraftInput = {
        geometry: parsedGeometry,
        sourceOrdinanceId: sourceOrdinanceId || null,
        effectiveDate: effectiveDate || null,
        declaredAreaHa: declaredAreaHa || null,
      };
      setSaving(true);
      const saved = await onSave(payload, draft?.id);
      onDraftSaved(saved);
      setDirty(false);
    } catch (cause) {
      setError(getApiErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async () => {
    if (!draft || dirty) return;
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit(draft.id);
      onOpenChange(false);
    } catch (cause) {
      setError(getApiErrorMessage(cause));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{draft ? "Edit boundary draft" : "Propose boundary revision"}</DialogTitle>
          <DialogDescription>
            {mpa.name} · {component.name || "Unnamed component"}. Geometry is stored as GeoJSON in longitude, latitude order; polygon parts and holes are preserved.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="boundary-draft-geometry">GeoJSON Polygon or MultiPolygon</Label>
            <Textarea
              id="boundary-draft-geometry"
              value={geometry}
              onChange={(event) => change(setGeometry)(event.target.value)}
              className="min-h-64 font-mono text-xs"
              placeholder={'{"type":"MultiPolygon","coordinates":[[[[121,9],[122,9],[122,10],[121,9]]]]}'}
              aria-describedby="boundary-geometry-help"
            />
            <p id="boundary-geometry-help" className="text-xs text-muted-foreground">
              A Polygon is stored as a single-polygon MultiPolygon. Rings and interior holes are retained.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="boundary-draft-source">Source ordinance (optional)</Label>
              <select
                id="boundary-draft-source"
                value={sourceOrdinanceId}
                onChange={(event) => change(setSourceOrdinanceId)(event.target.value)}
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="">No source ordinance</option>
                {sourceOrdinanceOptions.map((ordinance) => (
                  <option key={ordinance.id} value={ordinance.id}>
                    {ordinance.number} — {ordinance.title}
                  </option>
                ))}
              </select>
              {ordinanceError && (
                <p className="text-xs text-destructive" role="alert">
                  Ordinances could not be loaded: {ordinanceError}. A source ordinance may be left blank.
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="boundary-draft-effective-date">Effective date (optional)</Label>
              <Input
                id="boundary-draft-effective-date"
                type="date"
                value={effectiveDate}
                onChange={(event) => change(setEffectiveDate)(event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="boundary-draft-declared-area">Declared area (hectares, optional)</Label>
              <Input
                id="boundary-draft-declared-area"
                inputMode="decimal"
                value={declaredAreaHa}
                onChange={(event) => change(setDeclaredAreaHa)(event.target.value)}
                placeholder="e.g. 12.5000"
              />
              <p className="text-xs text-muted-foreground">This is declared metadata, not GIS-calculated area.</p>
            </div>
          </div>
          {draft && <p className="text-xs text-muted-foreground">Draft ID: {draft.id}</p>}
          {dirty && draft && <p className="text-xs text-amber-700" role="status">Save changes before submitting for approval.</p>}
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        </div>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving || submitting}>
            Close
          </Button>
          <Button type="button" variant="outline" onClick={() => void handleSave()} disabled={saving || submitting || !geometry.trim()}>
            {saving ? "Saving…" : "Save Draft"}
          </Button>
          <Button type="button" onClick={() => void handleSubmit()} disabled={!draft || dirty || saving || submitting}>
            {submitting ? "Submitting…" : "Submit for Approval"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
