import { useEffect, useMemo, useRef, useState } from "react";
import { ImagePlus, Plus, X } from "lucide-react";
import { toast } from "sonner";
import type { UserRole } from "../contexts/AuthContext";
import type {
  MPA,
  Ordinance,
  OrdinanceRelationship,
  OrdinanceRelationshipDraft,
  OrdinanceRelationshipType,
  OrdinanceRuleEntry,
  OrdinanceStatus,
} from "../data/mockData";
import { eventIsFromNestedModalPortal, hasOpenNestedModalPortal } from "../lib/nestedModalPortal";
import {
  currentOrdinanceStatusForMpa,
  ordinanceRelationshipTargets,
  resolveCurrentOrdinanceForMpa,
  validateOrdinanceRelationship,
} from "../lib/ordinanceRelationships";
import { hasValidPublishedPolygon } from "../lib/publicOrdinanceView";
import { loadOrdinanceIconLibrary, type OrdinanceIconCategory } from "../lib/ordinanceIconLibrary";
import {
  getOrdinanceRuleScope,
  getPersistedRuleScopeOptions,
  ruleScopeDisplayLabel,
  validateOrdinanceRuleScope,
} from "../lib/ordinanceRuleScope";
import { OrdinanceIconSelector } from "./OrdinanceIconSelector";
import { SimpleMapView } from "./SimpleMapView";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Textarea } from "./ui/textarea";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./ui/alert-dialog";

export type OrdinanceRuleGroup = "permittedActivities" | "prohibitedActivities" | "restrictions" | "penalties";

export interface OrdinanceRuleDraft {
  id: string;
  name: string;
  description: string;
  amount?: number;
  iconKey?: string;
  scopeType?: "mpa" | "component";
  spatialComponentId?: string;
}

export type OrdinanceRulesDraft = Record<OrdinanceRuleGroup, OrdinanceRuleDraft[]>;

type LooseRule = {
  id: string;
  name?: string;
  offense?: string;
  text?: string;
  description?: string;
  amount?: number;
  iconKey?: string;
  icon?: string;
  scopeType?: "mpa" | "component";
  spatialComponentId?: string;
};

const makeId = () => `rule-${crypto.randomUUID()}`;

function toRuleDraft(rule: LooseRule): OrdinanceRuleDraft {
  return {
    id: rule.id,
    name: rule.name || rule.offense || rule.text || "",
    description: rule.description || "",
    amount: rule.amount,
    iconKey: rule.iconKey || rule.icon,
    scopeType: rule.scopeType,
    spatialComponentId: rule.spatialComponentId,
  };
}

export function ordinanceRulesDraft(ordinance: Ordinance): OrdinanceRulesDraft {
  return {
    permittedActivities: (ordinance.permittedActivities || []).map(toRuleDraft),
    prohibitedActivities: (ordinance.prohibitedActivities || []).map(toRuleDraft),
    restrictions: (ordinance.restrictions || []).map(toRuleDraft),
    penalties: (ordinance.penalties || []).map(toRuleDraft),
  };
}

export function ordinanceWithRules(ordinance: Ordinance, rules: OrdinanceRulesDraft): Ordinance {
  const permittedActivities: OrdinanceRuleEntry[] = rules.permittedActivities.map((rule) => ({
    ...ordinance.permittedActivities?.find((item) => item.id === rule.id),
    ...rule,
    description: rule.description,
    text: [rule.name, rule.description].filter(Boolean).join(": "),
  }));
  const prohibitedActivities: NonNullable<Ordinance["prohibitedActivities"]> = rules.prohibitedActivities.map((rule) => ({
    ...ordinance.prohibitedActivities?.find((item) => item.id === rule.id),
    ...rule,
    text: [rule.name, rule.description].filter(Boolean).join(": "),
    icon: rule.iconKey,
  }));
  const restrictions: NonNullable<Ordinance["restrictions"]> = rules.restrictions.map((rule) => ({
    ...ordinance.restrictions?.find((item) => item.id === rule.id),
    ...rule,
    description: rule.description,
  }));
  const penalties: NonNullable<Ordinance["penalties"]> = rules.penalties.map((rule) => ({
    ...ordinance.penalties?.find((item) => item.id === rule.id),
    ...rule,
    offense: rule.name,
    text: [rule.name, rule.description].filter(Boolean).join(": "),
  }));
  return {
    ...ordinance,
    permittedActivities,
    prohibitedActivities,
    restrictions,
    penalties,
  };
}

function useIconUrls(open: boolean) {
  const [iconUrls, setIconUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!open) return;
    let active = true;
    let release: (() => void) | undefined;
    loadOrdinanceIconLibrary().then((library) => {
      release = library.release;
      if (!active) {
        release();
        return;
      }
      setIconUrls(Object.fromEntries(library.icons.flatMap((icon) => icon.imageUrl ? [[icon.iconKey, icon.imageUrl], [icon.id, icon.imageUrl]] : [])));
    }).catch((error: unknown) => {
      console.error("Unable to load ordinance activity icons.", error);
      if (active) toast.error("Activity icons could not be loaded.");
    });
    return () => {
      active = false;
      release?.();
    };
  }, [open]);
  return iconUrls;
}

