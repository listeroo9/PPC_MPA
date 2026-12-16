import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Link, useNavigate } from "react-router";
import { MapView } from "../components/MapView";
import { SimpleMapView } from "../components/SimpleMapView";
import { BackendSpatialDetails } from "../components/BackendSpatialDetails";
import { BackendBoundaryDraftDialog } from "../components/BackendBoundaryDraftDialog";
import { SpatialComponentMetadataDialog } from "../components/SpatialComponentMetadataDialog";
import { formatArea } from "../lib/formatArea";
import { recordedLegalDates, recordedLegalDateText, singleRecordedDate } from "../lib/ordinanceLegalDates.ts";
import { MPA, MpaSpatialComponent, type Ordinance } from "../data/mockData";
import { useAuth } from "../contexts/AuthContext";
import { loadSystemSettings } from "../lib/systemSettings";
import { useMpa, MpaRequestAction, MpaBoundaryRequest } from "../contexts/MpaContext";
import { useSpatial, useSpatialDemand } from "../contexts/SpatialContext";
import { useApprovals } from "../contexts/ApprovalContext";
import { useEcosystems } from "../contexts/EcosystemContext";
import { ordinanceRuleCacheKey, useOrdinances } from "../contexts/OrdinanceContext";
import type { OrdinanceRule } from "../api/ordinances.ts";
import { aggregateBaselineHectares, ECOSYSTEM_LABELS } from "../lib/ecosystemRecords";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../components/ui/card";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { Badge } from "../components/ui/badge";
import { Separator } from "../components/ui/separator";
import {
  Save,
  X,
  MapPin,
  AlertCircle,
  Maximize2,
  Minimize2,
  Send,
  Trash2,
  Plus,
  LocateFixed,
  ShieldAlert,
} from "lucide-react";
import { toast } from "sonner";
import { SpatialWorkspace, SPATIAL_COMPASS_CLASS } from "../components/spatial/SpatialWorkspace";
import { MpaListPanel } from "../components/spatial/MpaListPanel";
import { MapLegend } from "../components/spatial/MapLegend";
import { AUTHENTICATED_EFFECTIVENESS_LEGEND_NOTE } from "../lib/publicMeatEffectiveness";
import { MapColorModeSelector } from "../components/spatial/MapColorModeSelector";
import { MapSearchField } from "../components/spatial/MapSearchField";
import { useMapColorMode } from "../components/spatial/useMapColorMode";
import { EMPTY_MAP_LEGEND_DATA, type MapLegendData } from "../lib/mapLegendData";
import { SpatialSelectionPanel } from "../components/spatial/SpatialSelectionPanel";
import { SelectedMpaActions } from "../components/spatial/SelectedMpaActions";
import { LifecycleActionDialog } from "../components/spatial/LifecycleActionDialog";
import { lifecycleDialogCopy } from "../lib/lifecycleDialogCopy";
import { componentWorkspaceActions, mpaWorkspaceActions, ownsBoundaryDraft } from "../lib/workspaceActions";
import { InlineAlert } from "../components/ds/InlineAlert";
import { DialogPresence, useModalHandoff } from "../components/ds/DialogPresence";
import type { CoordinateSystem } from "../components/MapView";
import { decimalToDdm, decimalToDms, formatDdm, formatDms, type CoordinateDisplayFormat } from "../lib/manualCoordinates";
import { ManualMpaEntryForm } from "../components/ManualMpaEntryForm";
import { MpaBoundaryRevisionDialog } from "../components/MpaBoundaryRevisionDialog";
import { createBoundaryRevision } from "../lib/mpaBoundaryVersions";
import { analyzeMpaSpatialExtent, estimateMpaSpatialGeometryAreaHa, getMpaSpatialComponents } from "../lib/mpaSpatialComponents";
import { resolveDisplayedArea } from "../lib/displayedArea";
import { formatDeletionDependencyCounts } from "../lib/deletionDependencyChecks";
import { analyzeBoundaryVerificationReadiness } from "../lib/boundaryVerification";
import { boundaryStatusLabel, verificationStatusLabel } from "../lib/boundaryStatusLabels";
import { parentApplyBlockedReason } from "../lib/parentApplyDependency.ts";
import { archiveMpa, getMpa, reactivateMpa, updateMpaFields } from "../api/mpas.ts";
import { metadataInputFor, submitMpaMetadataChanges, type MpaMetadataSubmitDeps } from "../lib/mpaMetadataChanges.ts";
import { recordMetadataChanges } from "../lib/recordMetadataPatch.ts";
import { planRecordProposal } from "../lib/recordProposalPlan.ts";
import {
  describeProposalStop,
  executeRecordProposal,
  type ProposalLedger,
  type ProposalStepOutcome,
  type RecordProposalDeps,
} from "../lib/recordProposalSubmission.ts";
import { getApprovalRequest, listApprovalRequests } from "../api/approvals.ts";
import { summarizeRecordRules, type RecordRuleSummary } from "../lib/recordOrdinanceRules.ts";
import { summarizeRecordEcosystems } from "../lib/recordEcosystemSummary.ts";
import { buildManualMpaEntryPayload, createManualMpaEntry } from "../api/manualMpaEntries.ts";
import { getApiErrorMessage } from "../api/errors.ts";
import { useSafeguardPrompts } from "../components/approvals/SafeguardPrompts";
import { describeProposalError, proposalRefused, safeguardIssue, SafeguardCancelled } from "../lib/proposalSafeguards.ts";
import { ApiError } from "../api/errors.ts";
import { createSaveLog, describeSaveStop, type SaveLog } from "../lib/saveProgress.ts";
import { planManualSpatialSave, type ManualSpatialSavePlan } from "../lib/manualRecordSavePlan.ts";
import {
  applyBoundaryAsAdmin,
  applyBoundaryDraftAsAdmin,
  createBoundaryDraft,
  createComponent,
  listMpaComponentsWithBoundaryVersions,
  mapBoundaryDetail,
  mapSpatialComponentInput,
  mapMpaGeometryToGeoJson,
  reactivateComponent,
  retireComponent,
  submitBoundaryDraft,
  updateBoundaryDraft,
  updateComponent,
  type BoundaryDetailDto,
  type BoundaryDraftInput,
  type SpatialComponentCreateInput,
  type SpatialComponentDetailDto,
  type SpatialComponentUpdateInput,
} from "../api/spatial.ts";

type CoordinateRow = {
  id: string;
  lat: string;
  lng: string;
};

const createCoordinateRow = (
  lat = "",
  lng = "",
): CoordinateRow => ({
  id: `${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`,
  lat,
  lng,
});

function isSpatialComponentCreateInput(
  input: SpatialComponentCreateInput | SpatialComponentUpdateInput,
): input is SpatialComponentCreateInput {
  return typeof input.name === "string"
    && typeof input.componentType === "string"
    && typeof input.displayOrder === "number";
}

function CoordinateRows({
  rows,
  onRowChange,
  onAdd,
  onRemove,
}: {
  rows: CoordinateRow[];
  onRowChange: (
    index: number,
    field: "lat" | "lng",
    value: string,
  ) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold">Coordinates</p>
        <Button size="sm" variant="secondary" onClick={onAdd}>
          + Add Coordinate
        </Button>
      </div>
      <div className="space-y-3">
        {rows.map((row, index) => {
          const isPartial = row.lat !== "" || row.lng !== "";
          const valid =
            row.lat !== "" &&
            row.lng !== "" &&
            !Number.isNaN(parseFloat(row.lat)) &&
            !Number.isNaN(parseFloat(row.lng));
          return (
            <div
              key={row.id}
              className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] items-end"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-fg-secondary">
                    Coordinate {index + 1}
                  </span>
                  {isPartial && !valid && (
                    <span className="text-xs text-danger">
                      Invalid
                    </span>
                  )}
                </div>
                <Input
                  placeholder="Latitude (-90 to 90)"
                  value={row.lat}
                  onChange={(e) =>
                    onRowChange(index, "lat", e.target.value)
                  }
                  className={
                    isPartial && !valid ? "border-danger-line" : ""
                  }
                />
              </div>
              <div className="space-y-1">
                <span className="text-xs text-fg-secondary invisible">
                  Latitude
                </span>
                <Input
                  placeholder="Longitude (-180 to 180)"
                  value={row.lng}
                  onChange={(e) =>
                    onRowChange(index, "lng", e.target.value)
                  }
                  className={
                    isPartial && !valid ? "border-danger-line" : ""
                  }
                />
              </div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onRemove(index)}
                disabled={rows.length === 1}
                className="h-10 w-10 p-0"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>
          );
        })}
      </div>
      <p className="text-xs text-fg-muted">
        Enter coordinates in decimal degrees. Only complete rows are
        included in the boundary preview.
      </p>
    </div>
  );
}

function manualEntryRule(rule: OrdinanceRule) {
  // Keep what the ordinance recorded (Phase 2E-D): the label (the rule's name; for a penalty, its offense) and a recorded penalty amount
  // and currency. Nothing is invented: a missing label or amount stays undefined. The record form shows the rules read-only.
  const label = rule.label?.trim() || undefined;
  const amount = rule.penaltyAmount !== null && rule.penaltyAmount.trim() !== "" && Number.isFinite(Number(rule.penaltyAmount))
    ? Number(rule.penaltyAmount)
    : undefined;
  return {
    id: rule.id,
    name: label,
    offense: rule.type === "penalty" ? label : undefined,
    amount,
    penaltyCurrency: rule.penaltyCurrency?.trim() || undefined,
    description: rule.description,
    iconKey: rule.iconKey || undefined,
    scopeType: rule.scopeType === "entire_mpa" ? "mpa" as const : "component" as const,
    spatialComponentId: rule.spatialComponentId || undefined,
  };
}

/** The metadata-scope record form shows no boundary preview and never saves a draft or proposes a new MPA. */
const ignorePreview = () => {};
const ignoreSubmission = () => {};

function hasUnsupportedManualEditChanges(
  original: MPA,
  updated: MPA,
  options: { allowSpatialEdits?: boolean } = {},
): boolean {
  const normalizeText = (value: string | undefined) => value?.trim() || undefined;
  const projectOrdinanceDetails = (details: MPA["ordinanceDetails"]) => {
    if (!details) return undefined;
    const hasContent = [
      details.ordinanceId,
      details.relatedLegalBasis,
      details.ordinanceNumber,
      details.title,
      details.issuingBody,
      details.adoptionDate,
      details.approvalDate,
      details.dateApproved,
    ].some((value) => Boolean(normalizeText(value)))
      || details.permittedActivities.length > 0
      || details.prohibitedActivities.length > 0
      || details.restrictions.length > 0
      || details.penalties.length > 0;
    if (!hasContent) return undefined;
    return {
      ordinanceId: normalizeText(details.ordinanceId),
      relatedLegalBasis: normalizeText(details.relatedLegalBasis),
      ordinanceNumber: normalizeText(details.ordinanceNumber),
      title: normalizeText(details.title),
      issuingBody: normalizeText(details.issuingBody),
      adoptionDate: normalizeText(details.adoptionDate),
      approvalDate: normalizeText(details.approvalDate),
      dateApproved: normalizeText(details.dateApproved),
      legalStatus: details.legalStatus,
      permittedActivities: details.permittedActivities.map(({ id, name, description, iconKey }) => ({
        id, name: normalizeText(name), description: normalizeText(description) || "", iconKey,
      })),
      prohibitedActivities: details.prohibitedActivities.map(({ id, name, description, iconKey }) => ({
        id, name: normalizeText(name), description: normalizeText(description) || "", iconKey,
      })),
      restrictions: details.restrictions.map(({ id, name, offense, description }) => ({
        id, name: normalizeText(name) || normalizeText(offense), description: normalizeText(description) || "",
      })),
      penalties: details.penalties.map(({ id, name, offense, description, amount }) => ({
        id, offense: normalizeText(offense) || normalizeText(name), description: normalizeText(description) || "", amount,
      })),
    };
  };
  const projectComponents = (mpa: MPA) => getMpaSpatialComponents(mpa).map((component) => ({
    id: component.id,
    mpaId: component.mpaId,
    status: component.status,
    name: component.name,
    componentType: component.componentType,
    parentComponentId: component.parentComponentId,
    displayOrder: component.displayOrder,
    geometry: component.geometry,
    declaredAreaHa: component.declaredAreaHa,
    coordinateSource: component.coordinateSource,
    sourceOrdinanceId: component.sourceOrdinanceId,
  }));
  // The classification (`type`) is MPA metadata the record form edits (POL-03), so it is not protected here.
  const protectedState = (mpa: MPA) => JSON.stringify({
    ordinanceNumber: normalizeText(mpa.ordinanceNumber),
    ordinanceDetails: projectOrdinanceDetails(mpa.ordinanceDetails),
    ecosystems: mpa.ecosystems,
    ecosystemsProtected: mpa.ecosystemsProtected,
    coordinates: options.allowSpatialEdits || mpa.spatialComponents?.length ? undefined : mpa.coordinates,
    coordinateSource: options.allowSpatialEdits || mpa.spatialComponents?.length ? undefined : mpa.coordinateSource,
    multiPolygonRings: options.allowSpatialEdits || mpa.spatialComponents?.length ? undefined : mpa.multiPolygonRings,
    spatialComponents: options.allowSpatialEdits ? undefined : projectComponents(mpa),
  });
  return protectedState(original) !== protectedState(updated);
}

