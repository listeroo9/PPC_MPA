import { PageHeader } from "../components/ds/PageHeader";
import { useLoadReveal } from "../components/ds/useLoadReveal";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { AlertTriangle, ArrowLeft, MapPin, Save, Send } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "../contexts/AuthContext";
import { useMpa } from "../contexts/MpaContext";
import { createFieldIncidentDraft, getFieldIncident, submitFieldIncident, updateFieldIncidentDraft, type FieldIncident, type IncidentLocationCertainty, type IncidentPriority, type IncidentReportSource, type IncidentSeverity, type IncidentWriteInput } from "../api/incidents";
import { getApiErrorMessage } from "../api/errors.ts";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Textarea } from "../components/ui/textarea";
import { InlineAlert } from "../components/ds/InlineAlert";
import { Skeleton } from "../components/ui/skeleton";
import { SimpleMapView } from "../components/SimpleMapView";
import { NativeSelect } from "../components/ui/native-select";
import { FieldErrorText } from "../components/ds/Field";
import { useGuidedFocus } from "../components/ds/useGuidedValidation";
import { hasFieldErrors, invalidControlProps } from "../lib/guidedValidation";
import { COORDINATE_PAIR_MESSAGE, incidentDraftErrors, incidentSubmitErrors } from "../lib/incidentFormValidation";

const GUIDED_SUBMIT_MESSAGE = "Complete the highlighted fields to submit this report for review.";

type IncidentFormValues = {
  mpaId: string;
  violationType: string;
  severity: string;
  priority: string;
  reportSource: string;
  sourceDescription: string;
  locationCertainty: IncidentLocationCertainty;
  locationDescription: string;
  rawLocationText: string;
  latitude: string;
  longitude: string;
  occurredAt: string;
  incidentNarrative: string;
  immediateAction: string;
  immediateResponseRequired: boolean;
  suspects: string;
  evidenceDescription: string;
  notes: string;
};

const initialForm: IncidentFormValues = {
  mpaId: "",
  violationType: "",
  severity: "",
  priority: "",
  reportSource: "",
  sourceDescription: "",
  locationCertainty: "unknown",
  locationDescription: "",
  rawLocationText: "",
  latitude: "",
  longitude: "",
  occurredAt: "",
  incidentNarrative: "",
  immediateAction: "",
  immediateResponseRequired: false,
  suspects: "",
  evidenceDescription: "",
  notes: "",
};

const reportSources: Array<{ value: IncidentReportSource; label: string }> = [
  { value: "staff_observation", label: "Staff observation" },
  { value: "witness_report", label: "Witness report" },
  { value: "patrol_report", label: "Patrol report" },
  { value: "phone_radio", label: "Phone or radio" },
  { value: "barangay_agency_referral", label: "Barangay or agency referral" },
  { value: "other", label: "Other" },
];

const severityValues: IncidentSeverity[] = ["Low", "Medium", "High", "Critical"];
const priorityValues: IncidentPriority[] = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];

