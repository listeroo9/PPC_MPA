import { useEffect, useState } from "react";
import { ApiError, getApiErrorMessage } from "../api/errors.ts";
import {
  SUPPORTED_MPA_TYPES,
  type MpaMetadataInput,
} from "../api/mpas.ts";
import type { MPA } from "../data/mockData.ts";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { NativeSelect } from "./ui/native-select";
import { DiscardChangesDialog } from "./DiscardChangesDialog";
import { formDiffers } from "../lib/unsavedChanges.ts";
import { FieldErrorText } from "./ds/Field";
import { useGuidedValidation } from "./ds/useGuidedValidation";

interface MpaMetadataDialogProps {
  open: boolean;
  existingMpa: MPA | null;
  onOpenChange: (open: boolean) => void;
  onSave: (input: MpaMetadataInput) => Promise<void>;
  /** Staff: the changes become an approval proposal instead of an official edit. */
  proposal?: boolean;
}

interface FormState {
  name: string;
  shortName: string;
  municipality: string;
  province: string;
  mpaType: string;
  sitio: string;
  barangay: string;
  locationDescription: string;
  dateEstablished: string;
  publicDescription: string;
  publicHistory: string;
  declaredAreaHa: string;
}

function initialValues(mpa: MPA | null): FormState {
  return {
    name: mpa?.name ?? "",
    shortName: mpa?.shortName ?? "",
    municipality: mpa?.municipality ?? "",
    province: mpa?.province ?? "",
    mpaType: mpa?.type ?? SUPPORTED_MPA_TYPES[0],
    sitio: mpa?.sitio ?? "",
    barangay: mpa?.barangay ?? "",
    locationDescription: mpa?.locationDescription ?? "",
    dateEstablished: mpa?.dateEstablished ?? "",
    publicDescription: mpa?.publicDescription ?? "",
    publicHistory: mpa?.publicHistory ?? "",
    declaredAreaHa: mpa?.declaredAreaHa === undefined || mpa?.declaredAreaHa === null ? "" : String(mpa.declaredAreaHa),
  };
}

/** The values the dialog submits for a form state (blank optional fields become null). */
function toMetadataInput(form: FormState): MpaMetadataInput {
  const declaredArea = form.declaredAreaHa.trim();
  return {
    name: form.name.trim(),
    mpaType: form.mpaType,
    shortName: form.shortName.trim() || null,
    municipality: form.municipality.trim() || null,
    province: form.province.trim() || null,
    sitio: form.sitio.trim() || null,
    barangay: form.barangay.trim() || null,
    locationDescription: form.locationDescription.trim() || null,
    dateEstablished: form.dateEstablished || null,
    publicDescription: form.publicDescription.trim() || null,
    publicHistory: form.publicHistory.trim() || null,
    declaredAreaHa: declaredArea ? Number(declaredArea) : null,
  };
}

/**
 * What the dialog would submit for an MPA if nothing were changed: the baseline that a changed-only save compares against, so a field
 * counts as changed only when the user changed it in the dialog.
 */
export function metadataInputFor(mpa: MPA | null): MpaMetadataInput {
  return toMetadataInput(initialValues(mpa));
}

