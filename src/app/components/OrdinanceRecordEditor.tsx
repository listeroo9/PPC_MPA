import { useEffect, useMemo, useRef, useState } from "react";
import { ImagePlus, Plus, X } from "lucide-react";
import { toast } from "sonner";
import type { UserRole } from "../contexts/AuthContext";
import type { OrdinanceRelationship as OrdinanceApiRelationship } from "../api/ordinances.ts";
import type {
  MPA,
  Ordinance,
  OrdinanceRelationship,
  OrdinanceRuleEntry,
  OrdinanceStatus,
} from "../data/mockData";
import { eventIsFromNestedModalPortal, hasOpenNestedModalPortal } from "../lib/nestedModalPortal";
import {
  currentOrdinanceStatusForMpa,
  resolveCurrentOrdinanceForMpa,
} from "../lib/ordinanceRelationships";
import { createClientKey } from "../lib/clientKey.ts";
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Textarea } from "./ui/textarea";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./ui/alert-dialog";

export type OrdinanceRuleGroup = "permittedActivities" | "prohibitedActivities" | "restrictions" | "penalties";

export interface OrdinanceRuleDraft {
  id: string;
  name: string;
  description: string;
  amount?: number;
  penaltyCurrency?: string;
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
  penaltyCurrency?: string;
  iconKey?: string;
  icon?: string;
  scopeType?: "mpa" | "component";
  spatialComponentId?: string;
};

const makeId = () => createClientKey("rule");

