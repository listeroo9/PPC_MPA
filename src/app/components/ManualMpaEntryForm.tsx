import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DialogPresence } from "./ds/DialogPresence";
import type { UserRole } from "../contexts/AuthContext";
import type { MPA, MpaOrdinanceDetails, OrdinanceRuleEntry, OrdinanceStatus } from "../data/mockData";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { Plus, Save, Send, X } from "lucide-react";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { InlineAlert } from "./ds/InlineAlert";
import { Link } from "react-router";
import { RecordEcosystemSummary, RecordRuleList } from "./RecordOrdinanceRules";
import type { RecordRuleSummary } from "../lib/recordOrdinanceRules";
import type { EcosystemTypeSummary } from "../lib/recordEcosystemSummary";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./ui/alert-dialog";
import { ActivityIcon } from "./ds/ActivityIcon";
import { ActivityIconLabel } from "./ActivityIconLabel";
import { OrdinanceIconSelector } from "./OrdinanceIconSelector";
import type { OrdinanceIconCategory } from "../lib/ordinanceIconLibrary";
import type { ManualCoordinateRow } from "../lib/manualCoordinates";
import {
  buildManualMpaSpatialFields,
  buildMpaSpatialComponent,
  createManualBoundaryComponentDraft,
  createManualCoordinateRow,
  evaluateManualBoundaryComponent,
  getParentBoundaryAvailability,
  getManualBoundaryPreviewCoordinates,
  hasManualBoundaryInput,
  hydrateManualBoundaryComponentDrafts,
  removeManualBoundaryComponent,
  reorderManualBoundaryComponent,
  type ManualBoundaryComponentDraft,
} from "../lib/manualMpaSpatial";
import { resolveDisplayedExtent } from "../lib/displayedArea";
import {
  analyzeMpaSpatialExtent,
  validateMpaSpatialComponents,
  validateMpaSpatialContainment,
  validateMpaSpatialGeometry,
} from "../lib/mpaSpatialComponents";
import { ensureInitialBoundaryVersions } from "../lib/mpaBoundaryVersions";
import { validateBoundaryVersions } from "../lib/mpaBoundaryVersions";
import { ManualBoundaryComponentCard } from "./ManualBoundaryComponentCard";
import { useGuidedFocus } from "./ds/useGuidedValidation";
import { FieldErrorText } from "./ds/Field";
import { invalidControlProps } from "../lib/guidedValidation";
import { establishmentDateError, manilaTodayIso } from "../lib/establishmentDate";
import { mpaClassificationDisplayLabel, mpaClassificationLabel } from "../lib/mpaClassificationStyle.ts";
import { ASSIGNABLE_MPA_TYPES } from "../api/mpas.ts";
import { proposalStatusText, type ProposalStepOutcome } from "../lib/recordProposalSubmission.ts";
import { formatArea } from "../lib/formatArea";
import { eventIsFromNestedModalPortal, hasOpenNestedModalPortal } from "../lib/nestedModalPortal";
import { listOrdinances, type LegalResolutionState, type OrdinanceSummary } from "../api/ordinances.ts";
import { mpaStandingLabel } from "../lib/ordinanceLegalEffect.ts";
import "../../styles/manual-mpa-modal.css";

type ActivityRow = { id: string; name: string; description: string; iconKey?: string };
type RestrictionRow = { id: string; restriction: string; description: string };
type PenaltyRow = { id: string; offense: string; description: string; amount: string };
type ManagementType = typeof ASSIGNABLE_MPA_TYPES[number];

interface ManualMpaFormState {
  managementType: ManagementType;
  /** Edit: the stored whole-MPA classification (any supported value, or a legacy value kept as it is); "" when none is recorded. */
  mpaType: string;
  name: string;
  shortName: string;
  sitio: string;
  barangay: string;
  municipality: string;
  province: string;
  /** The MPA's documented establishment date (yyyy-mm-dd), or "" when not documented. Drives MEAT age eligibility. */
  dateEstablished: string;
  /** POL-03 public information (edit/view of an existing record): the stored values, never rebuilt from other fields. */
  locationDescription: string;
  publicDescription: string;
  publicHistory: string;
  relatedLegalBasis: string;
  ordinanceNumber: string;
  ordinanceTitle: string;
  issuingBody: string;
  existingOrdinanceId: string;
  confirmDistinctInstrument: boolean;
  adoptionDate: string;
  approvalDate: string;
  /** UX-11B: the ordinance's enacted and effectivity dates (Legal Basis; separate from the MPA's date established). */
  dateEnacted: string;
  effectivityDate: string;
  legalStatus: OrdinanceStatus;
  declaredAreaHa: string;
  ecosystemsProtected: string[];
  mangrove: string;
  seagrass: string;
  coralReef: string;
}

interface ManualMpaEntryFormProps {
  mode?: "create" | "view" | "edit";
  /**
   * POL-03: "record" (default) is the complete MPA record. "metadata" opens the same form, fields, validation and submission for the MPA
   * metadata only (Section A with its public information, and the declared area), for entry points that edit metadata without loading
   * the spatial record (the map workspace metadata action, the Ordinances page). It replaces the former separate metadata dialog.
   */
  scope?: "record" | "metadata";
  /** False while the dialog animates out (DialogPresence); the form is always mounted open otherwise. */
  open?: boolean;
  existingMpa?: MPA;
  onRequestEdit?: () => void;
  /** Staff: open this record in its proposal edit mode (the same form an Admin edits). Never edits the record here. */
  onRequestProposal?: () => void;
  /**
   * POL-03 Staff proposal edit: when given in Edit mode, the form submits a proposal (with the optional reason) through this handler instead
   * of saving. It is separate from `onSubmitForApproval`, which only ever proposes a NEW MPA (mpa/create).
   */
  onSubmitRecordProposal?: (mpa: MPA, options: { reason: string }) => void | Promise<unknown>;
  /** The per-request outcome of the last proposal submission (several independent approval requests). */
  proposalOutcomes?: readonly ProposalStepOutcome[];
  /** After a request of this proposal was filed: inputs are locked so a retry cannot re-send changed content. */
  proposalLocked?: boolean;
  proposalDisabledReason?: string;
  /** This MPA's derived legal standing (from the legal resolver), shown beside the recorded status in Section B. */
  legalStandingState?: LegalResolutionState;
  editDisabled?: boolean;
  onCancelEdit?: () => void;
  isStaff: boolean;
  role: UserRole;
  actorId?: string;
  draftId?: string;
  onPreviewChange: (components: [number, number][][] | null) => void;
  /** A returned promise keeps the submission guard (and the actions' loading state) on until the request settles. */
  onSaveDraft: (mpa: MPA) => void | Promise<unknown>;
  onSaveMpa: (mpa: MPA, applyImmediatelyComponentIds?: string[]) => void | Promise<unknown>;
  onSubmitForApproval: (mpa: MPA) => void | Promise<unknown>;
  onEditBoundaryDraft?: (componentId: string, versionId: string) => void;
  onSubmitBoundaryDraft?: (componentId: string, versionId: string) => void;
  onApplyBoundaryDraft?: (componentId: string, versionId: string) => void;
  /** Persistent failure from the page (server/API save failure or a blocked request). Cleared by the page on the next attempt or on close. */
  submitError?: string | null;
  /** View/Edit: the linked ordinance's rules that apply to this MPA, shown read-only in sections E–H (Phase 2E-D). */
  recordRules?: RecordRuleSummary;
  /** View/Edit: this MPA's Ecosystem Inventory records summarised per type, shown read-only in section D (Phase 2E-D). */
  ecosystemSummary?: readonly EcosystemTypeSummary[];
  onCancel: () => void;
}

const createId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const createActivityRow = (): ActivityRow => ({ id: createId(), name: "", description: "" });
const createRestrictionRow = (): RestrictionRow => ({ id: createId(), restriction: "", description: "" });
const createPenaltyRow = (): PenaltyRow => ({ id: createId(), offense: "", description: "", amount: "" });
const normalizedLegalIdentity = (value: string) => value.trim().toLocaleLowerCase().replace(/\s+/g, " ");

const initialForm: ManualMpaFormState = {
  managementType: "locally-managed",
  mpaType: "",
  name: "",
  shortName: "",
  sitio: "",
  barangay: "",
  municipality: "Puerto Princesa City",
  province: "Palawan",
  dateEstablished: "",
  locationDescription: "",
  publicDescription: "",
  publicHistory: "",
  relatedLegalBasis: "",
  ordinanceNumber: "",
  ordinanceTitle: "",
  issuingBody: "",
  existingOrdinanceId: "",
  confirmDistinctInstrument: false,
  adoptionDate: "",
  approvalDate: "",
  dateEnacted: "",
  effectivityDate: "",
  legalStatus: "active",
  declaredAreaHa: "",
  ecosystemsProtected: [],
  mangrove: "",
  seagrass: "",
  coralReef: "",
};

function formStateFromMpa(existingMpa: MPA | undefined, mode: "create" | "view" | "edit"): ManualMpaFormState {
  if (!existingMpa) return initialForm;
  return {
    ...initialForm,
    managementType: existingMpa.managementType || initialForm.managementType,
    mpaType: existingMpa.type?.trim() || "",
    name: existingMpa.name,
    shortName: existingMpa.shortName || "",
    sitio: existingMpa.sitio || "",
    barangay: existingMpa.barangay || "",
    municipality: mode !== "create" ? existingMpa.municipality ?? "" : existingMpa.municipality || initialForm.municipality,
    province: mode !== "create" ? existingMpa.province ?? "" : existingMpa.province || initialForm.province,
    dateEstablished: existingMpa.dateEstablished || "",
    locationDescription: existingMpa.locationDescription || "",
    publicDescription: existingMpa.publicDescription || "",
    publicHistory: existingMpa.publicHistory || "",
    relatedLegalBasis: existingMpa.ordinanceDetails?.relatedLegalBasis || "",
    ordinanceNumber: existingMpa.ordinanceDetails?.ordinanceNumber || existingMpa.ordinanceNumber || "",
    ordinanceTitle: existingMpa.ordinanceDetails?.title || "",
    issuingBody: existingMpa.ordinanceDetails?.issuingBody || "",
    existingOrdinanceId: existingMpa.ordinanceDetails?.ordinanceId || "",
    confirmDistinctInstrument: existingMpa.ordinanceDetails?.confirmDistinctInstrument || false,
    adoptionDate: existingMpa.ordinanceDetails?.adoptionDate || "",
    approvalDate: existingMpa.ordinanceDetails?.approvalDate
      || existingMpa.ordinanceDetails?.dateApproved
      || "",
    dateEnacted: existingMpa.ordinanceDetails?.dateEnacted || "",
    effectivityDate: existingMpa.ordinanceDetails?.effectivityDate || "",
    legalStatus: existingMpa.ordinanceDetails?.legalStatus || "active",
    declaredAreaHa: existingMpa.declaredAreaHa === undefined ? "" : String(existingMpa.declaredAreaHa),
    ecosystemsProtected: existingMpa.ecosystemsProtected || [
      ...(existingMpa.ecosystems.mangrove > 0 ? ["Mangrove"] : []),
      ...(existingMpa.ecosystems.seagrass > 0 ? ["Seagrass"] : []),
      ...(existingMpa.ecosystems.coralReef > 0 ? ["Coral reef"] : []),
    ],
    mangrove: Number.isFinite(existingMpa.ecosystems.mangrove) ? String(existingMpa.ecosystems.mangrove) : "",
    seagrass: Number.isFinite(existingMpa.ecosystems.seagrass) ? String(existingMpa.ecosystems.seagrass) : "",
    coralReef: Number.isFinite(existingMpa.ecosystems.coralReef) ? String(existingMpa.ecosystems.coralReef) : "",
  };
}

function activityRowsFromMpa(existingMpa: MPA | undefined, kind: "permitted" | "prohibited"): ActivityRow[] {
  const entries = kind === "permitted"
    ? existingMpa?.ordinanceDetails?.permittedActivities
    : existingMpa?.ordinanceDetails?.prohibitedActivities;
  return (entries || []).map((entry) => {
    return {
      id: entry.id,
      name: kind === "prohibited" ? entry.name || entry.offense || "" : entry.name || "",
      description: entry.description || "",
      iconKey: entry.iconKey,
    };
  });
}

