import { useState, useEffect, useMemo, useCallback } from "react";
import { useNavigate } from "react-router";
import { area } from "@turf/turf";
import { MapView } from "../components/MapView";
import { SimpleMapView } from "../components/SimpleMapView";
import { BackendSpatialDetails } from "../components/BackendSpatialDetails";
import { BackendBoundaryDraftDialog } from "../components/BackendBoundaryDraftDialog";
import { SpatialComponentMetadataDialog } from "../components/SpatialComponentMetadataDialog";
import { formatArea } from "../lib/formatArea";
import { MPA, MpaSpatialComponent, normalizeOrdinance, type Ordinance } from "../data/mockData";
import { useAuth } from "../contexts/AuthContext";
import { logAuditEvent } from "../services/auditLogger";
import { loadSystemSettings } from "../lib/systemSettings";
import { useMpa, MpaRequestAction, MpaBoundaryRequest } from "../contexts/MpaContext";
import { useSpatial } from "../contexts/SpatialContext";
import { useApprovals } from "../contexts/ApprovalContext";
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
  Bell,
  Trash2,
  Plus,
} from "lucide-react";
import { toast } from "sonner";
import type { CoordinateSystem } from "../components/MapView";
import { decimalToDdm, decimalToDms, formatDdm, formatDms, type CoordinateDisplayFormat } from "../lib/manualCoordinates";
import { ManualMpaEntryForm } from "../components/ManualMpaEntryForm";
import { MpaMetadataDialog } from "../components/MpaMetadataDialog";
import { MpaBoundaryRevisionDialog } from "../components/MpaBoundaryRevisionDialog";
import { createBoundaryRevision } from "../lib/mpaBoundaryVersions";
import { calculateMpaSpatialComponentAreaHa, getMpaSpatialComponents } from "../lib/mpaSpatialComponents";
import { formatDeletionDependencyCounts } from "../lib/deletionDependencyChecks";
import { analyzeBoundaryVerificationReadiness } from "../lib/boundaryVerification";
import { createMpa, updateMpa, type MpaMetadataInput } from "../api/mpas.ts";
import { getApiErrorMessage } from "../api/errors.ts";
import {
  createBoundaryDraft,
  createComponent,
  mapBoundaryDetail,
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
        <Button size="sm" variant="outline" onClick={onAdd}>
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
                  <span className="text-xs font-medium text-slate-600">
                    Coordinate {index + 1}
                  </span>
                  {isPartial && !valid && (
                    <span className="text-xs text-red-600">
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
                    isPartial && !valid ? "border-red-300" : ""
                  }
                />
              </div>
              <div className="space-y-1">
                <span className="text-xs text-slate-600 invisible">
                  Latitude
                </span>
                <Input
                  placeholder="Longitude (-180 to 180)"
                  value={row.lng}
                  onChange={(e) =>
                    onRowChange(index, "lng", e.target.value)
                  }
                  className={
                    isPartial && !valid ? "border-red-300" : ""
                  }
                />
              </div>
              <Button
                size="sm"
                variant="outline"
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
      <p className="text-xs text-slate-500">
        Enter coordinates in decimal degrees. Only complete rows are
        included in the boundary preview.
      </p>
    </div>
  );
}