function toRuleDraft(rule: LooseRule): OrdinanceRuleDraft {
  return {
    id: rule.id,
    name: rule.name || rule.offense || rule.text || "",
    description: rule.description || "",
    amount: rule.amount,
    penaltyCurrency: rule.penaltyCurrency,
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
  allowStructureChanges = true,
}: {
  group: OrdinanceRuleGroup;
  label: string;
  rows: OrdinanceRuleDraft[];
  iconUrls: Record<string, string>;
  onChange: (rows: OrdinanceRuleDraft[]) => void;
  onChooseIcon: (group: "permittedActivities" | "prohibitedActivities", rowId: string) => void;
  mpa?: MPA;
  allowStructureChanges?: boolean;
}) {
  const hasIcons = group === "permittedActivities" || group === "prohibitedActivities";
  const primaryLabel = group === "restrictions" ? "Restriction / condition" : group === "penalties" ? "Offense / violation" : "Activity";
  const update = (index: number, changes: Partial<OrdinanceRuleDraft>) => onChange(rows.map((row, rowIndex) => rowIndex === index ? { ...row, ...changes } : row));
  const componentOptions = getPersistedRuleScopeOptions(mpa);
  return (
    <section className="space-y-3 rounded-md border border-slate-700 bg-slate-900 p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-bold uppercase tracking-wide text-slate-100">{label}</h3>
        {allowStructureChanges && <Button type="button" variant="outline" size="sm" className="h-9 border-slate-600 bg-slate-800 text-slate-100 hover:!bg-slate-700 hover:!text-white focus-visible:ring-sky-400" onClick={() => onChange([...rows, { id: makeId(), name: "", description: "" }])}>
          <Plus className="mr-1 size-4" /> Add
        </Button>}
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
                <>
                  <div className="space-y-1.5">
                    <Label className="text-slate-200">Penalty amount (optional)</Label>
                    <Input className="h-10 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" type="number" min="0" step="0.01" value={row.amount ?? ""} onChange={(event) => update(index, { amount: event.target.value === "" ? undefined : Number(event.target.value) })} />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-slate-200">Currency code (optional)</Label>
                    <Input className="h-10 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" maxLength={3} value={row.penaltyCurrency || ""} onChange={(event) => update(index, { penaltyCurrency: event.target.value.toUpperCase() })} />
                  </div>
                </>
              )}
              {hasIcons && (
                <Button type="button" variant="outline" className="h-10 justify-start self-end border-slate-600 bg-slate-950 text-slate-100 hover:!bg-slate-700 hover:!text-white focus-visible:ring-sky-400" onClick={() => onChooseIcon(group, row.id)}>
                  <ImagePlus className="mr-2 size-4" /> {row.iconKey ? `Change icon (${row.iconKey})` : "Choose icon"}
                </Button>
              )}
            </div>
            {allowStructureChanges && <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${primaryLabel.toLowerCase()} ${index + 1}`} className="size-9 shrink-0 text-slate-300 hover:!bg-red-950 hover:!text-red-200 focus-visible:ring-sky-400" onClick={() => onChange(rows.filter((_, rowIndex) => rowIndex !== index))}>
              <X className="size-4" />
            </Button>}
          </div>
        </div>
      ))}
      {rows.length === 0 && <p className="text-sm text-slate-400">No {label.toLowerCase()} recorded.</p>}
    </section>
  );
}

type OrdinanceEditorMode = "view" | "create" | "correct" | "amend" | "replace" | "repeal";

function OrdinanceInformationSection({
  ordinance,
  mode,
  onChange,
  legalStatus,
}: {
  ordinance: Ordinance;
  mode: OrdinanceEditorMode;
  onChange?: (changes: Partial<Ordinance>) => void;
  legalStatus?: OrdinanceStatus;
}) {
  const readOnly = mode === "view";
  const inputClass = "h-10 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400";
  const labelClass = readOnly ? "text-slate-700" : "text-slate-200";
  const readonlyValueClass = "min-h-10 rounded border border-slate-300 bg-white px-3 py-2 text-slate-900";
  const sourceReference = (
    <div className="space-y-1.5">
      <Label htmlFor="ordinance-related-legal-reference" className={labelClass}>Source / Legal Reference</Label>
      {readOnly
        ? <p className={readonlyValueClass}>{ordinance.sourceReference || "Not recorded"}</p>
        : <Input id="ordinance-related-legal-reference" className={inputClass} value={ordinance.sourceReference || ""} onChange={(event) => onChange?.({ sourceReference: event.target.value })} />}
      {mode === "correct" && <p className="text-xs text-slate-400">A verified source reference is required to save a correction.</p>}
    </div>
  );
  const field = (label: string, value: string | null | undefined) => (
    <div className="space-y-1.5">
      <Label className={labelClass}>{label}</Label>
      {readOnly
        ? <p className={readonlyValueClass}>{value || "Not recorded"}</p>
        : <Input
          aria-label={label}
          type={["Adoption Date", "Approval Date"].includes(label) ? "date" : "text"}
          className={`${inputClass}${["Adoption Date", "Approval Date"].includes(label) ? " [color-scheme:dark]" : ""}`}
          value={value || ""}
          disabled={mode === "correct" && ["Adoption Date", "Approval Date"].includes(label)}
          onChange={(event) => onChange?.(
            label === "Ordinance Number" ? { number: event.target.value }
              : label === "Ordinance Title" ? { title: event.target.value }
                : label === "Issuing Body" ? { issuingBody: event.target.value }
                  : label === "Adoption Date" ? { adoptionDate: event.target.value }
                    : label === "Approval Date" ? { approvalDate: event.target.value }
                      : { effectivity: event.target.value },
          )}
        />}
    </div>
  );
  return (
    <section className={`space-y-4 rounded-md border p-4 sm:p-5 ${readOnly ? "border-slate-300 bg-slate-50" : "border-slate-700 bg-slate-900"}`}>
      <h3 className={`border-b pb-3 text-sm font-bold uppercase tracking-wide ${readOnly ? "border-slate-300 text-slate-900" : "border-slate-700 text-slate-100"}`}>A. Ordinance Information</h3>
      <div className="grid gap-x-5 gap-y-4 md:grid-cols-2">
        {field("Ordinance Number", ordinance.number)}
        {field("Ordinance Title", ordinance.title)}
        {field("Issuing Body", ordinance.issuingBody)}
        {field("Adoption Date", ordinance.adoptionDate)}
        {field("Approval Date", ordinance.approvalDate)}
        {readOnly && field("Effectivity Date", ordinance.effectivity)}
        {sourceReference}
        <div className="space-y-1.5 md:col-span-2">
          <Label htmlFor="ordinance-summary" className={labelClass}>Summary / Purpose</Label>
          {readOnly
            ? <p className={`${readonlyValueClass} whitespace-pre-wrap`}>{ordinance.summary || "Not recorded"}</p>
            : <Textarea id="ordinance-summary" rows={3} className={`${inputClass} h-auto min-h-24`} value={ordinance.summary} onChange={(event) => onChange?.({ summary: event.target.value })} />}
        </div>
        {mode === "correct" && (
          <p className="text-xs text-slate-400 md:col-span-2">Adoption and approval date roles are read-only in the correction workflow.</p>
        )}
        {readOnly && legalStatus && (
          <div className="space-y-1.5">
            <Label className={labelClass}>Legal Status</Label>
            <p className={readonlyValueClass}><Badge variant={legalStatus === "active" || legalStatus === "amended" ? "default" : "destructive"}>{statusLabel[legalStatus]}</Badge></p>
          </div>
        )}
      </div>
    </section>
  );
}

function SubjectAreaSection({
  mode,
  ordinance,
  mpas,
  mpaLoading = false,
  mpaError = null,
  onRetryMpaLoad,
  selectedMpa,
  targetOrdinance,
  relationships,
  onMpaChange,
}: {
  mode: OrdinanceEditorMode;
  ordinance: Ordinance;
  mpas: MPA[];
  mpaLoading?: boolean;
  mpaError?: string | null;
  onRetryMpaLoad?: () => void;
  selectedMpa?: MPA;
  targetOrdinance?: Ordinance;
  relationships: OrdinanceApiRelationship[];
  onMpaChange?: (mpaId: string | undefined) => void;
}) {
  const readOnly = mode === "view";
  const sectionClass = readOnly ? "border-slate-300 bg-slate-50" : "border-slate-700 bg-slate-900";
  const headingClass = readOnly ? "border-slate-300 text-slate-900" : "border-slate-700 text-slate-100";
  const labelClass = readOnly ? "font-medium text-slate-800" : "font-medium text-slate-200";
  const valueClass = readOnly ? "text-slate-700" : "text-slate-100";
  const inputClass = "h-10 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400";
  const modeAction: Partial<Record<OrdinanceEditorMode, string>> = {
    create: "Independent Ordinance registration. This does not amend, replace, or repeal another Ordinance.",
    correct: "Correcting the stored representation of this same Ordinance; no new legal layer is created.",
    amend: "Amends the selected prior Ordinance through a new legal instrument.",
    replace: "Replaces the selected prior Ordinance through a new legal instrument.",
    repeal: "Repeals the selected prior Ordinance through a new legal instrument.",
  };
  const outgoingRelationship = relationships.find((relationship) => relationship.sourceOrdinance.id === ordinance.id);
  const relationshipAction = outgoingRelationship
    ? `${outgoingRelationship.type === "amends" ? "Amends" : outgoingRelationship.type === "replaces" ? "Replaces" : "Repeals"} ${outgoingRelationship.targetOrdinance.number} — ${outgoingRelationship.targetOrdinance.title}.`
    : "No outgoing legal relationship is recorded for this Ordinance.";
  const linkableMpas = mpas.filter((mpa) =>
    mpa.status === "active" && !mpa.archived && !mpa.archivedAt,
  );
  const unavailablePrimaryMpas = mode === "create"
    ? linkableMpas.filter((mpa) => mpa.primaryOrdinanceStatus !== "available")
    : [];
  const selectedMpaIsUnavailable = selectedMpa
    && !linkableMpas.some((mpa) => mpa.id === selectedMpa.id);
  const declaredAreas = [
    ...(typeof selectedMpa?.declaredAreaHa === "number"
      ? [{ label: "Declared Total MPA Area", area: selectedMpa.declaredAreaHa }]
      : []),
    ...(selectedMpa?.spatialComponents ?? [])
      .flatMap((component) => component.status !== "retired" && typeof component.declaredAreaHa === "number"
        ? [{
          label: `Declared area${component.name ? ` — ${component.name}` : ""}`,
          area: component.declaredAreaHa,
        }]
        : []),
  ];
  const localities = [
    ["Sitio", selectedMpa?.sitio],
    ["Location / Area Covered", selectedMpa?.barangay || selectedMpa?.locationDescription],
    ["Municipality / City", selectedMpa?.municipality],
    ["Province", selectedMpa?.province],
  ] as const;
  return (
    <section className={`space-y-4 rounded-md border p-4 sm:p-5 ${sectionClass}`}>
      <h3 className={`border-b pb-3 text-sm font-bold uppercase tracking-wide ${headingClass}`}>B. Subject / Area Covered</h3>
      <div className="space-y-3">
        <p><span className={labelClass}>Legal Action / Purpose:</span> <span className={valueClass}>{mode === "view" ? relationshipAction : modeAction[mode]}</span></p>
        {!readOnly && (
          <div className="max-w-xl space-y-1.5">
            <Label className={labelClass}>Related MPA (optional)</Label>
            <Select
              disabled={mpaLoading || ["amend", "replace", "repeal"].includes(mode)}
              value={ordinance.mpaId || "none"}
              onValueChange={(value) => onMpaChange?.(value === "none" ? undefined : value)}
            >
              <SelectTrigger aria-label="Related MPA" className={inputClass}><SelectValue placeholder="Select related MPA" /></SelectTrigger>
              <SelectContent className="z-[2100] border-slate-700 bg-slate-900 text-slate-100">
                <SelectItem className="text-slate-100 focus:bg-slate-700 focus:text-white data-[disabled]:text-slate-500" value="none">None</SelectItem>
                {linkableMpas.map((mpa) => {
                  const status = mpa.primaryOrdinanceStatus ?? "unknown";
                  const unavailable = mode === "create" && status !== "available";
                  const reason = status === "linked"
                    ? `Already linked to Ordinance ${mpa.primaryOrdinance?.number ?? "with an active primary Ordinance"}`
                    : status === "ambiguous"
                      ? "Current primary Ordinance requires legal-history review"
                      : status === "unknown"
                        ? "Primary Ordinance status could not be verified"
                        : "";
                  return (
                    <SelectItem
                      className="text-slate-100 focus:bg-slate-700 focus:text-white data-[disabled]:text-slate-500"
                      key={mpa.id}
                      value={mpa.id}
                      disabled={unavailable}
                    >
                      {mpa.name}{unavailable ? ` — ${reason}` : ""}
                    </SelectItem>
                  );
                })}
                {selectedMpaIsUnavailable && (
                  <SelectItem className="text-slate-400" key={selectedMpa.id} value={selectedMpa.id} disabled>
                    {selectedMpa.name} (not available for new links)
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
            {mpaLoading && <p className="text-xs text-slate-300" role="status">Loading existing MPAs…</p>}
            {mpaError && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-red-300" role="alert">
                <span>Unable to load existing MPAs.</span>
                {onRetryMpaLoad && (
                  <Button type="button" variant="outline" size="sm" onClick={onRetryMpaLoad}>
                    Retry loading MPAs
                  </Button>
                )}
              </div>
            )}
            {!mpaLoading && !mpaError && linkableMpas.length === 0 && (
              <p className="text-xs text-slate-400">No active MPAs are available to link.</p>
            )}
            {mode === "create" && <p className="text-xs text-slate-400">Choose an existing MPA to link; leaving this blank does not create an MPA.</p>}
            {unavailablePrimaryMpas.map((mpa) => (
              <p className="text-xs text-amber-300" key={`primary-status-${mpa.id}`}>
                {mpa.primaryOrdinanceStatus === "linked"
                  ? `Already linked to Ordinance ${mpa.primaryOrdinance?.number ?? "with an active primary Ordinance"}. Use Amend, Replace, or Repeal for legal changes.`
                  : mpa.primaryOrdinanceStatus === "ambiguous"
                    ? `${mpa.name}: its current primary Ordinance requires legal-history review before another primary link can be registered.`
                    : `${mpa.name}: its current primary Ordinance status could not be verified. Reload the MPA list before registering a primary link.`}
              </p>
            ))}
            {mode === "correct" && <p className="text-xs text-slate-400">Changing the linked MPA changes this Ordinance’s legal applicability and requires the correction reason and verified source above.</p>}
            {["amend", "replace", "repeal"].includes(mode) && <p className="text-xs text-slate-400">The prior Ordinance’s primary MPA association is inherited and locked for this legal-layer operation.</p>}
          </div>
        )}
        {["amend", "replace", "repeal"].includes(mode) && targetOrdinance && (
          <div className={`rounded border p-3 ${readOnly ? "border-sky-300 bg-sky-50 text-slate-800" : "border-sky-700 bg-sky-950/60 text-slate-100"}`} role="note">
            <span className="font-semibold">{mode === "amend" ? "Amending" : mode === "replace" ? "Replacing" : "Repealing"} Ordinance:</span>{" "}
            {targetOrdinance.number} — {targetOrdinance.title}. The legal target is locked.
          </div>
        )}
        {!selectedMpa && !mpaLoading && !mpaError ? (
          <p className={`rounded border p-3 ${readOnly ? "border-slate-300 bg-white text-slate-700" : "border-slate-700 bg-slate-800 text-slate-300"}`}>
            {mode === "create"
              ? "No related MPA selected. This ordinance can be registered first and linked to an MPA later."
              : mode === "view"
                ? "No MPA is linked to this Ordinance."
                : "No related MPA is linked to this Ordinance; no MPA context is available."}
          </p>
        ) : selectedMpa ? (
          <div className={`grid gap-x-5 gap-y-3 rounded border p-3 sm:grid-cols-2 ${readOnly ? "border-slate-300 bg-white" : "border-slate-700 bg-slate-800"}`}>
            <p className="sm:col-span-2"><span className={labelClass}>MPA Name:</span> <span className={valueClass}>{selectedMpa.name}</span></p>
            {localities.map(([label, value]) => (
              <p key={label}><span className={labelClass}>{label}:</span> <span className={valueClass}>{value || (label === "Location / Area Covered" ? "Not recorded" : "Not available in the current MPA record")}</span></p>
            ))}
            {selectedMpa.locationDescription && <p className="sm:col-span-2"><span className={labelClass}>Location Description:</span> <span className={valueClass}>{selectedMpa.locationDescription}</span></p>}
            {declaredAreas.length
              ? declaredAreas.map(({ label, area }) => <p key={label}><span className={labelClass}>{label}:</span> <span className={valueClass}>{area.toLocaleString()} ha</span></p>)
              : <p className={`sm:col-span-2 text-sm ${readOnly ? "text-slate-600" : "text-slate-400"}`}>Declared area is not recorded for this MPA or its current boundaries.</p>}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function OrdinanceRecordEditor({
  open,
  ordinance,
  mpas,
  ordinances,
  relationships,
  legalRelationships = [],
  role,
  actorId,
  mode = "create",
  targetOrdinance,
  saving = false,
  mpaLoading = false,
  mpaError = null,
  onRetryMpaLoad,
  focusDeleteButton = false,
  linkedMpa,
  boundaryMpa,
  linkedMpaName,
  resolutionState,
  onRequestCorrect,
  onCancelEdit,
  onRequestDelete,
  onClose,
  onSave,
}: {
  open: boolean;
  ordinance: Ordinance | null;
  mpas: MPA[];
  ordinances: Ordinance[];
  relationships: OrdinanceRelationship[];
  legalRelationships?: OrdinanceApiRelationship[];
  role: UserRole;
  actorId?: string;
  mode?: "view" | "create" | "correct" | "amend" | "replace" | "repeal";
  targetOrdinance?: Ordinance;
  saving?: boolean;
  mpaLoading?: boolean;
  mpaError?: string | null;
  onRetryMpaLoad?: () => void;
  focusDeleteButton?: boolean;
  linkedMpa?: MPA;
  boundaryMpa?: MPA;
  linkedMpaName?: string;
  resolutionState?: string;
  onRequestCorrect?: () => void;
  onCancelEdit?: () => void;
  onRequestDelete?: () => void;
  onClose: () => void;
  onSave: (ordinance: Ordinance, correctionReason: string, effectiveDate: string, relationshipNote: string) => void;
}) {
  const [form, setForm] = useState<Ordinance | null>(null);
  const [rules, setRules] = useState<OrdinanceRulesDraft | null>(null);
  const [correctionReason, setCorrectionReason] = useState("");
  const [effectiveDate, setEffectiveDate] = useState("");
  const [relationshipNote, setRelationshipNote] = useState("");
  const [baseline, setBaseline] = useState("");
  const [discardOpen, setDiscardOpen] = useState(false);
  const [iconTarget, setIconTarget] = useState<{ group: "permittedActivities" | "prohibitedActivities"; rowId: string } | null>(null);
  const nestedPortalDismissRef = useRef(false);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const iconUrls = useIconUrls(open);
  const snapshot = useMemo(
    () => JSON.stringify({ form, rules, correctionReason, effectiveDate, relationshipNote }),
    [form, rules, correctionReason, effectiveDate, relationshipNote],
  );
  const isDirty = Boolean(baseline && snapshot !== baseline);

  useEffect(() => {
    if (!open || !focusDeleteButton || mode !== "view") return;
    const frame = window.requestAnimationFrame(() => deleteButtonRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [focusDeleteButton, open, mode]);

  useEffect(() => {
    if (!open) return;
    const viewingOrCorrecting = mode === "view" || mode === "correct";
    const initial = viewingOrCorrecting && ordinance
      ? { ...ordinance }
      : {
        id: createClientKey("draft"),
        number: "",
        title: "",
        dateEnacted: "",
        effectivity: "",
        mpaId: mode === "create" ? undefined : targetOrdinance?.mpaId,
        sourceReference: "",
        issuingBody: "",
        summary: "",
        isActive: true,
        isAmended: false,
        isRepealed: false,
        isReplaced: false,
      };
    setForm(initial);
    const initialRules = ordinanceRulesDraft(viewingOrCorrecting && ordinance ? ordinance : initial);
    setRules(initialRules);
    setCorrectionReason("");
    setEffectiveDate(initial.effectivity || "");
    setRelationshipNote("");
    setBaseline(JSON.stringify({
      form: initial,
      rules: initialRules,
      correctionReason: "",
      effectiveDate: initial.effectivity || "",
      relationshipNote: "",
    }));
    setDiscardOpen(false);
  }, [open, ordinance, mode, targetOrdinance]);

  const requestClose = () => {
    if (iconTarget || document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length > 1) return;
    if (isDirty) {
      setDiscardOpen(true);
      return;
    }
    if (mode === "correct" && onCancelEdit) onCancelEdit();
    else onClose();
  };
  const discardChanges = () => {
    setDiscardOpen(false);
    if (mode === "correct" && onCancelEdit) onCancelEdit();
    else onClose();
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
  }, [open, discardOpen, iconTarget, isDirty, baseline, snapshot, mode, onCancelEdit, onClose]);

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
  const updateInformation = (changes: Partial<Ordinance>) => setForm((current) => current ? { ...current, ...changes } : current);
  const updateRules = (group: OrdinanceRuleGroup, rows: OrdinanceRuleDraft[]) => setRules((current) => current ? { ...current, [group]: rows } : current);
  const selectedMpaForRules = mpas.find((mpa) => mpa.id === form.mpaId);
  const save = () => {
    if (mode === "view") return;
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
    if (rules.penalties.some((rule) => rule.penaltyCurrency && rule.amount === undefined)) {
      toast.error("A penalty amount is required when a currency code is provided.");
      return;
    }
    if (rules.penalties.some((rule) => rule.penaltyCurrency && !/^[A-Z]{3}$/.test(rule.penaltyCurrency))) {
      toast.error("Currency codes must contain three uppercase letters.");
      return;
    }
    if (["create", "amend", "replace", "repeal"].includes(mode)
      && Object.values(rules).flat().some((rule) => !rule.name.trim() || !rule.description.trim())) {
      toast.error("Each rule needs a label and description before it can be saved.");
      return;
    }
    if (mode === "correct" && (!correctionReason.trim() || !form.sourceReference?.trim())) {
      toast.error("A correction reason and verified source reference are required.");
      return;
    }
    if (["amend", "replace", "repeal"].includes(mode) && !targetOrdinance) {
      toast.error("Select an existing Ordinance as the legal-operation target.");
      return;
    }
    onSave(ordinanceWithRules(form, rules), correctionReason.trim(), effectiveDate, relationshipNote.trim());
  };
  return (
    <>
      <Dialog open={open} modal onOpenChange={(nextOpen) => { if (!nextOpen) requestClose(); }}>
        <DialogContent
          data-testid="ordinance-view-details"
          className="manual-mpa-modal manual-mpa-dark !z-[2000] flex h-[88vh] w-[96vw] max-w-6xl flex-col gap-0 overflow-hidden rounded-sm border border-slate-400 bg-white p-0 text-slate-900 shadow-2xl sm:w-[84vw] sm:!max-w-[1100px] [&>button:last-child]:text-slate-700 [&>button:last-child]:opacity-100 [&>button:last-child]:hover:bg-slate-200 [&>button:last-child]:focus-visible:ring-2 [&>button:last-child]:focus-visible:ring-blue-700"
          onPointerDownOutside={handlePointerDownOutside}
          onEscapeKeyDown={handleDialogEscape}
        >
          <DialogHeader className="shrink-0 border-b border-slate-700 bg-slate-900 px-5 py-4 pr-14 text-left sm:px-7">
            <DialogTitle className="text-lg font-bold text-slate-100">
              {mode === "view" ? "Ordinance details"
                : mode === "create" ? "Register Ordinance"
                  : mode === "correct" ? "Correct Ordinance record"
                    : `${mode[0].toUpperCase()}${mode.slice(1)} Ordinance`}
            </DialogTitle>
            <DialogDescription className="mt-1 text-sm text-slate-300">
              {mode === "view" ? "Registered Ordinance information, the area covered, and linked MPA boundary."
                : mode === "correct" ? "Correct the stored representation of this same legal instrument."
                  : ["amend", "replace", "repeal"].includes(mode)
                    ? `Create a new legal instrument linked to ${targetOrdinance?.number || "the selected prior Ordinance"}.`
                    : "Encode an existing ordinance and its legal, geographic, and management information."}
            </DialogDescription>
          </DialogHeader>
          {mode === "view" ? (
            <div className="min-h-0 flex-1 overflow-y-auto bg-white">
              <OrdinanceRecordDetails
                ordinance={form}
                linkedMpa={linkedMpa}
                boundaryMpa={boundaryMpa}
                linkedMpaName={linkedMpaName}
                resolutionState={resolutionState}
                ordinances={ordinances}
                relationships={relationships}
                legalRelationships={legalRelationships}
                showLegalHistory={false}
                showRuleScope={false}
                showMissingRuleNames={false}
                mode={mode}
                targetOrdinance={targetOrdinance}
                boundaryHeading="G. Linked MPA Boundary"
              />
            </div>
          ) : (
          <div className="manual-mpa-modal manual-mpa-dark min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-5 sm:px-8">
            <OrdinanceInformationSection ordinance={form} mode={mode} onChange={updateInformation} />
            <SubjectAreaSection
              mode={mode}
              ordinance={form}
              mpas={mpas}
              mpaLoading={mpaLoading}
              mpaError={mpaError}
              onRetryMpaLoad={onRetryMpaLoad}
              selectedMpa={selectedMpaForRules}
              targetOrdinance={targetOrdinance}
              relationships={legalRelationships}
              onMpaChange={(mpaId) => updateInformation({ mpaId })}
            />
            {["amend", "replace", "repeal"].includes(mode) && (
              <section className="grid gap-4 rounded-md border border-sky-800 bg-sky-950/50 p-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="ordinance-relationship-effective-date" className="text-slate-200">Legal relationship effective date</Label>
                  <Input id="ordinance-relationship-effective-date" type="date" className="h-10 border-slate-600 bg-slate-900 text-slate-100 [color-scheme:dark]" value={effectiveDate} onChange={(event) => setEffectiveDate(event.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ordinance-relationship-note" className="text-slate-200">Relationship note (optional)</Label>
                  <Textarea id="ordinance-relationship-note" rows={2} className="border-slate-600 bg-slate-900 text-slate-100" value={relationshipNote} onChange={(event) => setRelationshipNote(event.target.value)} />
                </div>
              </section>
            )}
            {mode === "correct" && (
              <section className="space-y-1.5 rounded-md border border-slate-700 bg-slate-900 p-4">
                <Label htmlFor="ordinance-correction-reason" className="text-slate-200">Reason for correction (required)</Label>
                <Textarea id="ordinance-correction-reason" rows={2} className="border-slate-600 bg-slate-950 text-slate-100" value={correctionReason} onChange={(event) => setCorrectionReason(event.target.value)} />
              </section>
            )}
            <RuleList group="permittedActivities" label="C. Permitted / Allowed Activities" rows={rules.permittedActivities} iconUrls={iconUrls} mpa={selectedMpaForRules} onChange={(rows) => updateRules("permittedActivities", rows)} onChooseIcon={(group, rowId) => setIconTarget({ group, rowId })} allowStructureChanges={mode !== "correct"} />
            <RuleList group="prohibitedActivities" label="D. Prohibited Activities" rows={rules.prohibitedActivities} iconUrls={iconUrls} mpa={selectedMpaForRules} onChange={(rows) => updateRules("prohibitedActivities", rows)} onChooseIcon={(group, rowId) => setIconTarget({ group, rowId })} allowStructureChanges={mode !== "correct"} />
            <RuleList group="restrictions" label="E. Restrictions / Conditions" rows={rules.restrictions} iconUrls={iconUrls} mpa={selectedMpaForRules} onChange={(rows) => updateRules("restrictions", rows)} onChooseIcon={() => undefined} allowStructureChanges={mode !== "correct"} />
            <RuleList group="penalties" label="F. Penalties / Fines" rows={rules.penalties} iconUrls={iconUrls} mpa={selectedMpaForRules} onChange={(rows) => updateRules("penalties", rows)} onChooseIcon={() => undefined} allowStructureChanges={mode !== "correct"} />
          </div>
          )}
          <DialogFooter className="sticky bottom-0 shrink-0 border-t border-slate-700 bg-slate-900 px-5 py-4 sm:px-8">
            <Button type="button" variant="outline" className="border-slate-600 bg-slate-800 text-slate-100 hover:!border-slate-500 hover:!bg-slate-700 hover:!text-white focus-visible:ring-sky-400" onClick={requestClose}>{mode === "view" ? "Close" : "Cancel"}</Button>
            {mode === "view"
              ? <>
                {onRequestCorrect && <Button type="button" className="bg-sky-600 text-white hover:!bg-sky-500 hover:!text-white focus-visible:ring-sky-300" onClick={onRequestCorrect}>Edit / Correct</Button>}
                {role === "admin" && onRequestDelete && (
                  <Button type="button" variant="destructive" ref={deleteButtonRef} onClick={onRequestDelete}>Delete Ordinance</Button>
                )}
              </>
              : <Button type="button" disabled={saving} className="bg-sky-600 text-white hover:!bg-sky-500 hover:!text-white focus-visible:ring-sky-300" onClick={save}>{saving ? "Saving…" : mode === "create" ? "Register Ordinance" : mode === "correct" ? "Save Correction" : `${mode[0].toUpperCase()}${mode.slice(1)} Ordinance`}</Button>}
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
            <AlertDialogAction className="bg-red-700 text-white hover:!bg-red-600 hover:!text-white" onClick={(event) => { event.preventDefault(); discardChanges(); }}>{mode === "correct" ? "Discard and Return to View" : "Discard and Exit"}</AlertDialogAction>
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
  boundaryMpa = linkedMpa,
  linkedMpaName = linkedMpa?.name,
  resolutionState,
  ordinances,
  relationships,
  legalRelationships = [],
  showLegalHistory = true,
  showRuleScope = true,
  showMissingRuleNames = true,
  boundaryHeading = "G. Linked MPA Boundary",
  mode = "view",
  targetOrdinance,
}: {
  ordinance: Ordinance;
  linkedMpa?: MPA;
  boundaryMpa?: MPA;
  linkedMpaName?: string;
  resolutionState?: string;
  ordinances: Ordinance[];
  relationships: OrdinanceRelationship[];
  legalRelationships?: OrdinanceApiRelationship[];
  showLegalHistory?: boolean;
  showRuleScope?: boolean;
  showMissingRuleNames?: boolean;
  boundaryHeading?: string;
  mode?: OrdinanceEditorMode;
  targetOrdinance?: Ordinance;
}) {
  const iconUrls = useIconUrls(true);
  const rules = ordinanceRulesDraft(ordinance);
  const status = currentStatus(ordinance);
  const previewMpas = useMemo(() => boundaryMpa ? [boundaryMpa] : [], [boundaryMpa]);
  const showMapBoundary = !!boundaryMpa && hasValidPublishedPolygon(boundaryMpa);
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
      const emptyLabel = title === "C. Permitted / Allowed Activities"
        ? "No permitted activities recorded."
        : title === "D. Prohibited Activities"
          ? "No prohibited activities recorded."
          : title === "E. Restrictions / Conditions"
            ? "No restrictions / conditions recorded."
            : title === "F. Penalties / Fines"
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
                {(entry.name || showMissingRuleNames) && <p className="font-semibold text-slate-900">{entry.name || "Not specified"}</p>}
                {showRuleScope && <p className="mt-1 text-xs text-slate-600">Applies to: {ruleScopeDisplayLabel(entry, linkedMpa)}</p>}
                {entry.description && <p className={`${entry.name || showMissingRuleNames || showRuleScope ? "mt-1 " : ""}whitespace-pre-wrap text-slate-700`}>{entry.description}</p>}
                {title === "F. Penalties / Fines" && entry.amount !== undefined && <p className="mt-1 font-medium text-slate-900">Amount: {entry.penaltyCurrency ? `${entry.penaltyCurrency} ` : ""}{entry.amount.toLocaleString()}</p>}
              </div>
            </li>
          ))}
        </ul>
      </section>
    );
  };
  return (
    <div className="space-y-4 bg-white p-5 text-sm text-slate-700">
      <OrdinanceInformationSection
        ordinance={ordinance}
        mode={mode}
        legalStatus={status}
      />
      {resolutionState && <p className="rounded-md border border-slate-300 bg-slate-50 p-4"><span className="font-medium text-slate-900">Effective resolution:</span> <span className="capitalize text-slate-700">{resolutionState}</span></p>}
      <SubjectAreaSection mode={mode} ordinance={ordinance} mpas={linkedMpa ? [linkedMpa] : []} selectedMpa={linkedMpa} targetOrdinance={targetOrdinance} relationships={legalRelationships} />
      {showLegalHistory && <section className="rounded-md border border-slate-300 bg-slate-50 p-4">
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
      </section>}
      {ruleSection("C. Permitted / Allowed Activities", rules.permittedActivities, true)}
      {ruleSection("D. Prohibited Activities", rules.prohibitedActivities, true)}
      {ruleSection("E. Restrictions / Conditions", rules.restrictions)}
      {ruleSection("F. Penalties / Fines", rules.penalties)}
      <section className="rounded-md border border-slate-300 bg-slate-50 p-4">
        <h3 className="border-b border-slate-300 pb-3 text-sm font-bold uppercase tracking-wide text-slate-900">{boundaryHeading}</h3>
        {showMapBoundary && boundaryMpa ? (
          <div className="relative mt-3 h-[300px] overflow-hidden rounded-md border border-slate-300 bg-white">
            <SimpleMapView mpas={previewMpas} focusMpaId={boundaryMpa.id} hideLegend hideBaseMapControls interactive={false} />
          </div>
        ) : (
          <p className="mt-3 text-sm text-slate-600">No verified map boundary is available for the linked MPA.</p>
        )}
      </section>
    </div>
  );
}
