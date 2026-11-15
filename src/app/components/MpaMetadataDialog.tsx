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

interface MpaMetadataDialogProps {
  open: boolean;
  existingMpa: MPA | null;
  onOpenChange: (open: boolean) => void;
  onSave: (input: MpaMetadataInput) => Promise<void>;
}

interface FormState {
  name: string;
  mpaType: string;
  sitio: string;
  barangay: string;
  locationDescription: string;
  dateEstablished: string;
  publicDescription: string;
  publicHistory: string;
}

function initialValues(mpa: MPA | null): FormState {
  return {
    name: mpa?.name ?? "",
    mpaType: mpa?.type ?? SUPPORTED_MPA_TYPES[0],
    sitio: mpa?.sitio ?? "",
    barangay: mpa?.barangay ?? "",
    locationDescription: mpa?.locationDescription ?? "",
    dateEstablished: mpa?.dateEstablished ?? "",
    publicDescription: mpa?.publicDescription ?? "",
    publicHistory: mpa?.publicHistory ?? "",
  };
}

export function MpaMetadataDialog({
  open,
  existingMpa,
  onOpenChange,
  onSave,
}: MpaMetadataDialogProps) {
  const [form, setForm] = useState<FormState>(() => initialValues(existingMpa));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) {
      setForm(initialValues(existingMpa));
      setError("");
    }
  }, [existingMpa, open]);

  const update = (field: keyof FormState, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
    setError("");
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!form.name.trim()) {
      setError("Enter an MPA name.");
      return;
    }
    if (!form.mpaType.trim()) {
      setError("Select an MPA type.");
      return;
    }

    setSaving(true);
    setError("");
    try {
      await onSave({
        name: form.name.trim(),
        mpaType: form.mpaType,
        sitio: form.sitio.trim() || null,
        barangay: form.barangay.trim() || null,
        locationDescription: form.locationDescription.trim() || null,
        dateEstablished: form.dateEstablished || null,
        publicDescription: form.publicDescription.trim() || null,
        publicHistory: form.publicHistory.trim() || null,
      });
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
    <Dialog open={open} onOpenChange={(nextOpen) => {
      if (!saving) onOpenChange(nextOpen);
    }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{existingMpa ? "Edit MPA metadata" : "Create MPA record"}</DialogTitle>
          <DialogDescription>
            Save core MPA metadata to the management service. Spatial boundaries, components, ecosystems, and ordinance records are not changed here.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => void handleSubmit(event)}>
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
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mpa-metadata-type">Whole-MPA classification<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
              <select
                id="mpa-metadata-type"
                required
                value={form.mpaType}
                onChange={(event) => update("mpaType", event.target.value)}
                disabled={saving}
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {!SUPPORTED_MPA_TYPES.includes(form.mpaType as typeof SUPPORTED_MPA_TYPES[number]) && (
                  <option value={form.mpaType}>{form.mpaType} (existing value)</option>
                )}
                {SUPPORTED_MPA_TYPES.map((type) => (
                  <option key={type} value={type}>{type}</option>
                ))}
              </select>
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
              <Label htmlFor="mpa-metadata-date">Date established</Label>
              <Input
                id="mpa-metadata-date"
                type="date"
                value={form.dateEstablished}
                onChange={(event) => update("dateEstablished", event.target.value)}
                disabled={saving}
              />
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
            <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !form.name.trim() || !form.mpaType.trim()}>
              {saving ? "Saving…" : existingMpa ? "Save metadata" : "Create MPA"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