function manualMpaForEditing(
  mpa: MPA,
  ecosystemRecords: ReturnType<typeof useEcosystems>["records"],
  ordinance: ReturnType<typeof useOrdinances>["details"][string] | undefined,
  rules: OrdinanceRule[],
): MPA {
  const baseline = aggregateBaselineHectares(ecosystemRecords, new Set([mpa.id]));
  const ecosystemTypes = ["mangrove", "seagrass", "coral-reef"] as const;
  const ecosystemValues = ecosystemTypes.map((type) =>
    baseline.recordCountsByType[type] === 1 ? baseline.totalsByType[type] : Number.NaN,
  );
  const [mangrove, seagrass, coralReef] = ecosystemValues;
  const reference = getMpaSpatialComponents(mpa)
    .map((component) => component.establishingOrdinance)
    .find((item) => item);
  const permittedActivities = rules.filter((rule) => rule.type === "permitted").map(manualEntryRule);
  const prohibitedActivities = rules.filter((rule) => rule.type === "prohibited").map(manualEntryRule);
  const penalties = rules.filter((rule) => rule.type === "penalty").map(manualEntryRule);
  const restrictions = rules
    .filter((rule) => !["permitted", "prohibited", "penalty"].includes(rule.type))
    .map(manualEntryRule);
  // UX-11B: stored role dates include historical role names; differing recorded values are shown, never reduced to one.
  const adoptionDates = recordedLegalDates(ordinance?.dateRoles, "adoption");
  const approvalDates = recordedLegalDates(ordinance?.dateRoles, "approval");
  const mappedOrdinance = ordinance ? {
    ordinanceId: ordinance.id,
    relatedLegalBasis: ordinance.number,
    ordinanceNumber: ordinance.number,
    title: ordinance.title,
    issuingBody: ordinance.issuingBody,
    adoptionDate: singleRecordedDate(adoptionDates) || undefined,
    approvalDate: singleRecordedDate(approvalDates) || undefined,
    dateApproved: singleRecordedDate(approvalDates) || undefined,
    adoptionDateText: recordedLegalDateText(adoptionDates, "adoption"),
    approvalDateText: recordedLegalDateText(approvalDates, "approval"),
    dateEnacted: ordinance.dateEnacted ?? undefined,
    effectivityDate: ordinance.effectivityDate ?? undefined,
    legalStatus: ordinance.legalStatus,
    permittedActivities,
    prohibitedActivities,
    restrictions,
    penalties,
  } : mpa.ordinanceDetails;

  return {
    ...mpa,
    managementType: mpa.managementType
      || (mpa.type === "nipas-seascape" ? "nipas-seascape" : "locally-managed"),
    // Sitio shows the stored sitio only. It used to fall back to the free-text location description, so saving the form could copy that
    // description into the sitio field (Phase 2E-D); the description is shown separately, read-only.
    sitio: mpa.sitio ?? "",
    municipality: mpa.municipality ?? "",
    province: mpa.province ?? "",
    ordinanceNumber: ordinance?.number || reference?.number || mpa.ordinanceNumber,
    ordinanceDetails: mappedOrdinance,
    ecosystems: { mangrove, seagrass, coralReef },
    ecosystemsProtected: ecosystemTypes
      .filter((type) => baseline.recordCountsByType[type] === 1)
      .map((type) => ECOSYSTEM_LABELS[type]),
  };
}

