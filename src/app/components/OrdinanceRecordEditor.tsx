import { useEffect, useId, useMemo, useRef, useState } from "react";
import { DialogPresence } from "./ds/DialogPresence";
import { ImagePlus, Plus, X } from "lucide-react";
import type { UserRole } from "../contexts/AuthContext";
import type {
  MpaLegalStanding,
  OrdinanceLegalEffect,
  OrdinanceLifecycleStatus,
  OrdinanceRelationship as OrdinanceApiRelationship,
  OrdinanceSourceDocument,
} from "../api/ordinances.ts";
import { OrdinanceLegalStandingPanel } from "./OrdinanceLegalStandingPanel";
import {
  CITATION_UNVERIFIED_NOTE,
  citationProblem,
  effectiveDateProblem,
  isLegalLifecycleAction,
  legalProposalBanner,
  legalProposalTitle,
  legalScopeProblem,
  type LegalScopeMpa,
} from "../lib/ordinanceLegalLifecycle.ts";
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
import { recordedLegalDateText, type LegalDateRole } from "../lib/ordinanceLegalDates.ts";
import { hasValidPublishedPolygon } from "../lib/publicOrdinanceView";
import type { OrdinanceIconCategory } from "../lib/ordinanceIconLibrary";
import { ActivityIcon } from "./ds/ActivityIcon";
import { ActivityIconLabel } from "./ActivityIconLabel";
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
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { InlineAlert } from "./ds/InlineAlert";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Textarea } from "./ui/textarea";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./ui/alert-dialog";
import { NativeSelect } from "./ui/native-select";
import { FieldErrorText } from "./ds/Field";
import { useGuidedValidation } from "./ds/useGuidedValidation";
import { invalidControlProps, type FieldErrors } from "../lib/guidedValidation";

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