function restrictionRowsFromMpa(existingMpa: MPA | undefined): RestrictionRow[] {
  return (existingMpa?.ordinanceDetails?.restrictions || []).map((entry) => ({
    id: entry.id,
    restriction: entry.name || entry.offense || "",
    description: entry.description || "",
  }));
}

function penaltyRowsFromMpa(existingMpa: MPA | undefined): PenaltyRow[] {
  return (existingMpa?.ordinanceDetails?.penalties || []).map((entry) => ({
    id: entry.id,
    offense: entry.offense || entry.name || "",
    description: entry.description || "",
    amount: entry.amount === undefined ? "" : String(entry.amount),
  }));
}

function meaningfulFormSnapshot(
  form: ManualMpaFormState,
  boundaryComponents: ManualBoundaryComponentDraft[],
  permittedActivities: ActivityRow[],
  prohibitedActivities: ActivityRow[],
  restrictions: RestrictionRow[],
  penalties: PenaltyRow[],
): string {
  return JSON.stringify({
    form,
    boundaryComponents: boundaryComponents.map(({
      id: _id,
      originalComponent: _originalComponent,
      originalCoordinateInputSnapshot: _originalCoordinateInputSnapshot,
      coordinatesReconstructed: _coordinatesReconstructed,
      coordinateRows,
      ...component
    }) => ({
      ...component,
      coordinateRows: coordinateRows.map(({ id: _rowId, ...row }) => row),
    })),
    permittedActivities: permittedActivities.map((row) => ({ name: row.name, description: row.description, iconKey: row.iconKey })),
    prohibitedActivities: prohibitedActivities.map((row) => ({ name: row.name, description: row.description, iconKey: row.iconKey })),
    restrictions: restrictions.map((row) => ({ restriction: row.restriction, description: row.description })),
    penalties: penalties.map((row) => ({ offense: row.offense, description: row.description, amount: row.amount })),
  });
}