export function MpaMetadataDialog({
  open,
  existingMpa,
  onOpenChange,
  onSave,
  proposal = false,
}: MpaMetadataDialogProps) {
  const [form, setForm] = useState<FormState>(() => initialValues(existingMpa));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [discardOpen, setDiscardOpen] = useState(false);
  const trimmedArea = form.declaredAreaHa.trim();
  // The same rules as handleSubmit: shown after a blocked save, cleared as each value becomes valid (lib/guidedValidation).
  const guided = useGuidedValidation<HTMLDivElement>({
    "mpa-metadata-name": !form.name.trim() && "MPA name is required.",
    "mpa-metadata-type": !form.mpaType.trim() && "Select a whole-MPA classification.",
    "mpa-metadata-declared-area": Boolean(trimmedArea) && (!Number.isFinite(Number(trimmedArea)) || Number(trimmedArea) < 0)
      && "Enter a non-negative number of hectares, or leave it blank.",
  });
  const resetGuided = guided.reset;

  useEffect(() => {
    if (open) {
      setForm(initialValues(existingMpa));
      setError("");
      setDiscardOpen(false);
      resetGuided();
    }
  }, [existingMpa, open, resetGuided]);

  // Cancel, Escape, the X and the backdrop all land here: close at once when nothing changed, otherwise ask. A save in flight is never interrupted.
  const dirty = formDiffers(form, initialValues(existingMpa), ["declaredAreaHa"]);
  const requestClose = () => {
    if (saving) return;
    if (dirty) setDiscardOpen(true);
    else onOpenChange(false);
  };

  const update = (field: keyof FormState, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
    setError("");
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!guided.check()) {
      // Every invalid field is marked and the first is focused; the existing summary message stays.
      setError(!form.name.trim() ? "Enter an MPA name." : !form.mpaType.trim() ? "Select an MPA type." : "Declared legal area must be a non-negative number of hectares.");
      return;
    }
    if (!form.name.trim()) {
      setError("Enter an MPA name.");
      return;
    }
    if (!form.mpaType.trim()) {
      setError("Select an MPA type.");
      return;
    }
    const declaredArea = form.declaredAreaHa.trim();
    if (declaredArea && (!Number.isFinite(Number(declaredArea)) || Number(declaredArea) < 0)) {
      setError("Declared legal area must be a non-negative number of hectares.");
      return;
    }

    setSaving(true);
    setError("");
    try {
      await onSave(toMetadataInput(form));
    } catch (saveError) {
      const message = getApiErrorMessage(saveError);
      setError(saveError instanceof ApiError && saveError.status === 409
        ? `${message} Refresh the MPA record and try again.`
        : message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
    <Dialog open={open} onOpenChange={(nextOpen) => {
      if (nextOpen) onOpenChange(true);
      else requestClose();
    }}>
      <DialogContent ref={guided.rootRef} className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{proposal ? "Propose MPA metadata change" : existingMpa ? "Edit MPA metadata" : "Create MPA record"}</DialogTitle>
          <DialogDescription>
            {proposal
              ? "Your changes are submitted to an Admin for review and are not official until approved. Spatial boundaries, components, ecosystems, and ordinance records are not changed here."
              : "Save core MPA metadata to the management service. Spatial boundaries, components, ecosystems, and ordinance records are not changed here."}
          </DialogDescription>
        </DialogHeader>
        {/* noValidate: the guided messages replace the browser's validation bubble (the `required` attributes stay for assistive technology). */}
        <form className="space-y-4" noValidate onSubmit={(event) => void handleSubmit(event)}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="mpa-metadata-name">MPA name<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
              <Input
                id="mpa-metadata-name"
                required
                maxLength={255}
                value={form.name}
                onChange={(event) => update("name", event.target.value)}
                disabled={saving}
                {...guided.controlProps("mpa-metadata-name")}
              />
              <FieldErrorText id="mpa-metadata-name" error={guided.errorFor("mpa-metadata-name")} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mpa-metadata-short-name">Short name</Label>
              <Input
                id="mpa-metadata-short-name"
                maxLength={255}
                value={form.shortName}
                onChange={(event) => update("shortName", event.target.value)}
                disabled={saving}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mpa-metadata-type">Whole-MPA classification<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
              <NativeSelect
                id="mpa-metadata-type"
                required
                {...guided.controlProps("mpa-metadata-type")}
                value={form.mpaType}
                onChange={(event) => update("mpaType", event.target.value)}
                disabled={saving}
                className="w-full"
              >
                {!SUPPORTED_MPA_TYPES.includes(form.mpaType as typeof SUPPORTED_MPA_TYPES[number]) && (
                  <option value={form.mpaType}>{form.mpaType} (existing value)</option>
                )}
                {SUPPORTED_MPA_TYPES.map((type) => (
                  <option key={type} value={type}>{type}</option>
                ))}
              </NativeSelect>
              <FieldErrorText id="mpa-metadata-type" error={guided.errorFor("mpa-metadata-type")} />
              <p className="text-xs text-muted-foreground">
                Select the whole-MPA classification, not an internal zone or spatial component type.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="mpa-metadata-barangay">Location / Area Covered</Label>
              <Input
                id="mpa-metadata-barangay"
                maxLength={255}
                value={form.barangay}
                onChange={(event) => update("barangay", event.target.value)}
                disabled={saving}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mpa-metadata-municipality">Municipality / City</Label>
              <Input
                id="mpa-metadata-municipality"
                maxLength={255}
                value={form.municipality}
                onChange={(event) => update("municipality", event.target.value)}
                disabled={saving}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mpa-metadata-province">Province</Label>
              <Input
                id="mpa-metadata-province"
                maxLength={255}
                value={form.province}
                onChange={(event) => update("province", event.target.value)}
                disabled={saving}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mpa-metadata-date">Date established</Label>
              <Input
                id="mpa-metadata-date"
                type="date"
                value={form.dateEstablished}
                onChange={(event) => update("dateEstablished", event.target.value)}
                disabled={saving}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mpa-metadata-declared-area">Declared legal area (ha)</Label>
              <Input
                id="mpa-metadata-declared-area"
                inputMode="decimal"
                value={form.declaredAreaHa}
                onChange={(event) => update("declaredAreaHa", event.target.value)}
                disabled={saving}
                {...guided.controlProps("mpa-metadata-declared-area", "mpa-metadata-declared-area-hint")}
              />
              <FieldErrorText id="mpa-metadata-declared-area" error={guided.errorFor("mpa-metadata-declared-area")} />
              <p id="mpa-metadata-declared-area-hint" className="text-xs text-muted-foreground">
                The legal area from the ordinance. Changing it requires a justification and a legal source.
              </p>
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="mpa-metadata-sitio">Sitio</Label>
              <Textarea
                id="mpa-metadata-sitio"
                value={form.sitio}
                onChange={(event) => update("sitio", event.target.value)}
                disabled={saving}
              />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="mpa-metadata-location">Additional location description</Label>
              <Textarea
                id="mpa-metadata-location"
                value={form.locationDescription}
                onChange={(event) => update("locationDescription", event.target.value)}
                disabled={saving}
              />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="mpa-metadata-description">Public description</Label>
              <Textarea
                id="mpa-metadata-description"
                value={form.publicDescription}
                onChange={(event) => update("publicDescription", event.target.value)}
                disabled={saving}
              />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="mpa-metadata-history">Public history</Label>
              <Textarea
                id="mpa-metadata-history"
                value={form.publicHistory}
                onChange={(event) => update("publicHistory", event.target.value)}
                disabled={saving}
              />
            </div>
          </div>
          {error && <p role="alert" className="rounded border border-danger-line bg-danger-bg p-3 text-sm text-danger">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={saving} onClick={requestClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : proposal ? "Submit proposal" : existingMpa ? "Save metadata" : "Create MPA"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    <DiscardChangesDialog
      open={discardOpen}
      onKeepEditing={() => setDiscardOpen(false)}
      onDiscard={() => { setDiscardOpen(false); onOpenChange(false); }}
      description={proposal ? "Your proposed changes have not been submitted." : "Your MPA metadata edits have not been saved."}
    />
    </>
  );
}