type OperationalStatus = "active" | "repealed";

const statusLabel: Record<OrdinanceStatus, string> = {
  active: "Active",
  amended: "Amended",
  repealed: "Repealed",
  replaced: "Replaced",
};

function currentStatus(ordinance: Ordinance): OrdinanceStatus {
  return ordinance.legalStatus
    || (ordinance.isRepealed ? "repealed" : ordinance.isReplaced ? "replaced" : ordinance.isAmended ? "amended" : "active");
}

function operationalStatus(ordinance: Ordinance): OperationalStatus {
  return ordinance.isRepealed
    || ordinance.isReplaced
    || ordinance.legalStatus === "repealed"
    || ordinance.legalStatus === "replaced"
    ? "repealed"
    : "active";
}

function ActivityIcon({ iconKey, iconUrls }: { iconKey?: string; iconUrls: Record<string, string> }) {
  const imageUrl = iconKey ? iconUrls[iconKey] : undefined;
  return imageUrl
    ? <img src={imageUrl} alt="" className="size-10 shrink-0 rounded border border-slate-600 bg-white object-contain p-1" />
    : null;
}

function RuleList({
  group,
  label,
  rows,
  iconUrls,
  onChange,
  onChooseIcon,
  mpa,
}: {
  group: OrdinanceRuleGroup;
  label: string;
  rows: OrdinanceRuleDraft[];
  iconUrls: Record<string, string>;
  onChange: (rows: OrdinanceRuleDraft[]) => void;
  onChooseIcon: (group: "permittedActivities" | "prohibitedActivities", rowId: string) => void;
  mpa?: MPA;
}) {
  const hasIcons = group === "permittedActivities" || group === "prohibitedActivities";
  const primaryLabel = group === "restrictions" ? "Restriction / condition" : group === "penalties" ? "Offense / violation" : "Activity";
  const update = (index: number, changes: Partial<OrdinanceRuleDraft>) => onChange(rows.map((row, rowIndex) => rowIndex === index ? { ...row, ...changes } : row));
  const componentOptions = getPersistedRuleScopeOptions(mpa);
  return (
    <section className="space-y-3 rounded-md border border-slate-700 bg-slate-900 p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-bold uppercase tracking-wide text-slate-100">{label}</h3>
        <Button type="button" variant="outline" size="sm" className="h-9 border-slate-600 bg-slate-800 text-slate-100 hover:!bg-slate-700 hover:!text-white focus-visible:ring-sky-400" onClick={() => onChange([...rows, { id: makeId(), name: "", description: "" }])}>
          <Plus className="mr-1 size-4" /> Add
        </Button>
      </div>
      {rows.map((row, index) => (
        <div key={row.id} className="rounded-md border border-slate-700 bg-slate-800/80 p-3 sm:p-4">
          <div className="flex items-start gap-3">
            {hasIcons && <ActivityIcon iconKey={row.iconKey} iconUrls={iconUrls} />}
            <div className="grid min-w-0 flex-1 gap-3 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.3fr)]">
              <div className="space-y-1.5 md:col-span-2">
                <Label className="text-slate-200">Rule applies to</Label>
                <Select
                  value={getOrdinanceRuleScope(row).scopeType === "component" ? `component:${row.spatialComponentId || ""}` : "mpa"}
                  onValueChange={(value) => value === "mpa"
                    ? update(index, { scopeType: "mpa", spatialComponentId: undefined })
                    : update(index, { scopeType: "component", spatialComponentId: value.slice("component:".length) })}
                >
                  <SelectTrigger aria-label={`${primaryLabel} scope`} className="h-10 border-slate-600 bg-slate-950 text-slate-100 hover:bg-slate-800 focus-visible:border-sky-400 focus-visible:ring-sky-400/40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="z-[80] border-slate-700 bg-slate-900 text-slate-100">
                    <SelectItem value="mpa" className="text-slate-100 focus:bg-slate-700 focus:text-white">Entire MPA</SelectItem>
                    {componentOptions.map((option) => (
                      <SelectItem key={option.id} value={`component:${option.id}`} className="text-slate-100 focus:bg-slate-700 focus:text-white">{option.label}</SelectItem>
                    ))}
                    {getOrdinanceRuleScope(row).scopeType === "component"
                      && !componentOptions.some((option) => option.id === row.spatialComponentId)
                      && row.spatialComponentId
                      && <SelectItem value={`component:${row.spatialComponentId}`} disabled className="text-slate-400">{ruleScopeDisplayLabel(row, mpa)}</SelectItem>}
                  </SelectContent>
                </Select>
                {getOrdinanceRuleScope(row).scopeType === "component"
                  && !componentOptions.some((option) => option.id === row.spatialComponentId)
                  && <p className="text-xs text-amber-300">{ruleScopeDisplayLabel(row, mpa)}. This historical reference is retained; choose an active component to change its scope.</p>}
              </div>
              <div className="space-y-1.5">
                <Label className="text-slate-200">{primaryLabel}</Label>
                <Input className="h-10 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" value={row.name} onChange={(event) => update(index, { name: event.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-slate-200">{group === "permittedActivities" ? "Description / condition (optional)" : group === "penalties" ? "Penalty description" : "Description (optional)"}</Label>
                <Textarea className="min-h-20 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" rows={3} value={row.description} onChange={(event) => update(index, { description: event.target.value })} />
              </div>
              {group === "penalties" && (
                <div className="space-y-1.5">
                  <Label className="text-slate-200">Amount (optional)</Label>
                  <Input className="h-10 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" type="number" min="0" step="any" value={row.amount ?? ""} onChange={(event) => update(index, { amount: event.target.value === "" ? undefined : Number(event.target.value) })} />
                </div>
              )}
              {hasIcons && (
                <Button type="button" variant="outline" className="h-10 justify-start self-end border-slate-600 bg-slate-950 text-slate-100 hover:!bg-slate-700 hover:!text-white focus-visible:ring-sky-400" onClick={() => onChooseIcon(group, row.id)}>
                  <ImagePlus className="mr-2 size-4" /> {row.iconKey ? `Change icon (${row.iconKey})` : "Choose icon"}
                </Button>
              )}
            </div>
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${primaryLabel.toLowerCase()} ${index + 1}`} className="size-9 shrink-0 text-slate-300 hover:!bg-red-950 hover:!text-red-200 focus-visible:ring-sky-400" onClick={() => onChange(rows.filter((_, rowIndex) => rowIndex !== index))}>
              <X className="size-4" />
            </Button>
          </div>
        </div>
      ))}
      {rows.length === 0 && <p className="text-sm text-slate-400">No {label.toLowerCase()} recorded.</p>}
    </section>
  );
}

export function OrdinanceRecordEditor({
  open,
  ordinance,
  mpas,
  ordinances,
  relationships,
  role,
  actorId,
  mode = "edit",
  onClose,
  onSave,
}: {
  open: boolean;
  ordinance: Ordinance | null;
  mpas: MPA[];
  ordinances: Ordinance[];
  relationships: OrdinanceRelationship[];
  role: UserRole;
  actorId?: string;
  mode?: "create" | "edit";
  onClose: () => void;
  onSave: (ordinance: Ordinance, relationship?: OrdinanceRelationshipDraft) => void;
}) {
  const [form, setForm] = useState<Ordinance | null>(null);
  const [rules, setRules] = useState<OrdinanceRulesDraft | null>(null);
  const [relationshipDraft, setRelationshipDraft] = useState<OrdinanceRelationshipDraft | null>(null);
  const [baseline, setBaseline] = useState("");
  const [discardOpen, setDiscardOpen] = useState(false);
  const [iconTarget, setIconTarget] = useState<{ group: "permittedActivities" | "prohibitedActivities"; rowId: string } | null>(null);
  const nestedPortalDismissRef = useRef(false);
  const iconUrls = useIconUrls(open);
  const snapshot = useMemo(() => JSON.stringify({ form, rules, relationship: relationshipDraft }), [form, rules, relationshipDraft]);
  const isDirty = Boolean(baseline && snapshot !== baseline);

  useEffect(() => {
    if (!open || !ordinance) return;
    const initial = { ...ordinance };
    const initialRules = ordinanceRulesDraft(ordinance);
    const outgoing = relationships.filter((relationship) => relationship.sourceOrdinanceId === ordinance.id);
    const initialRelationship = outgoing.length === 1
      ? {
          relationshipId: outgoing[0].id,
          type: outgoing[0].type,
          targetOrdinanceId: outgoing[0].targetOrdinanceId,
        }
      : outgoing.length > 1
        ? null
        : { type: null };
    setForm(initial);
    setRules(initialRules);
    setRelationshipDraft(initialRelationship);
    setBaseline(JSON.stringify({ form: initial, rules: initialRules, relationship: initialRelationship }));
    setDiscardOpen(false);
  }, [open, ordinance, relationships]);

  const requestClose = () => {
    if (iconTarget || document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length > 1) return;
    if (isDirty) {
      setDiscardOpen(true);
      return;
    }
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    const deferParentDismissForEvent = () => {
      nestedPortalDismissRef.current = true;
      window.setTimeout(() => { nestedPortalDismissRef.current = false; }, 0);
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || discardOpen) return;
      if (hasOpenNestedModalPortal()) {
        deferParentDismissForEvent();
        return;
      }
      if (iconTarget || document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length > 1) return;
      event.preventDefault();
      event.stopPropagation();
      requestClose();
    };
    const handleBackdrop = (event: PointerEvent) => {
      if (discardOpen || iconTarget) return;
      if (hasOpenNestedModalPortal()) {
        deferParentDismissForEvent();
        return;
      }
      if (document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length > 1) return;
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.matches('[data-slot="dialog-overlay"]')) return;
      event.preventDefault();
      event.stopPropagation();
      requestClose();
    };
    document.addEventListener("keydown", handleEscape, true);
    document.addEventListener("pointerdown", handleBackdrop, true);
    return () => {
      document.removeEventListener("keydown", handleEscape, true);
      document.removeEventListener("pointerdown", handleBackdrop, true);
    };
  }, [open, discardOpen, iconTarget, isDirty, baseline, snapshot]);

  const handlePointerDownOutside = (event: CustomEvent<{ originalEvent: PointerEvent }>) => {
    if (
      nestedPortalDismissRef.current
      || hasOpenNestedModalPortal()
      || eventIsFromNestedModalPortal(event)
      || document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length > 1
    ) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    requestClose();
  };

  const handleDialogEscape = (event: KeyboardEvent) => {
    if (
      nestedPortalDismissRef.current
      || hasOpenNestedModalPortal()
      || eventIsFromNestedModalPortal(event)
      || document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length > 1
    ) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    if (!discardOpen && !iconTarget) requestClose();
  };

  if (!form || !rules) return null;
  const setField = <K extends keyof Ordinance>(key: K, value: Ordinance[K]) => setForm((current) => current ? { ...current, [key]: value } : current);
  const setOperationalStatus = (status: OperationalStatus) => setForm((current) => current ? {
    ...current,
    legalStatus: status,
    isActive: status === "active",
    isRepealed: status === "repealed",
    isReplaced: status === "active" ? false : current.isReplaced,
  } : current);
  const updateRules = (group: OrdinanceRuleGroup, rows: OrdinanceRuleDraft[]) => setRules((current) => current ? { ...current, [group]: rows } : current);
  const selectedOperationalStatus = operationalStatus(form);
  const outgoingRelationships = relationships.filter((relationship) => relationship.sourceOrdinanceId === form.id);
  const relationshipEditBlocked = outgoingRelationships.length > 1;
  const relationshipCandidates = ordinanceRelationshipTargets(form, ordinances)
    .sort((a, b) => {
      return a.number.localeCompare(b.number) || a.title.localeCompare(b.title);
    });
  const existingRelationship = relationshipDraft?.relationshipId
    ? relationships.find((relationship) => relationship.id === relationshipDraft.relationshipId)
    : undefined;
  const existingCrossMpaTarget = existingRelationship
    ? ordinances.find((candidate) => candidate.id === existingRelationship.targetOrdinanceId)
    : undefined;
  const setRelationshipType = (value: string) => {
    setRelationshipDraft((current) => current ? {
      ...current,
      type: value === "none" ? null : value as OrdinanceRelationshipType,
      targetOrdinanceId: value === "none" ? undefined : current.targetOrdinanceId,
    } : current);
  };
  const setRelationshipTarget = (value: string) => {
    setRelationshipDraft((current) => current ? {
      ...current,
      targetOrdinanceId: value === "none" ? undefined : value,
    } : current);
  };
  const selectedMpaForRules = mpas.find((mpa) => mpa.id === form.mpaId);
  const save = () => {
    if (!form.number.trim() || !form.title.trim()) {
      toast.error("Ordinance number and title are required.");
      return;
    }
    const selectedMpa = mpas.find((mpa) => mpa.id === form.mpaId);
    const scopeValidation = (Object.keys(rules) as OrdinanceRuleGroup[]).flatMap((group) =>
      rules[group].flatMap((rule) => {
        const existing = (ordinance ? ordinanceRulesDraft(ordinance)[group] : []).find((item) => item.id === rule.id);
        const unchangedHistoricalReference = Boolean(
          existing
          && ordinance?.mpaId === form.mpaId
          && existing.scopeType === rule.scopeType
          && existing.spatialComponentId === rule.spatialComponentId,
        );
        const error = validateOrdinanceRuleScope(rule, selectedMpa, {
          allowExistingMissingReference: unchangedHistoricalReference,
        });
        return error ? [error] : [];
      }),
    )[0];
    if (scopeValidation) {
      toast.error(scopeValidation);
      return;
    }
    const invalidAmount = rules.penalties.some((rule) => rule.amount !== undefined && (!Number.isFinite(rule.amount) || rule.amount < 0));
    if (invalidAmount) {
      toast.error("Penalty amounts must be zero or greater.");
      return;
    }
    if (!relationshipDraft) {
      onSave(ordinanceWithRules(form, rules));
      return;
    }
    if (relationshipDraft.type && !relationshipDraft.targetOrdinanceId) {
      toast.error("Select the target ordinance for this legal relationship.");
      return;
    }
    if (relationshipDraft.type && relationshipDraft.targetOrdinanceId) {
      const targetOrdinanceId = relationshipDraft.targetOrdinanceId;
      const target = ordinances.find((candidate) => candidate.id === targetOrdinanceId);
      const preservingCrossMpaRelationship = Boolean(
        existingRelationship
        && existingRelationship.sourceOrdinanceId === form.id
        && existingRelationship.targetOrdinanceId === targetOrdinanceId
        && existingRelationship.type === relationshipDraft.type,
      );
      if (target?.mpaId !== form.mpaId && !preservingCrossMpaRelationship) {
        toast.error("Legal relationships can only be created between ordinances linked to the same MPA.");
        return;
      }
      const validation = validateOrdinanceRelationship(
        relationships,
        [...ordinances.filter((item) => item.id !== form.id), ordinanceWithRules(form, rules)],
        form.id,
        relationshipDraft.type,
        targetOrdinanceId,
        relationshipDraft.relationshipId,
      );
      if (!validation.valid) {
        toast.error(validation.reason);
        return;
      }
    }
    onSave(ordinanceWithRules(form, rules), relationshipDraft);
  };

  return (
    <>
      <Dialog open={open} modal onOpenChange={(nextOpen) => { if (!nextOpen) requestClose(); }}>
        <DialogContent
          className="manual-mpa-modal manual-mpa-dark !z-[2000] flex h-[88vh] w-[96vw] max-w-6xl flex-col gap-0 overflow-hidden rounded-sm border border-slate-400 bg-white p-0 text-slate-900 shadow-2xl sm:w-[84vw] sm:!max-w-[1100px] [&>button:last-child]:text-slate-700 [&>button:last-child]:opacity-100 [&>button:last-child]:hover:bg-slate-200 [&>button:last-child]:focus-visible:ring-2 [&>button:last-child]:focus-visible:ring-blue-700"
          onPointerDownOutside={handlePointerDownOutside}
          onEscapeKeyDown={handleDialogEscape}
        >
          <DialogHeader className="shrink-0 border-b border-slate-700 bg-slate-900 px-5 py-4 pr-14 text-left sm:px-7">
            <DialogTitle className="text-lg font-bold text-slate-100">{mode === "create" ? "Add Ordinance" : "Edit Ordinance"}</DialogTitle>
            <DialogDescription className="mt-1 text-sm text-slate-300">{mode === "create" ? "Create a structured ordinance record and link it to an existing MPA." : "Update the structured ordinance record and its MPA link."}</DialogDescription>
          </DialogHeader>
          <div className="manual-mpa-modal manual-mpa-dark min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-5 sm:px-8">
            <section className="space-y-4 rounded-md border border-slate-700 bg-slate-900 p-4 sm:p-5">
              <h3 className="border-b border-slate-700 pb-3 text-sm font-bold uppercase tracking-wide text-slate-100">A. Ordinance Information</h3>
              <div className="grid gap-x-5 gap-y-4 md:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="ordinance-number" className="text-slate-200">Ordinance Number</Label><Input id="ordinance-number" className="h-10 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" value={form.number} onChange={(event) => setField("number", event.target.value)} /></div>
                <div className="space-y-1.5"><Label htmlFor="ordinance-title" className="text-slate-200">Ordinance Title</Label><Input id="ordinance-title" className="h-10 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" value={form.title} onChange={(event) => setField("title", event.target.value)} /></div>
                <div className="space-y-1.5"><Label htmlFor="ordinance-issuing-body" className="text-slate-200">Issuing Body</Label><Input id="ordinance-issuing-body" className="h-10 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" value={form.issuingBody || ""} onChange={(event) => setField("issuingBody", event.target.value)} /></div>
                <div className="space-y-1.5"><Label htmlFor="ordinance-date" className="text-slate-200">Date Enacted / Approved</Label><Input id="ordinance-date" type="date" className="h-10 border-slate-600 bg-slate-950 text-slate-100 [color-scheme:dark] hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" value={form.dateEnacted || ""} onChange={(event) => setField("dateEnacted", event.target.value)} /></div>
                <div className="space-y-1.5"><Label htmlFor="ordinance-related-legal-reference" className="text-slate-200">Related Legal Reference</Label><Input id="ordinance-related-legal-reference" className="h-10 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" value={form.sourceReference || ""} onChange={(event) => setField("sourceReference", event.target.value)} /></div>
                <div className="space-y-1.5"><Label className="text-slate-200">Related MPA</Label><Select value={form.mpaId || (mode === "create" ? "" : "none")} onValueChange={(value) => setField("mpaId", value === "none" ? undefined : value)}><SelectTrigger className="h-10 border-slate-600 bg-slate-950 text-slate-100 hover:bg-slate-800 focus-visible:border-sky-400 focus-visible:ring-sky-400/40"><SelectValue placeholder="Select related MPA" /></SelectTrigger><SelectContent className="z-[80] border-slate-700 bg-slate-900 text-slate-100">{mode === "edit" && <SelectItem className="text-slate-100 focus:bg-slate-700 focus:text-white data-[disabled]:text-slate-500" value="none">None</SelectItem>}{mpas.map((mpa) => <SelectItem className="text-slate-100 focus:bg-slate-700 focus:text-white data-[disabled]:text-slate-500" key={mpa.id} value={mpa.id}>{mpa.name}</SelectItem>)}</SelectContent></Select></div>
                <div className="space-y-1.5 md:col-span-2"><Label htmlFor="ordinance-summary" className="text-slate-200">Summary / Purpose</Label><Textarea id="ordinance-summary" rows={3} className="min-h-24 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" value={form.summary} onChange={(event) => setField("summary", event.target.value)} /></div>
                <div className="grid gap-4 border-t border-slate-700 pt-4 md:col-span-2 md:grid-cols-2">
                  <fieldset className="space-y-2">
                    <legend className="text-sm font-semibold text-slate-200">Ordinance Status</legend>
                    <RadioGroup aria-label="Ordinance Status" value={selectedOperationalStatus} onValueChange={(value) => setOperationalStatus(value as OperationalStatus)} className="grid gap-2">
                      {([["active", "Active"], ["repealed", "Repealed"]] as const).map(([value, label]) => (
                        <label key={value} htmlFor={`ordinance-status-${value}`} className="flex cursor-pointer items-center gap-2 text-sm text-slate-200">
                          <RadioGroupItem id={`ordinance-status-${value}`} value={value} className="border-slate-400 text-sky-400 focus-visible:ring-sky-400 data-[state=checked]:border-sky-400" />
                          {label}
                        </label>
                      ))}
                    </RadioGroup>
                  </fieldset>
                  <fieldset className="space-y-2">
                    <legend className="text-sm font-semibold text-slate-200">Relationship to Previous Ordinance</legend>
                    {relationshipEditBlocked ? (
                      <p className="text-sm text-amber-300">This ordinance has multiple outgoing legal relationships. Existing relationships are preserved; edit the relationship records through the legal-history workflow.</p>
                    ) : relationshipDraft ? (
                      <div className="space-y-2">
                        <Select value={relationshipDraft.type || "none"} onValueChange={setRelationshipType}>
                          <SelectTrigger aria-label="Relationship type" className="h-10 border-slate-600 bg-slate-950 text-slate-100"><SelectValue /></SelectTrigger>
                          <SelectContent className="z-[80] border-slate-700 bg-slate-900 text-slate-100">
                            <SelectItem value="none">Original / independent for this MPA</SelectItem>
                            <SelectItem value="amends">Amends another ordinance</SelectItem>
                            <SelectItem value="replaces">Replaces another ordinance</SelectItem>
                            <SelectItem value="repeals">Repeals another ordinance</SelectItem>
                          </SelectContent>
                        </Select>
                        {relationshipDraft.type && (
                          <div className="space-y-1.5">
                            <Label htmlFor="ordinance-relationship-target" className="text-slate-300">Target Ordinance</Label>
                            <Select value={relationshipDraft.targetOrdinanceId || "none"} onValueChange={setRelationshipTarget}>
                              <SelectTrigger id="ordinance-relationship-target" className="h-10 border-slate-600 bg-slate-950 text-slate-100"><SelectValue placeholder="Select target ordinance" /></SelectTrigger>
                              <SelectContent className="z-[80] border-slate-700 bg-slate-900 text-slate-100">
                                <SelectItem value="none">Select target ordinance</SelectItem>
                                {relationshipCandidates.map((candidate) => (
                                  <SelectItem key={candidate.id} value={candidate.id}>{candidate.number} — {candidate.title} (same MPA)</SelectItem>
                                ))}
                                {existingCrossMpaTarget && !relationshipCandidates.some((candidate) => candidate.id === existingCrossMpaTarget.id) && (
                                  <SelectItem key={existingCrossMpaTarget.id} value={existingCrossMpaTarget.id} disabled>
                                    {existingCrossMpaTarget.number} — {existingCrossMpaTarget.title} (existing cross-MPA link)
                                  </SelectItem>
                                )}
                              </SelectContent>
                            </Select>
                            {relationshipCandidates.length === 0
                              ? <p className="text-xs text-slate-400">No other eligible ordinance records exist yet. Save this record without a relationship or add the target later.</p>
                              : <p className="text-xs text-slate-400">Only ordinances linked to this MPA can be selected. Operational status remains separate from this legal relationship.</p>}
                          </div>
                        )}
                      </div>
                    ) : (
                      <ul className="space-y-1 text-sm text-slate-300">
                        {outgoingRelationships.map((relationship) => {
                          const target = ordinances.find((candidate) => candidate.id === relationship.targetOrdinanceId);
                          return <li key={relationship.id}>{relationship.type} {target ? `${target.number} — ${target.title}` : "(missing target)"}</li>;
                        })}
                      </ul>
                    )}
                  </fieldset>
                </div>
              </div>
            </section>
            <RuleList group="permittedActivities" label="B. Permitted / Allowed Activities" rows={rules.permittedActivities} iconUrls={iconUrls} mpa={selectedMpaForRules} onChange={(rows) => updateRules("permittedActivities", rows)} onChooseIcon={(group, rowId) => setIconTarget({ group, rowId })} />
            <RuleList group="prohibitedActivities" label="C. Prohibited Activities" rows={rules.prohibitedActivities} iconUrls={iconUrls} mpa={selectedMpaForRules} onChange={(rows) => updateRules("prohibitedActivities", rows)} onChooseIcon={(group, rowId) => setIconTarget({ group, rowId })} />
            <RuleList group="restrictions" label="D. Restrictions / Conditions" rows={rules.restrictions} iconUrls={iconUrls} mpa={selectedMpaForRules} onChange={(rows) => updateRules("restrictions", rows)} onChooseIcon={(group, rowId) => setIconTarget({ group, rowId })} />
            <RuleList group="penalties" label="E. Penalties / Fines" rows={rules.penalties} iconUrls={iconUrls} mpa={selectedMpaForRules} onChange={(rows) => updateRules("penalties", rows)} onChooseIcon={() => undefined} />
          </div>
          <DialogFooter className="sticky bottom-0 shrink-0 border-t border-slate-700 bg-slate-900 px-5 py-4 sm:px-8">
            <Button type="button" variant="outline" className="border-slate-600 bg-slate-800 text-slate-100 hover:!border-slate-500 hover:!bg-slate-700 hover:!text-white focus-visible:ring-sky-400" onClick={requestClose}>Cancel</Button>
            <Button type="button" className="bg-sky-600 text-white hover:!bg-sky-500 hover:!text-white focus-visible:ring-sky-300" onClick={save}>{mode === "create" ? "Add Ordinance" : "Save Changes"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
        <AlertDialogContent className="border-slate-700 bg-slate-900 text-slate-100">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-white">Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription className="text-slate-300">Your ordinance edits have not been saved.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-slate-600 bg-slate-800 text-slate-100 hover:!bg-slate-700 hover:!text-white">Keep Editing</AlertDialogCancel>
            <AlertDialogAction className="bg-red-700 text-white hover:!bg-red-600 hover:!text-white" onClick={(event) => { event.preventDefault(); setDiscardOpen(false); onClose(); }}>Discard and Exit</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {iconTarget && <OrdinanceIconSelector
        open
        onOpenChange={(nextOpen) => { if (!nextOpen) setIconTarget(null); }}
        category={iconTarget.group === "permittedActivities" ? "allowed" satisfies OrdinanceIconCategory : "prohibited"}
        selectedIconKey={rules[iconTarget.group].find((rule) => rule.id === iconTarget.rowId)?.iconKey}
        role={role}
        actorId={actorId}
        darkTheme
        onSelect={(icon) => {
          updateRules(iconTarget.group, rules[iconTarget.group].map((rule) => rule.id === iconTarget.rowId ? { ...rule, iconKey: icon.iconKey } : rule));
        }}
      />}
    </>
  );
}

export function OrdinanceRecordDetails({
  ordinance,
  linkedMpa,
  ordinances,
  relationships,
}: {
  ordinance: Ordinance;
  linkedMpa?: MPA;
  ordinances: Ordinance[];
  relationships: OrdinanceRelationship[];
}) {
  const iconUrls = useIconUrls(true);
  const rules = ordinanceRulesDraft(ordinance);
  const status = currentStatus(ordinance);
  const previewMpas = useMemo(() => linkedMpa ? [linkedMpa] : [], [linkedMpa]);
  const showMapBoundary = !!linkedMpa && hasValidPublishedPolygon(linkedMpa);
  const outgoingRelationships = relationships.filter((relationship) => relationship.sourceOrdinanceId === ordinance.id);
  const incomingRelationships = relationships.filter((relationship) => relationship.targetOrdinanceId === ordinance.id);
  const currentStatusForMpa = currentOrdinanceStatusForMpa(ordinance, ordinances, relationships);
  const currentResolution = linkedMpa
    ? resolveCurrentOrdinanceForMpa(linkedMpa.id, ordinances, relationships)
    : undefined;
  const ordinanceLabel = (id: string) => {
    const related = ordinances.find((item) => item.id === id);
    return related ? `${related.number} — ${related.title}` : "Missing ordinance record";
  };
  const relationshipVerb: Record<OrdinanceRelationship["type"], string> = {
    amends: "Amends",
    replaces: "Replaces",
    repeals: "Repeals",
  };
  const relationshipPastVerb: Record<OrdinanceRelationship["type"], string> = {
    amends: "Amended",
    replaces: "Replaced",
    repeals: "Repealed",
  };
  const ruleSection = (title: string, entries: OrdinanceRuleDraft[], showIcons = false) => {
    if (entries.length === 0) {
      const emptyLabel = title === "B. Permitted / Allowed Activities"
        ? "No permitted activities recorded."
        : title === "C. Prohibited Activities"
          ? "No prohibited activities recorded."
          : title === "D. Restrictions / Conditions"
            ? "No restrictions / conditions recorded."
            : title === "E. Penalties / Fines"
              ? "No penalties / fines recorded."
              : "No records available.";
      return <section className="rounded-md border border-slate-300 bg-slate-50 p-4"><h3 className="border-b border-slate-300 pb-3 text-sm font-bold uppercase tracking-wide text-slate-900">{title}</h3><p className="mt-3 text-sm text-slate-600">{emptyLabel}</p></section>;
    }
    return (
      <section className="rounded-md border border-slate-300 bg-slate-50 p-4">
        <h3 className="border-b border-slate-300 pb-3 text-sm font-bold uppercase tracking-wide text-slate-900">{title}</h3>
        <ul className="mt-3 space-y-2">
          {entries.map((entry) => (
            <li key={entry.id} className="flex items-start gap-3 rounded-md border border-slate-300 bg-white p-3">
              {showIcons && <ActivityIcon iconKey={entry.iconKey} iconUrls={iconUrls} />}
              <div className="min-w-0 text-sm text-slate-700">
                <p className="font-semibold text-slate-900">{entry.name || "Not specified"}</p>
                <p className="mt-1 text-xs text-slate-600">Applies to: {ruleScopeDisplayLabel(entry, linkedMpa)}</p>
                {entry.description && <p className="mt-1 whitespace-pre-wrap text-slate-700">{entry.description}</p>}
                {title === "E. Penalties / Fines" && entry.amount !== undefined && <p className="mt-1 font-medium text-slate-900">Amount: PHP {entry.amount.toLocaleString()}</p>}
              </div>
            </li>
          ))}
        </ul>
      </section>
    );
  };
  return (
    <div className="space-y-4 bg-white p-5 text-sm text-slate-700">
      <section className="rounded-md border border-slate-300 bg-slate-50 p-4">
        <h3 className="border-b border-slate-300 pb-3 text-sm font-bold uppercase tracking-wide text-slate-900">A. Ordinance / Legal Information</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <p><span className="text-slate-700">Ordinance Number:</span> <span className="font-medium text-slate-900">{ordinance.number}</span></p>
          <p><span className="text-slate-700">Legal Status:</span> <Badge variant={status === "active" || status === "amended" ? "default" : "destructive"}>{statusLabel[status]}</Badge></p>
          <p><span className="text-slate-700">Ordinance Title:</span> <span className="font-medium text-slate-900">{ordinance.title}</span></p>
          <p><span className="text-slate-700">Issuing Body:</span> <span className="font-medium text-slate-900">{ordinance.issuingBody || "Not available"}</span></p>
          <p><span className="text-slate-700">Date / Year Approved:</span> <span className="font-medium text-slate-900">{ordinance.dateEnacted || "Not available"}</span></p>
          <p><span className="text-slate-700">Related MPA:</span> <span className="font-medium text-slate-900">{linkedMpa?.name || "Not linked"}</span></p>
          {ordinance.sourceReference && <p className="sm:col-span-2"><span className="text-slate-700">Related Legal Reference:</span> <span className="font-medium text-slate-900">{ordinance.sourceReference}</span></p>}
        </div>
        {ordinance.summary && <p className="mt-3 whitespace-pre-wrap text-slate-700">{ordinance.summary}</p>}
      </section>
      <section className="rounded-md border border-slate-300 bg-slate-50 p-4">
        <h3 className="border-b border-slate-300 pb-3 text-sm font-bold uppercase tracking-wide text-slate-900">F. Legal Relationship / Ordinance History</h3>
        <div className="mt-3 space-y-2">
          <p>
            <span className="font-semibold text-slate-900">Status in legal history: </span>
            {currentStatusForMpa === "current"
              ? "Current primary ordinance"
              : currentStatusForMpa === "amended-basis"
                ? "Part of the effective amended legal basis"
                : currentStatusForMpa === "repealed"
                  ? "Repealed; no successor identified"
                  : currentStatusForMpa === "historical"
                    ? "Historical / superseded"
                    : "Unresolved"}
          </p>
          {currentResolution?.status === "resolved" && (
            <p><span className="font-semibold text-slate-900">Current primary ordinance: </span>{currentResolution.primaryOrdinance.number} — {currentResolution.primaryOrdinance.title}</p>
          )}
          {currentResolution?.status === "amended" && (
            <>
              <p><span className="font-semibold text-slate-900">Amended legal basis: </span>{currentResolution.baseOrdinance.number}, as amended by {currentResolution.latestInstrument.number}.</p>
              <p>The original remains legally relevant. Amendment details are preserved separately; rules are not automatically merged.</p>
            </>
          )}
          {currentResolution?.status === "repealed-no-successor" && (
            <p className="text-amber-800">The recorded governing ordinance has been repealed and no successor ordinance is currently identified.</p>
          )}
          {(currentResolution?.status === "ambiguous" || currentResolution?.status === "invalid") && (
            <p className="text-amber-800">Current governing ordinance could not be determined from the recorded legal relationships.</p>
          )}
          {outgoingRelationships.map((relationship) => (
            <p key={relationship.id}>
              <span className="font-semibold text-slate-900">{relationshipVerb[relationship.type]}: </span>
              {ordinanceLabel(relationship.targetOrdinanceId)}
            </p>
          ))}
          {incomingRelationships.map((relationship) => (
            <p key={relationship.id}>
              <span className="font-semibold text-slate-900">{relationshipPastVerb[relationship.type]} by: </span>
              {ordinanceLabel(relationship.sourceOrdinanceId)}
            </p>
          ))}
          {outgoingRelationships.length === 0 && incomingRelationships.length === 0 && (
            <p className="text-slate-600">No explicit relationship is recorded; legacy legal history is unknown.</p>
          )}
        </div>
      </section>
      {ruleSection("B. Permitted / Allowed Activities", rules.permittedActivities, true)}
      {ruleSection("C. Prohibited Activities", rules.prohibitedActivities, true)}
      {ruleSection("D. Restrictions / Conditions", rules.restrictions)}
      {ruleSection("E. Penalties / Fines", rules.penalties)}
      <section className="rounded-md border border-slate-300 bg-slate-50 p-4">
        <h3 className="border-b border-slate-300 pb-3 text-sm font-bold uppercase tracking-wide text-slate-900">G. Linked MPA Boundary</h3>
        {showMapBoundary && linkedMpa ? (
          <div className="relative mt-3 h-[300px] overflow-hidden rounded-md border border-slate-300 bg-white">
            <SimpleMapView mpas={previewMpas} focusMpaId={linkedMpa.id} hideLegend hideBaseMapControls interactive={false} />
          </div>
        ) : (
          <p className="mt-3 text-sm text-slate-600">No verified map boundary is available for the linked MPA.</p>
        )}
      </section>
    </div>
  );
}