export function ManualMpaEntryForm({
  mode = "create",
  scope = "record",
  existingMpa,
  onRequestEdit,
  onRequestProposal,
  onSubmitRecordProposal,
  proposalOutcomes,
  proposalLocked = false,
  proposalDisabledReason,
  legalStandingState,
  open = true,
  editDisabled = false,
  onCancelEdit,
  isStaff,
  role,
  actorId,
  draftId,
  onPreviewChange,
  onSaveDraft,
  onSaveMpa,
  onSubmitForApproval,
  onEditBoundaryDraft,
  onSubmitBoundaryDraft,
  onApplyBoundaryDraft,
  submitError = null,
  recordRules,
  ecosystemSummary,
  onCancel,
}: ManualMpaEntryFormProps) {
  const isViewMode = mode === "view";
  const metadataScope = scope === "metadata" && mode !== "create";
  /** Staff proposal edit: the same form and validation, submitted as approval requests (never a direct write). */
  const proposalMode = mode === "edit" && Boolean(onSubmitRecordProposal);
  const [reason, setReason] = useState("");
  // Section B shows the linked Ordinance. Only the Add flow registers or links one; the record save never changes it.
  const legalBasisReadOnly = mode !== "create";
  // Ecosystem coverage and the ordinance rules (activities, restrictions, penalties) are created with a new record but are not persisted by the record save, so they are read-only when an existing record is edited.
  const recordedDataReadOnly = mode !== "create";
  const recordedDataNote = mode !== "create";
  const [form, setForm] = useState<ManualMpaFormState>(() => formStateFromMpa(existingMpa, mode));
  // A partly typed native date reports an empty value; validity.badInput tells it apart from a blank (missing) date.
  const [dateEstablishedIncomplete, setDateEstablishedIncomplete] = useState(false);
  const [boundaryComponents, setBoundaryComponents] = useState<ManualBoundaryComponentDraft[]>(() =>
    scope === "metadata" && mode !== "create" ? [] : existingMpa ? hydrateManualBoundaryComponentDrafts(existingMpa) : [createManualBoundaryComponentDraft(0)],
  );
  const [componentToRemove, setComponentToRemove] = useState<string | null>(null);
  const [showRetiredComponents, setShowRetiredComponents] = useState(false);
  const [permittedActivities, setPermittedActivities] = useState<ActivityRow[]>(() => activityRowsFromMpa(existingMpa, "permitted"));
  const [prohibitedActivities, setProhibitedActivities] = useState<ActivityRow[]>(() => activityRowsFromMpa(existingMpa, "prohibited"));
  const [restrictions, setRestrictions] = useState<RestrictionRow[]>(() => restrictionRowsFromMpa(existingMpa));
  const [penalties, setPenalties] = useState<PenaltyRow[]>(() => penaltyRowsFromMpa(existingMpa));
  const [iconSelectorTarget, setIconSelectorTarget] = useState<{ rowId: string; category: OrdinanceIconCategory; kind: "permitted" | "prohibited" } | null>(null);
  const [discardDialogOpen, setDiscardDialogOpen] = useState(false);
  // What "discard" leads to: closing the whole dialog, or (Edit-mode Cancel) returning to the read-only record (Phase 2E-F).
  const [discardTarget, setDiscardTarget] = useState<"close" | "view">("close");
  const nestedPortalDismissRef = useRef(false);
  /** In-flight guard: set synchronously, so a second click in the same tick (before React re-renders) cannot send again. */
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [validationMessage, setValidationMessage] = useState("");
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  /** A save was blocked by field validation: every invalid field shows its message (lib/guidedValidation). */
  const [attempted, setAttempted] = useState(false);
  const { rootRef: guidedRootRef, requestFocus: focusFirstInvalidField } = useGuidedFocus<HTMLDivElement>();
  const [ordinanceCandidates, setOrdinanceCandidates] = useState<OrdinanceSummary[]>([]);
  const [ordinanceLookupError, setOrdinanceLookupError] = useState("");

  useEffect(() => {
    const number = form.ordinanceNumber.trim();
    if (mode !== "create" || !number) {
      setOrdinanceCandidates([]);
      setOrdinanceLookupError("");
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void listOrdinances({ search: number }, controller.signal)
        .then(({ results }) => {
          if (controller.signal.aborted) return;
          const normalizedNumber = number.toLocaleLowerCase().replace(/\s+/g, " ");
          setOrdinanceCandidates(results.filter((item) =>
            item.number.trim().toLocaleLowerCase().replace(/\s+/g, " ") === normalizedNumber,
          ));
          setOrdinanceLookupError("");
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          console.error("Unable to search registered Ordinances.", error);
          setOrdinanceCandidates([]);
          setOrdinanceLookupError("Registered Ordinances could not be checked. Try again before saving.");
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [form.ordinanceNumber, mode]);

  const meaningfulSnapshot = useMemo(
    () => meaningfulFormSnapshot(form, boundaryComponents, permittedActivities, prohibitedActivities, restrictions, penalties),
    [form, boundaryComponents, permittedActivities, prohibitedActivities, restrictions, penalties],
  );

  const [baselineSnapshot, setBaselineSnapshot] = useState(meaningfulSnapshot);
  // A typed proposal reason counts as an unsaved change (the discard guard protects it too).
  const isDirty = meaningfulSnapshot !== baselineSnapshot || (proposalMode && Boolean(reason.trim()) && !proposalLocked);
  const submitErrorRef = useRef<HTMLDivElement>(null);
  const previousBaselineRef = useRef<string | null>(null);
  const previousMode = useRef(mode);
  const previousExistingMpa = useRef(existingMpa);

  useEffect(() => {
    const modeChanged = previousMode.current !== mode;
    const recordChanged = previousExistingMpa.current !== existingMpa;
    previousMode.current = mode;
    previousExistingMpa.current = existingMpa;
    if (!modeChanged && !(mode === "view" && recordChanged)) return;
    const nextForm = formStateFromMpa(existingMpa, mode);
    const nextBoundaryComponents = metadataScope ? [] : existingMpa
      ? hydrateManualBoundaryComponentDrafts(existingMpa)
      : [createManualBoundaryComponentDraft(0)];
    const nextPermittedActivities = activityRowsFromMpa(existingMpa, "permitted");
    const nextProhibitedActivities = activityRowsFromMpa(existingMpa, "prohibited");
    const nextRestrictions = restrictionRowsFromMpa(existingMpa);
    const nextPenalties = penaltyRowsFromMpa(existingMpa);
    setForm(nextForm);
    setBoundaryComponents(nextBoundaryComponents);
    setPermittedActivities(nextPermittedActivities);
    setProhibitedActivities(nextProhibitedActivities);
    setRestrictions(nextRestrictions);
    setPenalties(nextPenalties);
    setBaselineSnapshot(meaningfulFormSnapshot(
      nextForm,
      nextBoundaryComponents,
      nextPermittedActivities,
      nextProhibitedActivities,
      nextRestrictions,
      nextPenalties,
    ));
    setComponentToRemove(null);
    setShowRetiredComponents(false);
    setIconSelectorTarget(null);
    setDiscardDialogOpen(false);
    setValidationMessage("");
    setTouched({});
    setAttempted(false);
    setReason("");
    previousBaselineRef.current = null;
  }, [existingMpa, metadataScope, mode]);

  const evaluationCache = useRef(new Map<string, { draft: ManualBoundaryComponentDraft; evaluation: ReturnType<typeof evaluateManualBoundaryComponent> }>());
  const boundaryEvaluations = useMemo(
    () => boundaryComponents.map((component) => {
      const cached = evaluationCache.current.get(component.id);
      if (cached?.draft === component) return cached.evaluation;
      const evaluation = evaluateManualBoundaryComponent(component, {
        allowGeometryChanges: mode === "create" || Boolean(component.isCurrentVersionCorrection),
      });
      evaluationCache.current.set(component.id, { draft: component, evaluation });
      return evaluation;
    }),
    [boundaryComponents],
  );
  const previewCoordinates = useMemo(() => getManualBoundaryPreviewCoordinates(boundaryEvaluations), [boundaryEvaluations]);
  const hierarchyErrors = useMemo(() => {
    if (metadataScope) return [];
    const validationMpaId = draftId || "manual-entry-validation";
    const components = boundaryEvaluations.map((evaluation) => buildMpaSpatialComponent(evaluation, validationMpaId));
    const changedGeometryIds = new Set(components.filter((component) => {
      const original = boundaryEvaluations.find((evaluation) => evaluation.draft.id === component.id)?.draft.originalComponent;
      return !original || JSON.stringify(original.geometry) !== JSON.stringify(component.geometry);
    }).map((component) => component.id));
    const containmentIds = new Set(components.filter((component) => {
      const original = boundaryEvaluations.find((evaluation) => evaluation.draft.id === component.id)?.draft.originalComponent;
      // POL-03: a Staff proposal cannot attach geometry to a new component (it is proposed metadata-only, its boundary after approval), so
      // a child without geometry is not containment-checked here; containment is enforced when its boundary is proposed and applied.
      if (proposalMode && component.geometry.polygons.length === 0) return false;
      return changedGeometryIds.has(component.id)
        || Boolean(component.parentComponentId && changedGeometryIds.has(component.parentComponentId))
        || original?.parentComponentId !== component.parentComponentId;
    }).map((component) => component.id));
    return [
      ...validateMpaSpatialComponents(validationMpaId, components),
      ...validateBoundaryVersions(components),
      ...components.flatMap((component) => changedGeometryIds.has(component.id)
        && component.geometry.polygons.length > 0
        ? validateMpaSpatialGeometry(component.geometry).map((error) =>
          `${component.name?.trim() || "Spatial component"}: ${error}`,
        )
        : []),
      ...validateMpaSpatialContainment(components, containmentIds),
    ];
  }, [boundaryEvaluations, draftId, metadataScope, proposalMode]);
  /**
   * The children the containment check above could not evaluate (Staff proposal, no geometry): reported as "not evaluated", never as
   * passed. The server checks containment when a boundary is saved, submitted and approved (and refuses it while the parent has none).
   */
  const containmentNotEvaluated = useMemo(() => {
    if (metadataScope || !proposalMode) return [];
    const validationMpaId = draftId || "manual-entry-validation";
    return boundaryEvaluations.filter((evaluation) => {
      const { draft } = evaluation;
      if (!draft.parentComponentId) return false;
      const original = draft.originalComponent;
      if (original && original.parentComponentId === draft.parentComponentId) return false;
      return buildMpaSpatialComponent(evaluation, validationMpaId).geometry.polygons.length === 0;
    }).map(({ draft }) => draft.name.trim() || draft.componentType || "Unnamed component");
  }, [boundaryEvaluations, draftId, metadataScope, proposalMode]);
  const spatialWarnings = useMemo(() => {
    if (metadataScope) return [];
    const validationMpaId = draftId || "manual-entry-validation";
    const analysis = analyzeMpaSpatialExtent(boundaryEvaluations.map((evaluation) =>
      buildMpaSpatialComponent(evaluation, validationMpaId),
    ));
    return [
      ...analysis.warnings,
      ...analysis.errors.map((error) => `Geometry needs review: ${error}`),
    ];
  }, [boundaryEvaluations, draftId, metadataScope]);
  const invalidAmount = (value: string) => value.trim() !== "" && (!Number.isFinite(Number(value)) || Number(value) < 0);
  const ecosystemError = [form.mangrove, form.seagrass, form.coralReef].some(invalidAmount)
    ? "Ecosystem hectares must be zero or greater."
    : "";
  const declaredAreaError = invalidAmount(form.declaredAreaHa)
    ? "Declared total MPA area must be zero or greater, or left blank."
    : "";
  const penaltyAmountError = penalties.some((row) => invalidAmount(row.amount))
    ? "Penalty amounts must be zero or greater, or left blank when no amount applies."
    : "";
  // POL-05: no future establishment date; a later date an existing record already holds is kept (the backend applies the same rule).
  const todayIso = manilaTodayIso();
  const recordedDateEstablished = mode === "create" ? "" : existingMpa?.dateEstablished || "";
  const dateEstablishedError = establishmentDateError(form.dateEstablished, recordedDateEstablished, todayIso, dateEstablishedIncomplete);
  const boundaryErrors = boundaryEvaluations.flatMap((evaluation, index) => {
    const componentLabel = `Component ${index + 1}`;
    if (!evaluation.draft.name.trim()) return [`${componentLabel} name is required.`];
    if (!evaluation.draft.componentType.trim()) {
      return [`${componentLabel}: Component Role / Zone Type is required.`];
    }
    if (evaluation.error) {
      if (hasManualBoundaryInput(evaluation.draft)
        && /at least three valid coordinate points/i.test(evaluation.error)) {
        return [`${componentLabel} requires at least 3 valid boundary points.`];
      }
      return [`${componentLabel}: ${evaluation.error}`];
    }
    if (hasManualBoundaryInput(evaluation.draft)
      && evaluation.parsed.status !== "valid"
      && !evaluation.isSourceOnly) {
      return [`${componentLabel} requires at least 3 valid boundary points.`];
    }
    return [];
  });
  // Metadata scope edits no spatial data, so its boundaries are neither loaded nor validated here.
  const boundaryCanSave = metadataScope || (boundaryEvaluations.length > 0
    && boundaryErrors.length === 0
    && hierarchyErrors.length === 0);
  const boundaryError = boundaryErrors[0] || hierarchyErrors[0] || "";
  /** The component name / role messages above: required entries, reported after a save attempt (guided validation). */
  const boundaryRequiredMessages = boundaryEvaluations.flatMap((evaluation, index) => (
    !evaluation.draft.name.trim() ? [`Component ${index + 1} name is required.`]
      : !evaluation.draft.componentType.trim() ? [`Component ${index + 1}: Component Role / Zone Type is required.`]
        : []
  ));
  const enteredBoundaryError = boundaryErrors.find((message) => !boundaryRequiredMessages.includes(message)) || hierarchyErrors[0] || "";
  const incompleteRule = mode === "create" && [
    ...permittedActivities.map((row) => ({ label: row.name, description: row.description, hasValue: false })),
    ...prohibitedActivities.map((row) => ({ label: row.name, description: row.description, hasValue: false })),
    ...restrictions.map((row) => ({ label: row.restriction, description: row.description, hasValue: false })),
    ...penalties.map((row) => ({
      label: row.offense,
      description: row.description,
      hasValue: Boolean(row.amount.trim()),
    })),
  ].some((row) => Boolean(row.label.trim() || row.description.trim() || row.hasValue)
    && (!row.label.trim() || !row.description.trim()));
  const sameNumberOrdinances = ordinanceCandidates.filter((item) =>
    normalizedLegalIdentity(item.number) === normalizedLegalIdentity(form.ordinanceNumber),
  );
  const exactIdentityOrdinances = sameNumberOrdinances.filter((item) =>
    normalizedLegalIdentity(item.issuingBody) === normalizedLegalIdentity(form.issuingBody),
  );
  const requiresDistinctInstrumentConfirmation = sameNumberOrdinances.length > 0
    && exactIdentityOrdinances.length === 0
    && !form.existingOrdinanceId;
  /** Missing required entries: shown (in the general warning as on the fields) only after a save attempt. */
  const requiredFieldReason = !form.name.trim()
    ? "MPA Name / Complete Name is required."
    : mode === "create" && !form.ordinanceNumber.trim()
      ? "Ordinance Number is required."
      : mode === "create" && !form.ordinanceTitle.trim()
        ? "Ordinance Title is required."
        : mode === "create" && !form.issuingBody.trim()
          ? "Issuing Body is required."
          : mode === "create" && requiresDistinctInstrumentConfirmation && !form.confirmDistinctInstrument
            ? "Confirm that the same-number Ordinance from another issuing body is legally distinct."
            : boundaryRequiredMessages[0] || "";
  /** Problems in what has been entered (boundaries, areas, rules): shown as soon as they occur, as before. */
  const enteredDataReason = (!boundaryCanSave
    && (enteredBoundaryError || (boundaryRequiredMessages.length === 0 ? "Resolve spatial component validation errors." : "")))
    || dateEstablishedError || declaredAreaError || ecosystemError || penaltyAmountError
    || (incompleteRule ? "Each entered ordinance rule needs both a label and a description." : "");
  const saveBlockReason = requiredFieldReason || enteredDataReason;
  const canSave = !saveBlockReason;
  const distinctInstrumentError = attempted && !isViewMode && mode === "create" && requiresDistinctInstrumentConfirmation && !form.confirmDistinctInstrument
    ? "Confirm that this is a legally distinct instrument, or select the existing Ordinance."
    : "";

  useEffect(() => {
    onPreviewChange(previewCoordinates);
    return () => onPreviewChange(null);
  }, [onPreviewChange, previewCoordinates]);

  const updateForm = <K extends keyof ManualMpaFormState>(field: K, value: ManualMpaFormState[K]) => {
    setForm((current) => ({
      ...current,
      [field]: value,
      ...(field === "ordinanceNumber" || field === "issuingBody"
        ? { existingOrdinanceId: "", confirmDistinctInstrument: false }
        : {}),
    }));
    setValidationMessage("");
  };

  const updateBoundaryComponent = useCallback((componentId: string, patch: Partial<ManualBoundaryComponentDraft>) => {
    setBoundaryComponents((components) => components.map((component) =>
      component.id === componentId ? { ...component, ...patch } : component,
    ));
    setValidationMessage("");
  }, []);

  const updateBoundaryCoordinate = useCallback((componentId: string, rowId: string, field: string, value: string) => {
    setBoundaryComponents((components) => components.map((component) => component.id === componentId
      ? {
        ...component,
        coordinateRows: component.coordinateRows.map((row) => row.id === rowId
          ? { ...row, [field]: value } as ManualCoordinateRow
          : row),
      }
      : component));
    setValidationMessage("");
  }, []);

  const addBoundaryComponent = useCallback(() => {
    setBoundaryComponents((components) => [...components, createManualBoundaryComponentDraft(components.length)]);
  }, []);

  const confirmRemoveBoundaryComponent = useCallback(() => {
    if (componentToRemove) {
      setBoundaryComponents((components) => removeManualBoundaryComponent(components, componentToRemove));
    }
    setComponentToRemove(null);
  }, [componentToRemove]);

  const addBoundaryPoint = useCallback((componentId: string) => {
    setBoundaryComponents((components) => components.map((component) => component.id === componentId
      ? { ...component, coordinateRows: [...component.coordinateRows, createManualCoordinateRow()] }
      : component));
  }, []);

  const removeBoundaryPoint = useCallback((componentId: string, rowId: string) => {
    setBoundaryComponents((components) => components.map((component) => component.id === componentId
      ? {
        ...component,
        coordinateRows: component.coordinateRows.length > 3
          ? component.coordinateRows.filter((row) => row.id !== rowId)
          : component.coordinateRows,
      }
      : component));
  }, []);

  const moveBoundaryComponent = useCallback((componentId: string, direction: "up" | "down") => {
    setBoundaryComponents((components) => reorderManualBoundaryComponent(components, componentId, direction));
  }, []);

  const requestRemoveBoundaryComponent = useCallback((componentId: string) => setComponentToRemove(componentId), []);

  const parentOptionsCache = useRef<{
    signature: string;
    options: Array<{ id: string; name: string; boundaryStatus: string; hasCurrentBoundary: boolean }>;
  }>();
  const parentComponentOptions = useMemo(() => {
    const signature = boundaryComponents
      .filter((component) => component.status !== "retired")
      .map((component, index) => {
        const availability = getParentBoundaryAvailability(component.originalComponent);
        return [
          component.id,
          component.name.trim() || `Component ${index + 1}`,
          availability.statusLabel,
          availability.hasCurrentBoundary,
        ].join("\u0000");
      })
      .join("\u0001");
    if (parentOptionsCache.current?.signature === signature) return parentOptionsCache.current.options;
    const options = boundaryComponents.filter((component) => component.status !== "retired").map((component, index) => {
      const availability = getParentBoundaryAvailability(component.originalComponent);
      return {
        id: component.id,
        name: component.name.trim() || `Component ${index + 1}`,
        boundaryStatus: availability.statusLabel,
        hasCurrentBoundary: availability.hasCurrentBoundary,
      };
    });
    parentOptionsCache.current = { signature, options };
    return options;
  }, [boundaryComponents]);
  const boundaryEvaluationById = useMemo(
    () => new Map(boundaryEvaluations.map((evaluation) => [evaluation.draft.id, evaluation])),
    [boundaryEvaluations],
  );
  const activeBoundaryComponents = boundaryComponents.filter((component) => component.status !== "retired");
  const retiredBoundaryComponents = boundaryComponents.filter((component) => component.status === "retired");

  const requestMainModalClose = () => {
    // A save or proposal in flight cannot be abandoned midway (as the retired metadata dialog also refused).
    if (submitting) return;
    const nestedDialogsOpen = document.querySelectorAll('[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])').length > 1;
    if (nestedDialogsOpen) return;
    if (isDirty) {
      setDiscardTarget("close");
      setDiscardDialogOpen(true);
      return;
    }
    onCancel();
  };

  // Edit-mode Cancel: an unchanged form returns to the read-only record at once; a changed form asks first, like closing does.
  const requestCancelEdit = () => {
    if (!onCancelEdit || submitting) return;
    const nestedDialogsOpen = document.querySelectorAll('[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])').length > 1;
    if (nestedDialogsOpen) return;
    if (isDirty) {
      setDiscardTarget("view");
      setDiscardDialogOpen(true);
      return;
    }
    onCancelEdit();
  };

  const readOnlyValue = (value: React.ReactNode) => (
    <div className={mode === "edit"
      ? "min-h-9 select-text break-words py-2 text-sm text-fg"
      : "min-h-9 select-text break-words rounded-md border border-line bg-surface-raised px-3 py-2 text-sm text-fg"}>
      {value ?? "Not recorded"}
    </div>
  );
  // A short source label beside a section heading (outside the heading, so heading names stay the same).
  const sourceTag = (text: string, testId: string) => (
    <span className="rounded-full border border-line px-2 py-0.5 text-xs font-normal text-fg-secondary" data-testid={testId}>{text}</span>
  );

  const discardAndExit = () => {
    setDiscardDialogOpen(false);
    if (discardTarget === "view" && onCancelEdit) onCancelEdit();
    else onCancel();
  };

  useEffect(() => {
    const deferParentDismissForEvent = () => {
      nestedPortalDismissRef.current = true;
      window.setTimeout(() => { nestedPortalDismissRef.current = false; }, 0);
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || discardDialogOpen) return;
      if (hasOpenNestedModalPortal()) {
        deferParentDismissForEvent();
        return;
      }
      const dialogs = document.querySelectorAll('[role="dialog"]:not([data-state="closed"])');
      if (dialogs.length > 1 || iconSelectorTarget) return;
      event.preventDefault();
      event.stopPropagation();
      requestMainModalClose();
    };

    const handleBackdropPointerDown = (event: PointerEvent) => {
      if (discardDialogOpen || iconSelectorTarget) return;
      if (hasOpenNestedModalPortal()) {
        deferParentDismissForEvent();
        return;
      }
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.matches('[data-slot="dialog-overlay"]')) return;
      const dialogs = document.querySelectorAll('[role="dialog"]:not([data-state="closed"])');
      if (dialogs.length > 1) return;
      event.preventDefault();
      event.stopPropagation();
      requestMainModalClose();
    };

    document.addEventListener("keydown", handleEscape, true);
    document.addEventListener("pointerdown", handleBackdropPointerDown, true);
    return () => {
      document.removeEventListener("keydown", handleEscape, true);
      document.removeEventListener("pointerdown", handleBackdropPointerDown, true);
    };
  }, [discardDialogOpen, iconSelectorTarget, isDirty]);

  const updateActivityRow = (setter: React.Dispatch<React.SetStateAction<ActivityRow[]>>, rowId: string, field: keyof ActivityRow, value: string) => {
    setter((rows) => rows.map((row) => row.id === rowId ? { ...row, [field]: value } : row));
  };

  const setActivityIcon = (kind: "permitted" | "prohibited", rowId: string, iconKey: string | undefined) => {
    const setter = kind === "permitted" ? setPermittedActivities : setProhibitedActivities;
    setter((rows) => rows.map((row) => row.id === rowId ? { ...row, iconKey } : row));
    setIconSelectorTarget(null);
  };

  const updateRestrictionRow = (rowId: string, field: keyof RestrictionRow, value: string) => {
    setRestrictions((rows) => rows.map((row) => row.id === rowId ? { ...row, [field]: value } : row));
  };

  const updatePenaltyRow = (rowId: string, field: keyof PenaltyRow, value: string) => {
    setPenalties((rows) => rows.map((row) => row.id === rowId ? { ...row, [field]: value } : row));
  };

  /** After a row is removed the removed button is gone; hand focus to the section's Add button so keyboard users keep their place. */
  const focusAfterRemove = (addButtonId: string) => {
    window.requestAnimationFrame(() => document.getElementById(addButtonId)?.focus());
  };

  const removeButtonClass = "text-danger hover:bg-danger-bg hover:text-danger";

  const renderActivityRows = (rows: ActivityRow[], setter: React.Dispatch<React.SetStateAction<ActivityRow[]>>, prefix: string, category: OrdinanceIconCategory, kind: "permitted" | "prohibited") => {
    if (rows.length === 0) return recordedDataReadOnly ? <p className="text-sm text-fg-secondary">No activities recorded.</p> : null;
    return <div className="space-y-3">
      {rows.map((row, index) => (
        <div key={row.id} role="group" aria-label={`${prefix} ${index + 1}`} className="space-y-3 rounded-lg border border-line bg-surface-raised/40 p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold text-fg">{prefix} {index + 1}</p>
            {!recordedDataReadOnly && <Button type="button" variant="ghost" size="sm" className={removeButtonClass} aria-label={`Remove ${prefix.toLowerCase()} ${index + 1}`} onClick={() => { setter((current) => current.filter((item) => item.id !== row.id)); focusAfterRemove(`add-${kind}-activity`); }}><X className="mr-1 size-4" />Remove</Button>}
          </div>
          {recordedDataReadOnly ? (
            <div className="grid gap-2 sm:grid-cols-2 text-sm text-fg">
              {row.name && <p>{row.name}</p>}
              {row.description && <p>{row.description}</p>}
              {row.iconKey && <p className="text-xs text-fg-secondary">Icon: <ActivityIconLabel iconKey={row.iconKey} /></p>}
            </div>
          ) : <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input aria-label={`${prefix} ${index + 1} name`} placeholder={prefix} className={inputClass} value={row.name} onChange={(event) => updateActivityRow(setter, row.id, "name", event.target.value)} />
              <Input aria-label={`${prefix} ${index + 1} description`} placeholder="Description / condition" className={inputClass} value={row.description} onChange={(event) => updateActivityRow(setter, row.id, "description", event.target.value)} />
            </div>
            <Button type="button" variant="secondary" className="h-auto min-h-12 w-full justify-start rounded-md px-3 py-2 text-left" onClick={() => setIconSelectorTarget({ rowId: row.id, category, kind })}>
              {row.iconKey ? <ActivityIcon iconKey={row.iconKey} showUnavailable /> : <span className="flex size-9 shrink-0 items-center justify-center rounded-sm border border-line-strong bg-surface text-xs text-fg-secondary">Icon</span>}
              <span className="min-w-0"><span className="block text-xs text-fg-secondary">Icon</span><span className="block truncate text-sm font-semibold">{row.iconKey ? <ActivityIconLabel iconKey={row.iconKey} /> : "Select icon"}</span><span className="sr-only"> for {prefix} {index + 1}</span></span>
            </Button>
          </>}
        </div>
      ))}
    </div>;
  };

  const createMpa = (): MPA | null => {
    if (!form.name.trim() || (mode === "create" && (
      !form.ordinanceNumber.trim()
      || !form.ordinanceTitle.trim()
      || !form.issuingBody.trim()
    ))) {
      setValidationMessage("Enter the MPA name, Ordinance number, title, and issuing body.");
      return null;
    }
    if (!boundaryCanSave) {
      setValidationMessage(boundaryError);
      return null;
    }
    if (dateEstablishedError || declaredAreaError || ecosystemError || penaltyAmountError) {
      setValidationMessage(dateEstablishedError || declaredAreaError || ecosystemError || penaltyAmountError);
      return null;
    }
    if (incompleteRule) {
      setValidationMessage("Each entered ordinance rule needs both a label and a description.");
      return null;
    }
    const mpaId = existingMpa?.id || draftId || `mpa-${Date.now()}`;
    const amountOrUndefined = (value: string) => value.trim() ? Number(value) : undefined;
    // POL-03: the metadata of an existing record, the same values in both scopes. The stored classification is kept unless the user chose
    // another one; the public information is the user's own text (blank means cleared). `managementType` is not used for an existing record.
    const editedMetadata = mode === "create" ? {} : {
      type: form.mpaType.trim() || existingMpa?.type || "",
      locationDescription: form.locationDescription,
      publicDescription: form.publicDescription,
      publicHistory: form.publicHistory,
    };
    if (metadataScope && existingMpa) {
      setValidationMessage("");
      return {
        ...existingMpa,
        ...editedMetadata,
        name: form.name.trim(),
        shortName: form.shortName.trim() || undefined,
        sitio: form.sitio.trim() || undefined,
        barangay: form.barangay.trim() || "Unknown",
        municipality: form.municipality.trim() || undefined,
        province: form.province.trim() || undefined,
        dateEstablished: form.dateEstablished.trim(),
        declaredAreaHa: amountOrUndefined(form.declaredAreaHa),
      };
    }
    const spatialFields = buildManualMpaSpatialFields(boundaryEvaluations, mpaId);
    const toRuleEntries = <T extends ActivityRow | RestrictionRow>(rows: T[], getName: (row: T) => string): OrdinanceRuleEntry[] => rows
      .filter((row) => getName(row).trim() || row.description.trim())
      .map((row) => ({
        id: row.id,
        name: getName(row).trim() || undefined,
        description: row.description.trim(),
        iconKey: "iconKey" in row ? row.iconKey : undefined,
      }));
    const ordinanceDetails: MpaOrdinanceDetails = {
      ...existingMpa?.ordinanceDetails,
      relatedLegalBasis: form.relatedLegalBasis.trim() || undefined,
      ordinanceNumber: form.ordinanceNumber.trim(),
      title: form.ordinanceTitle.trim() || undefined,
      issuingBody: form.issuingBody.trim() || undefined,
      ordinanceId: mode === "create" ? form.existingOrdinanceId || undefined : existingMpa?.ordinanceDetails?.ordinanceId,
      confirmDistinctInstrument: mode === "create" ? form.confirmDistinctInstrument : false,
      adoptionDate: form.adoptionDate || undefined,
      approvalDate: form.approvalDate || undefined,
      dateApproved: form.approvalDate || undefined,
      dateEnacted: form.dateEnacted || undefined,
      effectivityDate: form.effectivityDate || undefined,
      legalStatus: form.legalStatus,
      permittedActivities: toRuleEntries(permittedActivities, (row) => row.name),
      prohibitedActivities: toRuleEntries(prohibitedActivities, (row) => row.name),
      restrictions: toRuleEntries(restrictions, (row) => row.restriction),
      penalties: penalties.filter((row) => row.offense.trim() || row.description.trim() || row.amount.trim())
        .map((row) => ({
          id: row.id,
          offense: row.offense.trim() || undefined,
          description: row.description.trim(),
          amount: row.amount.trim() ? Number(row.amount) : undefined,
        })),
    };
    setValidationMessage("");
    return ensureInitialBoundaryVersions({
      ...existingMpa,
      id: mpaId,
      name: form.name.trim(),
      shortName: form.shortName.trim() || undefined,
      managementType: form.managementType,
      type: existingMpa?.type || form.managementType,
      ...editedMetadata,
      ordinanceNumber: form.ordinanceNumber.trim(),
      legislation: form.ordinanceNumber.trim(),
      // the documented date only: blank stays blank (no current date and no ordinance date is ever put in its place)
      dateEstablished: form.dateEstablished.trim(),
      area: spatialFields.area,
      declaredAreaHa: amountOrUndefined(form.declaredAreaHa),
      coordinates: spatialFields.coordinates,
      coordinateSource: spatialFields.coordinateSource,
      multiPolygonRings: spatialFields.multiPolygonRings,
      spatialComponents: spatialFields.spatialComponents,
      sitio: form.sitio.trim() || undefined,
      barangay: form.barangay.trim() || "Unknown",
      municipality: form.municipality.trim() || undefined,
      province: form.province.trim() || undefined,
      ordinanceDetails,
      status: existingMpa?.status || (isStaff ? "pending" : "active"),
      ecosystems: {
        mangrove: form.ecosystemsProtected.includes("Mangrove")
          ? form.mangrove.trim() ? Number(form.mangrove) : Number.NaN
          : existingMpa && !Number.isFinite(existingMpa.ecosystems.mangrove) ? Number.NaN : 0,
        seagrass: form.ecosystemsProtected.includes("Seagrass")
          ? form.seagrass.trim() ? Number(form.seagrass) : Number.NaN
          : existingMpa && !Number.isFinite(existingMpa.ecosystems.seagrass) ? Number.NaN : 0,
        coralReef: form.ecosystemsProtected.includes("Coral reef")
          ? form.coralReef.trim() ? Number(form.coralReef) : Number.NaN
          : existingMpa && !Number.isFinite(existingMpa.ecosystems.coralReef) ? Number.NaN : 0,
      },
      ecosystemsProtected: form.ecosystemsProtected,
    });
  };

  const handleSubmit = async (action: "draft" | "approval" | "publish" | "proposal") => {
    if (submittingRef.current) return;
    if (!canSave) {
      // Blocked: mark every invalid field and guide to the first; nothing is created or sent.
      setAttempted(true);
      focusFirstInvalidField();
      return;
    }
    const mpa = createMpa();
    if (!mpa) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const pending = action === "draft" ? onSaveDraft(mpa)
        : action === "proposal" ? onSubmitRecordProposal?.(mpa, { reason: reason.trim() })
        : action === "approval" ? onSubmitForApproval(mpa)
          : onSaveMpa(
            mpa,
            role === "admin"
              ? boundaryComponents
                .filter((component) => component.applyImmediately)
                .map((component) => component.id)
              : [],
          );
      previousBaselineRef.current = baselineSnapshot;
      setBaselineSnapshot(meaningfulSnapshot);
      await pending;
    } finally {
      // Released after success or failure (the handlers report their own errors), so a failed request can be retried.
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  // A failed save must not look like a saved one: restore the dirty baseline so the discard guard keeps protecting the entries,
  // and move focus to the persistent error so it is announced and visible.
  useEffect(() => {
    if (!submitError) return;
    if (previousBaselineRef.current !== null) {
      setBaselineSnapshot(previousBaselineRef.current);
      previousBaselineRef.current = null;
    }
    submitErrorRef.current?.focus();
  }, [submitError]);

  const setEcosystemProtected = (name: string, checked: boolean) => {
    updateForm("ecosystemsProtected", checked
      ? [...form.ecosystemsProtected, name]
      : form.ecosystemsProtected.filter((item) => item !== name));
  };

  const requiredLabels: Record<string, string> = {
    "mpa-name": "MPA Name / Complete Name",
    "ordinance-number": "Ordinance Number",
    "ordinance-title": "Ordinance Title",
    "issuing-body": "Issuing Body",
  };
  const requiredValues: Record<string, string> = {
    "mpa-name": form.name,
    "ordinance-number": form.ordinanceNumber,
    "ordinance-title": form.ordinanceTitle,
    "issuing-body": form.issuingBody,
  };
  /** Shown only after the person has left the field, so an untouched form is not a wall of errors. */
  const requiredError = (id: string) => !isViewMode && (touched[id] || attempted) && id in requiredLabels && !requiredValues[id].trim()
    ? `${requiredLabels[id]} is required.`
    : "";
  const requiredProps = (id: string) => ({
    onBlur: () => setTouched((current) => current[id] ? current : { ...current, [id]: true }),
    "aria-invalid": requiredError(id) ? true : undefined,
    "aria-describedby": requiredError(id) ? `${id}-error` : undefined,
  });
  const fieldRow = (id: string, label: string, control: React.ReactNode, required: boolean | "none" = false, className = "", value?: React.ReactNode, readOnlyDisplay = false) => {
    const error = requiredError(id);
    const showValue = isViewMode || readOnlyDisplay;
    return (
      <div className={`grid min-w-0 content-start gap-1.5 ${className}`}>
        {showValue
          ? <span className="text-sm font-medium text-fg-secondary">{label}</span>
          : <Label htmlFor={id} className="text-sm font-medium text-fg">{label}{required === "none" ? null : required ? <span aria-hidden="true" className="ml-0.5 text-danger">*</span> : null}</Label>}
        {showValue ? readOnlyValue(value) : control}
        {error && <p id={`${id}-error`} className="text-sm text-danger">{error}</p>}
      </div>
    );
  };

  const inputClass = "h-9 pointer-coarse:h-11 rounded-md border-line-strong bg-surface text-sm text-fg shadow-none placeholder:text-fg-muted focus-visible:border-info-line focus-visible:ring-2 focus-visible:ring-info-line";
  const sectionHeadingClass = "text-base font-semibold text-fg";
  const sectionHeaderClass = "mb-4 flex flex-wrap items-end justify-between gap-3 border-b border-line pb-2";
  const currentValidationMessage = isViewMode
    ? ""
    : (attempted ? saveBlockReason : enteredDataReason) || validationMessage;
  // POL-03 (D2): the read-only record shows the stored classification itself (Marine Sanctuary, Marine Reserve, a legacy or unknown value),
  // never a two-way collapse of it. POL-01: a value outside the adopted framework is marked as an earlier classification.
  const recordedClassificationLabel = mpaClassificationDisplayLabel(existingMpa?.type?.trim() ? existingMpa.type : form.managementType);
  // POL-01: every new assignment uses the adopted framework (Locally Managed MPA / NIPAS Protected Seascape), for registration and for
  // editing alike. An existing record's recorded value outside it (Marine Sanctuary, Marine Reserve, a legacy or unknown value) is kept as
  // its own, clearly marked option: it is never rewritten or guessed into another class, it stays valid while other fields change, and an
  // authorized person may correct it to an adopted class.
  const recordedTypeIsAssignable = ASSIGNABLE_MPA_TYPES.includes(form.mpaType as typeof ASSIGNABLE_MPA_TYPES[number]);
  const classificationControl = mode === "create"
    ? <Select value={form.managementType} onValueChange={(value) => updateForm("managementType", value as ManagementType)}><SelectTrigger id="management-type" className={inputClass}><SelectValue /></SelectTrigger><SelectContent className="manual-mpa-select-content">{ASSIGNABLE_MPA_TYPES.map((type) => <SelectItem key={type} value={type}>{mpaClassificationLabel(type)}</SelectItem>)}</SelectContent></Select>
    : <>
      <Select value={form.mpaType || undefined} onValueChange={(value) => updateForm("mpaType", value)}>
        <SelectTrigger id="management-type" className={inputClass} aria-describedby="management-type-hint"><SelectValue placeholder="Not recorded — select a classification" /></SelectTrigger>
        <SelectContent className="manual-mpa-select-content">
          {form.mpaType && !recordedTypeIsAssignable && <SelectItem value={form.mpaType}>{mpaClassificationLabel(form.mpaType)} (recorded value, kept; not offered for new assignments)</SelectItem>}
          {ASSIGNABLE_MPA_TYPES.map((type) => <SelectItem key={type} value={type}>{mpaClassificationLabel(type)}</SelectItem>)}
        </SelectContent>
      </Select>
      <p id="management-type-hint" className="text-xs text-fg-secondary">
        The whole-MPA classification, not an internal zone or spatial component type. New assignments use Locally Managed MPA or NIPAS Protected Seascape. The recorded value is kept unless you choose another one.
      </p>
    </>;
  const textareaClass = "min-h-20 rounded-md border-line-strong bg-surface text-sm text-fg shadow-none placeholder:text-fg-muted focus-visible:border-info-line focus-visible:ring-2 focus-visible:ring-info-line";
  const declaredAreaFieldError = attempted && !isViewMode ? declaredAreaError : "";
  // Shown as soon as a future date is entered: the picker already stops at today, so this mostly answers a typed date.
  const dateEstablishedFieldError = !isViewMode ? dateEstablishedError : "";
  // Restored from the retired metadata dialog: the declared legal area is not the GIS-calculated area, and changing it needs a legal source.
  const declaredAreaHint = mode === "create"
    ? "The legal area stated in the ordinance, in hectares. It is stored separately from the GIS-calculated area, which is measured from the boundaries; neither replaces the other."
    : "The legal area from the ordinance. It is kept separate from the GIS-calculated area, which is measured from the boundaries and is not changed here. Changing it requires a justification and a legal source.";
  const title = metadataScope
    ? proposalMode ? "Propose MPA metadata change" : "Edit MPA metadata"
    : `Marine Protected Area Record${mode === "edit" ? proposalMode ? " — Propose change" : " — Edit" : ""}`;
  const description = metadataScope
    ? proposalMode
      ? "The same MPA record fields. Your changes are submitted to an Admin for review and are not official until approved."
      : "The same MPA record fields: the MPA details, public information and declared legal area. Spatial components, ecosystems and ordinances are not changed here."
    : mode === "edit"
      ? proposalMode
        ? "Propose changes to the complete MPA record. They are sent to an Admin for review; the official record does not change until they are approved."
        : "Edit the complete MPA record and its spatial components."
      : mode === "view" ? "Manual encoded entry · Read-only" : "Manual encoded entry";
  // The saved record's current-only extent as measured by the server (version-matched); never a client estimate.
  const currentExtent = existingMpa ? resolveDisplayedExtent(existingMpa, { allowEstimate: false }) : undefined;
  const currentAreaHa = currentExtent?.kind === "calculated" ? currentExtent.areaHa : undefined;
  return (
    <>
    <Dialog open={open} modal onOpenChange={(next) => { if (!next) requestMainModalClose(); }}>
      <DialogContent
        ref={guidedRootRef}
        data-testid="mpa-record-dialog"
        size="lg"
        overlayClassName="!z-[1990] bg-scrim"
        className="manual-mpa-modal manual-mpa-dark !z-[2000] sm:h-[88dvh] sm:w-[84vw] sm:!max-w-[1100px] sm:rounded-lg bg-surface text-fg"
        onCloseButtonClick={requestMainModalClose}
        onPointerDownOutside={(event) => {
          event.preventDefault();
          if (nestedPortalDismissRef.current || hasOpenNestedModalPortal() || eventIsFromNestedModalPortal(event)) return;
          if (!discardDialogOpen && !iconSelectorTarget) requestMainModalClose();
        }}
        onEscapeKeyDown={(event) => {
          if (nestedPortalDismissRef.current || hasOpenNestedModalPortal()) {
            event.preventDefault();
            return;
          }
          event.preventDefault();
          if (!discardDialogOpen && !iconSelectorTarget) requestMainModalClose();
        }}
      >
        <DialogHeader className="text-left">
          <div className={`flex items-start justify-between gap-4 ${isViewMode ? "pr-8" : ""}`}>
            <div className="min-w-0">
              <DialogTitle className="text-lg font-semibold leading-snug text-fg">{title}</DialogTitle>
              {metadataScope && existingMpa && <p className="mt-1 text-sm font-medium text-fg" data-testid="mpa-metadata-record-name">{existingMpa.name}</p>}
              <DialogDescription className="mt-1 text-sm text-fg-secondary">{description}</DialogDescription>
              {isViewMode && onRequestProposal && (
                <p className="mt-1 text-sm text-fg-secondary" data-testid="staff-proposal-hint">This record is official. Use Propose change to edit it and send your changes to an Admin for review; nothing changes until they are approved.</p>
              )}
            </div>
            {isViewMode && onRequestEdit && (
              <Button type="button" disabled={editDisabled} className="shrink-0" onClick={onRequestEdit}>Edit</Button>
            )}
            {isViewMode && !onRequestEdit && onRequestProposal && (
              <Button type="button" disabled={Boolean(proposalDisabledReason)} title={proposalDisabledReason} className="shrink-0" onClick={onRequestProposal}>Propose change</Button>
            )}
          </div>
        </DialogHeader>
        <DialogBody className="space-y-8 px-4 sm:px-7">
        {isViewMode && submitError && (
          <div ref={submitErrorRef} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-info-line">
            <InlineAlert tone="danger" role="alert" motion="enter" data-testid="mpa-submit-error">{submitError}</InlineAlert>
          </div>
        )}
        {/* After a request of a proposal was filed, the inputs are locked: a retry re-sends only what was not filed, with the same content. */}
        <fieldset disabled={proposalLocked} className="m-0 min-w-0 space-y-8 border-0 p-0">
        <section aria-labelledby="mpa-basic-information">
          <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-line pb-2">
            <h3 id="mpa-basic-information" className={sectionHeadingClass}>A. MPA BASIC INFORMATION</h3>
            {mode === "edit" && sourceTag("Editable here", "section-a-source")}
          </div>
          <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
            {fieldRow("management-type", "MPA Classification", classificationControl, "none", "", recordedClassificationLabel)}
            {fieldRow("mpa-name", "MPA Name / Complete Name", <Input id="mpa-name" {...requiredProps("mpa-name")} required maxLength={255} className={inputClass} value={form.name} onChange={(event) => updateForm("name", event.target.value)} />, true, "sm:col-span-2", form.name)}
            {fieldRow("short-name", "Short Name", <Input id="short-name" maxLength={255} className={inputClass} value={form.shortName} onChange={(event) => updateForm("shortName", event.target.value)} />, false, "", form.shortName || "Not recorded")}
            {fieldRow("sitio", "Sitio", <Input id="sitio" maxLength={255} className={inputClass} value={form.sitio} onChange={(event) => updateForm("sitio", event.target.value)} />, false, "", form.sitio || "Not recorded")}
            {fieldRow("barangay", "Location / Area Covered", <Input id="barangay" maxLength={255} className={inputClass} value={form.barangay} onChange={(event) => updateForm("barangay", event.target.value)} />, false, "", form.barangay || "Not recorded")}
            {fieldRow("municipality", "Municipality / City", <Input id="municipality" maxLength={255} className={inputClass} value={form.municipality} onChange={(event) => updateForm("municipality", event.target.value)} />, false, "", form.municipality || "Not recorded")}
            {fieldRow("province", "Province", <Input id="province" maxLength={255} className={inputClass} value={form.province} onChange={(event) => updateForm("province", event.target.value)} />, false, "", form.province || "Not recorded")}
            {fieldRow(
              "date-established",
              "Date established",
              <>
                <Input id="date-established" type="date" className={inputClass} max={form.dateEstablished && form.dateEstablished === recordedDateEstablished && recordedDateEstablished > todayIso ? undefined : todayIso} value={form.dateEstablished} onChange={(event) => { setDateEstablishedIncomplete(event.target.validity.badInput); updateForm("dateEstablished", event.target.value); }} onBlur={(event) => setDateEstablishedIncomplete(event.currentTarget.validity.badInput)} {...invalidControlProps("date-established", dateEstablishedFieldError, "date-established-help")} />
                <FieldErrorText id="date-established" error={dateEstablishedFieldError} />
                <p id="date-established-help" className="text-xs text-fg-secondary">Used to determine MPA age eligibility for MEAT assessments. Leave blank if not documented; age eligibility cannot be determined until a date is recorded.</p>
              </>,
              false,
              "",
              form.dateEstablished || "Not recorded",
            )}
          </div>
          {mode !== "create" && (
            <div className="mt-6" role="group" aria-labelledby="public-information">
              <h4 id="public-information" className="mb-3 text-sm font-semibold text-fg">Public information</h4>
              <div className="grid gap-y-4">
                {fieldRow("location-description", "Additional location description", <Textarea id="location-description" className={textareaClass} value={form.locationDescription} onChange={(event) => updateForm("locationDescription", event.target.value)} />, false, "", form.locationDescription.trim() || "Not recorded")}
                {fieldRow("public-description", "Public description", <Textarea id="public-description" className={textareaClass} value={form.publicDescription} onChange={(event) => updateForm("publicDescription", event.target.value)} />, false, "", form.publicDescription.trim() || "Not recorded")}
                {fieldRow("public-history", "Public history", <Textarea id="public-history" className={textareaClass} value={form.publicHistory} onChange={(event) => updateForm("publicHistory", event.target.value)} />, false, "", form.publicHistory.trim() || "Not recorded")}
              </div>
            </div>
          )}
          {mode === "edit" && (
            <p className="mt-3 text-xs text-fg-secondary" data-testid="metadata-changed-only-note">
              Only the fields you change are {proposalMode ? "proposed" : "saved"}; a cleared field is {proposalMode ? "proposed" : "saved"} as not recorded.
            </p>
          )}
        </section>

        {!metadataScope && <section aria-labelledby="legal-basis">
          <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-line pb-2">
            <h3 id="legal-basis" className={sectionHeadingClass}>B. LEGAL BASIS</h3>
            {legalBasisReadOnly && sourceTag("Read-only · linked ordinance", "section-b-source")}
          </div>
          {legalBasisReadOnly && (
            <InlineAlert tone="info" className="mb-3 py-2" data-testid="legal-basis-note">
              Linked Ordinance information. To change an Ordinance, its legal status or its sources, use the Ordinances module; it is not edited from the MPA record.
            </InlineAlert>
          )}
          <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
            {fieldRow("ordinance-number", "Ordinance Number", <Input id="ordinance-number" {...requiredProps("ordinance-number")} required={mode === "create"} className={inputClass} value={form.ordinanceNumber} onChange={(event) => updateForm("ordinanceNumber", event.target.value)} placeholder="Ordinance identifier" />, mode === "create", "", form.ordinanceNumber || "Not recorded", legalBasisReadOnly)}
            {fieldRow("ordinance-title", "Ordinance Title", <Input id="ordinance-title" {...requiredProps("ordinance-title")} required={mode === "create"} className={inputClass} value={form.ordinanceTitle} onChange={(event) => updateForm("ordinanceTitle", event.target.value)} />, mode === "create", "", form.ordinanceTitle || "Not recorded", legalBasisReadOnly)}
            {fieldRow("issuing-body", "Issuing Body", <Input id="issuing-body" {...requiredProps("issuing-body")} required={mode === "create"} className={inputClass} value={form.issuingBody} onChange={(event) => updateForm("issuingBody", event.target.value)} />, mode === "create", "", form.issuingBody || "Not recorded", legalBasisReadOnly)}
            {fieldRow("legal-status", legalBasisReadOnly ? "Recorded Legal Status" : "Legal Status", <Select value={form.legalStatus} disabled={mode === "create"} onValueChange={(value) => updateForm("legalStatus", value as OrdinanceStatus)}><SelectTrigger id="legal-status" className={inputClass}><SelectValue /></SelectTrigger><SelectContent className="manual-mpa-select-content"><SelectItem value="active">Active</SelectItem><SelectItem value="amended">Amended</SelectItem><SelectItem value="repealed">Repealed</SelectItem><SelectItem value="replaced">Replaced</SelectItem></SelectContent></Select>, "none", "", form.legalStatus, legalBasisReadOnly)}
            {fieldRow("adoption-date", "Adoption Date", <Input id="adoption-date" type="date" className={inputClass} value={form.adoptionDate} onChange={(event) => updateForm("adoptionDate", event.target.value)} />, false, "", existingMpa?.ordinanceDetails?.adoptionDateText || form.adoptionDate || "Not recorded", legalBasisReadOnly)}
            {fieldRow("approval-date", "Approval Date", <Input id="approval-date" type="date" className={inputClass} value={form.approvalDate} onChange={(event) => updateForm("approvalDate", event.target.value)} />, false, "", existingMpa?.ordinanceDetails?.approvalDateText || form.approvalDate || "Not recorded", legalBasisReadOnly)}
            {fieldRow("enacted-date", "Enacted Date", <Input id="enacted-date" type="date" className={inputClass} value={form.dateEnacted} onChange={(event) => updateForm("dateEnacted", event.target.value)} aria-describedby="legal-dates-help" />, false, "", form.dateEnacted || "Not recorded", legalBasisReadOnly)}
            {fieldRow("effectivity-date", "Effectivity Date", <Input id="effectivity-date" type="date" className={inputClass} value={form.effectivityDate} onChange={(event) => updateForm("effectivityDate", event.target.value)} aria-describedby="legal-dates-help" />, false, "", form.effectivityDate || "Not recorded", legalBasisReadOnly)}
            {!legalBasisReadOnly && (
              <p id="legal-dates-help" className="text-xs text-fg-secondary sm:col-span-2" data-testid="legal-dates-help">
                Ordinance dates are separate legal facts; leave a date blank when the source does not record it. When an existing Ordinance is linked, its recorded dates are kept: a different date is refused, and a missing one is not filled in from here.
              </p>
            )}
            {fieldRow("related-legal-basis", "Source / Legal Reference", <Input id="related-legal-basis" className={inputClass} value={form.relatedLegalBasis} onChange={(event) => updateForm("relatedLegalBasis", event.target.value)} placeholder="Citation or source note" />, false, "sm:col-span-2", form.relatedLegalBasis || "Not recorded", legalBasisReadOnly)}
          </div>
          {isViewMode && (
            <p className="mt-3 text-sm text-fg-secondary" data-testid="ordinance-link-note">
              <Link to="/dashboard/ordinances" className="font-medium text-link underline underline-offset-4">Open the Ordinances module</Link>
              {form.ordinanceNumber ? ` and search for Ordinance ${form.ordinanceNumber}` : ""} to review or change this ordinance and its rules.
            </p>
          )}
          {legalBasisReadOnly && (
            <p className="mt-3 text-xs text-fg-secondary" data-testid="legal-standing-note">
              The recorded status is the value stored on the ordinance. Legal standing for this MPA is worked out from the recorded amendment, replacement and repeal relationships:{" "}
              <span className="font-medium text-fg">{legalStandingState ? mpaStandingLabel(legalStandingState) : "not available"}</span>.
            </p>
          )}
          {mode === "create" && ordinanceLookupError && (
            <InlineAlert tone="warning" role="alert" className="mt-3 py-2">{ordinanceLookupError}</InlineAlert>
          )}
          {mode === "create" && sameNumberOrdinances.length > 0 && (
            <div className="mt-3 rounded-sm border border-info-line bg-info-bg p-3 text-sm text-info">
              <p className="font-semibold">Existing Ordinance records use this number.</p>
              <ul className="mt-2 space-y-2">
                {sameNumberOrdinances.map((candidate) => (
                  <li key={candidate.id} className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-info-line bg-surface p-2">
                    <span>{candidate.number} — {candidate.title}<span className="block text-xs text-fg-secondary">{candidate.issuingBody}</span></span>
                    <Button type="button" size="sm" variant="secondary" aria-pressed={form.existingOrdinanceId === candidate.id} onClick={() => updateForm("existingOrdinanceId", candidate.id)}>
                      {form.existingOrdinanceId === candidate.id ? "Using existing Ordinance" : "Use existing Ordinance"}
                    </Button>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs">Selecting an existing record links it to this MPA without changing its legal title, dates, source material, or rules.</p>
              {form.existingOrdinanceId && !exactIdentityOrdinances.some((item) => item.id === form.existingOrdinanceId) && (
                <p className="mt-2 text-xs font-medium">The selected record has a different issuing body. Confirm that it is the intended legal instrument; its registered issuing body will not be overwritten.</p>
              )}
              {form.existingOrdinanceId && (
                <p role="status" className="mt-2 font-medium">The selected Ordinance’s legal information will remain unchanged.</p>
              )}
            </div>
          )}
          {mode === "create" && sameNumberOrdinances.length > 0 && !form.existingOrdinanceId && (
            <div className="mt-3 rounded-sm border border-warning-line bg-warning-bg p-3 text-sm text-warning">
              <p className="font-semibold">
                {requiresDistinctInstrumentConfirmation
                  ? "Another Ordinance uses this number under a different issuing body."
                  : "Review the existing instrument before registering a separate legal record."}
              </p>
              <p className="mt-1 text-xs">If the entered title or dates conflict with an existing record, the system will require you to use it, correct it separately, or confirm that this is a distinct instrument.</p>
              <label className="mt-3 flex items-start gap-2">
                <Checkbox id="confirm-distinct-instrument" {...invalidControlProps("confirm-distinct-instrument", distinctInstrumentError)} checked={form.confirmDistinctInstrument} onCheckedChange={(checked) => updateForm("confirmDistinctInstrument", checked === true)} />
                <span>I confirm this is a legally distinct instrument and must be registered separately.</span>
              </label>
              <FieldErrorText id="confirm-distinct-instrument" error={distinctInstrumentError} className="mt-1" />
            </div>
          )}
        </section>}

        {!metadataScope && <section aria-labelledby="spatial-components">
          <div className={sectionHeaderClass}>
            <div>
              <h3 id="spatial-components" className={sectionHeadingClass}>C. SPATIAL COMPONENTS / BOUNDARIES</h3>
              <p className="mt-1 text-sm text-fg-secondary">{isViewMode ? "Recorded boundaries are shown separately from current authoritative geometry. Draft boundaries remain unverified until the established review workflow." : "Add one or more distinct boundary components. Each component keeps its own coordinates and source details."}</p>
            </div>
            {!isViewMode && <Button type="button" variant="secondary" className="shrink-0" onClick={addBoundaryComponent}><Plus className="mr-2 size-4" />Add component</Button>}
          </div>
          {!isViewMode && <InlineAlert tone="info" className="mb-3 py-2">
            When entering boundary coordinates, provide at least three valid points.
          </InlineAlert>}
          {!isViewMode && mode === "create" && !isStaff && (
            <InlineAlert tone="info" className="mb-3 py-2">
              The MPA record will be saved immediately. For each boundary, choose whether to save it as a Draft or apply it directly as Current / Verified.
            </InlineAlert>
          )}
          <div className="space-y-3">
            {activeBoundaryComponents.map((component, index) => {
            const evaluation = boundaryEvaluationById.get(component.id);
            if (!evaluation) return null;
            const childComponents = boundaryComponents.filter((candidate) =>
              candidate.parentComponentId === component.id
              && (component.originalComponent && !component.originalComponent.compatibility
                ? candidate.status !== "retired"
                : true),
            );
            return <ManualBoundaryComponentCard
              key={component.id}
              component={component}
              evaluation={evaluation}
              parentComponents={parentComponentOptions}
              index={component.displayOrder ?? index}
              componentCount={activeBoundaryComponents.length}
              hasChildren={childComponents.length > 0}
              blockingChildNames={childComponents.map((child) => child.name || child.componentType || child.id)}
              readOnly={isViewMode}
              isAdmin={role === "admin"}
              allowDirectApply={role === "admin" && mode === "create" && evaluation.parsed.status === "valid"}
              canMoveUp={index > 0}
              canMoveDown={index < activeBoundaryComponents.length - 1}
                inputClass={inputClass}
                onChange={updateBoundaryComponent}
                onCoordinateChange={updateBoundaryCoordinate}
                onAddPoint={addBoundaryPoint}
                onRemovePoint={removeBoundaryPoint}
                onMove={moveBoundaryComponent}
                onRequestRemove={requestRemoveBoundaryComponent}
                onEditDraft={onEditBoundaryDraft}
                onSubmitDraft={onSubmitBoundaryDraft}
                currentUserId={actorId}
                onApplyDraft={onApplyBoundaryDraft}
                nameError={attempted && !isViewMode && !component.name.trim() ? "Component name is required." : undefined}
                typeError={attempted && !isViewMode && !component.componentType.trim() ? "Component Role / Zone Type is required." : undefined}
              />;
            })}
          </div>
          {isViewMode && activeBoundaryComponents.length === 0 && (
            <p className="text-sm text-fg-secondary">No current boundary coordinates.</p>
          )}
          {/* POL-06: retired components stay visible read-only (Admin and Staff); reactivation is the dedicated lifecycle action, because the
              record save never persisted an in-form Reactivate. */}
          {retiredBoundaryComponents.length > 0 && mode === "edit" && <>
            <Button type="button" variant="secondary" size="sm" className="mt-3 border-line-strong bg-surface text-fg hover:!bg-surface-raised hover:!text-fg" onClick={() => setShowRetiredComponents((shown) => !shown)}>
              {showRetiredComponents ? "Hide" : "Show"} retired components ({retiredBoundaryComponents.length})
            </Button>
            {showRetiredComponents && <div className="mt-3 space-y-2" aria-label="Retired boundary components">
              {retiredBoundaryComponents.map((component) => {
                const parent = boundaryComponents.find((candidate) => candidate.id === component.parentComponentId);
                const parentRetired = Boolean(component.parentComponentId) && parent?.status === "retired";
                return <div key={component.id} className="rounded-sm border border-warning-line bg-warning-bg p-3 text-sm text-fg" data-testid="retired-component">
                  <p className="font-semibold">{component.name || component.componentType || "Unnamed boundary area"} <span className="text-xs font-normal text-warning">Retired</span></p>
                  <p className="mt-1 text-sm text-fg-secondary">Last recorded boundary: {component.originalComponent?.boundaryVersions?.find((version) => version.status === "current")?.effectiveDate || "date not recorded"} · {component.originalComponent?.boundaryVersions?.filter((version) => version.status === "historical").length || 0} historical version(s)</p>
                  {parentRetired && <p className="text-xs text-warning">Its parent component is also retired: reactivate the parent first.</p>}
                </div>;
              })}
            </div>}
          </>}
          {mode === "edit" && (
            <InlineAlert tone="info" className="mt-3 py-2" data-testid="lifecycle-actions-note-info">
              {proposalMode
                ? "Retiring or reactivating a component is a separate lifecycle request with its own required reason, reviewed by an Admin. Select the component in the map workspace component list (retired components are listed there too) and use Request retirement or Request component reactivation."
                : "Retiring or reactivating a component is a separate lifecycle action with its own required reason, recorded in the audit log. Select the component in the map workspace component list (retired components are listed there too) and use Retire component or Reactivate component."}
            </InlineAlert>
          )}
          {containmentNotEvaluated.length > 0 && (
            <InlineAlert tone="info" role="status" className="mt-3 py-2" data-testid="containment-not-evaluated">
              Containment within the parent was not evaluated for {containmentNotEvaluated.join(", ")}: there is no boundary to check yet. It is not a
              passed check. The server checks it when a boundary is saved, submitted and approved, and refuses it while the parent has no current boundary.
            </InlineAlert>
          )}
        </section>}

        <section aria-labelledby="area-ecosystems">
          <h3 id="area-ecosystems" className={`${sectionHeadingClass} mb-4 border-b border-line pb-2`}>{metadataScope ? "D. DECLARED LEGAL AREA" : "D. MPA AREA AND ECOSYSTEM SUMMARY"}</h3>
          <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
            {mode === "edit" && !metadataScope && fieldRow("calculated-area", "Calculated current GIS area (read-only)", null, "none", "", currentAreaHa === undefined
              ? "Not available — no current authoritative boundary"
              : `${formatArea(currentAreaHa)} ha`, true)}
            {isViewMode ? <>
              {fieldRow("calculated-area", "Calculated current GIS area", null, false, "", currentAreaHa === undefined
                ? "Not available — no current authoritative boundary"
                : `${formatArea(currentAreaHa)} ha`)}
              {fieldRow("declared-area", "Declared Total MPA Area (hectares)", null, false, "", existingMpa?.declaredAreaHa === undefined
                ? "Not recorded"
                : `${formatArea(existingMpa.declaredAreaHa)} ha`)}
            </> : fieldRow("declared-area", "Declared Total MPA Area (hectares)", <><Input id="declared-area" type="number" min="0" step="0.0001" className={inputClass} value={form.declaredAreaHa} onChange={(event) => updateForm("declaredAreaHa", event.target.value)} {...invalidControlProps("declared-area", declaredAreaFieldError, "declared-area-hint")} /><FieldErrorText id="declared-area" error={declaredAreaFieldError} /><p id="declared-area-hint" className="text-xs text-fg-secondary">{declaredAreaHint}</p></>, false, "", form.declaredAreaHa ? `${formatArea(Number(form.declaredAreaHa))} ha` : "Not recorded")}
          </div>
          {isViewMode && (
            <p className="mt-2 text-xs text-fg-secondary" data-testid="area-source-note">
              The declared area is the legal value (a change asks for its legal source). The calculated GIS area is measured from the current verified boundaries and never replaces it.
            </p>
          )}
          {!metadataScope && <div className="border-b border-line py-3">
            <Label className="text-sm font-semibold text-fg">MPA-wide Ecosystem Summary</Label>
            {recordedDataNote && <p className="mt-1 text-sm text-fg-secondary" data-testid="recorded-ecosystem-note">Read-only here. Update ecosystem records in the Ecosystem Inventory.</p>}
            {recordedDataReadOnly && ecosystemSummary ? <RecordEcosystemSummary summaries={ecosystemSummary} /> : <>
            <div className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-3">
              {([
                ["Mangrove", "mangrove"],
                ["Seagrass", "seagrass"],
                ["Coral reef", "coralReef"],
              ] as const).map(([label, key]) => {
                const checked = form.ecosystemsProtected.includes(label);
                if (recordedDataReadOnly) {
                  if (!checked) return null;
                  const amount = form[key];
                  return (
                    <div key={label} className="flex items-center justify-between gap-3 border-b border-line py-2 text-sm">
                      <span className="font-medium text-fg">{label}</span>
                      <span className="text-fg-secondary">{amount ? `${formatArea(Number(amount))} ha` : "Area not recorded"}</span>
                    </div>
                  );
                }
                return (
                  <div key={label} className="space-y-2">
                    <label className="flex items-center gap-2 text-sm text-fg">
                      <Checkbox className="border-line-strong bg-surface data-[state=checked]:border-info-line data-[state=checked]:bg-info-bg focus-visible:ring-info-line" checked={checked} onCheckedChange={(value) => {
                        setEcosystemProtected(label, value === true);
                        if (value !== true) updateForm(key, "");
                      }} />
                      <span>{label}</span>
                    </label>
                    <Input aria-label={`${label} hectares`} type="number" min="0" step="any" disabled={!checked} className={inputClass} value={form[key]} onChange={(event) => updateForm(key, event.target.value)} placeholder="Hectares" />
                  </div>
                );
              })}
            </div>
            {recordedDataReadOnly && form.ecosystemsProtected.length === 0 && <p className="text-sm text-fg-secondary">No ecosystem coverage recorded.</p>}
            </>}
          </div>}
        </section>

        {!metadataScope && <>
        <section aria-labelledby="permitted-activities">
          <div className={sectionHeaderClass}>
            <div>
              <h3 id="permitted-activities" className={sectionHeadingClass}>E. PERMITTED / ALLOWED ACTIVITIES</h3>
              {mode === "create" && <p className="mt-1 text-sm text-fg-secondary">Record summarized activities and conditions with a short ordinance reference.</p>}
              {recordedDataNote && <p className="mt-1 text-sm text-fg-secondary" data-testid="recorded-rules-note">Read-only here. These are rules of the linked Ordinance; change them in the Ordinances module.</p>}
            </div>
            {!recordedDataReadOnly && <Button type="button" variant="secondary" className="shrink-0" id="add-permitted-activity" onClick={() => setPermittedActivities((rows) => [...rows, createActivityRow()])}><Plus className="mr-2 size-4" />Add Activity</Button>}
          </div>
          {recordRules && recordedDataReadOnly && (
            <p className="mb-3 text-xs text-fg-secondary" data-testid="rules-completeness-note">
              Sections E–H list the rules recorded on {form.ordinanceNumber ? `Ordinance ${form.ordinanceNumber}` : "the linked ordinance"} only. Changes made by other amending ordinances are not merged in, so this is not a complete legal interpretation; review the Ordinances module for the legal position.
            </p>
          )}
          {recordRules && recordedDataReadOnly && recordRules.otherMpaRuleCount > 0 && (
            <p className="mb-3 text-xs text-fg-secondary" data-testid="other-mpa-rules-note">
              {recordRules.otherMpaRuleCount} rule{recordRules.otherMpaRuleCount === 1 ? "" : "s"} of the linked ordinance {recordRules.otherMpaRuleCount === 1 ? "applies" : "apply"} only to components of other MPAs and {recordRules.otherMpaRuleCount === 1 ? "is" : "are"} not listed in sections E–H.
            </p>
          )}
          {recordRules && recordedDataReadOnly
            ? <RecordRuleList rules={recordRules.bySection.permitted} label="Permitted activities" emptyText="No permitted activities are recorded for this MPA." />
            : renderActivityRows(permittedActivities, setPermittedActivities, "Permitted activity", "allowed", "permitted")}
        </section>

        <section aria-labelledby="prohibited-activities">
          <div className={sectionHeaderClass}>
            <div>
              <h3 id="prohibited-activities" className={sectionHeadingClass}>F. PROHIBITED ACTIVITIES</h3>
              {mode === "create" && <p className="mt-1 text-sm text-fg-secondary">Summarize prohibited activities; the source ordinance remains authoritative.</p>}
              {recordedDataNote && <p className="mt-1 text-sm text-fg-secondary" data-testid="recorded-rules-note">Read-only here. These are rules of the linked Ordinance; change them in the Ordinances module.</p>}
            </div>
            {!recordedDataReadOnly && <Button type="button" variant="secondary" className="shrink-0" id="add-prohibited-activity" onClick={() => setProhibitedActivities((rows) => [...rows, createActivityRow()])}><Plus className="mr-2 size-4" />Add Prohibited Activity</Button>}
          </div>
          {recordRules && recordedDataReadOnly
            ? <RecordRuleList rules={recordRules.bySection.prohibited} label="Prohibited activities" emptyText="No prohibited activities are recorded for this MPA." />
            : renderActivityRows(prohibitedActivities, setProhibitedActivities, "Prohibited activity", "prohibited", "prohibited")}
        </section>

        <section aria-labelledby="restrictions-conditions">
          <div className={sectionHeaderClass}>
            <div>
              <h3 id="restrictions-conditions" className={sectionHeadingClass}>G. RESTRICTIONS / CONDITIONS</h3>
              {mode === "create" && <p className="mt-1 text-sm text-fg-secondary">Use for ordinance rules that are neither a simple permission nor prohibition.</p>}
              {recordedDataNote && <p className="mt-1 text-sm text-fg-secondary" data-testid="recorded-rules-note">Read-only here. These are rules of the linked Ordinance; change them in the Ordinances module.</p>}
            </div>
            {!recordedDataReadOnly && <Button type="button" variant="secondary" className="shrink-0" id="add-restriction" onClick={() => setRestrictions((rows) => [...rows, createRestrictionRow()])}><Plus className="mr-2 size-4" />Add Restriction</Button>}
          </div>
          {recordRules && recordedDataReadOnly
            ? <RecordRuleList rules={recordRules.bySection.restrictions} label="Restrictions and conditions" emptyText="No restrictions or conditions are recorded for this MPA." />
            : <div className="space-y-3">
            {restrictions.length === 0 && recordedDataReadOnly && <p className="text-sm text-fg-secondary">No restrictions recorded.</p>}
            {restrictions.map((row, index) => (
              <div key={row.id} role="group" aria-label={`Restriction ${index + 1}`} className="space-y-3 rounded-lg border border-line bg-surface-raised/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-fg">Restriction {index + 1}</p>
                  {!recordedDataReadOnly && <Button type="button" variant="ghost" size="sm" className={removeButtonClass} aria-label={`Remove restriction ${index + 1}`} onClick={() => { setRestrictions((current) => current.filter((item) => item.id !== row.id)); focusAfterRemove("add-restriction"); }}><X className="mr-1 size-4" />Remove</Button>}
                </div>
                {recordedDataReadOnly ? <div className="grid gap-2 sm:grid-cols-2 text-sm text-fg">{row.restriction && <p>{row.restriction}</p>}{row.description && <p>{row.description}</p>}</div> : <>
                  <Input aria-label={`Restriction ${index + 1}`} placeholder="Restriction / condition" className={inputClass} value={row.restriction} onChange={(event) => updateRestrictionRow(row.id, "restriction", event.target.value)} />
                  <Input aria-label={`Restriction ${index + 1} description`} placeholder="Description" className={inputClass} value={row.description} onChange={(event) => updateRestrictionRow(row.id, "description", event.target.value)} />
                </>}
              </div>
            ))}
          </div>}
        </section>

        <section aria-labelledby="penalties-fines">
          <div className={sectionHeaderClass}>
            <div>
              <h3 id="penalties-fines" className={sectionHeadingClass}>H. PENALTIES / FINES</h3>
              {mode === "create" && <p className="mt-1 text-sm text-fg-secondary">Amount is optional; use the description for imprisonment or other consequences.</p>}
              {recordedDataNote && <p className="mt-1 text-sm text-fg-secondary" data-testid="recorded-rules-note">Read-only here. These are rules of the linked Ordinance; change them in the Ordinances module.</p>}
            </div>
            {!recordedDataReadOnly && <Button type="button" variant="secondary" className="shrink-0" id="add-penalty" onClick={() => setPenalties((rows) => [...rows, createPenaltyRow()])}><Plus className="mr-2 size-4" />Add Penalty</Button>}
          </div>
          {recordRules && recordedDataReadOnly
            ? <RecordRuleList rules={recordRules.bySection.penalties} label="Penalties and fines" emptyText="No penalties or fines are recorded for this MPA." />
            : <div className="space-y-3">
            {penalties.length === 0 && recordedDataReadOnly && <p className="text-sm text-fg-secondary">No penalties recorded.</p>}
            {penalties.map((row, index) => (
              <div key={row.id} role="group" aria-label={`Penalty ${index + 1}`} className="space-y-3 rounded-lg border border-line bg-surface-raised/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-fg">Penalty {index + 1}</p>
                  {!recordedDataReadOnly && <Button type="button" variant="ghost" size="sm" className={removeButtonClass} aria-label={`Remove penalty ${index + 1}`} onClick={() => { setPenalties((current) => current.filter((item) => item.id !== row.id)); focusAfterRemove("add-penalty"); }}><X className="mr-1 size-4" />Remove</Button>}
                </div>
                {recordedDataReadOnly ? <div className="space-y-1 text-sm text-fg">
                    {(row.offense || row.amount) && <p>{row.offense}{row.offense && row.amount ? " · " : ""}{row.amount ? `Amount: ${row.amount}` : ""}</p>}
                    {row.description && <p>{row.description}</p>}
                </div> : <>
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
                    <Input aria-label={`Penalty ${index + 1} offense`} placeholder="Offense / violation" className={inputClass} value={row.offense} onChange={(event) => updatePenaltyRow(row.id, "offense", event.target.value)} />
                    <Input aria-label={`Penalty ${index + 1} amount`} type="number" min="0" step="any" placeholder="Amount" className={inputClass} value={row.amount} onChange={(event) => updatePenaltyRow(row.id, "amount", event.target.value)} />
                  </div>
                  <Input aria-label={`Penalty ${index + 1} description`} placeholder="Penalty / fine description" className={inputClass} value={row.description} onChange={(event) => updatePenaltyRow(row.id, "description", event.target.value)} />
                </>}
              </div>
            ))}
          </div>}
        </section>
        </>}

        {proposalMode && (
          <section aria-labelledby="proposal-information" data-testid="proposal-information">
            <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-line pb-2">
              <h3 id="proposal-information" className={sectionHeadingClass}>PROPOSAL INFORMATION</h3>
            </div>
            <div className="grid gap-y-4">
              <InlineAlert tone="info" className="py-2" data-testid="mpa-proposal-note">
                These changes are a proposal: the official MPA record stays as it is until an Admin approves them. Each kind of change is sent as its own request (MPA details, each component, each boundary correction), and an Admin approves or rejects each one separately.
              </InlineAlert>
              <div className="grid min-w-0 content-start gap-1.5">
                <Label htmlFor="proposal-reason" className="text-sm font-medium text-fg">Reason for change (optional)</Label>
                <Textarea id="proposal-reason" maxLength={4000} className={textareaClass} value={reason} onChange={(event) => { setReason(event.target.value); setValidationMessage(""); }} aria-describedby="proposal-reason-hint" />
                <p id="proposal-reason-hint" className="text-xs text-fg-secondary">
                  Attached to the MPA details and component requests and shown to the reviewing Admin. It is not attached to a boundary correction: the boundary submission does not carry a reason. It does not replace the justification and legal source required when the declared legal area changes.
                </p>
              </div>
            </div>
          </section>
        )}
        </fieldset>

        {!isViewMode && spatialWarnings.map((warning) => (
          <InlineAlert key={warning} tone="warning" role="status" className="py-2">{warning}</InlineAlert>
        ))}
        </DialogBody>
        {!isViewMode && <DialogFooter className="flex-col !items-stretch gap-2 sm:flex-col sm:gap-3">
          {!isViewMode && submitError && (
            <div ref={submitErrorRef} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-info-line">
              <InlineAlert tone="danger" role="alert" motion="enter" data-testid="mpa-submit-error" className="py-2">{submitError}</InlineAlert>
            </div>
          )}
          {currentValidationMessage && <InlineAlert tone="warning" role="status" data-testid="mpa-validation-message" className="py-2">{currentValidationMessage}</InlineAlert>}
          {proposalMode && proposalOutcomes && proposalOutcomes.length > 0 && (
            <ul className="space-y-1 text-sm text-fg" aria-label="Proposal requests" data-testid="proposal-outcomes">
              {proposalOutcomes.map((outcome) => (
                <li key={outcome.key} data-status={outcome.status}>
                  <span className="font-medium">{outcome.label}</span>: {proposalStatusText(outcome.status)}{outcome.detail ? ` — ${outcome.detail}` : ""}
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <span className="text-sm text-fg-secondary">* Required fields. A submitted polygon requires at least three valid points.</span>
            <div className="flex flex-wrap gap-2 sm:justify-end max-sm:[&>button]:min-h-11 max-sm:[&>button]:flex-1 max-sm:[&>button]:basis-[7rem]">
              <Button type="button" variant="secondary" className="sm:min-w-24" disabled={submitting} onClick={mode === "edit" && onCancelEdit ? requestCancelEdit : requestMainModalClose}>Cancel</Button>
              {proposalMode ? (
                <Button type="button" className="sm:min-w-32" loading={submitting} onClick={() => { void handleSubmit("proposal"); }}><Send className="mr-2 size-4" />{submitting ? "Submitting…" : proposalLocked ? "Retry remaining" : "Submit proposal"}</Button>
              ) : isStaff ? <>
                {/* No server-side drafts exist: a Staff entry is submitted as an mpa/create proposal for Admin review. */}
                <Button type="button" loading={submitting} onClick={() => { void handleSubmit("approval"); }}><Send className="mr-2 size-4" />{submitting ? "Sending…" : "Send to Admin"}</Button>
              </> : <Button type="button" className="sm:min-w-32" loading={submitting} onClick={() => { void handleSubmit("publish"); }}><Save className="mr-2 size-4" />{submitting ? "Saving…" : metadataScope ? "Save metadata" : mode === "edit" ? "Save Changes" : "Save MPA Record"}</Button>}
            </div>
          </div>
        </DialogFooter>}
      </DialogContent>
    </Dialog>
    <AlertDialog open={componentToRemove !== null} onOpenChange={(open) => { if (!open) setComponentToRemove(null); }}>
      <AlertDialogContent overlayClassName="!z-[2400] bg-scrim" className="manual-mpa-dark !z-[2410]">
        <AlertDialogHeader>
          {/* POL-06: only an unsaved new component can be removed here; recorded components use the dedicated lifecycle actions. */}
          <AlertDialogTitle>Remove this unpersisted component?</AlertDialogTitle>
          <AlertDialogDescription>Its coordinate values, declared area, and source details will be removed from this unsaved entry.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep component</AlertDialogCancel>
          <AlertDialogAction className="bg-danger-solid text-danger-solid-fg hover:!bg-danger-solid/90 hover:!text-danger-solid-fg" onClick={(event) => { event.preventDefault(); confirmRemoveBoundaryComponent(); }}>Remove component</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={discardDialogOpen} onOpenChange={setDiscardDialogOpen}>
      <AlertDialogContent overlayClassName="!z-[2400] bg-scrim" className="manual-mpa-dark !z-[2410]">
        <AlertDialogHeader>
          <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
          <AlertDialogDescription data-testid="discard-description">{proposalMode && proposalLocked
            // After a partial submission some requests are already filed: never say that nothing was sent.
            ? "Some of these changes were already sent and stay with an Admin for review (see the request list). The requests that were not sent will not be sent if you leave now."
            : proposalMode
            ? (discardTarget === "view"
              ? "Your proposed changes have not been submitted. If you cancel now, they will be lost and the saved record is shown again."
              : "Your proposed changes have not been submitted. If you leave now, they will be lost and nothing is sent for review.")
            : discardTarget === "view"
              ? "You have unsaved changes in this MPA record. If you cancel now, your changes will be lost and the saved record is shown again."
              : "You have unsaved changes in this MPA record. If you leave now, your current entries will be lost."}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep Editing</AlertDialogCancel>
          <AlertDialogAction className="bg-danger-solid text-danger-solid-fg hover:!bg-danger-solid/90 hover:!text-danger-solid-fg" onClick={(event) => { event.preventDefault(); discardAndExit(); }}>{discardTarget === "view" ? "Discard Changes" : "Discard and Exit"}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <DialogPresence>{iconSelectorTarget && <OrdinanceIconSelector
      open
      onOpenChange={(open) => { if (!open) setIconSelectorTarget(null); }}
      category={iconSelectorTarget.category}
      selectedIconKey={(iconSelectorTarget.kind === "permitted" ? permittedActivities : prohibitedActivities).find((row) => row.id === iconSelectorTarget.rowId)?.iconKey}
      role={role}
      darkTheme
      onSelect={(icon) => setActivityIcon(iconSelectorTarget.kind, iconSelectorTarget.rowId, icon.iconKey)}
      onClear={() => setActivityIcon(iconSelectorTarget.kind, iconSelectorTarget.rowId, undefined)}
    />}</DialogPresence>
    </>
  );
}