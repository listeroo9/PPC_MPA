import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { UserRole } from "../contexts/AuthContext";
import type { MPA, MpaOrdinanceDetails, OrdinanceRuleEntry, OrdinanceStatus } from "../data/mockData";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { AlertCircle, Plus, Save, Send, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./ui/alert-dialog";
import { OrdinanceIconSelector } from "./OrdinanceIconSelector";
import type { OrdinanceIconCategory } from "../lib/ordinanceIconLibrary";
import type { ManualCoordinateRow } from "../lib/manualCoordinates";
import {
  buildManualMpaSpatialFields,
  buildMpaSpatialComponent,
  createManualBoundaryComponentDraft,
  createManualCoordinateRow,
  evaluateManualBoundaryComponent,
  getManualBoundaryPreviewCoordinates,
  hydrateManualBoundaryComponentDrafts,
  reactivateManualBoundaryComponent,
  removeManualBoundaryComponent,
  reorderManualBoundaryComponent,
  type ManualBoundaryComponentDraft,
} from "../lib/manualMpaSpatial";
import {
  analyzeMpaSpatialExtent,
  validateMpaSpatialComponents,
  validateMpaSpatialContainment,
  validateMpaSpatialGeometry,
} from "../lib/mpaSpatialComponents";
import { ensureInitialBoundaryVersions } from "../lib/mpaBoundaryVersions";
import { validateBoundaryVersions } from "../lib/mpaBoundaryVersions";
import { ManualBoundaryComponentCard } from "./ManualBoundaryComponentCard";
import { eventIsFromNestedModalPortal, hasOpenNestedModalPortal } from "../lib/nestedModalPortal";
import "../../styles/manual-mpa-modal.css";

type ActivityRow = { id: string; name: string; description: string; iconKey?: string; iconName?: string; iconUrl?: string };
type RestrictionRow = { id: string; restriction: string; description: string };
type PenaltyRow = { id: string; offense: string; description: string; amount: string };
type ManagementType = "locally-managed" | "nipas-seascape";

interface ManualMpaFormState {
  managementType: ManagementType;
  name: string;
  shortName: string;
  sitio: string;
  barangay: string;
  municipality: string;
  province: string;
  relatedLegalBasis: string;
  ordinanceNumber: string;
  ordinanceTitle: string;
  issuingBody: string;
  dateApproved: string;
  legalStatus: OrdinanceStatus;
  dateEstablished: string;
  zoneType: MPA["type"];
  declaredAreaHa: string;
  ecosystemsProtected: string[];
  mangrove: string;
  seagrass: string;
  coralReef: string;
}

interface ManualMpaEntryFormProps {
  mode?: "create" | "edit";
  existingMpa?: MPA;
  isStaff: boolean;
  role: UserRole;
  actorId?: string;
  draftId?: string;
  calculateArea: (coordinates: [number, number][]) => number;
  onPreviewChange: (components: [number, number][][] | null) => void;
  onSaveDraft: (mpa: MPA) => void;
  onSaveMpa: (mpa: MPA) => void;
  onSubmitForApproval: (mpa: MPA) => void;
  onCancel: () => void;
}

const createId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const createActivityRow = (): ActivityRow => ({ id: createId(), name: "", description: "" });
const createRestrictionRow = (): RestrictionRow => ({ id: createId(), restriction: "", description: "" });
const createPenaltyRow = (): PenaltyRow => ({ id: createId(), offense: "", description: "", amount: "" });

const initialForm: ManualMpaFormState = {
  managementType: "locally-managed",
  name: "",
  shortName: "",
  sitio: "",
  barangay: "",
  municipality: "Puerto Princesa City",
  province: "Palawan",
  relatedLegalBasis: "",
  ordinanceNumber: "",
  ordinanceTitle: "",
  issuingBody: "",
  dateApproved: "",
  legalStatus: "active",
  dateEstablished: "",
  zoneType: "core",
  declaredAreaHa: "",
  ecosystemsProtected: [],
  mangrove: "",
  seagrass: "",
  coralReef: "",
};

export function ManualMpaEntryForm({
  mode = "create",
  existingMpa,
  isStaff,
  role,
  actorId,
  draftId,
  calculateArea,
  onPreviewChange,
  onSaveDraft,
  onSaveMpa,
  onSubmitForApproval,
  onCancel,
}: ManualMpaEntryFormProps) {
  const [form, setForm] = useState<ManualMpaFormState>(() => existingMpa ? {
    ...initialForm,
    managementType: existingMpa.managementType || initialForm.managementType,
    name: existingMpa.name,
    shortName: existingMpa.shortName || "",
    sitio: existingMpa.sitio || "",
    barangay: existingMpa.barangay || "",
    municipality: existingMpa.municipality || initialForm.municipality,
    province: existingMpa.province || initialForm.province,
    relatedLegalBasis: existingMpa.ordinanceDetails?.relatedLegalBasis || "",
    ordinanceNumber: existingMpa.ordinanceDetails?.ordinanceNumber || existingMpa.ordinanceNumber || "",
    ordinanceTitle: existingMpa.ordinanceDetails?.title || "",
    issuingBody: existingMpa.ordinanceDetails?.issuingBody || "",
    dateApproved: existingMpa.ordinanceDetails?.dateApproved || "",
    legalStatus: existingMpa.ordinanceDetails?.legalStatus || "active",
    dateEstablished: existingMpa.dateEstablished || "",
    zoneType: existingMpa.type,
    declaredAreaHa: existingMpa.declaredAreaHa === undefined ? "" : String(existingMpa.declaredAreaHa),
    ecosystemsProtected: existingMpa.ecosystemsProtected || [
      ...(existingMpa.ecosystems.mangrove > 0 ? ["Mangrove"] : []),
      ...(existingMpa.ecosystems.seagrass > 0 ? ["Seagrass"] : []),
      ...(existingMpa.ecosystems.coralReef > 0 ? ["Coral reef"] : []),
    ],
    mangrove: String(existingMpa.ecosystems.mangrove ?? 0),
    seagrass: String(existingMpa.ecosystems.seagrass ?? 0),
    coralReef: String(existingMpa.ecosystems.coralReef ?? 0),
  } : initialForm);
  const [boundaryComponents, setBoundaryComponents] = useState<ManualBoundaryComponentDraft[]>(() =>
    existingMpa ? hydrateManualBoundaryComponentDrafts(existingMpa) : [createManualBoundaryComponentDraft(0)],
  );
  const [componentToRemove, setComponentToRemove] = useState<string | null>(null);
  const [showRetiredComponents, setShowRetiredComponents] = useState(false);
  const [permittedActivities, setPermittedActivities] = useState<ActivityRow[]>(() =>
    (existingMpa?.ordinanceDetails?.permittedActivities || []).map((entry) => ({
      id: entry.id, name: entry.name || "", description: entry.description || "", iconKey: entry.iconKey,
    })),
  );
  const [prohibitedActivities, setProhibitedActivities] = useState<ActivityRow[]>(() =>
    (existingMpa?.ordinanceDetails?.prohibitedActivities || []).map((entry) => ({
      id: entry.id, name: entry.name || entry.offense || "", description: entry.description || "", iconKey: entry.iconKey,
    })),
  );
  const [restrictions, setRestrictions] = useState<RestrictionRow[]>(() =>
    (existingMpa?.ordinanceDetails?.restrictions || []).map((entry) => ({
      id: entry.id, restriction: entry.name || entry.offense || "", description: entry.description || "",
    })),
  );
  const [penalties, setPenalties] = useState<PenaltyRow[]>(() =>
    (existingMpa?.ordinanceDetails?.penalties || []).map((entry) => ({
      id: entry.id, offense: entry.offense || entry.name || "", description: entry.description || "",
      amount: entry.amount === undefined ? "" : String(entry.amount),
    })),
  );
  const [iconSelectorTarget, setIconSelectorTarget] = useState<{ rowId: string; category: OrdinanceIconCategory; kind: "permitted" | "prohibited" } | null>(null);
  const [discardDialogOpen, setDiscardDialogOpen] = useState(false);
  const [mainModalOpen, setMainModalOpen] = useState(true);
  const iconPreviewUrls = useRef<Set<string>>(new Set());
  const nestedPortalDismissRef = useRef(false);
  useEffect(() => () => iconPreviewUrls.current.forEach((url) => URL.revokeObjectURL(url)), []);
  const [validationMessage, setValidationMessage] = useState("");

  const meaningfulSnapshot = useMemo(() => JSON.stringify({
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
  }), [form, boundaryComponents, permittedActivities, prohibitedActivities, restrictions, penalties]);

  const [baselineSnapshot, setBaselineSnapshot] = useState(meaningfulSnapshot);
  const isDirty = meaningfulSnapshot !== baselineSnapshot;

  const evaluationCache = useRef(new Map<string, { draft: ManualBoundaryComponentDraft; evaluation: ReturnType<typeof evaluateManualBoundaryComponent> }>());
  const boundaryEvaluations = useMemo(
    () => boundaryComponents.map((component) => {
      const cached = evaluationCache.current.get(component.id);
      if (cached?.draft === component) return cached.evaluation;
      const evaluation = evaluateManualBoundaryComponent(component, calculateArea, {
        allowGeometryChanges: mode === "create" || Boolean(component.isCurrentVersionCorrection),
      });
      evaluationCache.current.set(component.id, { draft: component, evaluation });
      return evaluation;
    }),
    [boundaryComponents, calculateArea],
  );
  const previewCoordinates = useMemo(() => getManualBoundaryPreviewCoordinates(boundaryEvaluations), [boundaryEvaluations]);
  const hierarchyErrors = useMemo(() => {
    const validationMpaId = draftId || "manual-entry-validation";
    const components = boundaryEvaluations.map((evaluation) => buildMpaSpatialComponent(evaluation, validationMpaId));
    const changedGeometryIds = new Set(components.filter((component) => {
      const original = boundaryEvaluations.find((evaluation) => evaluation.draft.id === component.id)?.draft.originalComponent;
      return !original || JSON.stringify(original.geometry) !== JSON.stringify(component.geometry);
    }).map((component) => component.id));
    const containmentIds = new Set(components.filter((component) => {
      const original = boundaryEvaluations.find((evaluation) => evaluation.draft.id === component.id)?.draft.originalComponent;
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
  }, [boundaryEvaluations, draftId]);
  const spatialWarnings = useMemo(() => {
    const validationMpaId = draftId || "manual-entry-validation";
    const analysis = analyzeMpaSpatialExtent(boundaryEvaluations.map((evaluation) =>
      buildMpaSpatialComponent(evaluation, validationMpaId),
    ));
    return [
      ...analysis.warnings,
      ...analysis.errors.map((error) => `Geometry needs review: ${error}`),
    ];
  }, [boundaryEvaluations, draftId]);
  const invalidAmount = (value: string) => value.trim() !== "" && (!Number.isFinite(Number(value)) || Number(value) < 0);
  const ecosystemError = [form.mangrove, form.seagrass, form.coralReef].some(invalidAmount)
    ? "Ecosystem hectares must be zero or greater."
    : "";
  const penaltyAmountError = penalties.some((row) => invalidAmount(row.amount))
    ? "Penalty amounts must be zero or greater, or left blank when no amount applies."
    : "";
  const mayRemainUnlabeled = (evaluation: (typeof boundaryEvaluations)[number]) =>
    mode === "edit" && Boolean(evaluation.draft.originalComponent && !evaluation.draft.originalComponent.name);
  const boundaryCanSave = boundaryEvaluations.length > 0 && boundaryEvaluations.every((evaluation) =>
    (Boolean(evaluation.draft.name.trim())
      || mayRemainUnlabeled(evaluation))
      && !evaluation.error
      && (evaluation.parsed.status === "valid" || evaluation.isSourceOnly),
  ) && hierarchyErrors.length === 0;
  const boundaryError = boundaryEvaluations.find((evaluation) =>
    !evaluation.draft.name.trim()
    && !mayRemainUnlabeled(evaluation),
  )
    ? "Enter a name for every boundary component."
    : boundaryEvaluations.find((evaluation) => evaluation.error)?.error
    || hierarchyErrors[0]
    || (boundaryCanSave ? "" : "Each boundary component needs at least three valid points or a source-only unresolved boundary.");
  const canSave = Boolean(form.name.trim() && form.ordinanceNumber.trim() && boundaryCanSave && !ecosystemError && !penaltyAmountError);

  useEffect(() => {
    onPreviewChange(previewCoordinates);
    return () => onPreviewChange(null);
  }, [onPreviewChange, previewCoordinates]);

  const updateForm = <K extends keyof ManualMpaFormState>(field: K, value: ManualMpaFormState[K]) => {
    setForm((current) => ({ ...current, [field]: value }));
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

  const parentOptionsCache = useRef<{ signature: string; options: Array<{ id: string; name: string }> }>();
  const parentComponentOptions = useMemo(() => {
    const signature = boundaryComponents
      .filter((component) => component.status !== "retired")
      .map((component, index) => `${component.id}\u0000${component.name.trim() || `Component ${index + 1}`}`)
      .join("\u0001");
    if (parentOptionsCache.current?.signature === signature) return parentOptionsCache.current.options;
    const options = boundaryComponents.filter((component) => component.status !== "retired").map((component, index) => ({
      id: component.id,
      name: component.name.trim() || `Component ${index + 1}`,
    }));
    parentOptionsCache.current = { signature, options };
    return options;
  }, [boundaryComponents]);
  const boundaryEvaluationById = useMemo(
    () => new Map(boundaryEvaluations.map((evaluation) => [evaluation.draft.id, evaluation])),
    [boundaryEvaluations],
  );
  const activeBoundaryComponents = boundaryComponents.filter((component) => component.status !== "retired");
  const retiredBoundaryComponents = boundaryComponents.filter((component) => component.status === "retired");
  const selectedComponentToRemove = boundaryComponents.find((component) => component.id === componentToRemove);
  const isPersistedComponentToRemove = Boolean(
    selectedComponentToRemove?.originalComponent && !selectedComponentToRemove.originalComponent.compatibility,
  );

  const requestMainModalClose = () => {
    const nestedDialogsOpen = document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length > 1;
    if (nestedDialogsOpen) return;
    if (isDirty) {
      setDiscardDialogOpen(true);
      return;
    }
    setMainModalOpen(false);
    onCancel();
  };

  const discardAndExit = () => {
    setDiscardDialogOpen(false);
    setMainModalOpen(false);
    onCancel();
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
      const dialogs = document.querySelectorAll('[role="dialog"]');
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
      const dialogs = document.querySelectorAll('[role="dialog"]');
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

  const setActivityIcon = (kind: "permitted" | "prohibited", rowId: string, icon: { iconKey: string; name: string; imageUrl?: string; imageBlob?: Blob }) => {
    const setter = kind === "permitted" ? setPermittedActivities : setProhibitedActivities;
    const previewUrl = icon.imageBlob ? URL.createObjectURL(icon.imageBlob) : icon.imageUrl;
    if (previewUrl?.startsWith("blob:")) iconPreviewUrls.current.add(previewUrl);
    setter((rows) => rows.map((row) => row.id === rowId ? { ...row, iconKey: icon.iconKey, iconName: icon.name, iconUrl: previewUrl } : row));
    setIconSelectorTarget(null);
  };

  const updateRestrictionRow = (rowId: string, field: keyof RestrictionRow, value: string) => {
    setRestrictions((rows) => rows.map((row) => row.id === rowId ? { ...row, [field]: value } : row));
  };

  const updatePenaltyRow = (rowId: string, field: keyof PenaltyRow, value: string) => {
    setPenalties((rows) => rows.map((row) => row.id === rowId ? { ...row, [field]: value } : row));
  };

  const renderActivityRows = (rows: ActivityRow[], setter: React.Dispatch<React.SetStateAction<ActivityRow[]>>, prefix: string, category: OrdinanceIconCategory, kind: "permitted" | "prohibited") => (
    <div className="space-y-3">
      {rows.map((row, index) => (
        <div key={row.id} className="space-y-2 border-b border-slate-200 pb-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold text-slate-800">{prefix} {index + 1}</p>
            <Button type="button" variant="ghost" size="sm" className="manual-mpa-remove-button" onClick={() => setter((current) => current.filter((item) => item.id !== row.id))}><X className="mr-1 size-4" />Remove</Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <Input aria-label={`${prefix} ${index + 1} name`} placeholder={prefix} className={inputClass} value={row.name} onChange={(event) => updateActivityRow(setter, row.id, "name", event.target.value)} />
            <Input aria-label={`${prefix} ${index + 1} description`} placeholder="Description / condition" className={inputClass} value={row.description} onChange={(event) => updateActivityRow(setter, row.id, "description", event.target.value)} />
          </div>
          <Button type="button" variant="outline" className="manual-mpa-icon-button h-auto min-h-12 w-full justify-start rounded-sm px-3 py-2 text-left" onClick={() => setIconSelectorTarget({ rowId: row.id, category, kind })}>
            {row.iconUrl ? <img src={row.iconUrl} alt="" className="size-9 shrink-0 rounded-sm bg-white object-contain p-0.5" /> : <span className="flex size-9 shrink-0 items-center justify-center rounded-sm border border-slate-600 bg-slate-800 text-xs text-slate-300">Icon</span>}
            <span className="min-w-0"><span className="block text-xs text-slate-600">Icon</span><span className="block truncate text-sm font-semibold">{row.iconName || "Select icon"}</span></span>
          </Button>
        </div>
      ))}
    </div>
  );

  const createMpa = (): MPA | null => {
    if (!form.name.trim() || !form.ordinanceNumber.trim()) {
      setValidationMessage("Enter the complete MPA name and related ordinance / legal basis.");
      return null;
    }
    if (!boundaryCanSave) {
      setValidationMessage(boundaryError);
      return null;
    }
    if (ecosystemError || penaltyAmountError) {
      setValidationMessage(ecosystemError || penaltyAmountError);
      return null;
    }
    const mpaId = existingMpa?.id || draftId || `mpa-${Date.now()}`;
    const spatialFields = buildManualMpaSpatialFields(boundaryEvaluations, mpaId);
    const amountOrUndefined = (value: string) => value.trim() ? Number(value) : undefined;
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
      ordinanceId: existingMpa?.ordinanceDetails?.ordinanceId,
      relatedLegalBasis: form.relatedLegalBasis.trim() || undefined,
      ordinanceNumber: form.ordinanceNumber.trim(),
      title: form.ordinanceTitle.trim() || undefined,
      issuingBody: form.issuingBody.trim() || undefined,
      dateApproved: form.dateApproved || undefined,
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
      type: form.zoneType,
      ordinanceNumber: form.ordinanceNumber.trim(),
      legislation: form.ordinanceNumber.trim(),
      dateEstablished: form.dateEstablished || "",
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
        mangrove: form.ecosystemsProtected.includes("Mangrove") ? Number(form.mangrove) || 0 : 0,
        seagrass: form.ecosystemsProtected.includes("Seagrass") ? Number(form.seagrass) || 0 : 0,
        coralReef: form.ecosystemsProtected.includes("Coral reef") ? Number(form.coralReef) || 0 : 0,
      },
      ecosystemsProtected: form.ecosystemsProtected,
    });
  };

  const handleSubmit = (action: "draft" | "approval" | "publish") => {
    const mpa = createMpa();
    if (!mpa) return;
    if (action === "draft") onSaveDraft(mpa);
    else if (action === "approval") onSubmitForApproval(mpa);
    else onSaveMpa(mpa);
    setBaselineSnapshot(meaningfulSnapshot);
  };

  const setEcosystemProtected = (name: string, checked: boolean) => {
    updateForm("ecosystemsProtected", checked
      ? [...form.ecosystemsProtected, name]
      : form.ecosystemsProtected.filter((item) => item !== name));
  };

  const fieldRow = (id: string, label: string, control: React.ReactNode, required = false, className = "") => (
    <div className={`grid min-w-0 gap-1.5 border-b border-slate-200 py-2 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-center sm:gap-3 ${className}`}>
      <Label htmlFor={id} className="text-xs font-semibold text-slate-800">{label}{required ? " *" : ""}</Label>
      {control}
    </div>
  );

  const inputClass = "h-9 rounded-none border-slate-400 bg-white text-sm text-slate-900 shadow-none placeholder:text-slate-500 focus-visible:border-blue-700 focus-visible:ring-2 focus-visible:ring-blue-700/30";
  const requiredFieldsMessage = !form.name.trim() || !form.ordinanceNumber.trim()
    ? "Enter the complete MPA name and related ordinance / legal basis."
    : "";
  const currentValidationMessage = validationMessage || requiredFieldsMessage || boundaryError || ecosystemError || penaltyAmountError;

  return (
    <>
    <Dialog open={mainModalOpen} modal onOpenChange={(open) => { if (!open) requestMainModalClose(); }}>
      <DialogContent
        overlayClassName="!z-[1990] bg-black/60"
        className="manual-mpa-modal manual-mpa-dark !z-[2000] flex h-[88vh] w-[96vw] max-w-6xl flex-col gap-0 overflow-hidden rounded-sm border border-slate-400 bg-white p-0 text-slate-900 shadow-2xl sm:w-[84vw] sm:!max-w-[1100px] [&>button:last-child]:text-slate-700 [&>button:last-child]:opacity-100 [&>button:last-child]:hover:bg-slate-200 [&>button:last-child]:focus-visible:ring-2 [&>button:last-child]:focus-visible:ring-blue-700"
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
        <DialogHeader className="shrink-0 border-b border-slate-300 bg-slate-100 px-5 py-4 pr-14 text-left sm:px-7">
          <DialogTitle className="text-lg font-bold text-slate-900">Marine Protected Area Record{mode === "edit" ? " — Edit" : ""}</DialogTitle>
          <DialogDescription className="mt-1 text-sm text-slate-700">{mode === "edit" ? "Edit the complete MPA record and its spatial components." : "Manual encoded entry"}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto bg-white px-5 py-5 sm:px-7">
        <section aria-labelledby="mpa-basic-information">
          <h3 id="mpa-basic-information" className="mb-2 border-b-2 border-slate-800 pb-2 text-sm font-bold text-slate-900">A. MPA BASIC INFORMATION</h3>
          <div className="grid gap-x-6 sm:grid-cols-2">
            {fieldRow("management-type", "MPA Classification", <Select value={form.managementType} onValueChange={(value) => updateForm("managementType", value as ManagementType)}><SelectTrigger id="management-type" className={inputClass}><SelectValue /></SelectTrigger><SelectContent className="manual-mpa-select-content"><SelectItem value="locally-managed">Locally-managed MPA</SelectItem><SelectItem value="nipas-seascape">NIPAS Seascape</SelectItem></SelectContent></Select>)}
            {fieldRow("mpa-name", "MPA Name / Complete Name", <Input id="mpa-name" className={inputClass} value={form.name} onChange={(event) => updateForm("name", event.target.value)} />, true, "sm:col-span-2")}
            {fieldRow("short-name", "Short Name", <Input id="short-name" className={inputClass} value={form.shortName} onChange={(event) => updateForm("shortName", event.target.value)} />)}
            {fieldRow("sitio", "Sitio", <Input id="sitio" className={inputClass} value={form.sitio} onChange={(event) => updateForm("sitio", event.target.value)} />)}
            {fieldRow("barangay", "Barangay", <Input id="barangay" className={inputClass} value={form.barangay} onChange={(event) => updateForm("barangay", event.target.value)} />)}
            {fieldRow("municipality", "Municipality / City", <Input id="municipality" className={inputClass} value={form.municipality} onChange={(event) => updateForm("municipality", event.target.value)} />)}
            {fieldRow("province", "Province", <Input id="province" className={inputClass} value={form.province} onChange={(event) => updateForm("province", event.target.value)} />)}
            {fieldRow("date-established", "Year / Date Established", <Input id="date-established" type="date" className={inputClass} value={form.dateEstablished} onChange={(event) => updateForm("dateEstablished", event.target.value)} />)}
          </div>
        </section>

        <section aria-labelledby="legal-basis">
          <h3 id="legal-basis" className="mb-2 border-b-2 border-slate-800 pb-2 text-sm font-bold text-slate-900">B. LEGAL BASIS</h3>
          <div className="grid gap-x-6 sm:grid-cols-2">
            {fieldRow("related-legal-basis", "Related Legal Reference", <Input id="related-legal-basis" className={inputClass} value={form.relatedLegalBasis} onChange={(event) => updateForm("relatedLegalBasis", event.target.value)} placeholder="Short legal instrument reference" />, false, "sm:col-span-2")}
            {fieldRow("ordinance-number", "Ordinance Number", <Input id="ordinance-number" className={inputClass} value={form.ordinanceNumber} onChange={(event) => updateForm("ordinanceNumber", event.target.value)} placeholder="Ordinance identifier" />, true)}
            {fieldRow("ordinance-title", "Ordinance Title", <Input id="ordinance-title" className={inputClass} value={form.ordinanceTitle} onChange={(event) => updateForm("ordinanceTitle", event.target.value)} />)}
            {fieldRow("issuing-body", "Issuing Body", <Input id="issuing-body" className={inputClass} value={form.issuingBody} onChange={(event) => updateForm("issuingBody", event.target.value)} />)}
            {fieldRow("date-approved", "Date / Year Approved", <Input id="date-approved" type="date" className={inputClass} value={form.dateApproved} onChange={(event) => updateForm("dateApproved", event.target.value)} />)}
            {fieldRow("legal-status", "Legal Status", <Select value={form.legalStatus} onValueChange={(value) => updateForm("legalStatus", value as OrdinanceStatus)}><SelectTrigger id="legal-status" className={inputClass}><SelectValue /></SelectTrigger><SelectContent className="manual-mpa-select-content"><SelectItem value="active">Active</SelectItem><SelectItem value="amended">Amended</SelectItem><SelectItem value="repealed">Repealed</SelectItem><SelectItem value="replaced">Replaced</SelectItem></SelectContent></Select>)}
          </div>
        </section>

        <section aria-labelledby="boundary-coordinates">
          <div className="mb-3 flex items-end justify-between gap-2 border-b-2 border-slate-800 pb-2">
            <div>
              <h3 id="boundary-coordinates" className="text-sm font-bold text-slate-900">C. BOUNDARY COORDINATES</h3>
              <p className="mt-1 text-xs text-slate-700">Add one or more distinct boundary components. Each component keeps its own coordinates and source details.</p>
            </div>
            <Button type="button" variant="outline" size="sm" className="shrink-0 rounded-sm border-slate-400 bg-white text-slate-900 hover:!bg-slate-100 hover:!text-slate-900" onClick={addBoundaryComponent}><Plus className="mr-1 size-3" />Add component</Button>
          </div>
          <p className="manual-mpa-info-alert mt-3 px-3 py-2 text-xs">
            Enter at least three valid coordinate points to form a boundary.
          </p>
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
              canMoveUp={index > 0}
              canMoveDown={index < activeBoundaryComponents.length - 1}
                inputClass={inputClass}
                onChange={updateBoundaryComponent}
                onCoordinateChange={updateBoundaryCoordinate}
                onAddPoint={addBoundaryPoint}
                onRemovePoint={removeBoundaryPoint}
                onMove={moveBoundaryComponent}
                onRequestRemove={requestRemoveBoundaryComponent}
              />;
            })}
          </div>
          {retiredBoundaryComponents.length > 0 && mode === "edit" && <>
            <Button type="button" variant="outline" size="sm" className="mt-3 border-slate-400 bg-white text-slate-900 hover:!bg-slate-100 hover:!text-slate-900" onClick={() => setShowRetiredComponents((shown) => !shown)}>
              {showRetiredComponents ? "Hide" : "Show"} retired components ({retiredBoundaryComponents.length})
            </Button>
            {showRetiredComponents && <div className="mt-3 space-y-2" aria-label="Retired boundary components">
              {retiredBoundaryComponents.map((component) => {
                const parent = boundaryComponents.find((candidate) => candidate.id === component.parentComponentId);
                const canReactivate = !component.parentComponentId || parent?.status !== "retired";
                return <div key={component.id} className="flex flex-wrap items-start justify-between gap-3 rounded-sm border border-amber-300 bg-amber-50 p-3 text-sm text-slate-900">
                  <div>
                    <p className="font-semibold">{component.name || component.componentType || "Unnamed boundary area"} <span className="text-xs font-normal text-amber-800">Retired</span></p>
                    <p className="mt-1 text-xs text-slate-700">Last recorded boundary: {component.originalComponent?.boundaryVersions?.find((version) => version.status === "current")?.effectiveDate || "date not recorded"} · {component.originalComponent?.boundaryVersions?.filter((version) => version.status === "historical").length || 0} historical version(s)</p>
                    {component.sourceOrdinanceId && <p className="text-xs text-slate-700">Establishing ordinance ID: {component.sourceOrdinanceId}</p>}
                    {!canReactivate && <p className="text-xs text-amber-900">Reactivate the parent component first.</p>}
                  </div>
                  <Button type="button" variant="outline" size="sm" disabled={!canReactivate} onClick={() => setBoundaryComponents((components) => reactivateManualBoundaryComponent(components, component.id))}>Reactivate</Button>
                </div>;
              })}
            </div>}
          </>}
        </section>

        <section aria-labelledby="area-ecosystems">
          <h3 id="area-ecosystems" className="mb-2 border-b-2 border-slate-800 pb-2 text-sm font-bold text-slate-900">D. AREA AND CLASSIFICATION</h3>
          <div className="grid gap-x-6 sm:grid-cols-2">
            {fieldRow("zone-type", "MPA Type / Zone Type", <Select value={form.zoneType} onValueChange={(value) => updateForm("zoneType", value as MPA["type"])}><SelectTrigger id="zone-type" className={inputClass}><SelectValue /></SelectTrigger><SelectContent className="manual-mpa-select-content"><SelectItem value="core">Core Protection</SelectItem><SelectItem value="buffer">Buffer Zone</SelectItem><SelectItem value="multiple-use">Multiple Use</SelectItem><SelectItem value="fishery-reserve">Fishery Reserve</SelectItem><SelectItem value="unclassified">Unclassified</SelectItem></SelectContent></Select>)}
            {fieldRow("declared-area", "Declared Size (hectares)", <Input id="declared-area" type="number" min="0" step="any" className={inputClass} value={form.declaredAreaHa} onChange={(event) => updateForm("declaredAreaHa", event.target.value)} />)}
          </div>
          <div className="border-b border-slate-200 py-3">
            <Label className="text-sm font-semibold text-slate-800">Ecosystems Protected</Label>
            <div className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-3">
              {([
                ["Mangrove", "mangrove"],
                ["Seagrass", "seagrass"],
                ["Coral reef", "coralReef"],
              ] as const).map(([label, key]) => {
                const checked = form.ecosystemsProtected.includes(label);
                return (
                  <div key={label} className="space-y-2">
                    <label className="flex items-center gap-2 text-sm text-slate-800">
                      <Checkbox className="border-slate-500 bg-white data-[state=checked]:border-blue-800 data-[state=checked]:bg-blue-800 focus-visible:ring-blue-700/40" checked={checked} onCheckedChange={(value) => {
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
          </div>
        </section>

        <section aria-labelledby="permitted-activities">
          <div className="mb-3 flex items-end justify-between gap-3 border-b-2 border-slate-800 pb-2">
            <div>
              <h3 id="permitted-activities" className="text-sm font-bold text-slate-900">E. PERMITTED / ALLOWED ACTIVITIES</h3>
              <p className="mt-1 text-xs text-slate-700">Record summarized activities and conditions with a short ordinance reference.</p>
            </div>
            <Button type="button" variant="outline" className="shrink-0 rounded-sm border-slate-400 bg-white text-slate-900 hover:!bg-slate-100 hover:!text-slate-900" onClick={() => setPermittedActivities((rows) => [...rows, createActivityRow()])}><Plus className="mr-2 size-4" />Add Activity</Button>
          </div>
          {renderActivityRows(permittedActivities, setPermittedActivities, "Permitted activity", "allowed", "permitted")}
        </section>

        <section aria-labelledby="prohibited-activities">
          <div className="mb-3 flex items-end justify-between gap-3 border-b-2 border-slate-800 pb-2">
            <div>
              <h3 id="prohibited-activities" className="text-sm font-bold text-slate-900">F. PROHIBITED ACTIVITIES</h3>
              <p className="mt-1 text-xs text-slate-700">Summarize prohibited activities; the source ordinance remains authoritative.</p>
            </div>
            <Button type="button" variant="outline" className="shrink-0 rounded-sm border-slate-400 bg-white text-slate-900 hover:!bg-slate-100 hover:!text-slate-900" onClick={() => setProhibitedActivities((rows) => [...rows, createActivityRow()])}><Plus className="mr-2 size-4" />Add Prohibited Activity</Button>
          </div>
          {renderActivityRows(prohibitedActivities, setProhibitedActivities, "Prohibited activity", "prohibited", "prohibited")}
        </section>

        <section aria-labelledby="restrictions-conditions">
          <div className="mb-3 flex items-end justify-between gap-3 border-b-2 border-slate-800 pb-2">
            <div>
              <h3 id="restrictions-conditions" className="text-sm font-bold text-slate-900">G. RESTRICTIONS / CONDITIONS</h3>
              <p className="mt-1 text-xs text-slate-700">Use for ordinance rules that are neither a simple permission nor prohibition.</p>
            </div>
            <Button type="button" variant="outline" className="shrink-0 rounded-sm border-slate-400 bg-white text-slate-900 hover:!bg-slate-100 hover:!text-slate-900" onClick={() => setRestrictions((rows) => [...rows, createRestrictionRow()])}><Plus className="mr-2 size-4" />Add Restriction</Button>
          </div>
          <div className="space-y-3">
            {restrictions.map((row, index) => (
              <div key={row.id} className="space-y-2 border-b border-slate-200 pb-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-800">Restriction {index + 1}</p>
                  <Button type="button" variant="ghost" size="sm" className="manual-mpa-remove-button" onClick={() => setRestrictions((current) => current.filter((item) => item.id !== row.id))}><X className="mr-1 size-4" />Remove</Button>
                </div>
                <Input aria-label={`Restriction ${index + 1}`} placeholder="Restriction / condition" className={inputClass} value={row.restriction} onChange={(event) => updateRestrictionRow(row.id, "restriction", event.target.value)} />
                <Input aria-label={`Restriction ${index + 1} description`} placeholder="Description" className={inputClass} value={row.description} onChange={(event) => updateRestrictionRow(row.id, "description", event.target.value)} />
              </div>
            ))}
          </div>
        </section>

        <section aria-labelledby="penalties-fines">
          <div className="mb-3 flex items-end justify-between gap-3 border-b-2 border-slate-800 pb-2">
            <div>
              <h3 id="penalties-fines" className="text-sm font-bold text-slate-900">H. PENALTIES / FINES</h3>
              <p className="mt-1 text-xs text-slate-700">Amount is optional; use the description for imprisonment or other consequences.</p>
            </div>
            <Button type="button" variant="outline" className="shrink-0 rounded-sm border-slate-400 bg-white text-slate-900 hover:!bg-slate-100 hover:!text-slate-900" onClick={() => setPenalties((rows) => [...rows, createPenaltyRow()])}><Plus className="mr-2 size-4" />Add Penalty</Button>
          </div>
          <div className="space-y-3">
            {penalties.map((row, index) => (
              <div key={row.id} className="space-y-2 border-b border-slate-200 pb-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-800">Penalty {index + 1}</p>
                  <Button type="button" variant="ghost" size="sm" className="manual-mpa-remove-button" onClick={() => setPenalties((current) => current.filter((item) => item.id !== row.id))}><X className="mr-1 size-4" />Remove</Button>
                </div>
                <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_12rem]">
                  <Input aria-label={`Penalty ${index + 1} offense`} placeholder="Offense / violation" className={inputClass} value={row.offense} onChange={(event) => updatePenaltyRow(row.id, "offense", event.target.value)} />
                  <Input aria-label={`Penalty ${index + 1} amount`} type="number" min="0" step="any" placeholder="Amount (optional)" className={inputClass} value={row.amount} onChange={(event) => updatePenaltyRow(row.id, "amount", event.target.value)} />
                </div>
                <Input aria-label={`Penalty ${index + 1} description`} placeholder="Penalty / fine description" className={inputClass} value={row.description} onChange={(event) => updatePenaltyRow(row.id, "description", event.target.value)} />
              </div>
            ))}
          </div>
        </section>

        {currentValidationMessage && <p role="status" className="manual-mpa-alert flex items-start gap-2 p-3 text-sm"><AlertCircle className="mt-0.5 size-4 shrink-0" />{currentValidationMessage}</p>}
        {spatialWarnings.map((warning) => (
          <p key={warning} role="status" className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">{warning}</p>
        ))}
        </div>
        <div className="sticky bottom-0 z-10 flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-300 bg-slate-100 px-5 py-3 sm:px-7">
          <span className="text-xs text-slate-700">* Required fields. Boundary requires at least three valid points.</span>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" className="min-w-24 rounded-sm border-slate-500 bg-white text-slate-900 hover:!bg-slate-100 hover:!text-slate-900" onClick={requestMainModalClose}>Cancel</Button>
            {isStaff ? <>
              <Button type="button" variant="outline" className="rounded-sm border-blue-800 bg-white text-blue-900 hover:!bg-blue-50 hover:!text-blue-900 disabled:bg-slate-100 disabled:text-slate-400 disabled:hover:!bg-slate-100 disabled:hover:!text-slate-400" disabled={!canSave} onClick={() => handleSubmit("draft")}><Save className="mr-2 size-4" />Save Draft</Button>
              <Button type="button" className="rounded-sm bg-blue-800 text-white hover:!bg-blue-900 hover:!text-white disabled:bg-blue-900 disabled:text-blue-100 disabled:hover:!bg-blue-900 disabled:hover:!text-blue-100" disabled={!canSave} onClick={() => handleSubmit("approval")}><Send className="mr-2 size-4" />Send to Admin</Button>
            </> : <Button type="button" className="min-w-32 rounded-sm bg-blue-800 text-white hover:!bg-blue-900 hover:!text-white disabled:bg-blue-900 disabled:text-blue-100 disabled:hover:!bg-blue-900 disabled:hover:!text-blue-100" disabled={!canSave} onClick={() => handleSubmit("publish")}><Save className="mr-2 size-4" />{mode === "edit" ? "Save Changes" : "Save MPA"}</Button>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
    <AlertDialog open={componentToRemove !== null} onOpenChange={(open) => { if (!open) setComponentToRemove(null); }}>
      <AlertDialogContent overlayClassName="!z-[2400] bg-black/60" className="manual-mpa-dark !z-[2410] border-slate-400 bg-white text-slate-900">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-slate-900">{isPersistedComponentToRemove ? "Retire this boundary component?" : "Remove this unpersisted component?"}</AlertDialogTitle>
          <AlertDialogDescription className="text-slate-700">{isPersistedComponentToRemove
            ? "Its historical boundary versions and legal and coordinate provenance will be preserved, but it will no longer be part of the current MPA boundary."
            : "Its coordinate values, declared area, and source details will be removed from this unsaved entry."}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="border-slate-400 bg-white text-slate-900 hover:!bg-slate-100 hover:!text-slate-900">Keep component</AlertDialogCancel>
          <AlertDialogAction className="bg-red-700 text-white hover:!bg-red-800 hover:!text-white" onClick={(event) => { event.preventDefault(); confirmRemoveBoundaryComponent(); }}>{isPersistedComponentToRemove ? "Retire component" : "Remove component"}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={discardDialogOpen} onOpenChange={setDiscardDialogOpen}>
      <AlertDialogContent overlayClassName="!z-[2400] bg-black/60" className="manual-mpa-dark !z-[2410] border-slate-400 bg-white text-slate-900">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-slate-900">Discard unsaved changes?</AlertDialogTitle>
          <AlertDialogDescription className="text-slate-700">You have unsaved changes in this MPA record. If you leave now, your current entries will be lost.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="border-slate-400 bg-white text-slate-900 hover:!bg-slate-100 hover:!text-slate-900">Keep Editing</AlertDialogCancel>
          <AlertDialogAction className="bg-red-700 text-white hover:!bg-red-800 hover:!text-white" onClick={(event) => { event.preventDefault(); discardAndExit(); }}>Discard and Exit</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {iconSelectorTarget && <OrdinanceIconSelector
      open
      onOpenChange={(open) => { if (!open) setIconSelectorTarget(null); }}
      category={iconSelectorTarget.category}
      selectedIconKey={(iconSelectorTarget.kind === "permitted" ? permittedActivities : prohibitedActivities).find((row) => row.id === iconSelectorTarget.rowId)?.iconKey}
      role={role}
      actorId={actorId}
      darkTheme
      allowManagement
      onSelect={(icon) => setActivityIcon(iconSelectorTarget.kind, iconSelectorTarget.rowId, icon)}
    />}
    </>
  );
}