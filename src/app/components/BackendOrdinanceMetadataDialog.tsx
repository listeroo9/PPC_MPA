import { useEffect, useState } from "react";
import type {
  OrdinanceDetail,
  OrdinanceLegalStatus,
  OrdinanceWriteInput,
} from "../api/ordinances.ts";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";

type MetadataForm = {
  number: string;
  title: string;
  issuingBody: string;
  legalStatus: OrdinanceLegalStatus;
  summary: string;
  dateEnacted: string;
  effectivityDate: string;
  sourceReference: string;
};

function formFor(ordinance: OrdinanceDetail | null): MetadataForm {
  return {
    number: ordinance?.number ?? "",
    title: ordinance?.title ?? "",
    issuingBody: ordinance?.issuingBody ?? "",
    legalStatus: ordinance?.legalStatus ?? "active",
    summary: ordinance?.summary ?? "",
    dateEnacted: ordinance?.dateEnacted ?? "",
    effectivityDate: ordinance?.effectivityDate ?? "",
    sourceReference: ordinance?.sourceReference ?? "",
  };
}

export function BackendOrdinanceMetadataDialog({
  open,
  ordinance,
  saving,
  error,
  onClose,
  onSave,
}: {
  open: boolean;
  ordinance: OrdinanceDetail | null;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (input: OrdinanceWriteInput) => Promise<void>;
}) {
  const [form, setForm] = useState<MetadataForm>(() => formFor(ordinance));

  useEffect(() => {
    if (open) setForm(formFor(ordinance));
  }, [open, ordinance]);

  const setField = <K extends keyof MetadataForm>(key: K, value: MetadataForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{ordinance ? "Edit ordinance metadata" : "Create ordinance"}</DialogTitle>
          <DialogDescription>
            Legal status is metadata; legal relationships remain separate backend commands. Administrative retirement is separate from repeal.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="backend-ordinance-number">Ordinance number</Label>
            <Input id="backend-ordinance-number" value={form.number} onChange={(event) => setField("number", event.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="backend-ordinance-body">Issuing body</Label>
            <Input id="backend-ordinance-body" value={form.issuingBody} onChange={(event) => setField("issuingBody", event.target.value)} />
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="backend-ordinance-title">Title</Label>
            <Input id="backend-ordinance-title" value={form.title} onChange={(event) => setField("title", event.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="backend-ordinance-legal-status">Legal status</Label>
            <select
              id="backend-ordinance-legal-status"
              value={form.legalStatus}
              onChange={(event) => setField("legalStatus", event.target.value as OrdinanceLegalStatus)}
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="active">Active</option>
              <option value="amended">Amended</option>
              <option value="replaced">Replaced</option>
              <option value="repealed">Repealed</option>
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="backend-ordinance-date-enacted">Date enacted</Label>
            <Input id="backend-ordinance-date-enacted" type="date" value={form.dateEnacted} onChange={(event) => setField("dateEnacted", event.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="backend-ordinance-effectivity-date">Effectivity date</Label>
            <Input id="backend-ordinance-effectivity-date" type="date" value={form.effectivityDate} onChange={(event) => setField("effectivityDate", event.target.value)} />
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="backend-ordinance-summary">Summary / purpose</Label>
            <Textarea id="backend-ordinance-summary" value={form.summary} onChange={(event) => setField("summary", event.target.value)} />
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="backend-ordinance-source-reference">Source reference (optional)</Label>
            <Input id="backend-ordinance-source-reference" value={form.sourceReference} onChange={(event) => setField("sourceReference", event.target.value)} />
          </div>
        </div>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button
            type="button"
            disabled={saving || !form.number.trim() || !form.title.trim() || !form.issuingBody.trim()}
            onClick={() => void onSave({
              number: form.number.trim(),
              title: form.title.trim(),
              issuingBody: form.issuingBody.trim(),
              legalStatus: form.legalStatus,
              summary: form.summary,
              dateEnacted: form.dateEnacted || null,
              effectivityDate: form.effectivityDate || null,
              sourceReference: form.sourceReference || null,
            })}
          >
            {saving ? "Saving…" : ordinance ? "Save changes" : "Create ordinance"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