function RuleList({
  group,
  label,
  rows,
  onChange,
  onChooseIcon,
  mpa,
  allowStructureChanges = true,
}: {
  group: OrdinanceRuleGroup;
  label: string;
  rows: OrdinanceRuleDraft[];
  onChange: (rows: OrdinanceRuleDraft[]) => void;
  onChooseIcon: (group: "permittedActivities" | "prohibitedActivities", rowId: string) => void;
  mpa?: MPA;
  allowStructureChanges?: boolean;
}) {
  const uid = useId();
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const hasIcons = group === "permittedActivities" || group === "prohibitedActivities";
  const primaryLabel = group === "restrictions" ? "Restriction / condition" : group === "penalties" ? "Offense / violation" : "Activity";
  const rowNoun = group === "restrictions" ? "Restriction" : group === "penalties" ? "Penalty" : group === "prohibitedActivities" ? "Prohibited activity" : "Permitted activity";
  const update = (index: number, changes: Partial<OrdinanceRuleDraft>) => onChange(rows.map((row, rowIndex) => rowIndex === index ? { ...row, ...changes } : row));
  const componentOptions = getPersistedRuleScopeOptions(mpa);
  const headingId = `${uid}-heading`;
  /** Removing a row removes the button that had focus; move focus to a neighbouring row's name field, else the Add button. */
  const removeRow = (index: number) => {
    const nextId = rows[index + 1]?.id ?? rows[index - 1]?.id;
    onChange(rows.filter((_, rowIndex) => rowIndex !== index));
    window.requestAnimationFrame(() => {
      const next = nextId ? document.getElementById(`${uid}-${nextId}-name`) : null;
      (next ?? addButtonRef.current)?.focus();
    });
  };
  const addRow = () => {
    const id = makeId();
    onChange([...rows, { id, name: "", description: "" }]);
    window.requestAnimationFrame(() => document.getElementById(`${uid}-${id}-name`)?.focus());
  };
  return (
    <section aria-labelledby={headingId} className="space-y-4">
      <div className="flex items-center justify-between gap-3 border-b border-line pb-2">
        <h3 id={headingId} className="text-base font-semibold text-fg">{label}</h3>
        {allowStructureChanges && <Button ref={addButtonRef} type="button" variant="secondary" size="sm" aria-label={`Add ${rowNoun.toLowerCase()}`} onClick={addRow}>
          <Plus className="mr-1 size-4" /> Add
        </Button>}
      </div>
      {rows.map((row, index) => (
        <div key={row.id} role="group" aria-label={`${rowNoun} ${index + 1}`} className="space-y-3 rounded-lg border border-line bg-surface-raised/40 p-3 sm:p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-semibold text-fg">{rowNoun} {index + 1}</p>
            {allowStructureChanges && <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${rowNoun.toLowerCase()} ${index + 1}`} className="text-danger hover:bg-danger-bg hover:text-danger" onClick={() => removeRow(index)}>
              <X className="mr-1 size-4" /> Remove
            </Button>}
          </div>
          <div className="flex items-start gap-3">
            {hasIcons && <ActivityIcon iconKey={row.iconKey} showUnavailable />}
            <div className="grid min-w-0 flex-1 gap-3 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.3fr)]">
              <div className="space-y-1.5 md:col-span-2">
                <Label htmlFor={`${uid}-${row.id}-scope`} className="text-fg-secondary">Rule applies to</Label>
                <Select
                  value={getOrdinanceRuleScope(row).scopeType === "component" ? `component:${row.spatialComponentId || ""}` : "mpa"}
                  onValueChange={(value) => value === "mpa"
                    ? update(index, { scopeType: "mpa", spatialComponentId: undefined })
                    : update(index, { scopeType: "component", spatialComponentId: value.slice("component:".length) })}
                >
                  <SelectTrigger id={`${uid}-${row.id}-scope`} aria-label={`${rowNoun} ${index + 1} scope`} className="h-10 w-full pointer-coarse:h-11">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="z-[2100]">
                    <SelectItem value="mpa">Entire MPA</SelectItem>
                    {componentOptions.map((option) => (
                      <SelectItem key={option.id} value={`component:${option.id}`}>{option.label}</SelectItem>
                    ))}
                    {getOrdinanceRuleScope(row).scopeType === "component"
                      && !componentOptions.some((option) => option.id === row.spatialComponentId)
                      && row.spatialComponentId
                      && <SelectItem value={`component:${row.spatialComponentId}`} disabled>{ruleScopeDisplayLabel(row, mpa)}</SelectItem>}
                  </SelectContent>
                </Select>
                {getOrdinanceRuleScope(row).scopeType === "component"
                  && !componentOptions.some((option) => option.id === row.spatialComponentId)
                  && <p className="text-sm text-warning">{ruleScopeDisplayLabel(row, mpa)}. This historical reference is retained; choose an active component to change its scope.</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${uid}-${row.id}-name`} className="text-fg-secondary">{primaryLabel}{allowStructureChanges && <span aria-hidden="true" className="ml-0.5 text-danger">*</span>}</Label>
                <Input id={`${uid}-${row.id}-name`} aria-required={allowStructureChanges || undefined} className="h-10 pointer-coarse:h-11" value={row.name} onChange={(event) => update(index, { name: event.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${uid}-${row.id}-description`} className="text-fg-secondary">{group === "permittedActivities" ? "Description / condition" : group === "penalties" ? "Penalty description" : "Description"}{allowStructureChanges && <span aria-hidden="true" className="ml-0.5 text-danger">*</span>}</Label>
                <Textarea id={`${uid}-${row.id}-description`} aria-required={allowStructureChanges || undefined} className="min-h-20" rows={3} value={row.description} onChange={(event) => update(index, { description: event.target.value })} />
              </div>
              {group === "penalties" && (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor={`${uid}-${row.id}-amount`} className="text-fg-secondary">Penalty amount</Label>
                    <Input id={`${uid}-${row.id}-amount`} className="h-10 pointer-coarse:h-11" type="number" min="0" step="0.01" value={row.amount ?? ""} onChange={(event) => update(index, { amount: event.target.value === "" ? undefined : Number(event.target.value) })} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`${uid}-${row.id}-currency`} className="text-fg-secondary">Currency code <span className="font-normal text-fg-muted">(needs an amount)</span></Label>
                    <Input id={`${uid}-${row.id}-currency`} className="h-10 pointer-coarse:h-11" maxLength={3} value={row.penaltyCurrency || ""} onChange={(event) => update(index, { penaltyCurrency: event.target.value.toUpperCase() })} />
                  </div>
                </>
              )}
              {hasIcons && (
                <Button type="button" variant="secondary" className="h-10 justify-start self-end pointer-coarse:h-11" onClick={() => onChooseIcon(group, row.id)}>
                  <ImagePlus className="mr-2 size-4" /> <span className="sr-only">{`${rowNoun} ${index + 1} icon: `}</span>{row.iconKey ? <span className="min-w-0 truncate">Change icon (<ActivityIconLabel iconKey={row.iconKey} />)</span> : "Choose icon"}
                </Button>
              )}
            </div>
          </div>
        </div>
      ))}
      {rows.length === 0 && <p className="text-sm text-fg-muted">No {label.replace(/^[A-Z]\.\s*/, "").toLowerCase()} recorded.</p>}
    </section>
  );
}

type OrdinanceEditorMode = "view" | "create" | "correct" | "amend" | "replace" | "repeal";

function OrdinanceInformationSection({
  ordinance,
  mode,
  onChange,
  legalStatus,
  legalProposal = false,
  fieldErrors = {},
}: {
  ordinance: Ordinance;
  mode: OrdinanceEditorMode;
  /** Field messages shown after a blocked save, keyed by control id (lib/guidedValidation). */
  fieldErrors?: FieldErrors;
  onChange?: (changes: Partial<Ordinance>) => void;
  legalStatus?: OrdinanceStatus;
  /** Staff proposing an amendment, replacement or repeal: the reference is a written citation, required and unverified. */
  legalProposal?: boolean;
}) {
  const readOnly = mode === "view";
  const inputClass = "h-10 pointer-coarse:h-11";
  const labelClass = "text-fg-secondary";
  const readonlyValueClass = "min-h-10 select-text break-words rounded-md border border-line bg-surface-raised px-3 py-2 text-fg";
  const fieldIds: Record<string, string> = {
    "Ordinance Number": "ordinance-editor-number",
    "Ordinance Title": "ordinance-editor-title",
    "Issuing Body": "ordinance-editor-issuing-body",
    "Adoption Date": "ordinance-editor-adoption-date",
    "Approval Date": "ordinance-editor-approval-date",
    "Enacted Date": "ordinance-editor-enacted-date",
    "Effectivity Date": "ordinance-editor-effectivity-date",
  };
  // UX-11B: four separate legal dates. A correction never changes them: adoption and approval are stored role records with their own
  // provenance, and correcting enactment or effectivity waits for a legal-relationship safeguard (those controls are shown, not enabled).
  const dateLabels = ["Adoption Date", "Approval Date", "Enacted Date", "Effectivity Date"];
  const recordedText = (role: LegalDateRole) => {
    const dates = role === "adoption" ? ordinance.recordedAdoptionDates : ordinance.recordedApprovalDates;
    return dates ? recordedLegalDateText(dates, role) : undefined;
  };
  const requiredLabels = ["Ordinance Number", "Ordinance Title", "Issuing Body"];
  const sourceReference = (
    <div className="space-y-1.5">
      <Label htmlFor="ordinance-related-legal-reference" className={labelClass}>
        {legalProposal ? "Written legal citation" : "Source / Legal Reference"}
        {legalProposal && <span aria-hidden="true" className="ml-0.5 text-danger">*</span>}
        {legalProposal && <Badge variant="warning" className="ml-2 align-middle">Unverified</Badge>}
      </Label>
      {readOnly
        ? <p className={readonlyValueClass}>{ordinance.sourceReference || "Not recorded"}</p>
        : <Input id="ordinance-related-legal-reference" required={legalProposal} className={inputClass} value={ordinance.sourceReference || ""} {...invalidControlProps("ordinance-related-legal-reference", fieldErrors["ordinance-related-legal-reference"], legalProposal ? "ordinance-citation-note" : undefined)} onChange={(event) => onChange?.({ sourceReference: event.target.value })} />}
      {!readOnly && <FieldErrorText id="ordinance-related-legal-reference" error={fieldErrors["ordinance-related-legal-reference"] || null} />}
      {legalProposal && <p id="ordinance-citation-note" className="text-sm text-fg-muted" data-testid="citation-unverified-note">{CITATION_UNVERIFIED_NOTE}</p>}
      {mode === "correct" && <p className="text-sm text-fg-muted">A correction needs a source: this reference, or a verified source document chosen below.</p>}
    </div>
  );
  /** `recorded`: how stored role dates read when they need more than one plain date (historical role name, differing values). */
  const field = (label: string, value: string | null | undefined, recorded?: string) => {
    const isDate = dateLabels.includes(label);
    const noteId = `${fieldIds[label]}-recorded`;
    const showRecordedNote = !readOnly && recorded && recorded !== (value || "");
    return (
      <div className="space-y-1.5">
        <Label htmlFor={readOnly ? undefined : fieldIds[label]} className={labelClass}>{label}{!readOnly && requiredLabels.includes(label) && <span aria-hidden="true" className="ml-0.5 text-danger">*</span>}</Label>
        {readOnly
          ? <p className={readonlyValueClass}>{recorded || value || "Not recorded"}</p>
          : <Input
            id={fieldIds[label]}
            required={requiredLabels.includes(label)}
            type={isDate ? "date" : "text"}
            // the modal's own theme-aware color-scheme applies (a forced dark scheme hid the calendar icon in Light mode)
            className={inputClass}
            value={value || ""}
            // Adoption and approval are stored role records and stay read-only in a correction (UX-11B D3). Enacted and effectivity
            // corrections are checked by the server against the recorded legal relationships (and may need a confirmation).
            disabled={mode === "correct" && (label === "Adoption Date" || label === "Approval Date")}
            {...invalidControlProps(fieldIds[label], fieldErrors[fieldIds[label]], showRecordedNote ? noteId : undefined)}
            onChange={(event) => onChange?.(
              label === "Ordinance Number" ? { number: event.target.value }
                : label === "Ordinance Title" ? { title: event.target.value }
                  : label === "Issuing Body" ? { issuingBody: event.target.value }
                    : label === "Adoption Date" ? { adoptionDate: event.target.value }
                      : label === "Approval Date" ? { approvalDate: event.target.value }
                        : label === "Enacted Date" ? { dateEnacted: event.target.value }
                          : { effectivity: event.target.value },
            )}
          />}
        {!readOnly && <FieldErrorText id={fieldIds[label]} error={fieldErrors[fieldIds[label]] || null} />}
        {showRecordedNote && <p id={noteId} className="text-xs text-fg-secondary">Recorded: {recorded}</p>}
      </div>
    );
  };
  return (
    <section aria-labelledby="ordinance-editor-identity" className={readOnly ? "space-y-4 rounded-md border border-line bg-surface-raised p-4 sm:p-5" : "space-y-4"}>
      <h3 id="ordinance-editor-identity" className={readOnly ? "border-b border-line pb-3 text-sm font-bold uppercase tracking-wide text-fg" : "border-b border-line pb-2 text-base font-semibold text-fg"}>A. Ordinance Information</h3>
      <div className="grid gap-x-5 gap-y-4 md:grid-cols-2">
        {field("Ordinance Number", ordinance.number)}
        {field("Ordinance Title", ordinance.title)}
        {field("Issuing Body", ordinance.issuingBody)}
        {field("Adoption Date", ordinance.adoptionDate, recordedText("adoption"))}
        {field("Approval Date", ordinance.approvalDate, recordedText("approval"))}
        {field("Enacted Date", ordinance.dateEnacted)}
        {field("Effectivity Date", ordinance.effectivity)}
        {!readOnly && mode !== "correct" && (
          <p className="text-sm text-fg-muted md:col-span-2" data-testid="legal-dates-note">
            Each date is a separate legal fact; leave a date blank when the source does not record it.
            {isLegalLifecycleAction(mode) && " The legal relationship effective date (below) is when this change takes legal effect and takes precedence over this instrument's effectivity date."}
          </p>
        )}
        {sourceReference}
        <div className="space-y-1.5 md:col-span-2">
          <Label htmlFor="ordinance-summary" className={labelClass}>Summary / Purpose</Label>
          {readOnly
            ? <p className={`${readonlyValueClass} whitespace-pre-wrap`}>{ordinance.summary || "Not recorded"}</p>
            : <Textarea id="ordinance-summary" rows={3} className="min-h-24" value={ordinance.summary} onChange={(event) => onChange?.({ summary: event.target.value })} />}
        </div>
        {mode === "correct" && (
          <p className="text-sm text-fg-muted md:col-span-2" data-testid="legal-dates-correction-note">
            Adoption and approval date roles are read-only in the correction workflow. Changing the enacted or effectivity date can change legal ordering, scheduled legal changes and public ordinance information: it is checked against the recorded legal relationships when you save, and a change in calculated legal standing must be confirmed.
          </p>
        )}
        {readOnly && legalStatus && (
          <div className="space-y-1.5">
            <Label className={labelClass}>Recorded Legal Status</Label>
            <p className={readonlyValueClass}><Badge variant={legalStatus === "active" || legalStatus === "amended" ? "default" : "destructive"}>{statusLabel[legalStatus]}</Badge></p>
            <p className="text-xs text-fg-muted">As stored on the ordinance. Its legal effect is worked out from amendment, replacement and repeal relationships, shown under Legal standing.</p>
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * UX-11: an MPA linked to an ordinance, with its own MPA record when that record could be loaded. Date established belongs to the MPA
 * record, so each linked MPA shows its own date; a record that could not be loaded is never replaced by another MPA's data.
 */
export interface LinkedMpaEstablishment {
  id: string;
  name: string;
  relationshipScope: string;
  isPrimary: boolean;
  mpa?: MPA;
}

const ESTABLISHMENT_HELP = "Used to determine MPA age eligibility for MEAT assessments.";

/**
 * The link's relationship in plain words (presentation only; the stored scope and primary flag are unchanged). A primary link whose scope is
 * also "primary" reads "Primary MPA" once instead of "primary · primary"; a different scope keeps its own meaning beside the primary flag.
 */
function relationshipLabel(scope: string, isPrimary: boolean) {
  if (!isPrimary) return scope;
  return scope.trim().toLowerCase() === "primary" ? "Primary MPA" : `${scope} · Primary MPA`;
}

/** The stored date, "Not recorded" for a loaded MPA without one, and never a missing date for a record that is not loaded. */
function establishmentText(mpa: MPA | undefined, loading: boolean) {
  if (mpa) return mpa.dateEstablished || "Not recorded";
  return loading ? "Loading the MPA record…" : "Unavailable — the MPA record could not be loaded";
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
  legalProposal = false,
  establishment = false,
  linkedMpas,
  onMpaMetadataAction,
  mpaMetadataActionLabel,
  recordsLoading,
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
  /** Staff legal proposal: the affected MPAs are chosen explicitly in their own section, so the single locked MPA control is not shown. */
  legalProposal?: boolean;
  /** Show the selected MPA's date established (read-only; it is maintained on the MPA record). Off for the public presentation. */
  establishment?: boolean;
  /** Details view: every linked MPA with its own date established and, when allowed, its own metadata action. */
  linkedMpas?: LinkedMpaEstablishment[];
  onMpaMetadataAction?: (mpaId: string) => void;
  mpaMetadataActionLabel?: string;
  /** Whether the MPA records behind `linkedMpas` are still loading (only the date lines use it). */
  recordsLoading?: boolean;
}) {
  const readOnly = mode === "view";
  const labelClass = readOnly ? "font-medium text-fg" : "font-medium text-fg-secondary";
  const valueClass = readOnly ? "text-fg-secondary" : "text-fg";
  const inputClass = "h-10 pointer-coarse:h-11";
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
    <section aria-labelledby="ordinance-editor-subject" className={readOnly ? "space-y-4 rounded-md border border-line bg-surface-raised p-4 sm:p-5" : "space-y-4"}>
      <h3 id="ordinance-editor-subject" className={readOnly ? "border-b border-line pb-3 text-sm font-bold uppercase tracking-wide text-fg" : "border-b border-line pb-2 text-base font-semibold text-fg"}>B. Subject / Area Covered</h3>
      <div className="space-y-3">
        <p><span className={labelClass}>Legal Action / Purpose:</span> <span className={valueClass}>{mode === "view" ? relationshipAction : modeAction[mode]}</span></p>
        {!readOnly && !legalProposal && (
          <div className="max-w-xl space-y-1.5">
            <Label htmlFor="ordinance-editor-related-mpa" className={labelClass}>Related MPA</Label>
            <Select
              disabled={mpaLoading || ["amend", "replace", "repeal"].includes(mode)}
              value={ordinance.mpaId || "none"}
              onValueChange={(value) => onMpaChange?.(value === "none" ? undefined : value)}
            >
              <SelectTrigger id="ordinance-editor-related-mpa" aria-label="Related MPA" className={`${inputClass} w-full`}><SelectValue placeholder="Select related MPA" /></SelectTrigger>
              <SelectContent className="z-[2100]">
                <SelectItem value="none">None</SelectItem>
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
                      key={mpa.id}
                      value={mpa.id}
                      disabled={unavailable}
                    >
                      {mpa.name}{unavailable ? ` — ${reason}` : ""}
                    </SelectItem>
                  );
                })}
                {selectedMpaIsUnavailable && (
                  <SelectItem key={selectedMpa.id} value={selectedMpa.id} disabled>
                    {selectedMpa.name} (not available for new links)
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
            {mpaLoading && <p className="text-sm text-fg-secondary" role="status">Loading existing MPAs…</p>}
            {mpaError && (
              <div className="flex flex-wrap items-center gap-2 text-sm text-danger" role="alert">
                <span>Unable to load existing MPAs.</span>
                {onRetryMpaLoad && (
                  <Button type="button" variant="secondary" size="sm" onClick={onRetryMpaLoad}>
                    Retry loading MPAs
                  </Button>
                )}
              </div>
            )}
            {!mpaLoading && !mpaError && linkableMpas.length === 0 && (
              <p className="text-sm text-fg-muted">No active MPAs are available to link.</p>
            )}
            {mode === "create" && <p className="text-sm text-fg-muted">Choose an existing MPA to link; leaving this blank does not create an MPA.</p>}
            {unavailablePrimaryMpas.map((mpa) => (
              <p className="text-sm text-warning" key={`primary-status-${mpa.id}`}>
                {mpa.primaryOrdinanceStatus === "linked"
                  ? `Already linked to Ordinance ${mpa.primaryOrdinance?.number ?? "with an active primary Ordinance"}. Use Amend, Replace, or Repeal for legal changes.`
                  : mpa.primaryOrdinanceStatus === "ambiguous"
                    ? `${mpa.name}: its current primary Ordinance requires legal-history review before another primary link can be registered.`
                    : `${mpa.name}: its current primary Ordinance status could not be verified. Reload the MPA list before registering a primary link.`}
              </p>
            ))}
            {mode === "correct" && <p className="text-sm text-fg-muted">Changing the linked MPA changes this Ordinance’s legal applicability and requires the correction reason and verified source above.</p>}
            {["amend", "replace", "repeal"].includes(mode) && !legalProposal && <p className="text-sm text-fg-muted">The prior Ordinance’s primary MPA association is inherited and locked for this legal-layer operation.</p>}
          </div>
        )}
        {["amend", "replace", "repeal"].includes(mode) && targetOrdinance && (
          <div className="rounded-lg border border-info-line bg-info-bg p-3 text-fg" role="note">
            <span className="font-semibold">{mode === "amend" ? "Amending" : mode === "replace" ? "Replacing" : "Repealing"} Ordinance:</span>{" "}
            {targetOrdinance.number} — {targetOrdinance.title}. The legal target is locked.
          </div>
        )}
        {!selectedMpa && !mpaLoading && !mpaError ? (
          <p className="rounded-lg border border-line bg-surface-raised p-3 text-fg-secondary">
            {mode === "create"
              ? "No related MPA selected. This ordinance can be registered first and linked to an MPA later."
              : mode === "view"
                ? "No MPA is linked to this Ordinance."
                : "No related MPA is linked to this Ordinance; no MPA context is available."}
          </p>
        ) : selectedMpa ? (
          <div className="grid gap-x-5 gap-y-3 rounded-lg border border-line bg-surface-raised/40 p-3 sm:grid-cols-2">
            <p className="sm:col-span-2"><span className={labelClass}>MPA Name:</span> <span className={valueClass}>{selectedMpa.name}</span></p>
            {localities.map(([label, value]) => (
              <p key={label}><span className={labelClass}>{label}:</span> <span className={valueClass}>{value || (label === "Location / Area Covered" ? "Not recorded" : "Not available in the current MPA record")}</span></p>
            ))}
            {selectedMpa.locationDescription && <p className="sm:col-span-2"><span className={labelClass}>Location Description:</span> <span className={valueClass}>{selectedMpa.locationDescription}</span></p>}
            {declaredAreas.length
              ? declaredAreas.map(({ label, area }) => <p key={label}><span className={labelClass}>{label}:</span> <span className={valueClass}>{area.toLocaleString()} ha</span></p>)
              : <p className={`sm:col-span-2 text-sm ${readOnly ? "text-fg-secondary" : "text-fg-muted"}`}>Declared area is not recorded for this MPA or its current boundaries.</p>}
            {establishment && !linkedMpas?.length && (
              <div className="sm:col-span-2" data-testid="mpa-establishment">
                <p><span className={labelClass}>Date established:</span> <span className={valueClass}>{selectedMpa.dateEstablished || "Not recorded"}</span></p>
                <p className="mt-1 text-xs text-fg-secondary">{ESTABLISHMENT_HELP} It is recorded on the MPA record, separately from the ordinance dates, and is not changed by this form.</p>
              </div>
            )}
          </div>
        ) : null}
        {linkedMpas && linkedMpas.length > 0 && (
          <div className="space-y-2" data-testid="linked-mpa-establishment">
            <h4 className="text-sm font-semibold text-fg">Linked MPAs — Date established</h4>
            <p className="text-xs text-fg-secondary">{ESTABLISHMENT_HELP} Each date belongs to its own MPA record and is kept separately from the ordinance dates.</p>
            <ul aria-label="Linked MPAs and their establishment dates" className="space-y-2">
              {linkedMpas.map((link) => {
                const name = link.mpa?.name ?? link.name;
                return (
                  <li key={link.id} data-testid="linked-mpa-row" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-line bg-surface p-3">
                    <div className="min-w-0 space-y-0.5 text-sm">
                      <p className="font-semibold text-fg [overflow-wrap:anywhere]">{name}</p>
                      <p className="text-xs text-fg-secondary">{relationshipLabel(link.relationshipScope, link.isPrimary)}</p>
                      <p><span className={labelClass}>Date established:</span> <span className={valueClass}>{establishmentText(link.mpa, recordsLoading ?? mpaLoading)}</span></p>
                    </div>
                    {link.mpa && onMpaMetadataAction && mpaMetadataActionLabel && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        data-mpa-metadata-action={link.id}
                        aria-label={`${mpaMetadataActionLabel}: ${name}`}
                        onClick={() => onMpaMetadataAction(link.id)}
                      >
                        {mpaMetadataActionLabel}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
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
  apiError = null,
  mpaLoading = false,
  mpaError = null,
  onRetryMpaLoad,
  focusDeleteButton = false,
  linkedMpa,
  boundaryMpa,
  linkedMpaName,
  resolutionState,
  legalEffect,
  mpaLegalStanding,
  lifecycleStatus,
  legalScope = [],
  onRequestCorrect,
  onCancelEdit,
  onRequestDelete,
  onClose,
  onSave,
  proposal = false,
  sourceDocuments = [],
  linkedMpas,
  onMpaMetadataAction,
  mpaMetadataActionLabel,
  focusMpaActionId = null,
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
  /** Failure reported by the page after a save attempt; shown persistently in the footer next to the Save button. */
  apiError?: string | null;
  mpaLoading?: boolean;
  mpaError?: string | null;
  onRetryMpaLoad?: () => void;
  focusDeleteButton?: boolean;
  linkedMpa?: MPA;
  boundaryMpa?: MPA;
  linkedMpaName?: string;
  resolutionState?: string;
  /** Derived legal effect, each linked MPA's standing and the administrative lifecycle, shown as separate facts in view mode. */
  legalEffect?: OrdinanceLegalEffect;
  mpaLegalStanding?: MpaLegalStanding[];
  lifecycleStatus?: OrdinanceLifecycleStatus;
  onRequestCorrect?: () => void;
  onCancelEdit?: () => void;
  onRequestDelete?: () => void;
  onClose: () => void;
  /** Staff amend/replace/repeal proposal: the MPAs the target is linked to; the sixth `onSave` argument is the ticked subset. */
  legalScope?: LegalScopeMpa[];
  onSave: (ordinance: Ordinance, correctionReason: string, effectiveDate: string, relationshipNote: string, sourceDocumentId?: string, scopeMpaIds?: string[]) => void;
  /** Staff: saving submits an approval proposal; nothing is official until an Admin approves it. */
  proposal?: boolean;
  /** This ordinance's source documents (correction mode); only verified ones can be cited. */
  sourceDocuments?: OrdinanceSourceDocument[];
  /** Details view (UX-11): every linked MPA with its own date established, and the role's separate MPA metadata action. */
  linkedMpas?: LinkedMpaEstablishment[];
  onMpaMetadataAction?: (mpaId: string) => void;
  mpaMetadataActionLabel?: string;
  /** Return focus to this MPA's metadata action when the details reopen after the metadata dialog. */
  focusMpaActionId?: string | null;
}) {
  const [form, setForm] = useState<Ordinance | null>(null);
  const [rules, setRules] = useState<OrdinanceRulesDraft | null>(null);
  const [correctionReason, setCorrectionReason] = useState("");
  const [sourceDocumentId, setSourceDocumentId] = useState("");
  const [effectiveDate, setEffectiveDate] = useState("");
  const [relationshipNote, setRelationshipNote] = useState("");
  const [scopeIds, setScopeIds] = useState<string[]>([]);
  const [baseline, setBaseline] = useState("");
  const [discardOpen, setDiscardOpen] = useState(false);
  const [iconTarget, setIconTarget] = useState<{ group: "permittedActivities" | "prohibitedActivities"; rowId: string } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveErrorRef = useRef<HTMLDivElement>(null);
  const nestedPortalDismissRef = useRef(false);
  /** Where focus was when the discard confirmation opened, so Keep Editing returns there instead of dropping focus to the page behind. */
  const discardOpenerRef = useRef<HTMLElement | null>(null);
  const discardingRef = useRef(false);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const snapshot = useMemo(
    () => JSON.stringify({ form, rules, correctionReason, effectiveDate, relationshipNote, scopeIds }),
    [form, rules, correctionReason, effectiveDate, relationshipNote, scopeIds],
  );
  const isDirty = Boolean(baseline && snapshot !== baseline);

  useEffect(() => { setSaveError(null); }, [snapshot, mode, open]);
  const footerError = saveError ?? apiError;
  useEffect(() => {
    if (footerError) saveErrorRef.current?.focus();
  }, [footerError]);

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
    setSourceDocumentId("");
    setEffectiveDate(initial.effectivity || "");
    setRelationshipNote("");
    // Every MPA the target is linked to starts ticked and visible; nothing is added or dropped without the person seeing it.
    const initialScope = legalScope.map((link) => link.id);
    setScopeIds(initialScope);
    setBaseline(JSON.stringify({
      form: initial,
      rules: initialRules,
      correctionReason: "",
      effectiveDate: initial.effectivity || "",
      relationshipNote: "",
      scopeIds: initialScope,
    }));
    setDiscardOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ordinance, mode, targetOrdinance, legalScope.map((link) => link.id).join(",")]);

  const requestClose = () => {
    if (iconTarget || document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length > 1) return;
    if (isDirty) {
      const active = document.activeElement;
      discardOpenerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
      discardingRef.current = false;
      setDiscardOpen(true);
      return;
    }
    if (mode === "correct" && onCancelEdit) onCancelEdit();
    else onClose();
  };
  const discardChanges = () => {
    discardingRef.current = true;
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
      // Radix's own Escape handler listens in the same capture phase; whichever runs first handles the event and the other must not repeat it.
      if (event.key !== "Escape" || discardOpen || event.defaultPrevented) return;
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
    // Already handled by the document-level Escape listener above: closing twice would run the exit hand-off twice and reopen the dialog mid-exit.
    if (event.defaultPrevented) return;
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

  // Field-level problems (the same rules as save() below), shown after a blocked save and cleared as each value becomes valid.
  const guidedLegalProposal = proposal && isLegalLifecycleAction(mode);
  const guidedFieldErrors: Record<string, string> = {};
  if (form && mode !== "view") {
    if (!form.number.trim()) guidedFieldErrors["ordinance-editor-number"] = "Ordinance Number is required.";
    if (!form.title.trim()) guidedFieldErrors["ordinance-editor-title"] = "Ordinance Title is required.";
    if (!(form.issuingBody ?? "").trim()) guidedFieldErrors["ordinance-editor-issuing-body"] = "Issuing Body is required.";
    if (guidedLegalProposal) {
      const citation = citationProblem(form.sourceReference);
      if (citation) guidedFieldErrors["ordinance-related-legal-reference"] = citation;
    }
    if (mode === "correct" && !form.sourceReference?.trim() && !sourceDocumentId) {
      guidedFieldErrors["ordinance-related-legal-reference"] = "Enter a source reference, or choose a verified source document below.";
    }
    if (guidedLegalProposal) {
      const dateProblem = effectiveDateProblem(effectiveDate, targetOrdinance?.effectivity || targetOrdinance?.dateEnacted || null);
      if (dateProblem) guidedFieldErrors["ordinance-relationship-effective-date"] = dateProblem;
    }
    if (mode === "correct" && !correctionReason.trim()) guidedFieldErrors["ordinance-correction-reason"] = "Enter the reason for this correction.";
  }
  const guided = useGuidedValidation<HTMLDivElement>(guidedFieldErrors);
  const resetGuided = guided.reset;
  useEffect(() => { resetGuided(); }, [resetGuided, mode, open, ordinance?.id]);

  if (!form || !rules) return null;
  const updateInformation = (changes: Partial<Ordinance>) => setForm((current) => current ? { ...current, ...changes } : current);
  const updateRules = (group: OrdinanceRuleGroup, rows: OrdinanceRuleDraft[]) => setRules((current) => current ? { ...current, [group]: rows } : current);
  const selectedMpaForRules = mpas.find((mpa) => mpa.id === form.mpaId);
  /** Validation failures stay on screen in the footer (announced once); a toast would also cover the sticky footer on phones. */
  const fail = (message: string) => setSaveError(message);
  const legalProposal = proposal && isLegalLifecycleAction(mode);
  const save = () => {
    if (mode === "view") return;
    // Marks every invalid field and guides to the first; the footer keeps the existing first-problem message below.
    const fieldsValid = guided.check();
    if (!form.number.trim() || !form.title.trim() || !(form.issuingBody ?? "").trim()) {
      fail("Ordinance number, title and issuing body are required.");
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
      fail(scopeValidation);
      return;
    }
    const invalidAmount = rules.penalties.some((rule) => rule.amount !== undefined && (!Number.isFinite(rule.amount) || rule.amount < 0));
    if (invalidAmount) {
      fail("Penalty amounts must be zero or greater.");
      return;
    }
    if (rules.penalties.some((rule) => rule.penaltyCurrency && rule.amount === undefined)) {
      fail("A penalty amount is required when a currency code is provided.");
      return;
    }
    if (rules.penalties.some((rule) => rule.penaltyCurrency && !/^[A-Z]{3}$/.test(rule.penaltyCurrency))) {
      fail("Currency codes must contain three uppercase letters.");
      return;
    }
    if (["create", "amend", "replace", "repeal"].includes(mode)
      && Object.values(rules).flat().some((rule) => !rule.name.trim() || !rule.description.trim())) {
      fail("Each rule needs a label and description before it can be saved.");
      return;
    }
    if (mode === "correct" && (!correctionReason.trim() || (!form.sourceReference?.trim() && !sourceDocumentId))) {
      fail("A correction reason and a source (reference or verified source document) are required.");
      return;
    }
    if (["amend", "replace", "repeal"].includes(mode) && !targetOrdinance) {
      fail("Select an existing Ordinance as the legal-operation target.");
      return;
    }
    if (legalProposal) {
      // Early feedback only: the backend re-checks the citation and the date at submission and again at approval.
      const problem = legalScopeProblem(legalScope, scopeIds)
        ?? citationProblem(form.sourceReference)
        ?? effectiveDateProblem(effectiveDate, targetOrdinance?.effectivity || targetOrdinance?.dateEnacted || null);
      if (problem) {
        fail(problem);
        return;
      }
    }
    if (!fieldsValid) return;
    onSave(ordinanceWithRules(form, rules), correctionReason.trim(), effectiveDate, relationshipNote.trim(), sourceDocumentId || undefined, legalProposal ? scopeIds : undefined);
  };
  return (
    <>
      <Dialog open={open} modal onOpenChange={(nextOpen) => { if (!nextOpen) requestClose(); }}>
        <DialogContent
          ref={guided.rootRef}
          data-testid="ordinance-view-details"
          size="lg"
          overlayClassName="bg-scrim"
          className="manual-mpa-modal manual-mpa-dark !z-[2000] sm:h-[88dvh] sm:w-[84vw] sm:!max-w-[1100px] sm:rounded-lg bg-surface"
          onPointerDownOutside={handlePointerDownOutside}
          onEscapeKeyDown={handleDialogEscape}
          onOpenAutoFocus={(event) => {
            // Back from the MPA metadata dialog: focus returns to the action that was used (part of the dialog's own open focus, so
            // nothing can take it afterwards). Otherwise the dialog's default open focus applies.
            if (mode !== "view" || !focusMpaActionId) return;
            const action = document.querySelector<HTMLElement>(`[data-mpa-metadata-action="${CSS.escape(focusMpaActionId)}"]`);
            if (!action) return;
            event.preventDefault();
            action.focus();
          }}
        >
          <DialogHeader className="text-left">
            <DialogTitle className="text-lg font-semibold leading-snug text-fg">
              {mode === "view" ? "Ordinance details"
                : mode === "create" ? proposal ? "Propose new Ordinance" : "Register Ordinance"
                  : mode === "correct" ? proposal ? "Propose Ordinance correction" : "Correct Ordinance record"
                    : proposal && isLegalLifecycleAction(mode) ? legalProposalTitle(mode)
                      : `${mode[0].toUpperCase()}${mode.slice(1)} Ordinance`}
            </DialogTitle>
            <DialogDescription className="text-sm text-fg-secondary">
              {mode === "view" ? "Registered Ordinance information, the area covered, and linked MPA boundary."
                : mode === "correct" ? "Correct the stored representation of this same legal instrument."
                  : ["amend", "replace", "repeal"].includes(mode)
                    ? `Create a new legal instrument linked to ${targetOrdinance?.number || "the selected prior Ordinance"}.`
                    : "Encode an existing ordinance and its legal, geographic, and management information."}
              {proposal && mode !== "view" && " This is submitted to an Admin as a pending proposal; it is not official until approved."}
            </DialogDescription>
          </DialogHeader>
          {mode === "view" ? (
            <DialogBody className="p-0 sm:p-0" tabIndex={0} role="region" aria-label="Ordinance record details">
              <OrdinanceRecordDetails
                ordinance={form}
                linkedMpa={linkedMpa}
                boundaryMpa={boundaryMpa}
                linkedMpaName={linkedMpaName}
                resolutionState={resolutionState}
                legalEffect={legalEffect}
                mpaLegalStanding={mpaLegalStanding}
                lifecycleStatus={lifecycleStatus}
                ordinances={ordinances}
                relationships={relationships}
                legalRelationships={legalRelationships}
                showLegalHistory={false}
                showRuleScope={false}
                showMissingRuleNames={false}
                mode={mode}
                targetOrdinance={targetOrdinance}
                boundaryHeading="G. Linked MPA Boundary"
                establishment
                linkedMpas={linkedMpas}
                mpaLoading={mpaLoading}
                onMpaMetadataAction={onMpaMetadataAction}
                mpaMetadataActionLabel={mpaMetadataActionLabel}
              />
            </DialogBody>
          ) : (
          <DialogBody className="manual-mpa-modal manual-mpa-dark space-y-8 px-4 sm:px-8">
            <p className="text-sm text-fg-secondary" data-testid="required-fields-note"><span aria-hidden="true" className="text-danger">*</span> Required fields</p>
            {legalProposal && targetOrdinance && isLegalLifecycleAction(mode) && (
              <div role="note" data-testid="legal-proposal-banner" className="rounded-lg border border-info-line bg-info-bg p-3 text-fg">
                {legalProposalBanner(mode, { number: targetOrdinance.number, title: targetOrdinance.title })}
              </div>
            )}
            <OrdinanceInformationSection ordinance={form} mode={mode} onChange={updateInformation} legalProposal={legalProposal} fieldErrors={guided.shown} />
            <SubjectAreaSection
              legalProposal={legalProposal}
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
              establishment
            />
            {legalProposal && (
              <fieldset aria-labelledby="ordinance-editor-scope-heading" data-testid="legal-scope" className="space-y-3">
                <legend id="ordinance-editor-scope-heading" className="border-b border-line pb-2 text-base font-semibold text-fg">Affected MPAs</legend>
                {legalScope.length === 0 ? (
                  <p className="text-sm text-fg-secondary" data-testid="legal-scope-empty">This ordinance is not linked to any MPA, so the new instrument is proposed without an MPA link and the change applies to no MPA's legal standing.</p>
                ) : (
                  <>
                    <p className="text-sm text-fg-muted">The new instrument is linked to the MPAs you tick, and the legal change takes effect only in those MPAs. An MPA you leave unticked keeps its current legal standing. At least one is required.</p>
                    <p className="text-xs text-fg-secondary">Each MPA's date established is shown read-only from its own MPA record. {ESTABLISHMENT_HELP} This proposal does not change it.</p>
                    <ul className="space-y-2">
                      {legalScope.map((link) => {
                        const id = `legal-scope-${link.id}`;
                        return (
                          <li key={link.id} className="flex items-start gap-2">
                            <input
                              id={id}
                              aria-describedby={`${id}-established`}
                              type="checkbox"
                              className="mt-1 size-4 shrink-0"
                              checked={scopeIds.includes(link.id)}
                              onChange={(event) => setScopeIds((current) => event.target.checked ? [...current.filter((value) => value !== link.id), link.id] : current.filter((value) => value !== link.id))}
                            />
                            <div className="min-w-0">
                              <label htmlFor={id} className="text-sm text-fg">{link.name}<span className="text-fg-secondary"> · {link.relationshipScope}{link.isPrimary ? " · primary" : ""}</span></label>
                              <p id={`${id}-established`} className="text-xs text-fg-secondary">Date established: {establishmentText(mpas.find((mpa) => mpa.id === link.id), mpaLoading)}</p>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </fieldset>
            )}
            {["amend", "replace", "repeal"].includes(mode) && (
              <section aria-labelledby="ordinance-editor-relationship" className="space-y-4">
                <h3 id="ordinance-editor-relationship" className="border-b border-line pb-2 text-base font-semibold text-fg">Legal relationship</h3>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="ordinance-relationship-effective-date" className="text-fg-secondary">Legal relationship effective date{legalProposal && <span aria-hidden="true" className="ml-0.5 text-danger">*</span>}</Label>
                    <Input id="ordinance-relationship-effective-date" required={legalProposal} type="date" className="h-10 pointer-coarse:h-11" value={effectiveDate} {...guided.controlProps("ordinance-relationship-effective-date", legalProposal ? "ordinance-effective-date-note" : undefined)} onChange={(event) => setEffectiveDate(event.target.value)} />
                    <FieldErrorText id="ordinance-relationship-effective-date" error={guided.errorFor("ordinance-relationship-effective-date")} />
                    {legalProposal && <p id="ordinance-effective-date-note" className="text-sm text-fg-muted">Required. A future date keeps the event scheduled until it takes effect.</p>}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="ordinance-relationship-note" className="text-fg-secondary">Relationship note</Label>
                    <Textarea id="ordinance-relationship-note" rows={2} value={relationshipNote} onChange={(event) => setRelationshipNote(event.target.value)} />
                  </div>
                </div>
              </section>
            )}
            {mode === "correct" && (
              <section aria-labelledby="ordinance-editor-correction" className="space-y-4">
                <h3 id="ordinance-editor-correction" className="border-b border-line pb-2 text-base font-semibold text-fg">Correction</h3>
                <div className="space-y-1.5">
                  <Label htmlFor="ordinance-correction-reason" className="text-fg-secondary">Reason for correction<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
                  <Textarea id="ordinance-correction-reason" rows={2} required {...guided.controlProps("ordinance-correction-reason")} value={correctionReason} onChange={(event) => setCorrectionReason(event.target.value)} />
                  <FieldErrorText id="ordinance-correction-reason" error={guided.errorFor("ordinance-correction-reason")} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ordinance-correction-source-document" className="text-fg-secondary">Verified source document</Label>
                  <NativeSelect
                    id="ordinance-correction-source-document"
                    value={sourceDocumentId}
                    onChange={(event) => setSourceDocumentId(event.target.value)}
                    aria-describedby="ordinance-correction-source-document-hint"
                    className="w-full"
                  >
                    <option value="">No source document</option>
                    {sourceDocuments.filter((document) => document.verificationStatus === "verified").map((document) => (
                      <option key={document.id} value={document.id}>{document.fileName}{document.documentType ? ` (${document.documentType})` : ""}</option>
                    ))}
                  </NativeSelect>
                  <p id="ordinance-correction-source-document-hint" className="text-sm text-fg-muted">
                    Only verified documents of this Ordinance can be cited; otherwise use the source reference above.
                  </p>
                </div>
              </section>
            )}
            <RuleList group="permittedActivities" label="C. Permitted / Allowed Activities" rows={rules.permittedActivities} mpa={selectedMpaForRules} onChange={(rows) => updateRules("permittedActivities", rows)} onChooseIcon={(group, rowId) => setIconTarget({ group, rowId })} allowStructureChanges={mode !== "correct"} />
            <RuleList group="prohibitedActivities" label="D. Prohibited Activities" rows={rules.prohibitedActivities} mpa={selectedMpaForRules} onChange={(rows) => updateRules("prohibitedActivities", rows)} onChooseIcon={(group, rowId) => setIconTarget({ group, rowId })} allowStructureChanges={mode !== "correct"} />
            <RuleList group="restrictions" label="E. Restrictions / Conditions" rows={rules.restrictions} mpa={selectedMpaForRules} onChange={(rows) => updateRules("restrictions", rows)} onChooseIcon={() => undefined} allowStructureChanges={mode !== "correct"} />
            <RuleList group="penalties" label="F. Penalties / Fines" rows={rules.penalties} mpa={selectedMpaForRules} onChange={(rows) => updateRules("penalties", rows)} onChooseIcon={() => undefined} allowStructureChanges={mode !== "correct"} />
          </DialogBody>
          )}
          <DialogFooter className="flex-col !items-stretch gap-3 sm:flex-col">
            {footerError && (
              <div ref={saveErrorRef} tabIndex={-1} className="rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-line-strong">
                <InlineAlert tone="danger" role="alert" motion="enter" data-testid="ordinance-save-error" className="py-2">{footerError}</InlineAlert>
              </div>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="secondary" onClick={requestClose}>{mode === "view" ? "Close" : "Cancel"}</Button>
              {mode === "view"
                ? <>
                  {onRequestCorrect && <Button type="button" onClick={onRequestCorrect}>{proposal ? "Propose correction" : "Edit / Correct"}</Button>}
                  {role === "admin" && onRequestDelete && (
                    <Button type="button" variant="destructive" ref={deleteButtonRef} onClick={onRequestDelete}>Delete Ordinance</Button>
                  )}
                </>
                : <Button type="button" disabled={saving} onClick={save}>{saving ? "Saving…" : proposal ? "Submit proposal" : mode === "create" ? "Register Ordinance" : mode === "correct" ? "Save Correction" : `${mode[0].toUpperCase()}${mode.slice(1)} Ordinance`}</Button>}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
        {/* Must stack above the editor (z-2000); at the default z-50 the confirmation opened invisibly behind it and left the page locked. */}
        <AlertDialogContent
          overlayClassName="!z-[2400] bg-scrim"
          className="manual-mpa-dark !z-[2410]"
          onCloseAutoFocus={(event) => {
            const opener = discardOpenerRef.current;
            discardOpenerRef.current = null;
            if (discardingRef.current || !opener?.isConnected) return;
            event.preventDefault();
            opener.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>Your ordinance edits have not been saved.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep Editing</AlertDialogCancel>
            <AlertDialogAction className="bg-danger-solid text-danger-solid-fg hover:!bg-danger-solid hover:!text-danger-solid-fg" onClick={(event) => { event.preventDefault(); discardChanges(); }}>{mode === "correct" ? "Discard and Return to View" : "Discard and Exit"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <DialogPresence>{iconTarget && <OrdinanceIconSelector
        open
        onOpenChange={(nextOpen) => { if (!nextOpen) setIconTarget(null); }}
        category={iconTarget.group === "permittedActivities" ? "allowed" satisfies OrdinanceIconCategory : "prohibited"}
        selectedIconKey={rules[iconTarget.group].find((rule) => rule.id === iconTarget.rowId)?.iconKey}
        role={role}
        darkTheme
        onSelect={(icon) => {
          updateRules(iconTarget.group, rules[iconTarget.group].map((rule) => rule.id === iconTarget.rowId ? { ...rule, iconKey: icon.iconKey } : rule));
        }}
        onClear={() => updateRules(iconTarget.group, rules[iconTarget.group].map((rule) => rule.id === iconTarget.rowId ? { ...rule, iconKey: undefined } : rule))}
      />}</DialogPresence>
    </>
  );
}

export function OrdinanceRecordDetails({
  ordinance,
  linkedMpa,
  boundaryMpa = linkedMpa,
  linkedMpaName = linkedMpa?.name,
  resolutionState,
  legalEffect,
  mpaLegalStanding,
  lifecycleStatus,
  ordinances,
  relationships,
  legalRelationships = [],
  showLegalHistory = true,
  showRuleScope = true,
  showMissingRuleNames = true,
  boundaryHeading = "G. Linked MPA Boundary",
  mode = "view",
  targetOrdinance,
  establishment = false,
  linkedMpas,
  mpaLoading = false,
  onMpaMetadataAction,
  mpaMetadataActionLabel,
}: {
  ordinance: Ordinance;
  linkedMpa?: MPA;
  boundaryMpa?: MPA;
  linkedMpaName?: string;
  resolutionState?: string;
  legalEffect?: OrdinanceLegalEffect;
  mpaLegalStanding?: MpaLegalStanding[];
  lifecycleStatus?: OrdinanceLifecycleStatus;
  ordinances: Ordinance[];
  relationships: OrdinanceRelationship[];
  legalRelationships?: OrdinanceApiRelationship[];
  showLegalHistory?: boolean;
  showRuleScope?: boolean;
  showMissingRuleNames?: boolean;
  boundaryHeading?: string;
  mode?: OrdinanceEditorMode;
  targetOrdinance?: Ordinance;
  /** UX-11, management view only (the public presentation leaves these off): dates established and the MPA metadata action. */
  establishment?: boolean;
  linkedMpas?: LinkedMpaEstablishment[];
  mpaLoading?: boolean;
  onMpaMetadataAction?: (mpaId: string) => void;
  mpaMetadataActionLabel?: string;
}) {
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
      return <section className="rounded-md border border-line bg-surface-raised p-4"><h3 className="border-b border-line pb-3 text-sm font-bold uppercase tracking-wide text-fg">{title}</h3><p className="mt-3 text-sm text-fg-secondary">{emptyLabel}</p></section>;
    }
    return (
      <section className="rounded-md border border-line bg-surface-raised p-4">
        <h3 className="border-b border-line pb-3 text-sm font-bold uppercase tracking-wide text-fg">{title}</h3>
        <ul className="mt-3 space-y-2">
          {entries.map((entry) => (
            <li key={entry.id} className="flex items-start gap-3 rounded-md border border-line bg-surface p-3">
              {showIcons && <ActivityIcon iconKey={entry.iconKey} showUnavailable />}
              <div className="min-w-0 text-sm text-fg-secondary">
                {(entry.name || showMissingRuleNames) && <p className="font-semibold text-fg">{entry.name || "Not specified"}</p>}
                {showRuleScope && <p className="mt-1 text-xs text-fg-secondary">Applies to: {ruleScopeDisplayLabel(entry, linkedMpa)}</p>}
                {entry.description && <p className={`${entry.name || showMissingRuleNames || showRuleScope ? "mt-1 " : ""}whitespace-pre-wrap text-fg-secondary`}>{entry.description}</p>}
                {title === "F. Penalties / Fines" && entry.amount !== undefined && <p className="mt-1 font-medium text-fg">Amount: {entry.penaltyCurrency ? `${entry.penaltyCurrency} ` : ""}{entry.amount.toLocaleString()}</p>}
              </div>
            </li>
          ))}
        </ul>
      </section>
    );
  };
  return (
    <div className="space-y-4 bg-surface p-5 text-sm text-fg-secondary">
      <OrdinanceInformationSection
        ordinance={ordinance}
        mode={mode}
        legalStatus={status}
      />
      {legalEffect || mpaLegalStanding
        ? <OrdinanceLegalStandingPanel
          recordedStatus={status}
          lifecycleStatus={lifecycleStatus}
          legalEffect={legalEffect}
          mpaLegalStanding={mpaLegalStanding}
          ordinanceNumber={ordinance.number}
        />
        : resolutionState && <p className="rounded-md border border-line bg-surface-raised p-4"><span className="font-medium text-fg">Effective resolution (primary MPA):</span> <span className="capitalize text-fg-secondary">{resolutionState}</span></p>}
      <SubjectAreaSection
        mode={mode}
        ordinance={ordinance}
        mpas={linkedMpa ? [linkedMpa] : []}
        recordsLoading={mpaLoading}
        selectedMpa={linkedMpa}
        targetOrdinance={targetOrdinance}
        relationships={legalRelationships}
        establishment={establishment}
        linkedMpas={linkedMpas}
        onMpaMetadataAction={onMpaMetadataAction}
        mpaMetadataActionLabel={mpaMetadataActionLabel}
      />
      {showLegalHistory && <section className="rounded-md border border-line bg-surface-raised p-4">
        <h3 className="border-b border-line pb-3 text-sm font-bold uppercase tracking-wide text-fg">F. Legal Relationship / Ordinance History</h3>
        <div className="mt-3 space-y-2">
          <p>
            <span className="font-semibold text-fg">Status in legal history: </span>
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
            <p><span className="font-semibold text-fg">Current primary ordinance: </span>{currentResolution.primaryOrdinance.number} — {currentResolution.primaryOrdinance.title}</p>
          )}
          {currentResolution?.status === "amended" && (
            <>
              <p><span className="font-semibold text-fg">Amended legal basis: </span>{currentResolution.baseOrdinance.number}, as amended by {currentResolution.latestInstrument.number}.</p>
              <p>The original remains legally relevant. Amendment details are preserved separately; rules are not automatically merged.</p>
            </>
          )}
          {currentResolution?.status === "repealed-no-successor" && (
            <p className="text-warning">The recorded governing ordinance has been repealed and no successor ordinance is currently identified.</p>
          )}
          {(currentResolution?.status === "ambiguous" || currentResolution?.status === "invalid") && (
            <p className="text-warning">Current governing ordinance could not be determined from the recorded legal relationships.</p>
          )}
          {outgoingRelationships.map((relationship) => (
            <p key={relationship.id}>
              <span className="font-semibold text-fg">{relationshipVerb[relationship.type]}: </span>
              {ordinanceLabel(relationship.targetOrdinanceId)}
            </p>
          ))}
          {incomingRelationships.map((relationship) => (
            <p key={relationship.id}>
              <span className="font-semibold text-fg">{relationshipPastVerb[relationship.type]} by: </span>
              {ordinanceLabel(relationship.sourceOrdinanceId)}
            </p>
          ))}
          {outgoingRelationships.length === 0 && incomingRelationships.length === 0 && (
            <p className="text-fg-secondary">No explicit relationship is recorded; legacy legal history is unknown.</p>
          )}
        </div>
      </section>}
      {ruleSection("C. Permitted / Allowed Activities", rules.permittedActivities, true)}
      {ruleSection("D. Prohibited Activities", rules.prohibitedActivities, true)}
      {ruleSection("E. Restrictions / Conditions", rules.restrictions)}
      {ruleSection("F. Penalties / Fines", rules.penalties)}
      <section className="rounded-md border border-line bg-surface-raised p-4">
        <h3 className="border-b border-line pb-3 text-sm font-bold uppercase tracking-wide text-fg">{boundaryHeading}</h3>
        {showMapBoundary && boundaryMpa ? (
          <div className="relative mt-3 h-[300px] overflow-hidden rounded-md border border-line bg-surface">
            <SimpleMapView mpas={previewMpas} focusMpaId={boundaryMpa.id} hideLegend hideBaseMapControls interactive={false} />
          </div>
        ) : (
          <p className="mt-3 text-sm text-fg-secondary">No verified map boundary is available for the linked MPA.</p>
        )}
      </section>
    </div>
  );
}
