import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ApiError, getApiErrorMessage } from "../api/errors.ts";
import type { MPA, MpaSpatialComponent } from "../data/mockData.ts";
import type {
  SpatialComponentCreateInput,
  SpatialComponentDetailDto,
  SpatialComponentUpdateInput,
} from "../api/spatial.ts";
import { spatialComponentTypeLabel, SUPPORTED_SPATIAL_COMPONENT_TYPES } from "../lib/spatialComponentTypes.ts";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { NativeSelect } from "./ui/native-select";
import { DiscardChangesDialog } from "./DiscardChangesDialog";
import { formDiffers } from "../lib/unsavedChanges.ts";

interface SpatialComponentMetadataDialogProps {
  open: boolean;
  mpa: MPA;
  components: MpaSpatialComponent[];
  component?: MpaSpatialComponent | null;
  componentDetail?: SpatialComponentDetailDto | null;
  onOpenChange: (open: boolean) => void;
  onSave: (input: SpatialComponentCreateInput | SpatialComponentUpdateInput) => Promise<void>;
  /** Staff: the change becomes an approval proposal instead of an official edit. */
  proposal?: boolean;
}

interface FormState {
  name: string;
  componentType: string;
  parentComponentId: string;
  displayOrder: string;
  zoneName: string;
  siteName: string;
  boundaryDescription: string;
}

function formValues(
  component?: MpaSpatialComponent | null,
  detail?: SpatialComponentDetailDto | null,
): FormState {
  return {
    name: component?.name ?? "",
    componentType: component?.componentType ?? "zone",
    parentComponentId: component?.parentComponentId ?? "",
    displayOrder: String(component?.displayOrder ?? 0),
    zoneName: detail?.zone_name ?? "",
    siteName: detail?.site_name ?? "",
    boundaryDescription: detail?.boundary_description ?? "",
  };
}