function nullableText(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function toDateTimeInput(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function fromIncident(incident: FieldIncident): IncidentFormValues {
  return {
    mpaId: incident.mpaId || "",
    violationType: incident.violationType || "",
    severity: incident.severity || "",
    priority: incident.priority || "",
    reportSource: incident.reportSource || "",
    sourceDescription: incident.sourceDescription || "",
    locationCertainty: incident.locationCertainty || "unknown",
    locationDescription: incident.locationDescription || "",
    rawLocationText: incident.rawLocationText || "",
    latitude: incident.latitude === null ? "" : String(incident.latitude),
    longitude: incident.longitude === null ? "" : String(incident.longitude),
    occurredAt: toDateTimeInput(incident.occurredAt),
    incidentNarrative: incident.incidentNarrative || "",
    immediateAction: incident.immediateAction || "",
    immediateResponseRequired: incident.immediateResponseRequired,
    suspects: incident.suspects || "",
    evidenceDescription: incident.evidenceDescription || "",
    notes: incident.notes || "",
  };
}

function toWriteInput(form: IncidentFormValues): IncidentWriteInput {
  const latitude = form.latitude.trim() ? Number(form.latitude) : null;
  const longitude = form.longitude.trim() ? Number(form.longitude) : null;
  return {
    mpaId: form.mpaId || null,
    violationType: nullableText(form.violationType),
    severity: (form.severity || null) as IncidentSeverity | null,
    priority: (form.priority || null) as IncidentPriority | null,
    reportSource: (form.reportSource || null) as IncidentReportSource | null,
    sourceDescription: nullableText(form.sourceDescription),
    locationCertainty: form.locationCertainty,
    locationDescription: nullableText(form.locationDescription),
    rawLocationText: nullableText(form.rawLocationText),
    latitude,
    longitude,
    occurredAt: form.occurredAt ? new Date(form.occurredAt).toISOString() : null,
    incidentNarrative: nullableText(form.incidentNarrative),
    immediateAction: nullableText(form.immediateAction),
    immediateResponseRequired: form.immediateResponseRequired,
    suspects: nullableText(form.suspects),
    evidenceDescription: nullableText(form.evidenceDescription),
    notes: nullableText(form.notes),
  };
}

export default function FieldIncidentLog() {
  const { user } = useAuth();
  const { activeMpas } = useMpa();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const incidentId = searchParams.get("incidentId");
  const [form, setForm] = useState(initialForm);
  const [incident, setIncident] = useState<FieldIncident | null>(null);
  const [loading, setLoading] = useState(Boolean(incidentId));
  const reveal = useLoadReveal(loading);
  const [saving, setSaving] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  /** Which rules a blocked action applied (a draft checks only the coordinate pairing); field errors show only after one. */
  const [guidedScope, setGuidedScope] = useState<"draft" | "submit" | null>(null);
  const { rootRef: guidedRootRef, requestFocus } = useGuidedFocus<HTMLFormElement>();
  const shownFieldErrors: Record<string, string> = guidedScope === "submit" ? incidentSubmitErrors(form)
    : guidedScope === "draft" ? incidentDraftErrors(form) : {};
  const fieldError = (id: string) => shownFieldErrors[id] || "";
  const fieldProps = (id: string) => invalidControlProps(id, shownFieldErrors[id]);
  /**
   * A general message that only summarises the guided field errors disappears once those are resolved; server, permission and
   * submission errors (any other text) stay until the next action, as before.
   */
  const shownFormError = (formError === GUIDED_SUBMIT_MESSAGE || formError === COORDINATE_PAIR_MESSAGE) && !hasFieldErrors(shownFieldErrors)
    ? null
    : formError;
  /** False when the action is blocked: every invalid field is marked and the first is focused. */
  const guide = (scope: "draft" | "submit") => {
    if (!hasFieldErrors(scope === "submit" ? incidentSubmitErrors(form) : incidentDraftErrors(form))) return true;
    setGuidedScope(scope);
    requestFocus();
    return false;
  };

  const isEditable = !incident || incident.reviewStatus === "draft" || incident.reviewStatus === "returned";
  const mpaName = useMemo(
    () => activeMpas.find((mpa) => mpa.id === form.mpaId)?.name,
    [activeMpas, form.mpaId],
  );

  useEffect(() => {
    if (!incidentId) {
      setLoading(false);
      setIncident(null);
      setForm(initialForm);
      setLoadError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    getFieldIncident(incidentId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.reportedById !== user?.id || !["draft", "returned"].includes(result.reviewStatus)) {
          setLoadError("Only your draft or returned incident reports can be edited.");
          return;
        }
        setIncident(result);
        setForm(fromIncident(result));
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoadError(getApiErrorMessage(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [incidentId, user?.id]);

  const updateForm = <K extends keyof IncidentFormValues>(key: K, value: IncidentFormValues[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const saveDraft = async (event?: FormEvent): Promise<FieldIncident | null> => {
    event?.preventDefault();
    setFormError(null);
    if (user?.role !== "staff") {
      setFormError("Only Staff can create incident reports.");
      return null;
    }
    if (!guide("draft")) {
      setFormError(COORDINATE_PAIR_MESSAGE);
      return null;
    }
    setSaving(true);
    try {
      const saved = incident
        ? await updateFieldIncidentDraft(incident.id, toWriteInput(form))
        : await createFieldIncidentDraft(toWriteInput(form));
      setIncident(saved);
      if (!incidentId) setSearchParams({ incidentId: saved.id }, { replace: true });
      toast.success("Draft saved.");
      return saved;
    } catch (error) {
      setFormError(getApiErrorMessage(error));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const submitForReview = async () => {
    // Nothing is saved or sent while a submission requirement is missing (the backend re-checks every submission).
    if (!guide("submit")) {
      setFormError(GUIDED_SUBMIT_MESSAGE);
      return;
    }
    const saved = await saveDraft();
    if (!saved) return;
    setSaving(true);
    try {
      const submitted = await submitFieldIncident(saved.id);
      setIncident(submitted);
      toast.success("Incident report submitted for Admin review.");
    } catch (error) {
      setFormError(getApiErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  if (user?.role !== "staff") {
    return <Card><CardHeader><CardTitle>Staff access required</CardTitle></CardHeader><CardContent><Button onClick={() => navigate("/dashboard/field-incidents")}>Return to Field Incidents</Button></CardContent></Card>;
  }

  if (loading) return (
    <div className="mx-auto max-w-5xl space-y-4" role="status" aria-label="Loading incident report">
      <Skeleton className="h-10 w-72" />
      <Skeleton className="h-64 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
  if (loadError) return <Card><CardHeader><CardTitle>Incident report unavailable</CardTitle><CardDescription>{loadError}</CardDescription></CardHeader><CardContent><Button onClick={() => navigate("/dashboard/field-incidents")}>Return to Field Incidents</Button></CardContent></Card>;

  return (
    <div className={`mx-auto flex max-w-5xl flex-col gap-6 ${reveal}`}>
      <PageHeader
        size="page"
        leading={<Button type="button" variant="secondary" size="icon" className="shrink-0" onClick={() => navigate("/dashboard/field-incidents")} aria-label="Back to field incidents"><ArrowLeft className="h-4 w-4" aria-hidden="true" /></Button>}
        title={incident ? "Incident Report Draft" : "New Field Incident"}
        description="Save incomplete reports and submit them when required details are ready."
      />

      {incident?.reviewStatus === "returned" && (
        <div className="rounded-md border border-warning-line bg-warning-bg p-4 text-sm text-warning">
          <strong>Returned for revision.</strong> {incident.reviewFeedback || "Review the report and resubmit when ready."}
        </div>
      )}
      {incident && incident.reviewStatus !== "draft" && incident.reviewStatus !== "returned" && (
        <div className="rounded-md border border-info-line bg-info-bg p-4 text-sm text-info">This report is {incident.reviewStatus.replace("_", " ")} and is read-only.</div>
      )}

      <form ref={guidedRootRef} onSubmit={(event) => { void saveDraft(event); }} className="space-y-5">
        <Card>
          <CardHeader><CardTitle>Report details</CardTitle><CardDescription>Record known facts. Unknown information can remain blank in a draft.</CardDescription></CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="incident-mpa">Affected MPA <span className="font-normal text-fg-muted">(required to submit)</span></Label>
              <NativeSelect id="incident-mpa" {...fieldProps("incident-mpa")} className="w-full" disabled={!isEditable} value={form.mpaId} onChange={(event) => updateForm("mpaId", event.target.value)}>
                <option value="">Not selected</option>
                {activeMpas.map((mpa) => <option key={mpa.id} value={mpa.id}>{mpa.name}</option>)}
              </NativeSelect><FieldErrorText id="incident-mpa" error={fieldError("incident-mpa")} />
              {mpaName && <p className="text-xs text-fg-muted">Associated MPA: {mpaName}</p>}
            </div>
            <div className="space-y-2"><Label htmlFor="incident-type">Violation / incident type <span className="font-normal text-fg-muted">(required to submit)</span></Label><Input id="incident-type" {...fieldProps("incident-type")} value={form.violationType} disabled={!isEditable} maxLength={150} onChange={(event) => updateForm("violationType", event.target.value)} /><FieldErrorText id="incident-type" error={fieldError("incident-type")} /></div>
            <div className="space-y-2">
              <Label htmlFor="report-source">Report source <span className="font-normal text-fg-muted">(required to submit)</span></Label>
              <NativeSelect id="report-source" {...fieldProps("report-source")} className="w-full" disabled={!isEditable} value={form.reportSource} onChange={(event) => updateForm("reportSource", event.target.value)}>
                <option value="">Not selected</option>
                {reportSources.map((source) => <option key={source.value} value={source.value}>{source.label}</option>)}
              </NativeSelect><FieldErrorText id="report-source" error={fieldError("report-source")} />
            </div>
            <div className="space-y-2"><Label htmlFor="source-description">Source context (no personal identifiers)</Label><Input id="source-description" value={form.sourceDescription} disabled={!isEditable} onChange={(event) => updateForm("sourceDescription", event.target.value)} /></div>
            <div className="space-y-2">
              <Label htmlFor="severity">Severity <span className="font-normal text-fg-muted">(required to submit)</span></Label>
              <NativeSelect id="severity" {...fieldProps("severity")} className="w-full" disabled={!isEditable} value={form.severity} onChange={(event) => updateForm("severity", event.target.value)}>
                <option value="">Not assessed</option>{severityValues.map((value) => <option key={value} value={value}>{value}</option>)}
              </NativeSelect><FieldErrorText id="severity" error={fieldError("severity")} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="priority">Operational priority <span className="font-normal text-fg-muted">(required to submit)</span></Label>
              <NativeSelect id="priority" {...fieldProps("priority")} className="w-full" disabled={!isEditable} value={form.priority} onChange={(event) => updateForm("priority", event.target.value)}>
                <option value="">Not assessed</option>{priorityValues.map((value) => <option key={value} value={value}>{value}</option>)}
              </NativeSelect><FieldErrorText id="priority" error={fieldError("priority")} />
            </div>
            <div className="space-y-2"><Label htmlFor="occurred-at">Occurred at (if known)</Label><Input id="occurred-at" type="datetime-local" value={form.occurredAt} disabled={!isEditable} onChange={(event) => updateForm("occurredAt", event.target.value)} /></div>
            <div className="space-y-2">
              <Label htmlFor="location-certainty">Location certainty <span className="font-normal text-fg-muted">(required to submit)</span></Label>
              <NativeSelect id="location-certainty" {...fieldProps("location-certainty")} className="w-full" disabled={!isEditable} value={form.locationCertainty} onChange={(event) => updateForm("locationCertainty", event.target.value as IncidentLocationCertainty)}>
                <option value="exact">Exact</option><option value="approximate">Approximate</option><option value="unknown">Unknown</option>
              </NativeSelect><FieldErrorText id="location-certainty" error={fieldError("location-certainty")} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Location</CardTitle><CardDescription>A human-readable location is valid without precise coordinates.</CardDescription></CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2"><Label htmlFor="location-description">Location description <span className="font-normal text-fg-muted">(required when location certainty is approximate)</span></Label><Textarea id="location-description" {...fieldProps("location-description")} value={form.locationDescription} disabled={!isEditable} onChange={(event) => updateForm("locationDescription", event.target.value)} placeholder="Area, landmark, or approximate location" /><FieldErrorText id="location-description" error={fieldError("location-description")} /></div>
            <div className="space-y-2"><Label htmlFor="raw-location">Witness/source wording <span className="font-normal text-fg-muted">(optional)</span></Label><Textarea id="raw-location" value={form.rawLocationText} disabled={!isEditable} onChange={(event) => updateForm("rawLocationText", event.target.value)} placeholder="Optional original location wording, without identifying witnesses" /></div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-2"><Label htmlFor="latitude">Latitude <span className="font-normal text-fg-muted">(required with longitude when location is exact)</span></Label><Input id="latitude" {...fieldProps("latitude")} type="number" step="any" value={form.latitude} disabled={!isEditable} onChange={(event) => updateForm("latitude", event.target.value)} /><FieldErrorText id="latitude" error={fieldError("latitude")} /></div>
              <div className="space-y-2"><Label htmlFor="longitude">Longitude <span className="font-normal text-fg-muted">(required with latitude when location is exact)</span></Label><Input id="longitude" {...fieldProps("longitude")} type="number" step="any" value={form.longitude} disabled={!isEditable} onChange={(event) => updateForm("longitude", event.target.value)} /><FieldErrorText id="longitude" error={fieldError("longitude")} /></div>
            </div>
            <Button type="button" variant="secondary" disabled={!isEditable} onClick={() => setMapOpen((open) => !open)}><MapPin className="mr-2 h-4 w-4" />{mapOpen ? "Hide map picker" : "Choose point on map (optional)"}</Button>
            {mapOpen && <div className="h-[320px] overflow-hidden rounded-md border"><SimpleMapView mpas={activeMpas} onCoordinateClick={(latitude, longitude) => { updateForm("latitude", latitude.toFixed(7)); updateForm("longitude", longitude.toFixed(7)); }} hideLegend hideBaseMapControls /></div>}
            <p className="text-xs text-fg-muted">Point coordinates are stored as WGS84 longitude/latitude. The MPA association and observed location may differ.</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Narrative and response</CardTitle><CardDescription>Separate what happened from actions already taken.</CardDescription></CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2"><Label htmlFor="narrative">Incident narrative <span className="font-normal text-fg-muted">(required to submit)</span></Label><Textarea id="narrative" {...fieldProps("narrative")} value={form.incidentNarrative} disabled={!isEditable} onChange={(event) => updateForm("incidentNarrative", event.target.value)} rows={5} /><FieldErrorText id="narrative" error={fieldError("narrative")} /></div>
            <div className="space-y-2"><Label htmlFor="immediate-action">Immediate action already taken</Label><Textarea id="immediate-action" value={form.immediateAction} disabled={!isEditable} onChange={(event) => updateForm("immediateAction", event.target.value)} /></div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.immediateResponseRequired} disabled={!isEditable} onChange={(event) => updateForm("immediateResponseRequired", event.target.checked)} />Immediate response is required</label>
            <div className="space-y-2"><Label htmlFor="suspects">Suspects / involved parties (internal)</Label><Textarea id="suspects" value={form.suspects} disabled={!isEditable} onChange={(event) => updateForm("suspects", event.target.value)} /></div>
            <div className="space-y-2"><Label htmlFor="evidence">Evidence description (internal)</Label><Textarea id="evidence" value={form.evidenceDescription} disabled={!isEditable} onChange={(event) => updateForm("evidenceDescription", event.target.value)} /></div>
            <div className="space-y-2"><Label htmlFor="notes">Internal notes</Label><Textarea id="notes" value={form.notes} disabled={!isEditable} onChange={(event) => updateForm("notes", event.target.value)} /></div>
          </CardContent>
        </Card>

        {incident?.analysis && <Card><CardHeader><CardTitle>Rule-based operational assessment</CardTitle></CardHeader><CardContent className="space-y-2 text-sm"><p>{incident.analysis.summary}</p><p><strong>Suggested severity:</strong> {incident.analysis.suggestedSeverity || "Not assessed"}</p><p><strong>Suggested priority:</strong> {incident.analysis.priorityLevel || "Not assessed"}</p><p><strong>Recommended action:</strong> {incident.analysis.recommendedAction}</p><p><strong>Risk factors:</strong> {incident.analysis.detectedRiskFactors?.join(", ") || "None detected"}</p></CardContent></Card>}

        {shownFormError && <InlineAlert tone="danger" role="alert" motion="enter">{shownFormError}</InlineAlert>}
        <div className="flex flex-wrap justify-end gap-3">
          <Button type="button" variant="secondary" onClick={() => navigate("/dashboard/field-incidents")}>Cancel</Button>
          {isEditable && <Button type="submit" loading={saving}><Save className="mr-2 h-4 w-4" />{saving ? "Saving…" : "Save draft"}</Button>}
          {isEditable && <Button type="button" disabled={saving} onClick={submitForReview}><Send className="mr-2 h-4 w-4" />{incident?.reviewStatus === "returned" ? "Resubmit for review" : "Submit for review"}</Button>}
        </div>
        {form.locationCertainty === "exact" && !(form.latitude && form.longitude) && (
          <p className="flex items-start gap-2 text-sm text-warning"><AlertTriangle className="h-4 w-4 shrink-0" />Exact location requires both coordinates before submission.</p>
        )}
      </form>
    </div>
  );
}
