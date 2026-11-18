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
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { InlineAlert } from "./ds/InlineAlert";
import { StatusBadge } from "./ds/StatusBadge";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { UnresolvedSpatialSource } from "./UnresolvedSpatialSource";

interface BackendBoundaryDraftDialogProps {
  open: boolean;
  mpa: MPA;
  component: MpaSpatialComponent;
  currentBoundary: MpaBoundaryVersion | null;
  draft: MpaBoundaryVersion | null;
  canApply?: boolean;
  /** Parent-first prerequisite: when set, Apply Boundary is unavailable and this explains why. */
  applyBlockedReason?: string;
  onOpenChange: (open: boolean) => void;
  onSave: (input: BoundaryDraftInput, draftId?: string) => Promise<MpaBoundaryVersion>;
  onSubmit: (draftId: string) => Promise<void>;
  onApply?: (input: BoundaryDraftInput, draftId?: string) => Promise<MpaBoundaryVersion>;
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
  canApply = false,
  applyBlockedReason,
  onOpenChange,
  onSave,
  onSubmit,
  onApply,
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
  const [applying, setApplying] = useState(false);
  const [dirty, setDirty] = useState(false);

  const hasNoPolygon = Boolean(draft) && draft!.geometry.polygons.length === 0;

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
    setSourceOrdinanceId(draft?.sourceOrdinanceId ?? currentBoundary?.sourceOrdinanceId ?? "");
    setEffectiveDate(draft?.effectiveDate ?? currentBoundary?.effectiveDate ?? "");
    const declaredArea = draft?.declaredAreaHa ?? currentBoundary?.declaredAreaHa;
    setDeclaredAreaHa(declaredArea === undefined ? "" : String(declaredArea));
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
        coordinateSource: draft?.coordinateSource ?? currentBoundary?.coordinateSource ?? null,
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

  const handleApply = async () => {
    if (!canApply || !onApply || applyBlockedReason) return;
    setError(null);
    setApplying(true);
    try {
      const parsedGeometry = parseGeoJsonGeometry(JSON.parse(geometry));
      const payload: BoundaryDraftInput = {
        geometry: parsedGeometry,
        sourceOrdinanceId: sourceOrdinanceId || null,
        effectiveDate: effectiveDate || null,
        declaredAreaHa: declaredAreaHa || null,
        coordinateSource: draft?.coordinateSource ?? currentBoundary?.coordinateSource ?? null,
      };
      const applied = await onApply(payload, draft?.id);
      onDraftSaved(applied);
      onOpenChange(false);
    } catch (cause) {
      setError(getApiErrorMessage(cause));
    } finally {
      setApplying(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        overlayClassName="!z-[2100] bg-scrim"
        className="!z-[2110] sm:max-w-3xl"
      >
        <DialogHeader className="text-left">
          <DialogTitle>
            {draft
              ? canApply ? "Edit boundary" : "Edit boundary draft"
              : canApply ? "Create boundary" : "Propose boundary revision"}
          </DialogTitle>
          <DialogDescription>
            {mpa.name} · {component.name || "Unnamed component"}. Geometry is stored as GeoJSON in longitude, latitude order; polygon parts and holes are preserved.
            {canApply && " Apply Boundary makes this geometry Current / Verified immediately without creating an approval request."}
          </DialogDescription>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status="draft" label={draft ? "Editing a saved draft" : "New draft, not saved yet"} />
            <span className="text-xs text-fg-secondary">{canApply ? "Admin: Save Draft, or Apply Boundary." : "Staff: Save Draft, then Submit for Approval."}</span>
          </div>
        </DialogHeader>
        <DialogBody className="space-y-4">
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
          {draft && hasNoPolygon && (
            <div className="space-y-2">
              <UnresolvedSpatialSource source={draft.coordinateSource} hasGeometry={false} />
              <p id="boundary-source-only-note" className="text-xs text-warning" role="note">
                This draft has no polygon. {canApply ? "Apply Boundary" : "Submit for Approval"} becomes available only after a valid GeoJSON Polygon or MultiPolygon is entered and saved. The preserved source above is never converted automatically.
              </p>
            </div>
          )}
          {draft && <p className="text-xs text-muted-foreground">Draft ID: {draft.id}</p>}
          {dirty && draft && <p className="text-xs text-warning" role="status">Save changes before submitting for approval.</p>}
          {canApply && applyBlockedReason && (
            <p id="boundary-apply-blocked-reason" className="text-xs text-warning" role="status">
              {applyBlockedReason} You can still Save Draft.
            </p>
          )}
          {error && <InlineAlert tone="danger" role="alert" motion="enter">{error}</InlineAlert>}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={saving || submitting || applying}>
            Close
          </Button>
          <Button type="button" variant="secondary" onClick={() => void handleSave()} disabled={saving || submitting || applying || !geometry.trim()}>
            {saving ? "Saving…" : "Save Draft"}
          </Button>
          {canApply ? (
            <Button
              type="button"
              onClick={() => void handleApply()}
              disabled={saving || submitting || applying || !geometry.trim() || Boolean(applyBlockedReason)}
              aria-describedby={applyBlockedReason ? "boundary-apply-blocked-reason" : undefined}
            >
              {applying ? "Applying…" : "Apply Boundary"}
            </Button>
          ) : (
            <Button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={!draft || dirty || hasNoPolygon || saving || submitting || applying}
              aria-describedby={hasNoPolygon ? "boundary-source-only-note" : undefined}
            >
              {submitting ? "Submitting…" : "Submit for Approval"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