export function SpatialComponentMetadataDialog({
  open,
  mpa,
  components,
  component,
  componentDetail,
  onOpenChange,
  onSave,
  proposal = false,
}: SpatialComponentMetadataDialogProps) {
  const [form, setForm] = useState<FormState>(() => formValues(component, componentDetail));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [discardOpen, setDiscardOpen] = useState(false);

  useEffect(() => {
    if (open) {
      setForm(formValues(component, componentDetail));
      setError("");
      setDiscardOpen(false);
    }
  }, [component, componentDetail, open]);

  // Cancel, Escape, the X and the backdrop all land here: close at once when nothing changed, otherwise ask. A save in flight is never interrupted.
  const dirty = formDiffers(form, formValues(component, componentDetail), ["displayOrder"]);
  const requestClose = () => {
    if (saving) return;
    if (dirty) setDiscardOpen(true);
    else onOpenChange(false);
  };

  const excludedParentIds = useMemo(() => {
    const excluded = new Set<string>();
    if (!component) return excluded;
    const childrenByParent = new Map<string, string[]>();
    components.forEach((item) => {
      if (!item.parentComponentId) return;
      const children = childrenByParent.get(item.parentComponentId) ?? [];
      children.push(item.id);
      childrenByParent.set(item.parentComponentId, children);
    });
    const visit = (id: string) => {
      for (const childId of childrenByParent.get(id) ?? []) {
        if (excluded.has(childId)) continue;
        excluded.add(childId);
        visit(childId);
      }
    };
    excluded.add(component.id);
    visit(component.id);
    return excluded;
  }, [component, components]);

  const eligibleParents = components.filter((item) =>
    item.id !== component?.id
    && item.status === "active"
    && !excludedParentIds.has(item.id),
  );
  const existingTypeIsLegacy = Boolean(
    component?.componentType
    && !SUPPORTED_SPATIAL_COMPONENT_TYPES.includes(
      component.componentType as typeof SUPPORTED_SPATIAL_COMPONENT_TYPES[number],
    ),
  );

  const update = (field: keyof FormState, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
    setError("");
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const displayOrder = Number(form.displayOrder);
    if (!form.name.trim()) {
      setError("Enter a component name.");
      return;
    }
    if (!SUPPORTED_SPATIAL_COMPONENT_TYPES.includes(
      form.componentType as typeof SUPPORTED_SPATIAL_COMPONENT_TYPES[number],
    )
      && form.componentType !== component?.componentType) {
      setError("Select a supported component type.");
      return;
    }
    if (!Number.isInteger(displayOrder) || displayOrder < 0 || displayOrder > 2_147_483_647) {
      setError("Display order must be a non-negative whole number.");
      return;
    }
    const previous = formValues(component, componentDetail);
    const parentChanged = form.parentComponentId !== previous.parentComponentId;
    if (form.parentComponentId && parentChanged
      && !eligibleParents.some((parent) => parent.id === form.parentComponentId)) {
      setError("Choose an active parent from this MPA, or select Top-level component.");
      return;
    }

    setSaving(true);
    setError("");
    try {
      const completeInput: SpatialComponentCreateInput = {
        name: form.name.trim(),
        componentType: form.componentType,
        parentComponentId: form.parentComponentId || null,
        displayOrder,
        zoneName: form.zoneName.trim() || null,
        siteName: form.siteName.trim() || null,
        boundaryDescription: form.boundaryDescription.trim() || null,
      };
      if (!component) {
        await onSave(completeInput);
      } else {
        const updates: SpatialComponentUpdateInput = {};
        if (form.name.trim() !== previous.name) updates.name = completeInput.name;
        if (form.componentType !== previous.componentType) updates.componentType = completeInput.componentType;
        if (parentChanged) updates.parentComponentId = completeInput.parentComponentId;
        if (displayOrder !== Number(previous.displayOrder)) updates.displayOrder = displayOrder;
        if (form.zoneName.trim() !== previous.zoneName) updates.zoneName = completeInput.zoneName;
        if (form.siteName.trim() !== previous.siteName) updates.siteName = completeInput.siteName;
        if (form.boundaryDescription.trim() !== previous.boundaryDescription) {
          updates.boundaryDescription = completeInput.boundaryDescription;
        }
        if (Object.keys(updates).length === 0) {
          setError("No component metadata changes to save.");
          return;
        }
        await onSave(updates);
      }
    } catch (saveError) {
      const message = getApiErrorMessage(saveError);
      setError(saveError instanceof ApiError && saveError.status === 409
        ? `${message} Refresh the component list and try again.`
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
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{proposal
            ? component ? "Propose component change" : "Propose new component"
            : component ? "Edit component metadata" : "Add spatial component"}</DialogTitle>
          <DialogDescription>
            {mpa.name} · metadata and hierarchy only. No boundary geometry is created or changed.
            {proposal && " Submitted to an Admin for review; nothing changes until it is approved."}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => void handleSubmit(event)}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="component-name">Component name<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
              <Input
                id="component-name"
                required
                maxLength={255}
                value={form.name}
                onChange={(event) => update("name", event.target.value)}
                disabled={saving}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="component-type">Component type<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
              <NativeSelect
                id="component-type"
                required
                value={form.componentType}
                onChange={(event) => update("componentType", event.target.value)}
                disabled={saving}
                className="w-full"
              >
                {existingTypeIsLegacy && (
                  <option value={component?.componentType}>{component?.componentType ? spatialComponentTypeLabel(component.componentType) : ""} (existing type)</option>
                )}
                {SUPPORTED_SPATIAL_COMPONENT_TYPES.map((type) => <option key={type} value={type}>{spatialComponentTypeLabel(type)}</option>)}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label htmlFor="component-order">Display order<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
              <Input
                id="component-order"
                type="number"
                min={0}
                max={2_147_483_647}
                step={1}
                required
                value={form.displayOrder}
                onChange={(event) => update("displayOrder", event.target.value)}
                disabled={saving}
              />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="component-parent">Parent component</Label>
              <NativeSelect
                id="component-parent"
                value={form.parentComponentId}
                onChange={(event) => update("parentComponentId", event.target.value)}
                disabled={saving}
                className="w-full"
              >
                <option value="">Top-level component</option>
                {component?.parentComponentId
                  && !eligibleParents.some((parent) => parent.id === component.parentComponentId)
                  && (
                    <option value={component.parentComponentId} disabled>
                      Current parent is inactive or unavailable
                    </option>
                  )}
                {eligibleParents.map((parent) => (
                  <option key={parent.id} value={parent.id}>{parent.name} · {parent.componentType ? spatialComponentTypeLabel(parent.componentType) : "Type not specified"}</option>
                ))}
              </NativeSelect>
              <p className="text-xs text-muted-foreground">
                Only active components from this MPA are available. Self and descendant choices are excluded while editing.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="component-zone">Zone name</Label>
              <Input
                id="component-zone"
                maxLength={255}
                value={form.zoneName}
                onChange={(event) => update("zoneName", event.target.value)}
                disabled={saving}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="component-site">Site name</Label>
              <Input
                id="component-site"
                maxLength={255}
                value={form.siteName}
                onChange={(event) => update("siteName", event.target.value)}
                disabled={saving}
              />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="component-description">Boundary description</Label>
              <Textarea
                id="component-description"
                value={form.boundaryDescription}
                onChange={(event) => update("boundaryDescription", event.target.value)}
                disabled={saving}
              />
            </div>
          </div>
          {error && <p role="alert" className="rounded border border-danger-line bg-danger-bg p-3 text-sm text-danger">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={saving} onClick={requestClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !form.name.trim()}>
              {saving ? "Saving…" : proposal ? "Submit proposal" : component ? "Save component" : "Create component"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    <DiscardChangesDialog
      open={discardOpen}
      onKeepEditing={() => setDiscardOpen(false)}
      onDiscard={() => { setDiscardOpen(false); onOpenChange(false); }}
      description={proposal ? "Your proposed component changes have not been submitted." : "Your component edits have not been saved."}
    />
    </>
  );
}