export function MapEditor() {
  const navigate = useNavigate();
  const { user, isStaff, isAdmin } = useAuth();
  const {
    getEditorMpas,
    publishMpa,
    saveStaffDraft,
    allMpas,
    boundaryRequests,
    refreshMpas,
    verifyBoundaryVersion,
    getMpaDeletionCheck,
    mpaWritesEnabled,
  } = useMpa();
  const {
    submitRequest: submitApprovalRequest,
    submitting: submittingApproval,
    refreshRequests: refreshApprovalRequests,
  } = useApprovals();
  const {
    spatialMpas,
    adminSpatialMpas,
    componentLoading,
    componentErrors,
    componentsByMpaId,
    componentDetails,
    currentBoundaries,
    boundaryErrors,
    boundaryHistory,
    adminDisplayBoundaryErrors,
    historyLoading,
    refreshComponents,
    refreshBoundary,
    getBoundaryHistory,
    getBoundaryDetail,
    getComponentDetail,
  } = useSpatial();
  useSpatialDemand();
  const mapSpatialMpas = isAdmin ? adminSpatialMpas : spatialMpas;
  const {
    records: ecosystemRecords,
    loading: ecosystemsLoading,
    error: ecosystemsError,
  } = useEcosystems();
  const {
    details: ordinanceDetails,
    detailErrors: ordinanceDetailErrors,
    rules: ordinanceRules,
    mpaLegalData,
    resolutionErrors,
    ruleErrors,
    refreshMpaLegalData,
    refreshOrdinance,
    refreshRules,
  } = useOrdinances();

  const isStaffOnly = isStaff && !isAdmin;
  // Server safeguards (public-map impact, declared-area source, duplicate confirmations) resolved by an explicit user decision.
  const { prompts: safeguardPrompts, run: runSafeguarded } = useSafeguardPrompts();
  type LifecycleRequest =
    | { kind: "mpa-archive" | "mpa-reactivate"; mpaId: string; label: string }
    | { kind: "component-retire" | "component-reactivate"; mpaId: string; componentId: string; label: string; mpaName: string };
  const [lifecycleRequest, setLifecycleRequest] = useState<LifecycleRequest | null>(null);
  const [lifecycleRequestReason, setLifecycleRequestReason] = useState("");
  const [lifecycleRequestError, setLifecycleRequestError] = useState<string | null>(null);
  const [lifecycleRequestBusy, setLifecycleRequestBusy] = useState(false);
  // Set when the server says a direct component change removes the MPA from the public map; the Admin acknowledges it in the same dialog.
  const [lifecycleVisibility, setLifecycleVisibility] = useState<{ message: string; mpaId: string } | null>(null);
  const [lifecycleAcknowledged, setLifecycleAcknowledged] = useState(false);
  const proposalSubmitted = (title: string) => {
    toast.success(title, { description: "Submitted for Admin review. Nothing changes until an Admin approves it. Track it under Notifications." });
    void refreshApprovalRequests();
  };

  const [mpas, setMpas] = useState<MPA[]>([]);
  const [pendingDraftMpa, setPendingDraftMpa] = useState<MPA | null>(null);
  const [lifecycleDialogAction, setLifecycleDialogAction] = useState<"archive" | "delete" | "reactivate" | null>(null);
  const [lifecycleReason, setLifecycleReason] = useState("");
  const [readOnlyComponentId, setReadOnlyComponentId] = useState<string | null>(null);
  const [metadataDialogOpen, setMetadataDialogOpen] = useState(false);
  const [metadataTarget, setMetadataTarget] = useState<MPA | null>(null);
  /** Persistent failure shown inside the metadata-scope record form. */
  const [metadataError, setMetadataError] = useState<string | null>(null);
  // POL-03 Staff record proposal: the requests already filed for the open proposal (so a retry never re-sends them), the per-request outcome
  // of the last attempt, and whether the inputs are locked because something was filed.
  const recordProposalLedger = useRef<{ mpaId: string; ledger: ProposalLedger } | null>(null);
  const [recordProposalOutcomes, setRecordProposalOutcomes] = useState<ProposalStepOutcome[] | null>(null);
  const [recordProposalLocked, setRecordProposalLocked] = useState(false);
  const resetRecordProposal = () => {
    recordProposalLedger.current = null;
    setRecordProposalOutcomes(null);
    setRecordProposalLocked(false);
  };
  const metadataSubmitDeps: MpaMetadataSubmitDeps = {
    getMpa,
    runSafeguarded,
    submitApprovalRequest,
    updateMpaFields,
  };
  const [componentDialogOpen, setComponentDialogOpen] = useState(false);
  const [componentDialogTarget, setComponentDialogTarget] = useState<MpaSpatialComponent | null>(null);
  const [componentDialogDetail, setComponentDialogDetail] = useState<Awaited<ReturnType<typeof getComponentDetail>> | null>(null);
  const [boundaryDraftDialogOpen, setBoundaryDraftDialogOpen] = useState(false);
  const [boundaryDraftComponent, setBoundaryDraftComponent] = useState<MpaSpatialComponent | null>(null);
  const [boundaryDraftVersion, setBoundaryDraftVersion] = useState<Awaited<ReturnType<typeof getBoundaryDetail>> | null>(null);

  const syncEditorMpas = () => {
    if (user) {
      setMpas(getEditorMpas(user.id, isStaffOnly));
    }
  };

  useEffect(() => {
    syncEditorMpas();
  }, [user, allMpas, boundaryRequests, isStaffOnly]);

  const hasPendingRequest = (mpaId: string) =>
    boundaryRequests.some(
      (r) => r.mpa.id === mpaId && r.status === "pending",
    );
  const [selectedMpa, setSelectedMpa] = useState<string | null>(
    null,
  );
  // UI-5: nothing is selected until the person chooses an MPA (map or list). The overview stays free of component letters.
  const [geometryEditMode, setGeometryEditMode] =
    useState(false);
  const [recordModalOpen, setRecordModalOpen] = useState(false);
  // View <-> Edit of the MPA record is a hand-off: the record dialog finishes its exit, then it opens again in the other mode
  const recordHandoff = useModalHandoff<true>(recordModalOpen ? true : null, (next) => setRecordModalOpen(next === true));
  /** Persistent failure shown inside the Manual MPA dialog (server/API save failures and blocked requests). */
  const [manualMpaError, setManualMpaError] = useState<string | null>(null);
  const [fitAllNonce, setFitAllNonce] = useState(0);
  // POL-02 shared map interface: the Map Editor uses the same colour state (Component Type by default; MPA Classification; Management
  // Effectiveness from the same reviewed-only public projections as View Map), legend data, search and incident overlay as the other maps.
  const { colorMode: mapColorMode, setColorMode: setMapColorMode, effectiveMode: mapEffectiveMode, effectiveness: mapEffectiveness, effectivenessFor: mapEffectivenessFor } = useMapColorMode();
  const [mapLegendData, setMapLegendData] = useState<MapLegendData>(EMPTY_MAP_LEGEND_DATA);
  const [mapQuery, setMapQuery] = useState("");
  const [mapFocusNonce, setMapFocusNonce] = useState(0);
  const [showMapIncidents, setShowMapIncidents] = useState(false);
  const [recordMpaBeingEdited, setRecordMpaBeingEdited] = useState<MPA | null>(null);
  const [recordFormMode, setRecordFormMode] = useState<"create" | "view" | "edit">("create");
  const [recordRuleSummaries, setRecordRuleSummaries] = useState<Record<string, RecordRuleSummary>>({});
  const recordLoadSequence = useRef(0);
  const [revisionComponent, setRevisionComponent] = useState<MpaSpatialComponent | null>(null);
  const [verificationTarget, setVerificationTarget] = useState<{
    mpaId: string;
    componentId: string;
    versionId: string;
  } | null>(null);
  const [verificationNote, setVerificationNote] = useState("");
  const [newMpaPreviewCoordinates, setNewMpaPreviewCoordinates] = useState<[number, number][][] | null>(null);
  const [editCoordinateRows, setEditCoordinateRows] = useState<
    CoordinateRow[]
  >([]);
  const [editMode, setEditMode] = useState(false);
  const [editData, setEditData] = useState<Partial<MPA>>({});
  const [fullscreenMode, setFullscreenMode] = useState(false);
  const savedMapSettings = loadSystemSettings().map;
  const [coordinateSystem, setCoordinateSystem] =
    useState<CoordinateSystem>(savedMapSettings.coordinateSystem);
  const [coordinateDisplayFormat, setCoordinateDisplayFormat] = useState<CoordinateDisplayFormat>("original");
  const [baseMapStyle, setBaseMapStyle] = useState<
    "street" | "satellite"
  >(savedMapSettings.defaultBasemap);
  const selectedMpaData = mpas.find(
    (m) => m.id === selectedMpa,
  );
  const readOnlyMpa = mapSpatialMpas.find((mpa) => mpa.id === selectedMpa)
    ?? mapSpatialMpas.find((mpa) => mpa.status === "active")
    ?? mapSpatialMpas[0];
  const mapSelectedMpa = mapSpatialMpas.find((mpa) => mpa.id === selectedMpa);
  // The list search filters the MPAs this person already sees here (name or barangay), exactly like the public map's search.
  const mapListMpas = useMemo(() => {
    const normalized = mapQuery.trim().toLowerCase();
    return normalized ? mapSpatialMpas.filter((mpa) => `${mpa.name} ${mpa.barangay ?? ""}`.toLowerCase().includes(normalized)) : mapSpatialMpas;
  }, [mapSpatialMpas, mapQuery]);
  const mapBoundaryDisplayErrors = readOnlyMpa
    ? (componentsByMpaId[readOnlyMpa.id] ?? [])
      .map((component) => adminDisplayBoundaryErrors[component.id])
      .filter((message): message is string => Boolean(message))
    : [];
  const selectedSpatialComponents = selectedMpaData ? getMpaSpatialComponents(selectedMpaData) : [];
  const ordinancesForReadiness: Ordinance[] = [];
  const canEditLegacyShape = Boolean(selectedMpaData)
    && !selectedMpaData?.spatialComponents?.length
    && !(selectedMpaData?.multiPolygonRings && selectedMpaData.multiPolygonRings.length > 1);

  const parseCoordinate = (
    row: CoordinateRow,
  ): [number, number] | null => {
    const lat = parseFloat(row.lat);
    const lng = parseFloat(row.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return null;
    }
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return null;
    }
    return [lat, lng];
  };

  const normalizeClosedPolygon = (
    coords: [number, number][],
  ): [number, number][] => {
    if (coords.length < 3) return coords;
    const first = coords[0];
    const last = coords[coords.length - 1];
    const isClosed =
      first[0] === last[0] && first[1] === last[1];
    return isClosed ? [...coords] : [...coords, first];
  };

  const stripClosedPolygon = (
    coords: [number, number][],
  ): [number, number][] => {
    if (coords.length < 2) return coords;
    const first = coords[0];
    const last = coords[coords.length - 1];
    return first[0] === last[0] && first[1] === last[1]
      ? coords.slice(0, -1)
      : coords;
  };

  const getValidCoordinates = (
    rows: CoordinateRow[],
  ): [number, number][] =>
    rows
      .map(parseCoordinate)
      .filter((coord): coord is [number, number] => coord !== null);

  const rowsFromCoordinates = (
    coords: [number, number][],
  ): CoordinateRow[] =>
    coords.map(([lat, lng]) =>
      createCoordinateRow(lat.toFixed(6), lng.toFixed(6)),
    );

  const setEditRows = (rows: CoordinateRow[]) => {
    const nextRows = rows.length > 0 ? rows : [createCoordinateRow()];
    setEditCoordinateRows(nextRows);
    const valid = getValidCoordinates(nextRows);
    setEditData((prev) => ({
      ...prev,
      coordinates: valid.length
        ? normalizeClosedPolygon(valid)
        : undefined,
    }));
  };

  // Unsaved drawing only: a client ESTIMATE (proj4 ellipsoidal); saved geometry is measured by the server. 0 = not estimable.
  const calculatePolygonArea = useCallback((coords: [number, number][]): number => {
    if (coords.length < 3) return 0;
    const exterior = coords.map(([lat, lng]) => [lng, lat] as [number, number]);
    return estimateMpaSpatialGeometryAreaHa({ type: "MultiPolygon", polygons: [{ exterior }] }) ?? 0;
  }, []);

  const calculateAreaFromCoordinates = (
    coords: [number, number][] | undefined,
  ) => {
    if (!coords || coords.length < 3) return 0;
    return calculatePolygonArea(normalizeClosedPolygon(coords));
  };

  const calculateTotalAreaFromRings = (
    rings: [number, number][][] | undefined,
  ) =>
    rings && rings.length > 0
      ? rings.reduce(
          (sum, ring) => sum + calculateAreaFromCoordinates(ring),
          0,
        )
      : 0;

  const calculateMpaArea = (
    coords: [number, number][] | undefined,
    rings: [number, number][][] | undefined,
  ) =>
    rings && rings.length > 0
      ? calculateTotalAreaFromRings(rings)
      : calculateAreaFromCoordinates(coords);

  const editMpaArea = useMemo(() => {
    if (editData.coordinates) {
      return calculateAreaFromCoordinates(editData.coordinates);
    }
    if (selectedMpaData) {
      return calculateMpaArea(
        selectedMpaData.coordinates,
        selectedMpaData.multiPolygonRings,
      );
    }
    return 0;
  }, [editData.coordinates, selectedMpaData]);

  useEffect(() => {
    if (selectedMpaData) {
      setEditData(selectedMpaData);
      setEditMode(false);
    }
  }, [selectedMpaData]);

  useEffect(() => {
    if (!selectedMpaData || !editMode) return;
    const coords = editData.coordinates
      ? stripClosedPolygon(editData.coordinates)
      : selectedMpaData.coordinates;
    setEditCoordinateRows(rowsFromCoordinates(coords));
  }, [selectedMpaData, editMode]);

  const updateEditCoordinateRow = (
    index: number,
    field: "lat" | "lng",
    value: string,
  ) => {
    setEditRows(
      editCoordinateRows.map((row, rowIndex) =>
        rowIndex === index ? { ...row, [field]: value } : row,
      ),
    );
  };

  const addEditCoordinateRow = () => {
    setEditRows([...editCoordinateRows, createCoordinateRow()]);
  };

  const removeEditCoordinateRow = (index: number) => {
    setEditRows(
      editCoordinateRows.filter((_, rowIndex) => rowIndex !== index),
    );
  };

  const handleStartNewMpa = () => {
    recordLoadSequence.current += 1;
    setRecordModalOpen(true);
    setRecordMpaBeingEdited(null);
    setRecordFormMode("create");
    setSelectedMpa(null);
    setNewMpaPreviewCoordinates(null);
    setEditMode(false);
    setGeometryEditMode(false);
  };

  const loadManualMpaRecord = async (mpa: MPA) => {
    if (ecosystemsLoading) {
      throw new Error("Ecosystem records are still loading. Try again when loading completes.");
    }
    if (ecosystemsError) {
      throw new Error(`Unable to load ecosystem records: ${ecosystemsError}`);
    }
    const spatialComponents = await listMpaComponentsWithBoundaryVersions(mpa.id);
    const record = { ...mpa, spatialComponents };
    const legalData = await refreshMpaLegalData(mpa.id);
    const sourceIds = [...new Set(getMpaSpatialComponents(record)
      .map((component) => component.establishingOrdinance?.id)
      .filter((id): id is string => Boolean(id)))];
    const ordinanceId = legalData.resolution.currentOrdinanceId
      ?? (sourceIds.length === 1 ? sourceIds[0] : undefined);
    const [ordinance, rules] = ordinanceId
      ? await Promise.all([
        refreshOrdinance(ordinanceId),
        refreshRules(ordinanceId),
      ])
      : [undefined, []];
    // Sections E–H show the linked ordinance's rules that apply to THIS MPA, decided from its complete component list (Phase 2E-D).
    const ruleSummary = summarizeRecordRules(rules, spatialComponents.map((component) => ({
      id: component.id,
      name: component.name,
      componentType: component.componentType,
      status: component.status,
    })));
    setRecordRuleSummaries((current) => ({ ...current, [mpa.id]: ruleSummary }));
    return manualMpaForEditing(record, ecosystemRecords, ordinance, rules);
  };

  const handleStartEditMpaRecord = async (mpa: MPA) => {
    if (mpa.archived || mpa.status !== "active") {
      toast.error("Only active MPAs can be edited. Reactivate this MPA through its lifecycle workflow first.");
      return;
    }
    const request = ++recordLoadSequence.current;
    try {
      const record = await loadManualMpaRecord(mpa);
      if (recordLoadSequence.current !== request) return;
      setRecordMpaBeingEdited(record);
      setPendingDraftMpa(null);
      setRecordFormMode("edit");
      setRecordModalOpen(true);
      setNewMpaPreviewCoordinates(null);
      setEditMode(false);
      setGeometryEditMode(false);
    } catch (error) {
      if (recordLoadSequence.current !== request) return;
      toast.error(`Unable to load the complete MPA record: ${getApiErrorMessage(error)}`);
    }
  };

  const handleOpenMpaRecord = (mpa: MPA) => {
    const request = ++recordLoadSequence.current;
    setSelectedMpa(mpa.id);
    void loadManualMpaRecord(mpa).then((record) => {
      if (recordLoadSequence.current !== request) return;
      setRecordMpaBeingEdited(record);
      setRecordFormMode("view");
      setNewMpaPreviewCoordinates(null);
      setEditMode(false);
      setGeometryEditMode(false);
      setRecordModalOpen(true);
    }).catch((error: unknown) => {
      if (recordLoadSequence.current !== request) return;
      toast.error(`Unable to load the complete MPA record: ${getApiErrorMessage(error)}`);
    });
  };

  const resetNewMpaForm = () => {
    recordLoadSequence.current += 1;
    resetRecordProposal();
    setManualMpaError(null);
    setRecordModalOpen(false);
    setRecordMpaBeingEdited(null);
    setRecordFormMode("create");
    setNewMpaPreviewCoordinates(null);
    setPendingDraftMpa(null);
  };

  // POL-03: Staff "Propose change" in the read-only record opens the SAME record edit form an Admin uses (View -> Edit hand-off); only its
  // submission differs (handleSubmitRecordProposal files approval requests, never a direct write).
  const proposeMpaChangeFromRecord = () => {
    if (!isStaffOnly || !recordMpaBeingEdited) return;
    resetRecordProposal();
    setManualMpaError(null);
    setRecordFormMode("edit");
    recordHandoff.goTo(true);
  };

  const returnToMpaRecordView = () => {
    if (!recordMpaBeingEdited) return;
    resetRecordProposal();
    setManualMpaError(null);
    setRecordFormMode("view");
    recordHandoff.goTo(true);
  };

  const handleSaveNewMpa = (newMpa: MPA) => {
    if (isStaffOnly) {
      saveStaffDraft(newMpa);
      setPendingDraftMpa(newMpa);
      syncEditorMpas();
      void refreshMpas();
      toast.success(`Draft saved: "${newMpa.name}"`, {
        description: "Send request to admin when ready for review.",
      });
      return;
    }

    publishMpa(newMpa);
    setMpas((prev) => {
      const exists = prev.some((m) => m.id === newMpa.id);
      return exists
        ? prev.map((m) => (m.id === newMpa.id ? newMpa : m))
        : [...prev, newMpa];
    });
    resetNewMpaForm();
    void refreshMpas();
    toast.success(`MPA "${newMpa.name}" published to map`, Number.isFinite(newMpa.area)
      ? { description: `Area: ${formatArea(newMpa.area)} hectares` }
      : undefined);
  };

  const openSubmitDialog = (
    _mpa: MPA,
    _action: MpaRequestAction,
    _previousMpa?: MPA,
    _boundaryRevision?: MpaBoundaryRequest["boundaryRevision"],
  ) => {
    setManualMpaError("This request cannot be submitted yet. The backend approval workflow does not support local MPA drafts or locally created boundary versions. No request was created.");
    toast.error("This request cannot be submitted yet.", {
      description: "The backend approval workflow does not support local MPA drafts or locally created boundary versions. No request was created.",
    });
  };

  const handleSendNewMpaRequest = async (newMpa: MPA) => {
    if (!isStaffOnly || recordMpaBeingEdited) {
      openSubmitDialog(newMpa, recordMpaBeingEdited ? "update" : "create", recordMpaBeingEdited || undefined);
      return;
    }
    setManualMpaError(null);
    try {
      // The same payload as the Admin manual entry, never with apply_immediately: proposed geometry becomes unpublished drafts.
      const payload = buildManualMpaEntryPayload(newMpa);
      await runSafeguarded((extras) => submitApprovalRequest({
        request_type: "mpa",
        action: "create",
        proposed_payload: { ...payload, ...(extras.confirmDistinctMpa ? { confirm_distinct_mpa: true } : {}) },
      }));
      resetNewMpaForm();
      proposalSubmitted(`New MPA "${newMpa.name}" proposed.`);
    } catch (error) {
      setManualMpaError(error instanceof SafeguardCancelled ? error.message : describeProposalError(error));
    }
  };

  const handleSaveBoundaryRevision = (revision: Parameters<typeof createBoundaryRevision>[2]) => {
    if (!selectedMpaData || !revisionComponent) return;
    if (isStaffOnly) {
      toast.error("Boundary submission is not available yet.", {
        description: "The backend requires a persisted boundary-version ID, but this editor only creates local versions. No approval request was created.",
      });
      setRevisionComponent(null);
      return;
    }
    try {
      const base = selectedMpaData.spatialComponents?.length
        ? selectedMpaData
        : { ...selectedMpaData, spatialComponents: getMpaSpatialComponents(selectedMpaData) };
      const created = createBoundaryRevision(
        base,
        revisionComponent.id,
        revision,
        isStaffOnly ? "pending" : "current",
      );
      if (isStaffOnly) {
        const currentVersion = created.mpa.spatialComponents
          ?.find((component) => component.id === revisionComponent.id)
          ?.boundaryVersions?.find((version) => version.status === "current");
        openSubmitDialog(created.mpa, "update", base, {
          componentId: revisionComponent.id,
          versionId: created.versionId,
          previousCurrentVersionId: currentVersion?.id,
        });
        setRevisionComponent(null);
        return;
      }

      publishMpa(created.mpa);
      setSelectedMpa(created.mpa.id);
      setMpas((current) => current.map((mpa) => mpa.id === created.mpa.id ? created.mpa : mpa));
      setRevisionComponent(null);
      void refreshMpas();
      toast.success(`Boundary revision published for ${revisionComponent.name || created.mpa.name}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to save the boundary revision.");
    }
  };

  const handleVerifyBoundaryVersion = () => {
    if (!verificationTarget || !user) return;
    const verified = verifyBoundaryVersion(
      verificationTarget.mpaId,
      verificationTarget.componentId,
      verificationTarget.versionId,
      user.id,
      user.name,
      verificationNote,
    );
    if (!verified) {
      toast.error("This boundary cannot be verified. Review its geometry, containment, and source context.");
      return;
    }
    void refreshMpas();
    toast.success("Boundary version verified. Its geometry and source data were preserved.");
    setVerificationTarget(null);
    setVerificationNote("");
  };

  const handleSendUpdateRequest = () => {
    if (!selectedMpaData) return;
    const current = mpas.find((m) => m.id === selectedMpa) ?? selectedMpaData;
    const updated: MPA = {
      ...current,
      ...editData,
      coordinates: editData.coordinates || current.coordinates,
    };
    openSubmitDialog(updated, "update", selectedMpaData);
  };

  const handleSendDeleteRequest = () => {
    if (!selectedMpaData) return;
    if (selectedMpaData.status === "active") {
      openSubmitDialog(selectedMpaData, "delete", selectedMpaData);
    } else {
      setMpas((prev) => prev.filter((m) => m.id !== selectedMpaData.id));
      setSelectedMpa(null);
      toast.success("Draft removed");
    }
  };

  const handleArchiveMpa = async () => {
    if (!selectedMpaData) return;
    if (!lifecycleReason.trim()) {
      toast.error("Enter a reason before submitting an archive request.");
      return;
    }
    try {
      await submitApprovalRequest({
        request_type: "mpa",
        action: "archive",
        target_mpa_id: selectedMpaData.id,
        reason: lifecycleReason.trim(),
      });
      setLifecycleDialogAction(null);
      setLifecycleReason("");
      toast.success("Archive request submitted to the backend approval queue.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The backend could not submit this archive request.");
    }
  };

  const handleReactivateMpa = async () => {
    if (!selectedMpaData) return;
    try {
      await submitApprovalRequest({
        request_type: "mpa",
        action: "reactivate",
        target_mpa_id: selectedMpaData.id,
        ...(lifecycleReason.trim() ? { reason: lifecycleReason.trim() } : {}),
      });
      setLifecycleDialogAction(null);
      setLifecycleReason("");
      toast.success("Reactivation request submitted to the backend approval queue.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The backend could not submit this reactivation request.");
    }
  };

  const submitLifecycleRequest = async () => {
    if (!lifecycleRequest || lifecycleRequestBusy) return;
    const reason = lifecycleRequestReason.trim();
    const needsReason = lifecycleRequest.kind === "mpa-archive" || lifecycleRequest.kind === "component-retire";
    if (needsReason && !reason) {
      setLifecycleRequestError("A reason is required for this request.");
      return;
    }
    if (reason.length > 4000) {
      setLifecycleRequestError("The reason must be 4000 characters or fewer.");
      return;
    }
    setLifecycleRequestBusy(true);
    setLifecycleRequestError(null);
    try {
      if (isAdmin) {
        // Admins perform the change directly (audited by the backend, no approval request). The backend re-checks the role.
        const acknowledgement = lifecycleVisibility && lifecycleAcknowledged ? { publicVisibilityAcknowledgement: { mpaId: lifecycleVisibility.mpaId } } : {};
        if (lifecycleRequest.kind === "mpa-archive") await archiveMpa(lifecycleRequest.mpaId, reason);
        else if (lifecycleRequest.kind === "mpa-reactivate") await reactivateMpa(lifecycleRequest.mpaId, reason);
        else if ("componentId" in lifecycleRequest) {
          if (lifecycleRequest.kind === "component-retire") await retireComponent(lifecycleRequest.componentId, reason, acknowledgement);
          else await reactivateComponent(lifecycleRequest.componentId, reason, acknowledgement);
        }
        const done = lifecycleRequest;
        setLifecycleRequest(null);
        setLifecycleRequestReason("");
        setLifecycleVisibility(null);
        setLifecycleAcknowledged(false);
        toast.success(lifecycleDialogCopy(done.kind, true).successTitle, { description: `${done.label}. Recorded in the audit log.` });
        const refreshed = await Promise.allSettled([refreshMpas(), refreshComponents(done.mpaId)]);
        if (refreshed.some((result) => result.status === "rejected" || result.value === false)) {
          toast.warning("The change was saved, but the MPA or component list could not be fully refreshed. Retry the affected read.");
        }
      } else {
        if (lifecycleRequest.kind === "mpa-archive" || lifecycleRequest.kind === "mpa-reactivate") {
          await submitApprovalRequest({
            request_type: "mpa",
            action: lifecycleRequest.kind === "mpa-archive" ? "archive" : "reactivate",
            target_mpa_id: lifecycleRequest.mpaId,
            ...(reason ? { reason } : {}),
          });
        } else if ("componentId" in lifecycleRequest) {
          await submitApprovalRequest({
            request_type: "mpa_component",
            action: lifecycleRequest.kind === "component-retire" ? "retire" : "reactivate",
            target_spatial_component_id: lifecycleRequest.componentId,
            target_mpa_id: lifecycleRequest.mpaId,
            ...(reason ? { reason } : {}),
          });
        }
        setLifecycleRequest(null);
        setLifecycleRequestReason("");
        proposalSubmitted("Lifecycle request submitted.");
      }
    } catch (error) {
      const issue = safeguardIssue(error);
      if (isAdmin && issue?.code === "unacknowledged_public_visibility_conflict" && typeof issue.context.mpa_id === "string") {
        // Nothing was saved. Ask for the acknowledgement here, in the same dialog, and retry with it.
        setLifecycleVisibility({ message: issue.detail, mpaId: issue.context.mpa_id });
        setLifecycleAcknowledged(false);
      } else {
        setLifecycleRequestError(describeProposalError(error));
      }
    } finally {
      setLifecycleRequestBusy(false);
    }
  };

  const handleSendDraftFromList = (mpa: MPA) => {
    const isNew =
      mpa.status === "pending" ||
      !allMpas.some((m) => m.id === mpa.id && m.status === "active");
    openSubmitDialog(
      mpa,
      isNew ? "create" : "update",
      isNew ? undefined : allMpas.find((m) => m.id === mpa.id),
    );
  };

  const handleUpdateMpa = () => {
    if (!editData.name || !editData.ordinanceNumber || !selectedMpa) {
      toast.error("Please complete required fields");
      return;
    }

    const coordinateCount = editData.coordinates
      ? stripClosedPolygon(editData.coordinates).length
      : 0;
    if (editData.coordinates && coordinateCount < 3) {
      toast.error(
        "Please provide at least 3 valid coordinates before saving.",
      );
      return;
    }

    const updated = mpas.map((m) => {
      if (m.id !== selectedMpa) return m;
      const nextCoords = editData.coordinates || m.coordinates;
      const nextRings = m.multiPolygonRings
        ? [nextCoords, ...m.multiPolygonRings.slice(1)]
        : undefined;
      return {
        ...m,
        ...editData,
        coordinates: nextCoords,
        multiPolygonRings: nextRings,
        // Locally edited geometry has no server-measured area.
        area: Number.NaN,
      };
    });

    const changed = updated.find((m) => m.id === selectedMpa)!;

    if (isStaffOnly) {
      saveStaffDraft(changed);
      setMpas(updated);
      setEditMode(false);
      void refreshMpas();
      syncEditorMpas();
      toast.success("Changes saved locally", {
        description: "Send request to admin to publish updates.",
      });
      return;
    }

    publishMpa({ ...changed, status: "active" });
    setMpas(updated);
    setEditMode(false);
    void refreshMpas();
    toast.success("MPA updated and published!");
  };

  const editorLayoutClass = fullscreenMode
    ? "fixed inset-0 z-[60] bg-surface p-6 overflow-y-auto"
    : "";

  /**
   * POL-03: the metadata-scope record form (workspace "Edit MPA metadata" / "Propose metadata change"). Only the fields changed in the form
   * are sent, compared with the record it displayed; the shared submission checks same-field conflicts first and then PATCHes (Admin) or
   * files one `mpa/update` proposal with the optional reason (Staff). Failures stay in the form with the entries kept.
   */
  const saveMpaMetadata = async (edited: MPA, options: { reason: string }) => {
    const target = metadataTarget;
    setMetadataError(null);
    if (!target) {
      setMetadataError("Select an MPA before changing its metadata.");
      return;
    }
    const changes = recordMetadataChanges(target, edited);
    if (Object.keys(changes).length === 0) {
      setMetadataError(isStaffOnly ? "No metadata changes to propose." : "No MPA metadata changes to save.");
      return;
    }
    try {
      await submitMpaMetadataChanges({
        mpaId: target.id,
        displayed: metadataInputFor(target),
        changes,
        proposal: isStaffOnly,
        reason: options.reason,
        deps: metadataSubmitDeps,
        // Reload the list so the form, opened again, shows the current values instead of the same stale ones.
        onConflict: () => { void refreshMpas(); },
      });
    } catch (error) {
      const message = getApiErrorMessage(error);
      setMetadataError(error instanceof ApiError && error.status === 409 && error.code !== "MPA_METADATA_CONFLICT"
        ? `${message} Refresh the MPA record and try again.`
        : message);
      return;
    }
    setMetadataDialogOpen(false);
    if (isStaffOnly) {
      proposalSubmitted("MPA metadata change proposed.");
      return;
    }
    const refreshed = await refreshMpas();
    setSelectedMpa(target.id);
    setReadOnlyComponentId(null);
    if (refreshed) toast.success("MPA metadata updated.");
    else toast.warning("The MPA was saved, but the list could not be refreshed. Use Retry to reload the latest data.");
  };

  /**
   * POL-03: a Staff proposal from the shared record edit form. The edit is planned locally into the existing approval requests (refusing,
   * before anything is sent, what those requests cannot express) and then filed in order. Nothing is written to the record directly.
   */
  const handleSubmitRecordProposal = async (edited: MPA, options: { reason: string }) => {
    setManualMpaError(null);
    const original = recordMpaBeingEdited;
    if (!isStaffOnly || !original) return;
    if (hasUnsupportedManualEditChanges(original, edited, { allowSpatialEdits: true })) {
      setManualMpaError("Nothing was submitted. Legal rules and ecosystem records are changed through the Ordinances module and the Ecosystem Inventory.");
      return;
    }
    let plan: ReturnType<typeof planRecordProposal>;
    try {
      plan = planRecordProposal(original, edited, user?.id);
    } catch (error) {
      setManualMpaError(getApiErrorMessage(error));
      return;
    }
    const session = recordProposalLedger.current?.mpaId === original.id
      ? recordProposalLedger.current
      : (recordProposalLedger.current = { mpaId: original.id, ledger: new Map() });
    const deps: RecordProposalDeps = {
      submitMetadata: async (changes, reason) => {
        const result = await submitMpaMetadataChanges({
          mpaId: original.id,
          displayed: metadataInputFor(original),
          changes,
          proposal: true,
          reason,
          deps: metadataSubmitDeps,
          onConflict: () => { void refreshMpas(); },
        });
        return { requestId: result.kind === "proposed" ? result.request.id : "" };
      },
      submitProposal: async (submission) => {
        try {
          return { requestId: (await submitApprovalRequest(submission)).id };
        } catch (error) {
          throw proposalRefused(error);
        }
      },
      // Staff create or update only their OWN draft (the planner refused any other user's draft); the server enforces the same rule.
      saveDraft: async (componentId, input, ownDraftId) => {
        if (!input.geometry) throw new ApiError("Boundary geometry is required.", { code: "BOUNDARY_GEOMETRY_REQUIRED" });
        const saved = ownDraftId
          ? await updateBoundaryDraft(ownDraftId, input)
          : await createBoundaryDraft(componentId, { ...input, geometry: input.geometry });
        return { draftId: mapBoundaryDetail(saved).id };
      },
      submitDraft: async (draftId) => ({ requestId: (await submitBoundaryDraft(draftId)).approvalRequestId }),
      draftStatus: async (draftId) => (await getBoundaryDetail(draftId)).status,
      // Staff list only their own requests (server-side); the requester check keeps the match exact.
      pendingRequests: async (requestType, action, target) => {
        const { results } = await listApprovalRequests({ status: "pending", request_type: requestType, action });
        return results.filter((request) => request.requesterId === user?.id
          && (target.componentId ? request.targetSpatialComponentId === target.componentId : request.targetMpaId === target.mpaId));
      },
      // The request detail returns the stored payload of the Staff member's own request, compared after an ambiguous failure.
      requestPayload: async (requestId) => (await getApprovalRequest(requestId)).proposedPayload,
    };
    let result: Awaited<ReturnType<typeof executeRecordProposal>>;
    try {
      result = await executeRecordProposal({ mpaId: original.id, plan, ledger: session.ledger, reason: options.reason, deps });
    } catch (error) {
      setManualMpaError(getApiErrorMessage(error));
      return;
    }
    setRecordProposalOutcomes(result.outcomes);
    void refreshApprovalRequests();
    if (!result.complete) {
      // Something was filed (or a draft saved, or the outcome is uncertain): lock the inputs so a retry cannot change what is sent.
      if (session.ledger.size > 0) setRecordProposalLocked(true);
      if (plan.steps.some((step) => step.kind === "boundary")) void refreshComponents(original.id);
      setManualMpaError(describeProposalStop(result));
      return;
    }
    const count = result.outcomes.length;
    resetRecordProposal();
    // The official record is unchanged until approval: show it again (reloaded, so the Staff member's own boundary drafts are listed).
    try {
      setRecordMpaBeingEdited(await loadManualMpaRecord(original));
    } catch {
      // the loaded record is still the official one
    }
    setRecordFormMode("view");
    recordHandoff.goTo(true);
    // The boundary submission endpoint takes no reason (existing API contract): never imply the reason travelled with it.
    const boundaryWithoutReason = options.reason.trim() && plan.steps.some((step) => step.kind === "boundary")
      ? " Your reason was attached to the MPA details and component requests only, not to the boundary correction."
      : "";
    toast.success(count === 1 ? "Change proposed." : `${count} change requests proposed.`, {
      description: `Each request is reviewed separately by an Admin. The official record does not change until a request is approved. Track them under My Requests.${boundaryWithoutReason}`,
    });
  };

  const saveManualSpatialComponents = async (
    originalMpa: MPA,
    updatedMpa: MPA,
    log: SaveLog,
    plan: ManualSpatialSavePlan,
  ) => {
    const originalComponents = getMpaSpatialComponents(originalMpa);
    const updatedComponents = getMpaSpatialComponents(updatedMpa);
    const originalById = new Map(originalComponents.map((component) => [component.id, component]));
    const persistedIds = new Map(originalComponents.map((component) => [component.id, component.id]));
    // Validation and ordering were done before the first write (planManualSpatialSave); only the requests remain.
    const { changedBoundaryComponents, creationOrder } = plan;
    for (const component of creationOrder) {
      const parentComponentId = component.parentComponentId
        ? persistedIds.get(component.parentComponentId) ?? component.parentComponentId
        : null;
      const created = await runSafeguarded((extras) => createComponent(updatedMpa.id, {
        name: component.name || "",
        componentType: component.componentType || "",
        parentComponentId,
        displayOrder: component.displayOrder,
      }, { publicVisibilityAcknowledgement: extras.acknowledgement }), { mpaId: updatedMpa.id });
      persistedIds.set(component.id, created.component_id);
      log.record(`component “${component.name || "unnamed"}” created`);
    }

    for (const component of updatedComponents) {
      const previous = originalById.get(component.id);
      if (!previous) continue;
      const parentComponentId = component.parentComponentId
        ? persistedIds.get(component.parentComponentId) ?? component.parentComponentId
        : null;
      if (
        previous.name !== component.name
        || previous.componentType !== component.componentType
        || previous.displayOrder !== component.displayOrder
        || (previous.parentComponentId ?? null) !== (component.parentComponentId ?? null)
      ) {
        await runSafeguarded((extras) => updateComponent(component.id, {
          name: component.name || "",
          componentType: component.componentType || "",
          parentComponentId,
          displayOrder: component.displayOrder,
        }, { publicVisibilityAcknowledgement: extras.acknowledgement }), { mpaId: updatedMpa.id });
        log.record(`component “${component.name || "unnamed"}” updated`);
      }
    }

    for (const { component, previous } of changedBoundaryComponents) {
      if (component.geometry.polygons.length === 0) continue;
      const geometry = {
        type: "MultiPolygon" as const,
        coordinates: component.geometry.polygons.map((polygon) => [
          polygon.exterior,
          ...(polygon.holes || []),
        ]),
      };
      const boundaryInput: BoundaryDraftInput = {
        geometry,
        coordinateSource: component.coordinateSource ?? null,
        declaredAreaHa: component.declaredAreaHa === undefined
          ? null
          : String(component.declaredAreaHa),
      };
      const previousDraft = previous?.boundaryVersions?.find((version) => version.status === "draft");
      if (previousDraft) {
        await updateBoundaryDraft(previousDraft.id, boundaryInput);
      } else {
        await createBoundaryDraft(persistedIds.get(component.id) ?? component.id, {
          ...boundaryInput,
          geometry,
        });
      }
      log.record(`boundary draft for “${component.name || "unnamed"}”`);
    }
    if (!await refreshComponents(updatedMpa.id)) {
      throw new Error("Spatial components were saved, but their list could not be refreshed.");
    }
  };

  const handleSaveManualMpaRecord = async (
    mpa: MPA,
    applyImmediatelyComponentIds: string[] = [],
  ) => {
    setManualMpaError(null);
    if (recordMpaBeingEdited && hasUnsupportedManualEditChanges(recordMpaBeingEdited, mpa, {
      allowSpatialEdits: true,
    })) {
      const message = "No changes were saved. Legal rules, ecosystem records, and boundary edits must use their supported backend workflows.";
      setManualMpaError(message);
      return;
    }
    let saveLog: SaveLog | null = null;
    try {
      if (!recordMpaBeingEdited) {
        // A possible duplicate MPA asks for an explicit "distinct MPA" confirmation, then retries with it; a true duplicate is refused.
        const created = await runSafeguarded((extras) => createManualMpaEntry(
          mpa,
          applyImmediatelyComponentIds,
          { confirmDistinctMpa: extras.confirmDistinctMpa },
        ));
        const [refreshedMpas, refreshedComponents] = await Promise.all([
          refreshMpas(),
          refreshComponents(created.mpaId),
        ]);
        setSelectedMpa(created.mpaId);
        const firstBoundaryComponent = mpa.spatialComponents?.find(
          (component) => component.geometry.polygons.length > 0 || Boolean(component.coordinateSource),
        );
        setReadOnlyComponentId(firstBoundaryComponent
          ? created.componentIds[firstBoundaryComponent.id] ?? null
          : null);
        setNewMpaPreviewCoordinates(null);
        setEditMode(false);
        setGeometryEditMode(false);
        try {
          const record = await loadManualMpaRecord({ ...mpa, id: created.mpaId });
          setRecordMpaBeingEdited(record);
          setRecordFormMode("view");
          setRecordModalOpen(true);
        } catch (error) {
          resetNewMpaForm();
          toast.warning(`MPA record saved, but its details could not be opened: ${getApiErrorMessage(error)}`);
          return;
        }
        if (refreshedMpas && refreshedComponents) {
          const directlyAppliedCount = applyImmediatelyComponentIds.length;
          toast.success(firstBoundaryComponent
            ? directlyAppliedCount > 0
              ? `MPA record saved. ${directlyAppliedCount} selected boundary${directlyAppliedCount === 1 ? " is" : " versions are"} Current / Verified.`
              : "MPA record saved. Entered boundaries remain Drafts; Admin may apply them directly, while Staff may submit them for approval."
            : "MPA record, Ordinance, legal dates, and spatial records saved.");
        } else {
          toast.warning("The Manual MPA entry was saved, but some map data could not be refreshed. Use Retry to reload the latest data.");
        }
        return;
      }
      // The save is several independent requests (no shared transaction). The MPA details go first: that is the step that is refused for
      // validation or asks for a declared-area source, so declining it saves nothing. Each later write is logged for an accurate message.
      const recordId = recordMpaBeingEdited.id;
      // Everything that can be validated locally is checked now, so such an error saves nothing at all.
      const plan = planManualSpatialSave(getMpaSpatialComponents(recordMpaBeingEdited), getMpaSpatialComponents(mpa));
      saveLog = createSaveLog();
      // Only the fields the user changed are sent (Phase 2E-D); the location description and public text are the user's own (POL-03).
      const metadataChanges = recordMetadataChanges(recordMpaBeingEdited, mpa);
      if (Object.keys(metadataChanges).length > 0) {
        // POL-03 (D4): the same changed-only submission as every metadata editor, refusing a same-field conflict before anything is written.
        await submitMpaMetadataChanges({
          mpaId: recordId,
          displayed: metadataInputFor(recordMpaBeingEdited),
          changes: metadataChanges,
          proposal: false,
          deps: metadataSubmitDeps,
          onConflict: () => { void refreshMpas(); },
        });
        saveLog.record("MPA details");
      }
      await saveManualSpatialComponents(recordMpaBeingEdited, mpa, saveLog, plan);
      const refreshedRecord = await loadManualMpaRecord({
        ...recordMpaBeingEdited,
        name: mpa.name,
        shortName: mpa.shortName,
        type: metadataChanges.mpaType ?? recordMpaBeingEdited.type,
        managementType: mpa.managementType,
        sitio: mpa.sitio,
        // The form's "Unknown" is a placeholder for a blank barangay, not a value.
        barangay: mpa.barangay === "Unknown" ? "" : mpa.barangay,
        municipality: mpa.municipality,
        province: mpa.province,
        declaredAreaHa: mpa.declaredAreaHa,
        dateEstablished: mpa.dateEstablished,
        locationDescription: "locationDescription" in metadataChanges ? metadataChanges.locationDescription ?? undefined : recordMpaBeingEdited.locationDescription,
        publicDescription: "publicDescription" in metadataChanges ? metadataChanges.publicDescription ?? undefined : recordMpaBeingEdited.publicDescription,
        publicHistory: "publicHistory" in metadataChanges ? metadataChanges.publicHistory ?? undefined : recordMpaBeingEdited.publicHistory,
      });
      setRecordMpaBeingEdited(refreshedRecord);
      setRecordFormMode("view");
      // Report what was actually written: an unchanged form sends nothing.
      if (saveLog.steps.length === 0) toast.info("No changes to save.");
      else toast.success("MPA record and spatial components saved.");
    } catch (error) {
      if (error instanceof SafeguardCancelled || recordMpaBeingEdited) {
        // A cancelled prompt, or an edit save (several independent requests): report exactly what persisted.
        const log = saveLog ?? createSaveLog();
        if (log.steps.length > 0 && recordMpaBeingEdited) {
          // Earlier writes were recorded: show them in the data.
          void refreshMpas();
          void refreshComponents(recordMpaBeingEdited.id);
        }
        setManualMpaError(describeSaveStop(log, error));
        return;
      }
      const message = `Unable to save the MPA record: ${getApiErrorMessage(error)}`;
      setManualMpaError(message);
    }
  };

  const openNewComponentDialog = () => {
    setComponentDialogTarget(null);
    setComponentDialogDetail(null);
    setComponentDialogOpen(true);
  };

  const openEditComponentDialog = async (component: MpaSpatialComponent) => {
    try {
      const detail = await getComponentDetail(component.id);
      if (component.mpaId !== readOnlyMpa?.id) return;
      setComponentDialogTarget(component);
      setComponentDialogDetail(detail);
      setComponentDialogOpen(true);
    } catch (error) {
      toast.error(getApiErrorMessage(error));
    }
  };

  const saveComponentMetadata = async (
    input: SpatialComponentCreateInput | SpatialComponentUpdateInput,
  ) => {
    if (!readOnlyMpa) return;
    if (componentDialogTarget && componentDialogTarget.mpaId !== readOnlyMpa.id) {
      throw new Error("The selected MPA changed. Close this form and reopen the component.");
    }
    if (isStaffOnly) {
      const proposed = mapSpatialComponentInput(input);
      try {
        if (componentDialogTarget) {
          await submitApprovalRequest({
            request_type: "mpa_component",
            action: "update",
            target_spatial_component_id: componentDialogTarget.id,
            target_mpa_id: readOnlyMpa.id,
            proposed_payload: proposed,
          });
        } else {
          if (!isSpatialComponentCreateInput(input)) {
            throw new Error("Component creation requires a name, type, and display order.");
          }
          await submitApprovalRequest({ request_type: "mpa_component", action: "create", target_mpa_id: readOnlyMpa.id, proposed_payload: proposed });
        }
      } catch (error) {
        throw proposalRefused(error);
      }
      setComponentDialogOpen(false);
      proposalSubmitted(componentDialogTarget ? "Component change proposed." : "New component proposed.");
      return;
    }
    let saved: SpatialComponentDetailDto;
    const target = componentDialogTarget;
    const mpaId = readOnlyMpa.id;
    try {
      if (target) {
        saved = await runSafeguarded((extras) => updateComponent(target.id, input, { publicVisibilityAcknowledgement: extras.acknowledgement }), { mpaId });
      } else {
        if (!isSpatialComponentCreateInput(input)) {
          throw new Error("Component creation requires a name, type, and display order.");
        }
        saved = await runSafeguarded((extras) => createComponent(mpaId, input, { publicVisibilityAcknowledgement: extras.acknowledgement }), { mpaId });
      }
    } catch (error) {
      throw error;
    }
    const refreshed = await refreshComponents(readOnlyMpa.id);
    setReadOnlyComponentId(saved.component_id);
    setComponentDialogOpen(false);
    if (refreshed && componentDialogTarget) {
      try {
        await getComponentDetail(saved.component_id);
      } catch (error) {
        toast.warning(`Component saved, but its detail could not be refreshed: ${getApiErrorMessage(error)}`);
        return;
      }
    }
    if (refreshed) {
      toast.success(componentDialogTarget ? "Component metadata updated." : "Spatial component created.");
    } else {
      toast.warning("Component saved, but the component list could not be refreshed. Retry the component read.");
    }
  };

  const openBoundaryDraft = async (component: MpaSpatialComponent, versionId?: string) => {
    if (
      !readOnlyMpa
      || component.status !== "active"
      || component.mpaId !== readOnlyMpa?.id
      || readOnlyMpa.status !== "active"
      || readOnlyMpa.archived
    ) {
      toast.error("Boundary drafts are available only for active components on the selected MPA.");
      return;
    }
    // An open draft is always continued, never replaced: without an explicit version, a component's existing draft is loaded (when the
    // user may edit it) so Save updates that draft instead of creating a second one (Phase 2E-C).
    if (!versionId) {
      const existingDraft = boundaryHistory[component.id]?.find((version) => version.status === "draft");
      if (existingDraft) {
        if (!ownsBoundaryDraft({ isAdmin, isStaff, userId: user?.id }, existingDraft.created_by_id)) {
          toast.error("Another user owns the open boundary draft for this component. Only its author or an Admin can continue it.");
          return;
        }
        versionId = existingDraft.boundary_version_id;
      }
    }
    setBoundaryDraftComponent(component);
    setBoundaryDraftVersion(null);
    if (versionId) {
      try {
        const version = await getBoundaryDetail(versionId);
        if (version.status !== "draft" || version.spatialComponentId !== component.id) {
          throw new Error("This boundary version is no longer an editable draft.");
        }
        setBoundaryDraftVersion(version);
      } catch (error) {
        toast.error(getApiErrorMessage(error));
        setBoundaryDraftComponent(null);
        return;
      }
    }
    setBoundaryDraftDialogOpen(true);
  };

  const saveBackendBoundaryDraft = async (
    input: BoundaryDraftInput,
    draftId?: string,
  ) => {
    if (!readOnlyMpa || !boundaryDraftComponent) {
      throw new Error("Select an active component before saving a boundary draft.");
    }
    if (boundaryDraftComponent.mpaId !== readOnlyMpa.id) {
      throw new Error("The selected MPA changed. Close this form and reopen the boundary draft.");
    }
    let saved: BoundaryDetailDto;
    if (draftId) {
      saved = await updateBoundaryDraft(draftId, input);
    } else {
      if (!input.geometry) throw new Error("Boundary geometry is required.");
      saved = await createBoundaryDraft(boundaryDraftComponent.id, {
        ...input,
        geometry: input.geometry,
      });
    }
    const mapped = mapBoundaryDetail(saved);
    setBoundaryDraftVersion(mapped);
    setReadOnlyComponentId(boundaryDraftComponent.id);
    try {
      await getBoundaryHistory(boundaryDraftComponent.id);
    } catch (error) {
      toast.warning(`Draft saved, but boundary history could not be refreshed: ${getApiErrorMessage(error)}`);
    }
    return mapped;
  };

  const submitBackendBoundaryDraft = async (draftId: string) => {
    if (!boundaryDraftComponent || boundaryDraftComponent.mpaId !== readOnlyMpa?.id) {
      throw new Error("The selected MPA changed. Reopen the boundary draft before submitting.");
    }
    await submitBoundaryDraft(draftId);
    await refreshApprovalRequests();
    try {
      await Promise.all([
        getBoundaryHistory(boundaryDraftComponent.id),
        refreshBoundary(boundaryDraftComponent.id),
      ]);
    } catch (error) {
      toast.warning(`Request submitted, but spatial data could not be refreshed: ${getApiErrorMessage(error)}`);
    }
    setBoundaryDraftVersion(null);
    toast.success("Boundary revision submitted for approval.");
  };

  const applyBackendBoundary = async (
    component: MpaSpatialComponent,
    input: BoundaryDraftInput,
    draftId?: string,
  ) => {
    if (!isAdmin) throw new Error("Only an Admin may apply a boundary directly.");
    if (!input.geometry) throw new Error("Boundary geometry is required.");
    if (!readOnlyMpa || component.mpaId !== readOnlyMpa.id) {
      throw new Error("The selected MPA changed. Reopen the boundary before applying it.");
    }
    const applied = draftId
      ? await applyBoundaryDraftAsAdmin(draftId, input)
      : await applyBoundaryAsAdmin(component.id, {
        ...input,
        geometry: input.geometry,
      });
    const mapped = mapBoundaryDetail(applied);
    setBoundaryDraftVersion(mapped);
    const refreshTasks: Promise<unknown>[] = [
      getBoundaryHistory(component.id),
      refreshComponents(readOnlyMpa.id),
      refreshMpas(),
    ];
    if (recordMpaBeingEdited?.id === readOnlyMpa.id) {
      refreshTasks.push(
        loadManualMpaRecord(recordMpaBeingEdited).then(setRecordMpaBeingEdited),
      );
    }
    const refreshResults = await Promise.allSettled(refreshTasks);
    if (refreshResults.some((result) => result.status === "rejected")
      || (refreshResults[1].status === "fulfilled" && refreshResults[1].value === false)) {
      toast.warning("Boundary was applied, but spatial or MPA record details could not be fully refreshed. Retry the affected read.");
    } else {
      toast.success("Boundary applied as Current / Verified.");
    }
    return mapped;
  };

  const boundaryApplyBlockedReason = (component: MpaSpatialComponent) => {
    if (!component.parentComponentId) return undefined;
    return parentApplyBlockedReason({
      parentComponentId: component.parentComponentId,
      parent: componentsByMpaId[component.mpaId]?.find((item) => item.id === component.parentComponentId),
      parentCurrentBoundary: currentBoundaries[component.parentComponentId],
      parentBoundaryError: boundaryErrors[component.parentComponentId],
    });
  };

  const applyRecordBoundaryDraft = async (componentId: string, versionId: string) => {
    setManualMpaError(null);
    const component = readOnlyMpa
      ? componentsByMpaId[readOnlyMpa.id]?.find((item) => item.id === componentId)
      : undefined;
    if (!component) {
      toast.error("This boundary component is not available in the selected MPA.");
      return;
    }
    try {
      const version = await getBoundaryDetail(versionId);
      if (version.status !== "draft" || version.spatialComponentId !== componentId) {
        throw new Error("This boundary version is no longer an editable draft.");
      }
      await applyBackendBoundary(component, {
        geometry: mapMpaGeometryToGeoJson(version.geometry),
        sourceOrdinanceId: version.sourceOrdinanceId ?? null,
        effectiveDate: version.effectiveDate ?? null,
        declaredAreaHa: version.declaredAreaHa === undefined
          ? null
          : String(version.declaredAreaHa),
        coordinateSource: version.coordinateSource ?? null,
      }, versionId);
    } catch (error) {
      const message = getApiErrorMessage(error);
      setManualMpaError(message);
    }
  };

  const openRecordBoundaryDraft = (componentId: string, versionId: string) => {
    const component = readOnlyMpa
      ? componentsByMpaId[readOnlyMpa.id]?.find((item) => item.id === componentId)
      : undefined;
    if (!component) {
      toast.error("This boundary component is not available in the selected MPA.");
      return;
    }
    void openBoundaryDraft(component, versionId);
  };

  const submitRecordBoundaryDraft = async (componentId: string, versionId: string) => {
    setManualMpaError(null);
    if (!readOnlyMpa || !recordMpaBeingEdited || recordMpaBeingEdited.id !== readOnlyMpa.id) {
      toast.error("Select the MPA record that owns this boundary before submitting.");
      return;
    }
    try {
      await submitBoundaryDraft(versionId);
      await refreshApprovalRequests();
      await Promise.all([
        getBoundaryHistory(componentId),
        refreshBoundary(componentId),
      ]);
      const refreshedRecord = await loadManualMpaRecord(recordMpaBeingEdited);
      setRecordMpaBeingEdited(refreshedRecord);
      toast.success("Boundary submitted for approval.");
    } catch (error) {
      const message = `Unable to submit boundary for approval: ${getApiErrorMessage(error)}`;
      setManualMpaError(message);
    }
  };

  const handleBoundaryDraftDialogChange = (open: boolean) => {
    setBoundaryDraftDialogOpen(open);
    if (!open) {
      setBoundaryDraftComponent(null);
      setBoundaryDraftVersion(null);
    }
  };

  // POL-03: the workspace "Edit MPA metadata" / "Propose metadata change" action opens the shared record form in its metadata scope (the same
  // fields, validation and submission as the record editor), replacing the former separate metadata dialog.
  const mpaMetadataDialog = (
    <DialogPresence show={metadataDialogOpen && Boolean(metadataTarget)}>
      {metadataTarget ? (
        <ManualMpaEntryForm
          key={metadataTarget.id}
          scope="metadata"
          mode="edit"
          existingMpa={metadataTarget}
          isStaff={isStaffOnly}
          role={user?.role || "staff"}
          actorId={user?.id}
          onPreviewChange={ignorePreview}
          onSaveDraft={ignoreSubmission}
          onSaveMpa={(mpa) => saveMpaMetadata(mpa, { reason: "" })}
          onSubmitForApproval={ignoreSubmission}
          onSubmitRecordProposal={isStaffOnly ? saveMpaMetadata : undefined}
          submitError={metadataError}
          onCancel={() => setMetadataDialogOpen(false)}
        />
      ) : null}
    </DialogPresence>
  );

  // The lifecycle, component and boundary-draft dialogs (Phase 2E-B), rendered by the map workspace. Boundary Management, which shared
  // them, was removed in Phase 2E-C; its actions live in the workspace selection panel.
  const startLifecycleRequest = (request: LifecycleRequest) => {
    setLifecycleRequestReason("");
    setLifecycleRequestError(null);
    setLifecycleVisibility(null);
    setLifecycleAcknowledged(false);
    setLifecycleRequest(request);
  };
  const lifecycleRequestDialog = (
    <LifecycleActionDialog
      target={lifecycleRequest
        ? { kind: lifecycleRequest.kind, name: lifecycleRequest.label, mpaName: "mpaName" in lifecycleRequest ? lifecycleRequest.mpaName : undefined }
        : null}
      direct={isAdmin}
      reason={lifecycleRequestReason}
      onReasonChange={(value) => { setLifecycleRequestReason(value); setLifecycleRequestError(null); }}
      busy={lifecycleRequestBusy}
      error={lifecycleRequestError}
      visibility={lifecycleVisibility}
      acknowledged={lifecycleAcknowledged}
      onAcknowledgedChange={setLifecycleAcknowledged}
      onConfirm={() => void submitLifecycleRequest()}
      onCancel={() => setLifecycleRequest(null)}
    />
  );
  const componentMetadataDialog = readOnlyMpa ? (
    <SpatialComponentMetadataDialog
      open={componentDialogOpen}
      mpa={readOnlyMpa}
      components={componentsByMpaId[readOnlyMpa.id] ?? []}
      component={componentDialogTarget}
      componentDetail={componentDialogDetail}
      onOpenChange={setComponentDialogOpen}
      onSave={saveComponentMetadata}
      proposal={isStaffOnly}
    />
  ) : null;
  const boundaryDraftDialog = (
    <DialogPresence>
      {readOnlyMpa && boundaryDraftComponent && (
        <BackendBoundaryDraftDialog
          open={boundaryDraftDialogOpen}
          mpa={readOnlyMpa}
          component={boundaryDraftComponent}
          currentBoundary={currentBoundaries[boundaryDraftComponent.id] ?? null}
          draft={boundaryDraftVersion}
          onOpenChange={handleBoundaryDraftDialogChange}
          onSave={saveBackendBoundaryDraft}
          onSubmit={submitBackendBoundaryDraft}
          canApply={isAdmin}
          applyBlockedReason={isAdmin ? boundaryApplyBlockedReason(boundaryDraftComponent) : undefined}
          onApply={(input, draftId) => applyBackendBoundary(
            boundaryDraftComponent,
            input,
            draftId,
          )}
          onDraftSaved={setBoundaryDraftVersion}
        />
      )}
    </DialogPresence>
  );

  if (!mpaWritesEnabled) {
    const selectedForPanel = mapSelectedMpa;
    const selectMpaFromMap = (mpa: MPA, componentId: string | null = null) => {
      setSelectedMpa(mpa.id);
      setReadOnlyComponentId(componentId);
    };
    const anyComponentLoading = mapSpatialMpas.some((mpa) => componentLoading[mpa.id]);
    const selectedComponentError = selectedForPanel ? componentErrors[selectedForPanel.id] : undefined;
    const workspaceRole = { isAdmin, isStaff, userId: user?.id };
    const selectedWorkspaceComponent = selectedForPanel && readOnlyComponentId
      ? componentsByMpaId[selectedForPanel.id]?.find((component) => component.id === readOnlyComponentId) ?? null
      : null;
    return (
      <>
        <SpatialWorkspace
          title="Map Editor"
          description="Explore marine protected areas and their current spatial information."
          pageActions={(
            <>
              <MapColorModeSelector value={mapColorMode} onChange={setMapColorMode} />
              <Button type="button" variant="secondary" aria-pressed={showMapIncidents} onClick={() => setShowMapIncidents((value) => !value)} className={showMapIncidents ? "border-brand bg-selected text-fg hover:bg-selected" : ""}><ShieldAlert aria-hidden="true" />Approved incidents</Button>
              <Button asChild variant="secondary">
                <Link to="/dashboard/map">
                  <MapPin aria-hidden="true" />
                  View Map
                </Link>
              </Button>
              {isAdmin && (
                <Button type="button" onClick={handleStartNewMpa}>
                  <Plus aria-hidden="true" />
                  Add MPA Record
                </Button>
              )}
              {isStaffOnly && (
                <Button type="button" onClick={handleStartNewMpa}>
                  <Plus aria-hidden="true" />
                  Propose MPA Record
                </Button>
              )}
            </>
          )}
          mapAction={(
            <Button type="button" variant="secondary" aria-label="Fit all MPAs" disabled={mapSpatialMpas.length === 0} className="shadow-[var(--shadow-2)]" onClick={() => setFitAllNonce((value) => value + 1)}>
              <LocateFixed aria-hidden="true" />
              Fit all
            </Button>
          )}
          alerts={(
            <>
              {mapEffectiveness.error && <InlineAlert tone="warning" role="alert" motion="enter">Management effectiveness results unavailable: {mapEffectiveness.error}. The map keeps its previous colours; choose Management Effectiveness again to retry.</InlineAlert>}
              {isAdmin && mapBoundaryDisplayErrors.length > 0 && (
                <InlineAlert tone="danger" role="alert" motion="enter">
                  Recorded boundary display unavailable: {mapBoundaryDisplayErrors.join("; ")}
                </InlineAlert>
              )}
              {selectedComponentError && selectedForPanel && (
                <InlineAlert tone="danger" role="alert" motion="enter">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span>Spatial components for {selectedForPanel.name} could not be loaded: {selectedComponentError}</span>
                    <Button type="button" size="sm" variant="secondary" onClick={() => void refreshComponents(selectedForPanel.id)}>Retry</Button>
                  </div>
                </InlineAlert>
              )}
            </>
          )}
          map={(
            <SimpleMapView
              mpas={mapSpatialMpas}
              selectedMpaId={mapSelectedMpa?.id}
              selectedComponentId={readOnlyComponentId}
              focusMpaId={mapSelectedMpa?.id}
              focusMpaNonce={mapFocusNonce}
              fitAllRequest={fitAllNonce || undefined}
              onMpaSelect={(mpa) => selectMpaFromMap(mpa)}
              onComponentSelect={(mpa, componentId) => selectMpaFromMap(mpa, componentId)}
              // POL-02b: the same adaptive MPA / component names and symbols as View Map (zoom, overlap and control avoidance in SimpleMapView).
              nameLabels
              mapLabel="Map Editor map of marine protected areas"
              hideLegend
              hideBaseMapControls
              colorMode={mapEffectiveMode}
              onLegendDataChange={setMapLegendData}
              effectivenessAssessments={mapEffectiveness.assessments}
              showIncidentOverlay={showMapIncidents}
              componentLabelMode="selected-multi"
              compassClassName={SPATIAL_COMPASS_CLASS}
              baseMapStyle={baseMapStyle}
              onBaseMapStyleChange={setBaseMapStyle}
              usePublicGeometryEligibility={false}
              allowRecordedBoundaries={isAdmin}
            />
          )}
          basemap={baseMapStyle}
          onBasemapChange={setBaseMapStyle}
          legend={<MapLegend showRecorded={isAdmin} showClassification colorMode={mapEffectiveMode} showComponentTypes legendData={mapLegendData} effectivenessNote={AUTHENTICATED_EFFECTIVENESS_LEGEND_NOTE} />}
          mapStatus={mapSpatialMpas.length === 0 && (anyComponentLoading || allMpas.length > 0) ? (
            <p className="rounded-md border border-line bg-surface px-3 py-2 text-sm text-fg shadow-[var(--shadow-2)]" role="status">Loading MPA boundaries…</p>
          ) : undefined}
          listTitle="All MPAs"
          listCount={mapListMpas.length}
          list={(placement) => (
            <div>
              <MapSearchField id={placement === "panel" ? "map-editor-search-panel" : "map-editor-search"} label="Search MPA or barangay" value={mapQuery} onChange={setMapQuery} />
              <MpaListPanel
                mpas={mapListMpas}
                selectedId={mapSelectedMpa?.id ?? null}
                loading={allMpas.length > 0 && mapSpatialMpas.length === 0}
                loadingLabel="Loading MPA boundaries…"
                emptyMessage={mapQuery.trim() ? "No MPAs match that search." : "No MPA records are currently available."}
                onSelect={(mpa) => selectMpaFromMap(mpa)}
                colorMode={mapEffectiveMode}
                effectivenessFor={mapEffectivenessFor}
                showBoundaryStatus
              />
            </div>
          )}
          selectedLabel={selectedForPanel?.name}
          detailTitle="Selected MPA"
          detail={selectedForPanel ? ({ closeSheet }) => (
            <SpatialSelectionPanel
              mpa={selectedForPanel}
              isAdmin={isAdmin}
              actions={(
                <>
                  <Button type="button" variant="secondary" size="icon" onClick={() => setMapFocusNonce((value) => value + 1)} aria-label="Zoom to selected MPA"><LocateFixed aria-hidden="true" /></Button>
                  <Button type="button" variant="ghost" size="icon" onClick={() => { closeSheet(); setSelectedMpa(null); setReadOnlyComponentId(null); }} aria-label="Dismiss selected MPA"><X aria-hidden="true" /></Button>
                </>
              )}
              // Close the phone details sheet first: two stacked modals would leave the record dialog's close controls inert.
              onOpenRecord={() => { closeSheet(); void handleOpenMpaRecord(selectedForPanel); }}
            >
              <BackendSpatialDetails
                mpa={selectedForPanel}
                selectedComponentId={readOnlyComponentId}
                onComponentSelect={setReadOnlyComponentId}
                showAdminMapBoundaryStatus={isAdmin}
                colorMode={mapEffectiveMode}
              />
              {/* The MPA and component management actions, next to the selected MPA and component (Phase 2E-B/C). Each one closes the
                  phone sheet first (one modal at a time) and then runs its existing handler. A draft is continued from here only; the
                  boundary history above stays read-only, so there is one control per operation. */}
              <SelectedMpaActions
                isAdmin={isAdmin}
                mpaActions={mpaWorkspaceActions(workspaceRole, selectedForPanel)}
                component={selectedWorkspaceComponent ? {
                  name: selectedWorkspaceComponent.name || "Unnamed component",
                  actions: componentWorkspaceActions(workspaceRole, selectedForPanel, selectedWorkspaceComponent, {
                    history: boundaryHistory[selectedWorkspaceComponent.id],
                    historyLoading: Boolean(historyLoading[selectedWorkspaceComponent.id]),
                    hasCurrentBoundary: Boolean(currentBoundaries[selectedWorkspaceComponent.id]),
                  }),
                } : null}
                onRequestLifecycle={(kind) => {
                  closeSheet();
                  if (kind === "mpa-archive" || kind === "mpa-reactivate") {
                    startLifecycleRequest({ kind, mpaId: selectedForPanel.id, label: selectedForPanel.name });
                  } else if (selectedWorkspaceComponent) {
                    startLifecycleRequest({
                      kind,
                      mpaId: selectedForPanel.id,
                      componentId: selectedWorkspaceComponent.id,
                      label: selectedWorkspaceComponent.name || "Component",
                      mpaName: selectedForPanel.name,
                    });
                  }
                }}
                onEditMetadata={() => {
                  closeSheet();
                  setMetadataError(null);
                  setMetadataTarget(selectedForPanel);
                  setMetadataDialogOpen(true);
                }}
                onAddComponent={() => { closeSheet(); openNewComponentDialog(); }}
                onEditComponent={() => {
                  if (!selectedWorkspaceComponent) return;
                  closeSheet();
                  void openEditComponentDialog(selectedWorkspaceComponent);
                }}
                onBoundaryRevision={(action) => {
                  if (!selectedWorkspaceComponent) return;
                  closeSheet();
                  void openBoundaryDraft(selectedWorkspaceComponent, action.kind === "continue" ? action.draftId : undefined);
                }}
              />
            </SpatialSelectionPanel>
          ) : undefined}
        />
        <DialogPresence show={recordModalOpen} onExited={recordHandoff.flush}>
          <ManualMpaEntryForm
            mode={recordFormMode}
            existingMpa={recordFormMode === "create" ? undefined : recordMpaBeingEdited ?? undefined}
            onRequestEdit={isAdmin && recordMpaBeingEdited ? () => { setRecordFormMode("edit"); recordHandoff.goTo(true); } : undefined}
            onRequestProposal={isStaffOnly && recordMpaBeingEdited ? proposeMpaChangeFromRecord : undefined}
            legalStandingState={recordMpaBeingEdited ? mpaLegalData[recordMpaBeingEdited.id]?.resolution.state : undefined}
            proposalDisabledReason={recordMpaBeingEdited?.archived || recordMpaBeingEdited?.status === "archived"
              ? "Reactivate this MPA through its lifecycle workflow before proposing changes."
              : undefined}
            editDisabled={Boolean(recordMpaBeingEdited?.archived) || recordMpaBeingEdited?.status !== "active"}
            onCancelEdit={returnToMpaRecordView}
            isStaff={isStaffOnly}
            role={user?.role || "staff"}
            actorId={user?.id}
            onPreviewChange={setNewMpaPreviewCoordinates}
            onSaveDraft={handleSaveNewMpa}
            onSaveMpa={handleSaveManualMpaRecord}
            onSubmitForApproval={handleSendNewMpaRequest}
            onSubmitRecordProposal={isStaffOnly && recordFormMode === "edit" && recordMpaBeingEdited ? handleSubmitRecordProposal : undefined}
            proposalOutcomes={recordProposalOutcomes ?? undefined}
            proposalLocked={recordProposalLocked}
            onEditBoundaryDraft={openRecordBoundaryDraft}
            onSubmitBoundaryDraft={submitRecordBoundaryDraft}
            onApplyBoundaryDraft={applyRecordBoundaryDraft}
            recordRules={recordFormMode !== "create" && recordMpaBeingEdited ? recordRuleSummaries[recordMpaBeingEdited.id] : undefined}
            ecosystemSummary={recordFormMode !== "create" && recordMpaBeingEdited ? summarizeRecordEcosystems(ecosystemRecords, recordMpaBeingEdited.id) : undefined}
            submitError={manualMpaError}
            onCancel={resetNewMpaForm}
          />
        </DialogPresence>
        {safeguardPrompts}
        {mpaMetadataDialog}
        {lifecycleRequestDialog}
        {componentMetadataDialog}
        {boundaryDraftDialog}
      </>
    );
  }

  return (
    <div className={`space-y-6 ${editorLayoutClass}`}>
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-3xl font-bold text-fg">
            Interactive Map Editor
          </h2>
          <p className="text-fg-secondary mt-1">
            {isStaffOnly
              ? "Create and edit boundaries, then send requests for admin approval"
              : "Visualize, create, and edit MPA boundaries"}
          </p>
        </div>
        <div className="flex gap-2 sticky top-2 z-[70]">
          <Button variant="secondary" onClick={() => navigate("/dashboard/map")}>View Map</Button>
          <Button
            variant={fullscreenMode ? "default" : "secondary"}
            onClick={() => setFullscreenMode((prev) => !prev)}
          >
            {fullscreenMode ? (
              <Minimize2 className="w-4 h-4 mr-2" />
            ) : (
              <Maximize2 className="w-4 h-4 mr-2" />
            )}
            {fullscreenMode ? "Exit Full Screen" : "Full Screen"}
          </Button>
          {!recordModalOpen && (
            <Button
              onClick={handleStartNewMpa}
              className="rounded-sm"
            >
              <Plus className="mr-2 size-4" />
              Add MPA Record
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Map Area */}
        <div className="lg:col-span-2">
          <Card
            className={
              fullscreenMode ? "h-[calc(100vh-160px)]" : "h-[700px]"
            }
          >
            <CardContent className="map-light-surface p-0 h-full">
              <MapView
                mpas={mpas}
                selectedMpa={selectedMpa}
                onSelectMpa={(mpaId) => {
                  setSelectedMpa(mpaId);
                  setGeometryEditMode(false);
                }}
                previewCoordinates={
                  recordModalOpen
                    ? newMpaPreviewCoordinates
                    : editMode
                      ? editData.coordinates ? [editData.coordinates] : undefined
                    : undefined
                }
                geometryEditMode={geometryEditMode}
                coordinateSystem={coordinateSystem}
                onCoordinateSystemChange={setCoordinateSystem}
                baseMapStyle={baseMapStyle}
                onBaseMapStyleChange={setBaseMapStyle}
                onGeometryChange={(coords) => {
                  if (!canEditLegacyShape) {
                    setGeometryEditMode(false);
                    return;
                  }
                  setMpas((prev) =>
                    prev.map((m) => {
                      if (m.id !== selectedMpa) return m;
                      const nextRings = m.multiPolygonRings
                        ? [coords, ...m.multiPolygonRings.slice(1)]
                        : undefined;
                      return {
                        ...m,
                        coordinates: coords,
                        multiPolygonRings: nextRings,
                        area: Number.NaN,
                      };
                    }),
                  );
                }}
              />
            </CardContent>
          </Card>
        </div>

        {/* Sidebar */}
        <div className="space-y-6">
          {/* New MPA Form */}
          <DialogPresence show={recordModalOpen} onExited={recordHandoff.flush}>
            <ManualMpaEntryForm
              key={recordMpaBeingEdited?.id || pendingDraftMpa?.id || "create-mpa-record"}
              mode={recordMpaBeingEdited ? "edit" : "create"}
              existingMpa={recordMpaBeingEdited || undefined}
              isStaff={isStaffOnly}
              role={user?.role || "staff"}
              actorId={user?.id}
              draftId={pendingDraftMpa?.id}
              onPreviewChange={setNewMpaPreviewCoordinates}
              onSaveDraft={handleSaveNewMpa}
              onSaveMpa={handleSaveNewMpa}
              onSubmitForApproval={handleSendNewMpaRequest}
              onCancel={resetNewMpaForm}
            />
          </DialogPresence>

          {/* Selected MPA Details */}
          {selectedMpaData && !recordModalOpen && (
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                {/* LEFT: TITLE */}
                <CardTitle className="flex items-center gap-2">
                  <MapPin className="w-5 h-5" />
                  {editMode ? (
                    <Input
                      value={editData.name || ""}
                      onChange={(e) =>
                        setEditData({
                          ...editData,
                          name: e.target.value,
                        })
                      }
                    />
                  ) : (
                    selectedMpaData.name
                  )}
                </CardTitle>
                  {selectedMpaData.subareaName && !editMode && (
                    <p className="text-xs font-normal text-fg-muted">Spatial area: {selectedMpaData.subareaName}</p>
                  )}

                {/* RIGHT: BADGE + BUTTONS */}
                <div className="flex items-center gap-2">
                  <Badge
                    variant={
                      selectedMpaData.status === "active"
                        ? "default"
                        : "secondary"
                    }
                  >
                    {selectedMpaData.status}
                  </Badge>
                  <div className="flex gap-2">
                    {/* NEW: Map / geometry edit toggle (always visible when MPA is selected) */}
                    <Button
                      size="sm"
                      disabled={!canEditLegacyShape}
                      onClick={() =>
                        setGeometryEditMode(!geometryEditMode)
                      }
                      title={!canEditLegacyShape
                        ? "Edit Shape is limited to a single legacy boundary. Use Edit Record to edit component geometry."
                        : "Edit the legacy single-boundary shape"}
                    >
                      {geometryEditMode
                        ? "Stop Edit Shape"
                        : "Edit Shape"}
                    </Button>

                    {/* TEXT EDIT MODE */}
                    {!editMode ? (
                      <Button
                        size="sm"
                        onClick={() => handleStartEditMpaRecord(selectedMpaData)}
                      >
                        Edit Record
                      </Button>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          onClick={handleUpdateMpa}
                        >
                          Save
                        </Button>

                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => setEditMode(false)}
                        >
                          Cancel
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <p className="text-sm text-fg-secondary">Type</p>
                  {editMode ? (
                    <Select
                      value={editData.type}
                      onValueChange={(value) =>
                        setEditData({
                          ...editData,
                          type: value as MPA["type"],
                        })
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="core">
                          Core Protection
                        </SelectItem>
                        <SelectItem value="buffer">
                          Buffer Zone
                        </SelectItem>
                        <SelectItem value="multiple-use">
                          Multiple Use
                        </SelectItem>
                        <SelectItem value="fishery-reserve">
                          Fishery Reserve
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  ) : (
                    <p className="font-medium capitalize">
                      {selectedMpaData.type.replace("-", " ")}
                    </p>
                  )}
                </div>
                <div>
                  <p className="text-sm text-fg-secondary">
                    Location / Area Covered
                  </p>
                  {editMode ? (
                    <Input
                      value={editData.barangay || ""}
                      onChange={(e) =>
                        setEditData({
                          ...editData,
                          barangay: e.target.value,
                        })
                      }
                    />
                  ) : (
                    <p className="font-medium">
                      {selectedMpaData.barangay}
                    </p>
                  )}
                </div>
                <div>
                  <p className="text-sm text-fg-secondary">Area</p>
                  <p className="font-medium">
                    {editMode || geometryEditMode
                      ? editMpaArea > 0
                        ? `Estimated (not saved): ${formatArea(editMpaArea)} hectares`
                        : "Incomplete polygon"
                      : Number.isFinite(selectedMpaData.area)
                        ? `${formatArea(selectedMpaData.area)} hectares`
                        : "Calculated area unavailable"}
                  </p>
                </div>
                <div>
                  <p className="text-sm text-fg-secondary">
                    Ordinance
                  </p>
                  {editMode ? (
                    <Input
                      value={editData.ordinanceNumber || ""}
                      onChange={(e) =>
                        setEditData({
                          ...editData,
                          ordinanceNumber: e.target.value,
                        })
                      }
                    />
                  ) : (
                    <p className="font-medium">
                      {selectedMpaData.ordinanceNumber}
                    </p>
                  )}
                </div>
                <div>
                  <p className="text-sm text-fg-secondary">
                    Established
                  </p>
                  {editMode ? (
                    <Input
                      type="date"
                      value={editData.dateEstablished || ""}
                      onChange={(e) =>
                        setEditData({
                          ...editData,
                          dateEstablished: e.target.value,
                        })
                      }
                    />
                  ) : (
                    <p className="font-medium">
                      {selectedMpaData.dateEstablished}
                    </p>
                  )}
                </div>

                <Separator />

                <div>
                  <p className="text-sm font-semibold mb-2">
                    Ecosystems
                  </p>

                  <div className="space-y-2">
                    {/* Mangrove */}
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-fg-secondary">
                        Mangrove
                      </span>

                      {editMode ? (
                        <Input
                          type="number"
                          className="w-24"
                          value={
                            editData.ecosystems?.mangrove ?? 0
                          }
                          onChange={(e) =>
                            setEditData({
                              ...editData,
                              ecosystems: {
                                ...editData.ecosystems!,
                                mangrove:
                                  parseFloat(e.target.value) ||
                                  0,
                              },
                            })
                          }
                        />
                      ) : (
                        <span className="font-medium">
                          {formatArea(selectedMpaData.ecosystems.mangrove)} ha
                        </span>
                      )}
                    </div>

                    {/* Seagrass */}
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-fg-secondary">
                        Seagrass
                      </span>

                      {editMode ? (
                        <Input
                          type="number"
                          className="w-24"
                          value={
                            editData.ecosystems?.seagrass ?? 0
                          }
                          onChange={(e) =>
                            setEditData({
                              ...editData,
                              ecosystems: {
                                ...editData.ecosystems!,
                                seagrass:
                                  parseFloat(e.target.value) ||
                                  0,
                              },
                            })
                          }
                        />
                      ) : (
                        <span className="font-medium">
                          {formatArea(selectedMpaData.ecosystems.seagrass)} ha
                        </span>
                      )}
                    </div>

                    {/* Coral Reef */}
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-fg-secondary">
                        Coral Reef
                      </span>

                      {editMode ? (
                        <Input
                          type="number"
                          className="w-24"
                          value={
                            editData.ecosystems?.coralReef ?? 0
                          }
                          onChange={(e) =>
                            setEditData({
                              ...editData,
                              ecosystems: {
                                ...editData.ecosystems!,
                                coralReef:
                                  parseFloat(e.target.value) ||
                                  0,
                              },
                            })
                          }
                        />
                      ) : (
                        <span className="font-medium">
                          {formatArea(selectedMpaData.ecosystems.coralReef)} ha
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {!editMode && (
                  <>
                    <Separator />
                    <section className="space-y-3">
                      <div>
                        <p className="text-sm font-semibold">Spatial Components & Boundary History</p>
                        <p className="text-xs text-fg-muted">Maps use each component's current version only. Legacy geometry is represented as an implicit current version until saved.</p>
                      </div>
                      {selectedSpatialComponents.map((component) => {
                        const versions = [...(component.boundaryVersions || [])]
                          .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
                        const hasPendingRevision = versions.some((version) => version.status === "pending");
                        return (
                          <article key={component.id} className="space-y-2 rounded border border-line p-3">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <p className="text-sm font-medium">{component.name || "Unlabeled legacy component"}</p>
                                {component.componentType && <p className="text-xs text-fg-muted">{component.componentType}</p>}
                              </div>
                              {(isAdmin || isStaffOnly) && (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={isStaffOnly || hasPendingRequest(selectedMpaData.id) || hasPendingRevision}
                                  onClick={() => setRevisionComponent(component)}
                                >
                                  Revise Boundary
                                </Button>
                              )}
                            </div>
                            {isStaffOnly && <p className="text-xs text-warning">Boundary approval submission is unavailable until boundary versions can be persisted through the backend.</p>}
                            {versions.length === 0 ? (
                              <div className="space-y-1">
                                <p className="text-xs text-fg-secondary">Current · Verification status unavailable for legacy geometry · {(() => {
                                  const legacyArea = resolveDisplayedArea(component.geometry, component.gisArea, "saved");
                                  return legacyArea.kind === "calculated" ? `${formatArea(legacyArea.areaHa)} ha` : "Calculated area not available";
                                })()} · history will be initialized when this record is revised.</p>
                                {isAdmin && <p className="text-xs text-fg-muted">A legacy boundary must first be saved as an explicit version before it can enter verification review.</p>}
                              </div>
                            ) : (
                              <ol className="space-y-2">
                                {versions.map((version) => {
                                  const readiness = analyzeBoundaryVerificationReadiness(
                                    selectedMpaData,
                                    component.id,
                                    version.id,
                                    ordinancesForReadiness,
                                  );
                                  const verificationLabel = version.status === "pending"
                                    ? "Awaiting review"
                                    : verificationStatusLabel(version.verificationStatus);
                                  const sourceOrdinance = ordinancesForReadiness.find((item) => item.id === version.sourceOrdinanceId);
                                  return (
                                    <li key={version.id} className="space-y-1 rounded bg-surface-raised p-2 text-xs text-fg-secondary">
                                      <p>
                                        <span className="font-semibold">{boundaryStatusLabel(version.status)}</span>
                                        {" · Verification: "}<span className="font-semibold capitalize">{verificationLabel}</span>
                                        {" · Geometry: "}<span className="font-semibold">{readiness.geometryStatus === "valid" ? "Valid" : readiness.geometryStatus === "invalid" ? "Invalid" : "Unavailable"}</span>
                                      </p>
                                      {version.sourceOrdinanceId && <p>Source: {sourceOrdinance ? `${sourceOrdinance.number} — ${sourceOrdinance.title}${sourceOrdinance.isRetired ? " (Retired)" : ""}` : `Unresolved ordinance ID ${version.sourceOrdinanceId}`}</p>}
                                      {version.effectiveDate && <p>Effective: {version.effectiveDate}</p>}
                                      {/* Each version's OWN geometry and the server value measured on exactly that geometry; never an estimate. */}
                                      {(() => {
                                        const versionArea = resolveDisplayedArea(version.geometry, version.gisArea, "saved");
                                        return <p>{versionArea.kind === "calculated" ? `Calculated area: ${formatArea(versionArea.areaHa)} ha` : "Calculated area not available"}</p>;
                                      })()}
                                      {version.sourceChecked !== undefined && (
                                        <p>
                                          Authoritative source checked: {version.sourceChecked === null ? "Unknown" : version.sourceChecked ? "Yes" : "No"}
                                        </p>
                                      )}
                                      {version.verificationReviewedByName && <p>Reviewed by {version.verificationReviewedByName}{version.verificationReviewedAt ? ` · ${new Date(version.verificationReviewedAt).toLocaleString()}` : ""}</p>}
                                      {version.verificationNote && <p className="break-words">Review note: {version.verificationNote}</p>}
                                      {readiness.blockingReasons.map((message) => <p key={message} className="text-danger">{message}</p>)}
                                      {readiness.warnings.map((message) => <p key={message} className="text-warning">{message}</p>)}
                                      {isAdmin && version.status === "current" && version.verificationStatus !== "verified" && readiness.eligible && (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="secondary"
                                          onClick={() => {
                                            setVerificationTarget({
                                              mpaId: selectedMpaData.id,
                                              componentId: component.id,
                                              versionId: version.id,
                                            });
                                            setVerificationNote("");
                                          }}
                                        >
                                          Verify Current Boundary
                                        </Button>
                                      )}
                                    </li>
                                  );
                                })}
                              </ol>
                            )}
                          </article>
                        );
                      })}
                    </section>
                  </>
                )}

                {isStaffOnly && (
                  <div className="space-y-2">
                    <Button
                      className="w-full"
                      onClick={handleSendUpdateRequest}
                      disabled={hasPendingRequest(selectedMpaData.id)}
                    >
                      <Send className="w-4 h-4 mr-2" />
                      Send Request to Admin
                    </Button>
                    {hasPendingRequest(selectedMpaData.id) && (
                      <p className="text-xs text-warning text-center">
                        A request for this MPA is already pending admin review.
                      </p>
                    )}
                    {selectedMpaData.status === "active" && (
                      <Button
                        variant="secondary"
                        className="w-full border-danger-line text-danger hover:bg-danger-bg"
                        onClick={handleSendDeleteRequest}
                        disabled={hasPendingRequest(selectedMpaData.id)}
                      >
                        <Trash2 className="w-4 h-4 mr-2" />
                        Request Deletion
                      </Button>
                    )}
                  </div>
                )}

                {isAdmin && (
                  <div className="space-y-2">
                    {selectedMpaData && selectedMpaData.status === "active" && (
                      <Button
                        variant="secondary"
                        className="w-full gap-2 border-warning-line text-warning hover:bg-warning-bg"
                        onClick={() => setLifecycleDialogAction("archive")}
                      >
                        Archive MPA
                      </Button>
                    )}
                    {selectedMpaData && selectedMpaData.status === "archived" && (
                      <Button
                        variant="secondary"
                        className="w-full gap-2 border-success-line text-success hover:bg-success-bg"
                        onClick={() => setLifecycleDialogAction("reactivate")}
                      >
                        Reactivate MPA
                      </Button>
                    )}
                    {selectedMpaData && selectedMpaData.status !== "archived" && (
                      <Button
                        variant="destructive"
                        className="w-full gap-2"
                        onClick={() => setLifecycleDialogAction("delete")}
                      >
                        <Trash2 className="w-4 h-4 mr-2" />
                        Delete MPA (Admin)
                      </Button>
                    )}
                  </div>
                )}

                <Separator />

                <div>
                  <p className="text-sm font-semibold mb-2">
                    Coordinates
                  </p>
                  {selectedMpaData.multiPolygonRings &&
                    selectedMpaData.multiPolygonRings.length > 1 && (
                      <p className="text-xs text-fg-secondary mb-2">
                        Multi-area MPA: {selectedMpaData.multiPolygonRings.length}{" "}
                        polygons. This list edits the first area only; map shows all.
                      </p>
                    )}

                  {editMode ? (
                    <CoordinateRows
                      rows={editCoordinateRows}
                      onRowChange={updateEditCoordinateRow}
                      onAdd={addEditCoordinateRow}
                      onRemove={removeEditCoordinateRow}
                    />
                  ) : (
                    <div className="space-y-2">
                      <div className="flex items-center gap-2">
                        <Label htmlFor="saved-coordinate-display" className="shrink-0 text-xs text-fg-secondary">Display As</Label>
                        <Select value={coordinateDisplayFormat} onValueChange={(value) => setCoordinateDisplayFormat(value as CoordinateDisplayFormat)}>
                          <SelectTrigger id="saved-coordinate-display" className="h-8 w-44"><SelectValue /></SelectTrigger>
                          <SelectContent><SelectItem value="original">Original</SelectItem>{selectedMpaData.coordinates.length > 0 && <><SelectItem value="decimal">Decimal Degrees</SelectItem><SelectItem value="dms">DMS</SelectItem><SelectItem value="ddm">DDM</SelectItem></>}{selectedMpaData.coordinateSource?.coordinateSourceType === "projected-xy" && selectedMpaData.coordinateSource.crsVerification === "verified" && selectedMpaData.coordinateSource.verification === "verified" && <SelectItem value="projected">Source CRS / Projected</SelectItem>}</SelectContent>
                        </Select>
                      </div>
                      <div className="max-h-48 space-y-2 overflow-y-auto rounded bg-surface-raised p-3 font-mono text-xs">
                        {(() => {
                          const normalized = stripClosedPolygon(selectedMpaData.coordinates);
                          const source = selectedMpaData.coordinateSource;
                          const componentSources = selectedSpatialComponents.flatMap((component) =>
                            component.coordinateSource ? [{ component, source: component.coordinateSource }] : [],
                          );
                          if (coordinateDisplayFormat === "original" && componentSources.length > 0) {
                            return componentSources.map(({ component, source: componentSource }, componentIndex) => {
                              const componentName = component.name || component.componentType || `Component ${componentIndex + 1}`;
                              return <div key={component.id} className="space-y-2">
                                <p className="font-sans font-medium">{componentName}</p>
                                {componentSource.rawCoordinateText ? <><p className="whitespace-pre-wrap font-sans">{componentSource.rawCoordinateText}</p><p className="font-sans text-warning">Unresolved — spatial source preserved but cannot yet be applied to the map.</p></> : componentSource.points.length > 0 ? componentSource.points.map((point, index) => <div key={`${component.id}-source-${index}`} className="grid grid-cols-[2rem_1fr_1fr] gap-2 items-center"><span className="text-fg-muted">{point.pointNumber ?? index + 1}.</span>{componentSource.coordinateSourceType === "projected-xy" ? <><span>Easting {point.rawX ?? point.x ?? "Not recorded"}</span><span>Northing {point.rawY ?? point.y ?? "Not recorded"}</span></> : <><span>{point.sourceLongitude || "Not recorded"}</span><span>{point.sourceLatitude || "Not recorded"}</span></>}</div>) : <p className="font-sans text-fg-secondary">No original coordinate values were recorded for this component.</p>}
                              </div>;
                            });
                          }
                          if (coordinateDisplayFormat === "original" && source?.rawCoordinateText) return <><p className="whitespace-pre-wrap font-sans">{source.rawCoordinateText}</p><p className="font-sans text-warning">Unresolved — spatial source preserved but cannot yet be applied to the map.</p></>;
                          if (coordinateDisplayFormat === "original" && source?.points.length) {
                            return source.points.map((point, index) => <div key={`source-${index}`} className="grid grid-cols-[2rem_1fr_1fr] gap-2 items-center"><span className="text-fg-muted">{point.pointNumber ?? index + 1}.</span>{source.coordinateSourceType === "projected-xy" ? <><span>Easting {point.rawX ?? point.x ?? "Not recorded"}</span><span>Northing {point.rawY ?? point.y ?? "Not recorded"}</span></> : <><span>{point.sourceLongitude || "Not recorded"}</span><span>{point.sourceLatitude || "Not recorded"}</span></>}</div>);
                          }
                          if (coordinateDisplayFormat === "original" && !normalized.length) return <p className="font-sans text-fg-secondary">{source?.verification === "unresolved" ? "Unresolved — spatial source preserved but cannot yet be applied to the map." : "No original coordinate values were recorded."}</p>;
                          if (coordinateDisplayFormat === "projected" && source?.points.length) return source.points.map((point, index) => <div key={`projected-${index}`} className="grid grid-cols-[2rem_1fr_1fr] gap-2 items-center"><span className="text-fg-muted">{point.pointNumber ?? index + 1}.</span><span>Easting {point.rawX ?? point.x}</span><span>Northing {point.rawY ?? point.y} · {source.epsgCode}</span></div>);
                          const mode = coordinateDisplayFormat === "original" ? "decimal" : coordinateDisplayFormat;
                          return normalized.map(([latitude, longitude], index) => {
                            const longitudeText = mode === "dms" ? formatDms(decimalToDms(longitude, "longitude")) : mode === "ddm" ? formatDdm(decimalToDdm(longitude, "longitude")) : String(longitude);
                            const latitudeText = mode === "dms" ? formatDms(decimalToDms(latitude, "latitude")) : mode === "ddm" ? formatDdm(decimalToDdm(latitude, "latitude")) : String(latitude);
                            return <div key={`normalized-${index}`} className="grid grid-cols-[2rem_1fr_1fr] gap-2 items-center"><span className="text-fg-muted">{index + 1}.</span><span>{longitudeText}</span><span>{latitudeText}</span></div>;
                          });
                        })()}
                      </div>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Help Card */}
          {!selectedMpaData && !recordModalOpen && (
            <Card className="border-info-line bg-info-bg">
              <CardContent className="pt-6">
                <div className="flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-info mt-0.5" />
                  <div>
                    <h4 className="font-semibold text-info">
                      How to use
                    </h4>
                    <ul className="text-sm text-info mt-2 space-y-1 list-disc list-inside">
                      <li>Click on any MPA to view details</li>
                      <li>Choose Add MPA to open the structured record form</li>
                      <li>Enter boundary points in the coordinate table</li>
                      <li>
                        Fill in the MPA information and save
                      </li>
                    </ul>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {/* MPA List */}
          <Card>
            <CardHeader>
              <CardTitle>All MPAs ({mpas.length})</CardTitle>
              <CardDescription>
                Click to view on map
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="space-y-2 max-h-96 overflow-y-auto">
                {mpas.map((mpa) => (
                  <div
                    key={mpa.id}
                    className={`rounded-lg border transition-colors ${
                      selectedMpa === mpa.id
                        ? "border-brand bg-selected"
                        : "border-line bg-surface"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedMpa(mpa.id)}
                      className={`w-full min-w-0 rounded-lg p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                        selectedMpa === mpa.id ? "hover:bg-selected" : "hover:bg-hover"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 break-words text-sm font-medium text-fg">
                          {mpa.name}
                        </div>
                        {mpa.status !== "active" && (
                          <Badge
                            variant="secondary"
                            className="shrink-0 text-xs capitalize"
                          >
                            {hasPendingRequest(mpa.id)
                              ? "pending review"
                              : mpa.status}
                          </Badge>
                        )}
                      </div>
                      <div className="mt-1 break-words text-xs text-fg-muted">
                        {Number.isFinite(mpa.area) ? `${formatArea(mpa.area)} ha` : "Calculated area unavailable"} • {mpa.barangay}
                      </div>
                    </button>
                    {isStaffOnly &&
                      mpa.status !== "active" &&
                      !hasPendingRequest(mpa.id) && (
                        <div className="px-3 pb-3">
                          <Button
                            size="sm"
                            variant="secondary"
                            className="w-full text-xs"
                            onClick={() => handleSendDraftFromList(mpa)}
                          >
                            <Send className="w-3 h-3 mr-1" />
                            Send to Admin
                          </Button>
                        </div>
                      )}
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      <DialogPresence>
        {revisionComponent && selectedMpaData && (
          <MpaBoundaryRevisionDialog
            open
            mpa={selectedMpaData}
            component={revisionComponent}
            isStaff={isStaffOnly}
            actorId={user?.id}
            role={user?.role || "staff"}
            onCancel={() => setRevisionComponent(null)}
            onSave={handleSaveBoundaryRevision}
          />
        )}
      </DialogPresence>
      <Dialog
        open={verificationTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setVerificationTarget(null);
            setVerificationNote("");
          }
        }}
      >
        <DialogContent className="max-h-[90dvh] w-[calc(100%-1rem)] max-w-lg overflow-y-auto p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle>Verify current boundary?</DialogTitle>
            <DialogDescription>
              Confirm that this exact current boundary version has been checked against its recorded source. Geometry validity alone does not establish verification.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="boundary-verification-note">Verification note (optional)</Label>
            <Textarea
              id="boundary-verification-note"
              value={verificationNote}
              onChange={(event) => setVerificationNote(event.target.value)}
              rows={4}
              placeholder="Record what source evidence was checked."
            />
          </div>
          <DialogFooter className="flex-col gap-2 sm:flex-row">
            <Button type="button" variant="secondary" onClick={() => setVerificationTarget(null)}>Cancel</Button>
            <Button type="button" onClick={handleVerifyBoundaryVersion}>Verify Boundary</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={lifecycleDialogAction !== null}
        onOpenChange={(open) => {
          if (!open) {
            setLifecycleDialogAction(null);
            setLifecycleReason("");
          }
        }}
      >
        <DialogContent className="max-h-[90dvh] w-[calc(100%-1rem)] max-w-md overflow-y-auto p-4 sm:p-6">
          <DialogHeader className="text-left">
            <DialogTitle>
              {lifecycleDialogAction === "archive"
                ? "Archive MPA?"
                : lifecycleDialogAction === "reactivate"
                  ? "Reactivate MPA?"
                  : "Permanently delete MPA?"}
            </DialogTitle>
            <DialogDescription>
              {selectedMpaData && (
                <span className="font-semibold text-foreground">{selectedMpaData.name}</span>
              )}
              {lifecycleDialogAction === "archive"
                ? " will be hidden from active public records if the backend approves this request. Its ID, spatial components, legal records, and assessment history will be preserved."
                : lifecycleDialogAction === "reactivate"
                  ? " will return to active public records using the same ID and preserved history if the backend approves this request."
                  : " will be irreversibly removed. Deletion is available only when no linked components, legal records, assessments, reports, or history depend on it."}
            </DialogDescription>
          </DialogHeader>
          {lifecycleDialogAction === "delete" && selectedMpaData && (() => {
            const check = getMpaDeletionCheck(selectedMpaData.id);
            return (
              <div className="rounded-md border border-warning-line bg-warning-bg p-3 text-sm text-warning">
                <p className="font-semibold">Permanent deletion is unavailable.</p>
                <p className="mt-2">The backend approval workflow does not support deletion. No local record will be changed.</p>
                {check.dependencies.length > 0 && (
                  <ul className="mt-2 list-disc space-y-1 pl-5">
                    {formatDeletionDependencyCounts(check.dependencies).map((dependency) => <li key={dependency}>{dependency}</li>)}
                  </ul>
                )}
              </div>
            );
          })()}
          {(lifecycleDialogAction === "archive" || lifecycleDialogAction === "reactivate") && (
            <div className="space-y-2">
              <Label htmlFor="mpa-lifecycle-request-reason">
                Request reason {lifecycleDialogAction === "archive" ? "(required)" : "(optional)"}
              </Label>
              <Textarea
                id="mpa-lifecycle-request-reason"
                value={lifecycleReason}
                onChange={(event) => setLifecycleReason(event.target.value)}
                placeholder="Explain why this MPA lifecycle change is requested."
                rows={3}
              />
            </div>
          )}
          <DialogFooter className="flex-col gap-2 sm:flex-row">
            <Button type="button" variant="secondary" onClick={() => {
              setLifecycleDialogAction(null);
              setLifecycleReason("");
            }}>Cancel</Button>
            {lifecycleDialogAction === "archive" && (
              <Button type="button" onClick={() => void handleArchiveMpa()} disabled={submittingApproval}>Submit Archive Request</Button>
            )}
            {lifecycleDialogAction === "reactivate" && (
              <Button type="button" onClick={() => void handleReactivateMpa()} disabled={submittingApproval}>Submit Reactivation Request</Button>
            )}
            {lifecycleDialogAction === "delete" && selectedMpaData && (
              <Button
                type="button"
                variant="destructive"
                disabled
              >
                Deletion Unavailable
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}