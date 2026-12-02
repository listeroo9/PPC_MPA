/**
 * Field incident form rules for guided validation (lib/guidedValidation), keyed by control id in form order. The submit rules mirror the
 * backend's authoritative `_validate_submission` (backend/apps/domain/services/incidents.py), which still re-checks every submission; a
 * draft may stay incomplete, and only the coordinate pairing applies to it (as before).
 */

export interface IncidentFormFields {
  mpaId: string;
  violationType: string;
  reportSource: string;
  severity: string;
  priority: string;
  locationCertainty: string;
  locationDescription: string;
  latitude: string;
  longitude: string;
  incidentNarrative: string;
}

export const COORDINATE_PAIR_MESSAGE = "Enter both latitude and longitude, or leave both blank.";

/** Saving a draft: latitude and longitude are entered together or not at all. */
export function incidentDraftErrors(form: IncidentFormFields): Record<string, string> {
  const latitude = form.latitude.trim();
  const longitude = form.longitude.trim();
  const errors: Record<string, string> = {};
  if (latitude && !longitude) errors.longitude = COORDINATE_PAIR_MESSAGE;
  if (!latitude && longitude) errors.latitude = COORDINATE_PAIR_MESSAGE;
  return errors;
}

/** Submitting for review: everything the backend requires to submit, in form order. */
export function incidentSubmitErrors(form: IncidentFormFields): Record<string, string> {
  const pairing = incidentDraftErrors(form);
  const errors: Record<string, string> = {};
  if (!form.mpaId) errors["incident-mpa"] = "Select the affected MPA.";
  if (!form.violationType.trim()) errors["incident-type"] = "Violation type is required.";
  if (!form.reportSource) errors["report-source"] = "Select the report source.";
  if (!form.severity) errors.severity = "Select incident severity.";
  if (!form.priority) errors.priority = "Select incident priority.";
  if (!form.locationCertainty) errors["location-certainty"] = "Select the location certainty.";
  if (form.locationCertainty === "approximate" && !form.locationDescription.trim()) {
    errors["location-description"] = "Describe the approximate location.";
  }
  const exactMissing = form.locationCertainty === "exact" ? "Exact location certainty requires precise coordinates." : "";
  const latitude = pairing.latitude || (exactMissing && !form.latitude.trim() ? exactMissing : "");
  const longitude = pairing.longitude || (exactMissing && !form.longitude.trim() ? exactMissing : "");
  if (latitude) errors.latitude = latitude;
  if (longitude) errors.longitude = longitude;
  if (!form.incidentNarrative.trim()) errors.narrative = "Incident narrative is required.";
  return errors;
}