export function MapEditor() {
  const navigate = useNavigate();
  const { user, isStaff, isAdmin } = useAuth();
  const {
    getEditorMpas,
    publishMpa,
    getNotificationsForUser,
    markNotificationsRead,
    saveStaffDraft,
    allMpas,
    boundaryRequests,
    refreshFromStorage,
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
    componentLoading,
    componentErrors,
    componentsByMpaId,
    componentDetails,
    currentBoundaries,
    boundaryHistory,
    historyLoading,
    refreshComponents,
    refreshBoundary,
    getBoundaryHistory,
    getBoundaryDetail,
    getComponentDetail,
  } = useSpatial();

  const isStaffOnly = isStaff && !isAdmin;

  const [mpas, setMpas] = useState<MPA[]>([]);
  const [pendingDraftMpa, setPendingDraftMpa] = useState<MPA | null>(null);
  const [lifecycleDialogAction, setLifecycleDialogAction] = useState<"archive" | "delete" | "reactivate" | null>(null);
  const [lifecycleReason, setLifecycleReason] = useState("");
  const [readOnlyComponentId, setReadOnlyComponentId] = useState<string | null>(null);
  const [metadataDialogOpen, setMetadataDialogOpen] = useState(false);
  const [metadataTarget, setMetadataTarget] = useState<MPA | null>(null);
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

  useEffect(() => {
    const onStorage = () => refreshFromStorage();
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [refreshFromStorage]);

  const staffNotifs = user ? getNotificationsForUser(user.id) : [];
  const unreadCount = staffNotifs.filter((n) => !n.read).length;

  const hasPendingRequest = (mpaId: string) =>
    boundaryRequests.some(
      (r) => r.mpa.id === mpaId && r.status === "pending",
    );
  const [selectedMpa, setSelectedMpa] = useState<string | null>(
    null,
  );
  useEffect(() => {
    if (!mpaWritesEnabled && !selectedMpa && spatialMpas.length > 0) {
      const firstMpa = spatialMpas.find((mpa) => mpa.status === "active") ?? spatialMpas[0];
      setSelectedMpa(firstMpa.id);
    }
  }, [mpaWritesEnabled, selectedMpa, spatialMpas]);
  const [geometryEditMode, setGeometryEditMode] =
    useState(false);
  const [showNewMpaForm, setShowNewMpaForm] = useState(false);
  const [recordMpaBeingEdited, setRecordMpaBeingEdited] = useState<MPA | null>(null);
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
  const readOnlyMpa = spatialMpas.find((mpa) => mpa.id === selectedMpa)
    ?? spatialMpas.find((mpa) => mpa.status === "active")
    ?? spatialMpas[0];
  const selectedSpatialComponents = selectedMpaData ? getMpaSpatialComponents(selectedMpaData) : [];
  const ordinancesForReadiness = useMemo<Ordinance[]>(() => {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem("mpa_ordinances") || "[]");
      return Array.isArray(parsed) ? parsed.map(normalizeOrdinance) : [];
    } catch {
      return [];
    }
  }, [allMpas]);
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

  const calculatePolygonArea = useCallback((coords: [number, number][]): number => {
    if (coords.length < 3) return 0;

    const first = coords[0];
    const last = coords[coords.length - 1];
    const closedCoordinates = first[0] === last[0] && first[1] === last[1]
      ? coords
      : [...coords, first];
    const closed = closedCoordinates.map(
      ([lat, lng]) => [lng, lat] as [number, number],
    );
    const polygonGeoJson = {
      type: "Feature",
      geometry: {
        type: "Polygon",
        coordinates: [closed],
      },
      properties: {},
    } as const;

    return area(polygonGeoJson) / 10000;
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
    setShowNewMpaForm(true);
    setRecordMpaBeingEdited(null);
    setSelectedMpa(null);
    setNewMpaPreviewCoordinates(null);
    setEditMode(false);
    setGeometryEditMode(false);
  };

  const handleStartEditMpaRecord = (mpa: MPA) => {
    setRecordMpaBeingEdited(mpa);
    setPendingDraftMpa(null);
    setShowNewMpaForm(true);
    setNewMpaPreviewCoordinates(null);
    setEditMode(false);
    setGeometryEditMode(false);
  };

  const resetNewMpaForm = () => {
    setShowNewMpaForm(false);
    setRecordMpaBeingEdited(null);
    setNewMpaPreviewCoordinates(null);
    setPendingDraftMpa(null);
  };

  const handleSaveNewMpa = (newMpa: MPA) => {
    if (isStaffOnly) {
      saveStaffDraft(newMpa);
      setPendingDraftMpa(newMpa);
      syncEditorMpas();
      refreshFromStorage();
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
    refreshFromStorage();
    toast.success(`MPA "${newMpa.name}" published to map`, {
      description: `Area: ${formatArea(newMpa.area)} hectares`,
    });
  };

  const openSubmitDialog = (
    _mpa: MPA,
    _action: MpaRequestAction,
    _previousMpa?: MPA,
    _boundaryRevision?: MpaBoundaryRequest["boundaryRevision"],
  ) => {
    toast.error("This request cannot be submitted yet.", {
      description: "The backend approval workflow does not support local MPA drafts or locally created boundary versions. No request was created.",
    });
  };

  const handleSendNewMpaRequest = (newMpa: MPA) => {
    setPendingDraftMpa(newMpa);
    setMpas((prev) => {
      const exists = prev.some((m) => m.id === newMpa.id);
      return exists
        ? prev.map((m) => (m.id === newMpa.id ? newMpa : m))
        : [...prev, newMpa];
    });
    openSubmitDialog(newMpa, recordMpaBeingEdited ? "update" : "create", recordMpaBeingEdited || undefined);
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
      refreshFromStorage();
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
    refreshFromStorage();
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
        area: calculateMpaArea(nextCoords, nextRings),
      };
    });

    const changed = updated.find((m) => m.id === selectedMpa)!;

    if (isStaffOnly) {
      saveStaffDraft(changed);
      setMpas(updated);
      setEditMode(false);
      refreshFromStorage();
      syncEditorMpas();
      logAuditEvent({
        user: user?.email ?? 'unknown',
        role: user?.role,
        action: 'MPA Geometry Updated',
        target: changed.name,
        mpaId: changed.id,
        mpaName: changed.name,
        details: `Draft geometry updated for ${changed.name}`,
        status: 'Success',
        module: 'MPA System',
      });
      toast.success("Changes saved locally", {
        description: "Send request to admin to publish updates.",
      });
      return;
    }

    publishMpa({ ...changed, status: "active" });
    setMpas(updated);
    setEditMode(false);
    refreshFromStorage();
    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: 'MPA Geometry Updated',
      target: changed.name,
      mpaId: changed.id,
      mpaName: changed.name,
      details: `Published geometry update for ${changed.name}`,
      status: 'Success',
      module: 'MPA System',
    });
    toast.success("MPA updated and published!");
  };

  const editorLayoutClass = fullscreenMode
    ? "fixed inset-0 z-[60] bg-white p-6 overflow-y-auto"
    : "";

  const saveMpaMetadata = async (metadata: MpaMetadataInput) => {
    const saved = metadataTarget
      ? await updateMpa(metadataTarget.id, metadata)
      : await createMpa(metadata);
    const refreshed = await refreshMpas();
    setSelectedMpa(saved.id);
    setReadOnlyComponentId(null);
    setMetadataDialogOpen(false);
    if (refreshed) {
      toast.success(metadataTarget ? "MPA metadata updated." : "MPA record created.");
    } else {
      toast.error("The MPA was saved, but the list could not be refreshed. Use Retry to reload the latest data.");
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
    let saved: SpatialComponentDetailDto;
    if (componentDialogTarget) {
      saved = await updateComponent(componentDialogTarget.id, input);
    } else {
      if (!isSpatialComponentCreateInput(input)) {
        throw new Error("Component creation requires a name, type, and display order.");
      }
      saved = await createComponent(readOnlyMpa.id, input);
    }
    const refreshed = await refreshComponents(readOnlyMpa.id);
    setReadOnlyComponentId(saved.component_id);
    setComponentDialogOpen(false);
    if (refreshed && componentDialogTarget) {
      try {
        await getComponentDetail(saved.component_id);
      } catch (error) {
        toast.error(`Component saved, but its detail could not be refreshed: ${getApiErrorMessage(error)}`);
        return;
      }
    }
    if (refreshed) {
      toast.success(componentDialogTarget ? "Component metadata updated." : "Spatial component created.");
    } else {
      toast.error("Component saved, but the component list could not be refreshed. Retry the component read.");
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
      toast.error(`Draft saved, but boundary history could not be refreshed: ${getApiErrorMessage(error)}`);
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
      toast.error(`Request submitted, but spatial data could not be refreshed: ${getApiErrorMessage(error)}`);
    }
    setBoundaryDraftVersion(null);
    toast.success("Boundary revision submitted to the backend approval queue.");
  };

  const handleBoundaryDraftDialogChange = (open: boolean) => {
    setBoundaryDraftDialogOpen(open);
    if (!open) {
      setBoundaryDraftComponent(null);
      setBoundaryDraftVersion(null);
    }
  };

  if (!mpaWritesEnabled) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-slate-950">Spatial data</h1>
            <p className="mt-1 text-sm text-slate-600">Backend component and boundary data; Admin metadata and Admin/Staff boundary drafts are enabled.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {isAdmin && (
              <Button onClick={() => {
                setMetadataTarget(null);
                setMetadataDialogOpen(true);
              }}>
                <Plus className="mr-2 size-4" />
                Add MPA Record
              </Button>
            )}
            <Button variant="outline" onClick={() => navigate("/dashboard/map")}>Return to MPA map</Button>
          </div>
        </div>
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950" role="status">
          Admins can edit MPA and component metadata. Admins and Staff can save boundary drafts and submit them for approval; only the existing approval workflow can promote a revision to current. Current geometry and history below are backend-backed; local geometry is not used.
        </div>
        {spatialMpas.length === 0 ? (
          <Card>
            <CardContent className="p-5 text-sm text-slate-600">
              {allMpas.length === 0
                ? "No MPA records are currently available from the management service."
                : "Loading backend spatial components…"}
            </CardContent>
          </Card>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <Label htmlFor="backend-mpa-select">MPA</Label>
              <Select value={readOnlyMpa?.id ?? ""} onValueChange={(id) => {
                setSelectedMpa(id);
                setReadOnlyComponentId(null);
              }}>
                <SelectTrigger id="backend-mpa-select" className="w-full max-w-md">
                  <SelectValue placeholder="Select an MPA" />
                </SelectTrigger>
                <SelectContent>
                  {spatialMpas.map((mpa) => (
                    <SelectItem key={mpa.id} value={mpa.id}>{mpa.name} · {mpa.status}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {readOnlyMpa && <Badge variant="outline">Backend ID: {readOnlyMpa.id}</Badge>}
              {isAdmin && readOnlyMpa && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={readOnlyMpa.archived || readOnlyMpa.status === "archived"}
                  title={readOnlyMpa.archived || readOnlyMpa.status === "archived"
                    ? "Reactivate this MPA through its lifecycle workflow before editing metadata."
                    : undefined}
                  onClick={() => {
                    setMetadataTarget(readOnlyMpa);
                    setMetadataDialogOpen(true);
                  }}
                >
                  Edit metadata
                </Button>
              )}
              {isAdmin && readOnlyMpa && (readOnlyMpa.archived || readOnlyMpa.status === "archived") && (
                <span className="text-sm text-slate-600">
                  Reactivate through the lifecycle workflow before editing metadata.
                </span>
              )}
              {isAdmin && readOnlyMpa && !readOnlyMpa.archived && readOnlyMpa.status === "active" && (
                <Button type="button" onClick={openNewComponentDialog}>
                  <Plus className="mr-2 size-4" />
                  Add component
                </Button>
              )}
              {isAdmin && readOnlyMpa && (readOnlyMpa.archived || readOnlyMpa.status !== "active") && (
                <span className="text-sm text-slate-600">
                  Components can only be created or edited on an active MPA.
                </span>
              )}
            </div>
            {readOnlyMpa && (
              <div className="grid gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(340px,0.7fr)]">
                <Card className="h-[min(70vh,720px)] min-h-[420px]">
                  <CardContent className="map-light-surface h-full p-0">
                    <SimpleMapView
                      mpas={readOnlyMpa.status === "active" ? [readOnlyMpa] : []}
                      selectedMpaId={readOnlyMpa.id}
                      selectedComponentId={readOnlyComponentId}
                      focusMpaId={readOnlyMpa.id}
                      onComponentSelect={(_mpa, componentId) => setReadOnlyComponentId(componentId)}
                      hideLegend
                      usePublicGeometryEligibility={false}
                    />
                  </CardContent>
                </Card>
                <div className="space-y-3">
                  {readOnlyMpa.status !== "active" && (
                    <p className="rounded border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700" role="status">
                      This MPA is {readOnlyMpa.status}; its components and boundary history remain readable, but it is excluded from the active operational map.
                    </p>
                  )}
                  {componentLoading[readOnlyMpa.id] && (
                    <p className="text-sm text-slate-500" role="status">Loading backend components…</p>
                  )}
                  {componentErrors[readOnlyMpa.id] && (
                    <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900" role="alert">
                      Components unavailable: {componentErrors[readOnlyMpa.id]}
                    </div>
                  )}
                  <BackendSpatialDetails
                    mpa={readOnlyMpa}
                    selectedComponentId={readOnlyComponentId}
                    onComponentSelect={setReadOnlyComponentId}
                    onEditDraft={(versionId) => {
                      const component = componentsByMpaId[readOnlyMpa.id]?.find(
                        (item) => item.id === readOnlyComponentId,
                      );
                      if (component) void openBoundaryDraft(component, versionId);
                    }}
                  />
                  {readOnlyMpa.status === "active"
                    && !readOnlyMpa.archived
                    && (isAdmin || isStaff)
                    && readOnlyComponentId
                    && (() => {
                      const selectedComponent = componentsByMpaId[readOnlyMpa.id]?.find(
                        (component) => component.id === readOnlyComponentId,
                      );
                      if (!selectedComponent || selectedComponent.status !== "active") return null;
                      const history = boundaryHistory[selectedComponent.id];
                      const hasPending = history?.some((version) => version.status === "pending") ?? false;
                      return (
                        <div className="space-y-2 rounded-md border border-slate-200 p-3">
                          <h3 className="text-sm font-semibold">Boundary revision</h3>
                          <p className="text-xs text-slate-600">
                            Create a persisted draft without changing current geometry. Submission creates a typed backend approval request.
                          </p>
                          {hasPending && (
                            <p className="text-xs text-amber-800" role="status">
                              A boundary revision is already pending for this component.
                            </p>
                          )}
                          <Button
                            type="button"
                            variant="outline"
                            disabled={!history || historyLoading[selectedComponent.id] || hasPending}
                            onClick={() => void openBoundaryDraft(selectedComponent)}
                          >
                            {currentBoundaries[selectedComponent.id]
                              ? "Propose boundary revision"
                              : "Create initial boundary draft"}
                          </Button>
                        </div>
                      );
                    })()}
                  {readOnlyMpa.status === "active" && !readOnlyMpa.archived && isAdmin && (
                    <div className="space-y-2 rounded-md border border-slate-200 p-3">
                      <h3 className="text-sm font-semibold">Component metadata</h3>
                      {componentLoading[readOnlyMpa.id] && (
                        <p className="text-xs text-slate-500" role="status">Loading components…</p>
                      )}
                      {componentErrors[readOnlyMpa.id] && (
                        <p className="text-xs text-red-700" role="alert">
                          Component data unavailable: {componentErrors[readOnlyMpa.id]}
                        </p>
                      )}
                      {!componentLoading[readOnlyMpa.id] && !componentErrors[readOnlyMpa.id] && (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm text-slate-700">
                            {componentsByMpaId[readOnlyMpa.id]?.length ?? 0} backend component(s)
                          </span>
                          {readOnlyComponentId && (() => {
                            const selectedComponent = componentsByMpaId[readOnlyMpa.id]?.find(
                              (component) => component.id === readOnlyComponentId,
                            );
                            if (!selectedComponent) return null;
                            if (selectedComponent.status !== "active") {
                              return <span className="text-sm text-slate-600">Retired components are read-only.</span>;
                            }
                            return (
                              <Button
                                type="button"
                                variant="outline"
                                onClick={() => void openEditComponentDialog(selectedComponent)}
                              >
                                Edit selected component
                              </Button>
                            );
                          })()}
                        </div>
                      )}
                    </div>
                  )}
                  {!isAdmin && (
                    <p className="rounded border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                      Component creation and metadata editing are Admin-only. Staff lifecycle requests remain available through their existing approval workflow.
                    </p>
                  )}
                </div>
              </div>
            )}
          </>
        )}
        <MpaMetadataDialog
          open={metadataDialogOpen}
          existingMpa={metadataTarget}
          onOpenChange={setMetadataDialogOpen}
          onSave={saveMpaMetadata}
        />
        {readOnlyMpa && (
          <SpatialComponentMetadataDialog
            open={componentDialogOpen}
            mpa={readOnlyMpa}
            components={componentsByMpaId[readOnlyMpa.id] ?? []}
            component={componentDialogTarget}
            componentDetail={componentDialogDetail}
            onOpenChange={setComponentDialogOpen}
            onSave={saveComponentMetadata}
          />
        )}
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
            onDraftSaved={setBoundaryDraftVersion}
          />
        )}
      </div>
    );
  }

  return (
    <div className={`space-y-6 ${editorLayoutClass}`}>
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-3xl font-bold text-gray-900">
            Interactive Map Editor
          </h2>
          <p className="text-gray-600 mt-1">
            {isStaffOnly
              ? "Create and edit boundaries, then send requests for admin approval"
              : "Visualize, create, and edit MPA boundaries"}
          </p>
        </div>
        <div className="flex gap-2 sticky top-2 z-[70]">
          <Button variant="outline" onClick={() => navigate("/dashboard/map")}>View Map</Button>
          <Button
            variant={fullscreenMode ? "default" : "outline"}
            onClick={() => setFullscreenMode((prev) => !prev)}
            className={fullscreenMode ? "bg-blue-600 hover:bg-blue-700 text-white" : ""}
          >
            {fullscreenMode ? (
              <Minimize2 className="w-4 h-4 mr-2" />
            ) : (
              <Maximize2 className="w-4 h-4 mr-2" />
            )}
            {fullscreenMode ? "Exit Full Screen" : "Full Screen"}
          </Button>
          {!showNewMpaForm && (
            <Button
              onClick={handleStartNewMpa}
              className="rounded-sm bg-blue-700 text-white hover:bg-blue-800"
            >
              <Plus className="mr-2 size-4" />
              Add MPA Record
            </Button>
          )}
        </div>
      </div>

      {isStaffOnly && unreadCount > 0 && user && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-green-200 bg-green-50 px-4 py-3">
          <div className="flex items-center gap-2 text-green-800 text-sm">
            <Bell className="w-4 h-4" />
            <span>
              {staffNotifs
                .filter((n) => !n.read)
                .map((n) => n.message)
                .join(" ")}
            </span>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="border-green-300 text-green-800"
            onClick={() => markNotificationsRead(user.id)}
          >
            Dismiss
          </Button>
        </div>
      )}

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
                  showNewMpaForm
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
                        area: calculateMpaArea(coords, nextRings),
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
          {showNewMpaForm && (
            <ManualMpaEntryForm
              key={recordMpaBeingEdited?.id || pendingDraftMpa?.id || "create-mpa-record"}
              mode={recordMpaBeingEdited ? "edit" : "create"}
              existingMpa={recordMpaBeingEdited || undefined}
              isStaff={isStaffOnly}
              role={user?.role || "staff"}
              actorId={user?.id}
              draftId={pendingDraftMpa?.id}
              calculateArea={calculatePolygonArea}
              onPreviewChange={setNewMpaPreviewCoordinates}
              onSaveDraft={handleSaveNewMpa}
              onSaveMpa={handleSaveNewMpa}
              onSubmitForApproval={handleSendNewMpaRequest}
              onCancel={resetNewMpaForm}
            />
          )}

          {/* Selected MPA Details */}
          {selectedMpaData && !showNewMpaForm && (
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
                    <p className="text-xs font-normal text-slate-500">Spatial area: {selectedMpaData.subareaName}</p>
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
                      className="bg-indigo-600 hover:bg-indigo-700 text-white"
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
                        className="bg-blue-600 hover:bg-blue-700 text-white"
                      >
                        Edit Record
                      </Button>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          onClick={handleUpdateMpa}
                          className="bg-blue-600 hover:bg-blue-700 text-white"
                        >
                          Save
                        </Button>

                        <Button
                          size="sm"
                          variant="outline"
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
                  <p className="text-sm text-gray-600">Type</p>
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
                  <p className="text-sm text-gray-600">
                    Barangay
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
                  <p className="text-sm text-gray-600">Area</p>
                  <p className="font-medium">
                    {editMode || geometryEditMode
                      ? editMpaArea > 0
                        ? `${formatArea(editMpaArea)} hectares`
                        : "Incomplete polygon"
                      : Number.isFinite(selectedMpaData.area)
                        ? `${formatArea(selectedMpaData.area)} hectares`
                        : "Calculated area unavailable"}
                  </p>
                </div>
                <div>
                  <p className="text-sm text-gray-600">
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
                  <p className="text-sm text-gray-600">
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
                      <span className="text-sm text-gray-600">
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
                      <span className="text-sm text-gray-600">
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
                      <span className="text-sm text-gray-600">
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
                        <p className="text-xs text-slate-500">Maps use each component's current version only. Legacy geometry is represented as an implicit current version until saved.</p>
                      </div>
                      {selectedSpatialComponents.map((component) => {
                        const versions = [...(component.boundaryVersions || [])]
                          .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
                        const hasPendingRevision = versions.some((version) => version.status === "pending");
                        return (
                          <article key={component.id} className="space-y-2 rounded border border-slate-200 p-3">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <p className="text-sm font-medium">{component.name || "Unlabeled legacy component"}</p>
                                {component.componentType && <p className="text-xs text-slate-500">{component.componentType}</p>}
                              </div>
                              {(isAdmin || isStaffOnly) && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={isStaffOnly || hasPendingRequest(selectedMpaData.id) || hasPendingRevision}
                                  onClick={() => setRevisionComponent(component)}
                                >
                                  Revise Boundary
                                </Button>
                              )}
                            </div>
                            {isStaffOnly && <p className="text-xs text-amber-800">Boundary approval submission is unavailable until boundary versions can be persisted through the backend.</p>}
                            {versions.length === 0 ? (
                              <div className="space-y-1">
                                <p className="text-xs text-slate-600">Current · Verification status unavailable for legacy geometry · {formatArea(calculateMpaSpatialComponentAreaHa(component) || 0)} ha · history will be initialized when this record is revised.</p>
                                {isAdmin && <p className="text-xs text-slate-500">A legacy boundary must first be saved as an explicit version before it can enter verification review.</p>}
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
                                    ? "Pending verification"
                                    : version.verificationStatus === null
                                      ? "Verification unknown"
                                      : version.verificationStatus || "Unverified";
                                  const sourceOrdinance = ordinancesForReadiness.find((item) => item.id === version.sourceOrdinanceId);
                                  return (
                                    <li key={version.id} className="space-y-1 rounded bg-slate-50 p-2 text-xs text-slate-700">
                                      <p>
                                        <span className="font-semibold capitalize">{version.status}</span>
                                        {" · Verification: "}<span className="font-semibold capitalize">{verificationLabel}</span>
                                        {" · Geometry: "}<span className="font-semibold">{readiness.geometryStatus === "valid" ? "Valid" : readiness.geometryStatus === "invalid" ? "Invalid" : "Unavailable"}</span>
                                      </p>
                                      {version.sourceOrdinanceId && <p>Source: {sourceOrdinance ? `${sourceOrdinance.number} — ${sourceOrdinance.title}${sourceOrdinance.isRetired ? " (Retired)" : ""}` : `Unresolved ordinance ID ${version.sourceOrdinanceId}`}</p>}
                                      {version.effectiveDate && <p>Effective: {version.effectiveDate}</p>}
                                      {version.calculatedAreaHa !== undefined && <p>Calculated area: {formatArea(version.calculatedAreaHa)} ha</p>}
                                      {version.sourceChecked !== undefined && (
                                        <p>
                                          Authoritative source checked: {version.sourceChecked === null ? "Unknown" : version.sourceChecked ? "Yes" : "No"}
                                        </p>
                                      )}
                                      {version.verificationReviewedByName && <p>Reviewed by {version.verificationReviewedByName}{version.verificationReviewedAt ? ` · ${new Date(version.verificationReviewedAt).toLocaleString()}` : ""}</p>}
                                      {version.verificationNote && <p className="break-words">Review note: {version.verificationNote}</p>}
                                      {readiness.blockingReasons.map((message) => <p key={message} className="text-red-700">{message}</p>)}
                                      {readiness.warnings.map((message) => <p key={message} className="text-amber-800">{message}</p>)}
                                      {isAdmin && version.status === "current" && version.verificationStatus !== "verified" && readiness.eligible && (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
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
                      className="w-full bg-gradient-to-r from-blue-600 to-teal-600"
                      onClick={handleSendUpdateRequest}
                      disabled={hasPendingRequest(selectedMpaData.id)}
                    >
                      <Send className="w-4 h-4 mr-2" />
                      Send Request to Admin
                    </Button>
                    {hasPendingRequest(selectedMpaData.id) && (
                      <p className="text-xs text-amber-700 text-center">
                        A request for this MPA is already pending admin review.
                      </p>
                    )}
                    {selectedMpaData.status === "active" && (
                      <Button
                        variant="outline"
                        className="w-full border-red-300 text-red-700 hover:bg-red-50"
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
                        variant="outline"
                        className="w-full gap-2 border-amber-300 text-amber-800 hover:bg-amber-50"
                        onClick={() => setLifecycleDialogAction("archive")}
                      >
                        Archive MPA
                      </Button>
                    )}
                    {selectedMpaData && selectedMpaData.status === "archived" && (
                      <Button
                        variant="outline"
                        className="w-full gap-2 border-emerald-300 text-emerald-800 hover:bg-emerald-50"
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
                      <p className="text-xs text-gray-600 mb-2">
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
                        <Label htmlFor="saved-coordinate-display" className="shrink-0 text-xs text-slate-600">Display As</Label>
                        <Select value={coordinateDisplayFormat} onValueChange={(value) => setCoordinateDisplayFormat(value as CoordinateDisplayFormat)}>
                          <SelectTrigger id="saved-coordinate-display" className="h-8 w-44"><SelectValue /></SelectTrigger>
                          <SelectContent><SelectItem value="original">Original</SelectItem>{selectedMpaData.coordinates.length > 0 && <><SelectItem value="decimal">Decimal Degrees</SelectItem><SelectItem value="dms">DMS</SelectItem><SelectItem value="ddm">DDM</SelectItem></>}{selectedMpaData.coordinateSource?.coordinateSourceType === "projected-xy" && selectedMpaData.coordinateSource.crsVerification === "verified" && selectedMpaData.coordinateSource.verification === "verified" && <SelectItem value="projected">Source CRS / Projected</SelectItem>}</SelectContent>
                        </Select>
                      </div>
                      <div className="max-h-48 space-y-2 overflow-y-auto rounded bg-gray-50 p-3 font-mono text-xs">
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
                                {componentSource.rawCoordinateText ? <><p className="whitespace-pre-wrap font-sans">{componentSource.rawCoordinateText}</p><p className="font-sans text-amber-800">Unresolved — spatial source preserved but cannot yet be applied to the map.</p></> : componentSource.points.length > 0 ? componentSource.points.map((point, index) => <div key={`${component.id}-source-${index}`} className="grid grid-cols-[2rem_1fr_1fr] gap-2 items-center"><span className="text-gray-500">{point.pointNumber ?? index + 1}.</span>{componentSource.coordinateSourceType === "projected-xy" ? <><span>Easting {point.rawX ?? point.x ?? "Not recorded"}</span><span>Northing {point.rawY ?? point.y ?? "Not recorded"}</span></> : <><span>{point.sourceLongitude || "Not recorded"}</span><span>{point.sourceLatitude || "Not recorded"}</span></>}</div>) : <p className="font-sans text-slate-600">No original coordinate values were recorded for this component.</p>}
                              </div>;
                            });
                          }
                          if (coordinateDisplayFormat === "original" && source?.rawCoordinateText) return <><p className="whitespace-pre-wrap font-sans">{source.rawCoordinateText}</p><p className="font-sans text-amber-800">Unresolved — spatial source preserved but cannot yet be applied to the map.</p></>;
                          if (coordinateDisplayFormat === "original" && source?.points.length) {
                            return source.points.map((point, index) => <div key={`source-${index}`} className="grid grid-cols-[2rem_1fr_1fr] gap-2 items-center"><span className="text-gray-500">{point.pointNumber ?? index + 1}.</span>{source.coordinateSourceType === "projected-xy" ? <><span>Easting {point.rawX ?? point.x ?? "Not recorded"}</span><span>Northing {point.rawY ?? point.y ?? "Not recorded"}</span></> : <><span>{point.sourceLongitude || "Not recorded"}</span><span>{point.sourceLatitude || "Not recorded"}</span></>}</div>);
                          }
                          if (coordinateDisplayFormat === "original" && !normalized.length) return <p className="font-sans text-slate-600">{source?.verification === "unresolved" ? "Unresolved — spatial source preserved but cannot yet be applied to the map." : "No original coordinate values were recorded."}</p>;
                          if (coordinateDisplayFormat === "projected" && source?.points.length) return source.points.map((point, index) => <div key={`projected-${index}`} className="grid grid-cols-[2rem_1fr_1fr] gap-2 items-center"><span className="text-gray-500">{point.pointNumber ?? index + 1}.</span><span>Easting {point.rawX ?? point.x}</span><span>Northing {point.rawY ?? point.y} · {source.epsgCode}</span></div>);
                          const mode = coordinateDisplayFormat === "original" ? "decimal" : coordinateDisplayFormat;
                          return normalized.map(([latitude, longitude], index) => {
                            const longitudeText = mode === "dms" ? formatDms(decimalToDms(longitude, "longitude")) : mode === "ddm" ? formatDdm(decimalToDdm(longitude, "longitude")) : String(longitude);
                            const latitudeText = mode === "dms" ? formatDms(decimalToDms(latitude, "latitude")) : mode === "ddm" ? formatDdm(decimalToDdm(latitude, "latitude")) : String(latitude);
                            return <div key={`normalized-${index}`} className="grid grid-cols-[2rem_1fr_1fr] gap-2 items-center"><span className="text-gray-500">{index + 1}.</span><span>{longitudeText}</span><span>{latitudeText}</span></div>;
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
          {!selectedMpaData && !showNewMpaForm && (
            <Card className="border-blue-200 bg-blue-50">
              <CardContent className="pt-6">
                <div className="flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-blue-600 mt-0.5" />
                  <div>
                    <h4 className="font-semibold text-blue-900">
                      How to use
                    </h4>
                    <ul className="text-sm text-blue-800 mt-2 space-y-1 list-disc list-inside">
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
                        ? "border-sky-500 bg-sky-950/70"
                        : "border-slate-700 bg-slate-900"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedMpa(mpa.id)}
                      className={`w-full min-w-0 rounded-lg p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                        selectedMpa === mpa.id ? "hover:bg-sky-900/70" : "hover:bg-slate-800"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 break-words text-sm font-medium text-slate-100">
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
                      <div className="mt-1 break-words text-xs text-slate-400">
                        {Number.isFinite(mpa.area) ? `${formatArea(mpa.area)} ha` : "Calculated area unavailable"} • {mpa.barangay}
                      </div>
                    </button>
                    {isStaffOnly &&
                      mpa.status !== "active" &&
                      !hasPendingRequest(mpa.id) && (
                        <div className="px-3 pb-3">
                          <Button
                            size="sm"
                            variant="outline"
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

      {revisionComponent && selectedMpaData && (
        <MpaBoundaryRevisionDialog
          open
          mpa={selectedMpaData}
          component={revisionComponent}
          isStaff={isStaffOnly}
          actorId={user?.id}
          role={user?.role || "staff"}
          calculateArea={calculatePolygonArea}
          onCancel={() => setRevisionComponent(null)}
          onSave={handleSaveBoundaryRevision}
        />
      )}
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
            <Button type="button" variant="outline" onClick={() => setVerificationTarget(null)}>Cancel</Button>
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
              <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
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
            <Button type="button" variant="outline" onClick={() => {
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