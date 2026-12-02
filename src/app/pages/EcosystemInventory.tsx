import { PageHeader } from "../components/ds/PageHeader";
import { useLoadReveal } from "../components/ds/useLoadReveal";
import { Skeleton } from "../components/ui/skeleton";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { BarChart3, CircleAlert, Map, RefreshCw, Sprout, Trees, Waves, Leaf } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import type {
  EcosystemRecord,
  EcosystemRecordKindValue,
  EcosystemRecordWriteInput,
  EcosystemType,
} from "../api/ecosystems.ts";
import { getApiErrorMessage } from "../api/errors.ts";
import { useAuth } from "../contexts/AuthContext";
import { useEcosystems } from "../contexts/EcosystemContext";
import { useMpa } from "../contexts/MpaContext";
import {
  aggregateBaselineHectares,
  ECOSYSTEM_LABELS,
  ECOSYSTEM_TYPES,
  ecosystemRecordActions,
  ecosystemRecordKindLabel,
  ecosystemVerificationLabel,
} from "../lib/ecosystemRecords";
import { formatArea } from "../lib/formatArea";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { createEcosystemRecord, unverifyEcosystemRecord, updateEcosystemRecord, verifyEcosystemRecord } from "../api/ecosystems.ts";

type EcosystemFilter = "all" | EcosystemType;
type RecordForm = {
  mpaId: string;
  ecosystemType: EcosystemType;
  areaValue: string;
  areaUnit: string;
  recordKind: EcosystemRecordKindValue;
  observationDate: string;
  status: string;
  sourceReference: string;
  notes: string;
};

const icons: Record<EcosystemType, typeof Trees> = {
  mangrove: Trees,
  seagrass: Leaf,
  "coral-reef": Waves,
};

const initialForm = (mpaId: string, record?: EcosystemRecord): RecordForm => ({
  mpaId: record?.mpaId ?? mpaId,
  ecosystemType: record?.ecosystemType ?? "mangrove",
  areaValue: record?.areaValue ?? "",
  areaUnit: record?.areaUnit ?? "hectares",
  recordKind: record ? record.recordKind : "baseline",
  observationDate: record?.observationDate ?? "",
  status: record?.status ?? "",
  sourceReference: record?.sourceReference ?? "",
  notes: record?.notes ?? "",
});

function baselineLabel(records: EcosystemRecord[], mpaId: string, type: EcosystemType) {
  const baseline = records.filter((record) =>
    record.mpaId === mpaId
    && record.ecosystemType === type
    && record.recordKind === "baseline",
  );
  if (baseline.length === 0) return "Not recorded";
  if (baseline.length > 1) return "Multiple baseline records · review";
  const record = baseline[0];
  if (record.areaValue === null) return "Area not recorded";
  return `${formatArea(Number(record.areaValue))} ${record.areaUnit}`;
}

export function EcosystemInventory() {
  const { user, isAdmin } = useAuth();
  const { activeMpas } = useMpa();
  const {
    records,
    loading,
    error,
    refreshEcosystemRecords,
  } = useEcosystems();
  const reveal = useLoadReveal(loading);
  const [search, setSearch] = useState("");
  const [mpaFilter, setMpaFilter] = useState("all");
  const [barangayFilter, setBarangayFilter] = useState("all");
  const [ecosystemFilter, setEcosystemFilter] = useState<EcosystemFilter>("all");
  const [formOpen, setFormOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<EcosystemRecord | null>(null);
  const [form, setForm] = useState<RecordForm>(() => initialForm(activeMpas[0]?.id ?? ""));
  const [saving, setSaving] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);

  const barangays = useMemo(
    () => [...new Set(activeMpas.map((mpa) => mpa.barangay).filter(Boolean))].sort(),
    [activeMpas],
  );
  const filteredMpas = useMemo(() => activeMpas.filter((mpa) => {
    const matchesSearch = `${mpa.name} ${mpa.barangay}`.toLowerCase().includes(search.toLowerCase());
    const matchesMpa = mpaFilter === "all" || mpa.id === mpaFilter;
    const matchesBarangay = barangayFilter === "all" || mpa.barangay === barangayFilter;
    const hasType = ecosystemFilter === "all" || records.some((record) =>
      record.mpaId === mpa.id && record.ecosystemType === ecosystemFilter,
    );
    return matchesSearch && matchesMpa && matchesBarangay && hasType;
  }), [activeMpas, search, mpaFilter, barangayFilter, ecosystemFilter, records]);
  const filteredMpaIds = useMemo(
    () => new Set(filteredMpas.map((mpa) => mpa.id)),
    [filteredMpas],
  );
  const filteredRecords = useMemo(() => records.filter((record) =>
    filteredMpaIds.has(record.mpaId)
    && (ecosystemFilter === "all" || record.ecosystemType === ecosystemFilter),
  ), [records, filteredMpaIds, ecosystemFilter]);
  const coverage = useMemo(
    () => aggregateBaselineHectares(records, filteredMpaIds),
    [records, filteredMpaIds],
  );
  const recordMpaIds = new Set(filteredRecords.map((record) => record.mpaId));
  const chartData = ECOSYSTEM_TYPES.map((type) => ({
    name: ECOSYSTEM_LABELS[type],
    area: coverage.totalsByType[type],
    fill: type === "mangrove" ? "#15803d" : type === "seagrass" ? "#0f766e" : "#c2410c",
  }));
  const canWrite = isAdmin && user?.role === "admin";

  const openCreate = () => {
    setEditingRecord(null);
    setForm(initialForm(activeMpas[0]?.id ?? ""));
    setWriteError(null);
    setFormOpen(true);
  };

  const openEdit = (record: EcosystemRecord) => {
    setEditingRecord(record);
    setForm(initialForm(record.mpaId, record));
    setWriteError(null);
    setFormOpen(true);
  };

  const setField = <K extends keyof RecordForm>(key: K, value: RecordForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const save = async () => {
    if (saving || !canWrite) return;
    if (!editingRecord && !form.mpaId) {
      setWriteError("Choose an active MPA.");
      return;
    }
    if (form.recordKind === "monitoring" && !form.observationDate) {
      setWriteError("Monitoring records require an observation date.");
      return;
    }
    setSaving(true);
    setWriteError(null);
    try {
      const input: EcosystemRecordWriteInput = {
        ecosystemType: form.ecosystemType,
        areaValue: form.areaValue.trim() || null,
        areaUnit: form.areaUnit.trim(),
        recordKind: form.recordKind ?? "baseline",
        observationDate: form.observationDate || null,
        status: form.status.trim() || null,
        sourceReference: form.sourceReference.trim() || null,
        notes: form.notes.trim() || null,
      };
      if (editingRecord) {
        await updateEcosystemRecord(editingRecord.id, {
          ...input,
          recordKind: form.recordKind,
        });
      } else {
        await createEcosystemRecord(form.mpaId, input);
      }
      setFormOpen(false);
      setEditingRecord(null);
      try {
        await refreshEcosystemRecords();
      } catch {
        toast.warning("The record was saved, but the latest ecosystem records could not be loaded.");
      }
    } catch (cause) {
      setWriteError(getApiErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const changeVerification = async (record: EcosystemRecord, action: "verify" | "unverify") => {
    if (verifyingId || !canWrite) return;
    setVerifyingId(record.id);
    setWriteError(null);
    try {
      await (action === "verify" ? verifyEcosystemRecord(record.id) : unverifyEcosystemRecord(record.id));
      try {
        await refreshEcosystemRecords();
      } catch {
        toast.warning("The change was saved, but the latest ecosystem records could not be loaded.");
      }
    } catch (cause) {
      setWriteError(getApiErrorMessage(cause));
    } finally {
      setVerifyingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        size="page"
        title="Ecosystem Inventory"
        description="Backend-recorded ecosystem coverage and dated monitoring observations for Puerto Princesa MPAs. Only verified records (complete, sourced, in hectares) can be released for research; verified records cannot be edited until returned to unreviewed."
        actions={(
          <>
            {/* Page-wide: reloads every ecosystem record (coverage totals, the MPA summary and the record table) */}
            <Button type="button" variant="secondary" onClick={() => void refreshEcosystemRecords()} disabled={loading}>
              <RefreshCw className={loading ? "animate-spin motion-reduce:animate-none" : ""} aria-hidden="true" />Refresh
            </Button>
            {canWrite && (
              <Button type="button" onClick={openCreate} disabled={activeMpas.length === 0}>
                Add ecosystem record
              </Button>
            )}
          </>
        )}
      />

      <Card className="border-brand bg-selected">
        <CardContent className="flex items-start gap-3 p-4 text-sm text-link">
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p>
            Baseline records describe declared MPA ecosystem coverage. Monitoring records are dated observations and are shown as history, not added to baseline totals. Legacy records without a kind remain “Unknown / legacy.”
          </p>
        </CardContent>
      </Card>
      {error && <p className="rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert">Ecosystem records could not be loaded: {error}</p>}
      {writeError && !formOpen && <p className="rounded-md border border-danger-line bg-danger-bg p-3 text-sm text-danger" role="alert">{writeError}</p>}

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-fg">Baseline coverage totals</h2>
            <p className="text-sm text-fg-muted">Unambiguous baseline records explicitly measured in hectares.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">{recordMpaIds.size} MPA{recordMpaIds.size === 1 ? "" : "s"} with records</Badge>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          {ECOSYSTEM_TYPES.map((type) => {
            const Icon = icons[type];
            return (
              <Card key={type} className="border-line">
                <CardContent className="flex items-start justify-between p-5">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{ECOSYSTEM_LABELS[type]}</p>
                    <p className="mt-2 text-3xl font-semibold text-fg">
                      {loading ? "Loading" : error ? "Unavailable" : `${formatArea(coverage.totalsByType[type])} ha`}
                    </p>
                    <p className="mt-1 text-xs text-fg-muted">Baseline only</p>
                  </div>
                  <Icon className="h-6 w-6 text-link" aria-hidden="true" />
                </CardContent>
              </Card>
            );
          })}
        </div>
        {(coverage.ambiguousMpaTypeGroups > 0 || coverage.excludedNonHectareRecords > 0) && (
          <p className="mt-3 text-sm text-warning" role="status">
            {coverage.ambiguousMpaTypeGroups > 0 && `${coverage.ambiguousMpaTypeGroups} MPA/ecosystem group(s) with multiple baseline records are excluded from totals to avoid double-counting. `}
            {coverage.excludedNonHectareRecords > 0 && `${coverage.excludedNonHectareRecords} baseline record(s) in non-hectare units are excluded from hectare totals.`}
          </p>
        )}
      </section>

      <Card>
        <CardHeader>
          <CardTitle>MPA ecosystem summary</CardTitle>
          <CardDescription>Coverage summaries use baseline records. Monitoring records remain available in the record history below.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-4">
            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search MPA or location" aria-label="Search MPA or location" />
            <Select value={mpaFilter} onValueChange={setMpaFilter}>
              <SelectTrigger aria-label="Filter by MPA"><SelectValue placeholder="All MPAs" /></SelectTrigger>
              <SelectContent><SelectItem value="all">All MPAs</SelectItem>{activeMpas.map((mpa) => <SelectItem key={mpa.id} value={mpa.id}>{mpa.name}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={barangayFilter} onValueChange={setBarangayFilter}>
              <SelectTrigger aria-label="Filter by location"><SelectValue placeholder="All locations" /></SelectTrigger>
              <SelectContent><SelectItem value="all">All locations</SelectItem>{barangays.map((barangay) => <SelectItem key={barangay} value={barangay}>{barangay}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={ecosystemFilter} onValueChange={(value) => setEcosystemFilter(value as EcosystemFilter)}>
              <SelectTrigger aria-label="Filter by ecosystem"><SelectValue placeholder="All ecosystems" /></SelectTrigger>
              <SelectContent><SelectItem value="all">All ecosystems</SelectItem>{ECOSYSTEM_TYPES.map((type) => <SelectItem key={type} value={type}>{ECOSYSTEM_LABELS[type]}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div role="region" aria-label="Ecosystem records (scrollable)" tabIndex={0} className="relative overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead><tr className="border-b text-left text-xs uppercase tracking-wide text-fg-muted">
                <th className="p-3">MPA</th><th className="p-3">Location / Area Covered</th>
                {ECOSYSTEM_TYPES.map((type) => <th key={type} className="p-3 text-right">{ECOSYSTEM_LABELS[type]} baseline</th>)}
                <th className="p-3 text-right">Records</th>
              </tr></thead>
              <tbody>{filteredMpas.map((mpa) => {
                const count = records.filter((record) => record.mpaId === mpa.id).length;
                return (
                  <tr key={mpa.id} className="border-b last:border-0 hover:bg-surface-raised">
                    <td className="p-3 font-medium text-fg">{mpa.name}</td>
                    <td className="p-3 text-fg-secondary">{mpa.barangay || "Not available"}</td>
                    {ECOSYSTEM_TYPES.map((type) => <td key={type} className="p-3 text-right">{loading ? "Loading" : error ? "Unavailable" : baselineLabel(records, mpa.id, type)}</td>)}
                    <td className="p-3 text-right">{loading || error ? "—" : count}</td>
                  </tr>
                );
              })}</tbody>
            </table>
            {!loading && filteredMpas.length === 0 && <p className="py-8 text-center text-sm text-fg-muted">No MPAs match the selected filters.</p>}
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-5 xl:grid-cols-[1fr_1.2fr]">
        <Card>
          <CardHeader><CardTitle>Baseline area by ecosystem</CardTitle><CardDescription>Hectare totals only; dated monitoring values are not accumulated here.</CardDescription></CardHeader>
          <CardContent className={reveal}>
            {loading
              ? <div role="status" aria-label="Loading ecosystem records"><Skeleton className="h-[260px] w-full" /></div>
              : error
                ? <p className="py-8 text-center text-sm text-danger" role="alert">Baseline totals are unavailable until ecosystem records can be loaded.</p>
                : <ResponsiveContainer width="100%" height={260}><BarChart data={chartData} margin={{ left: 8, right: 12 }}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="name" /><YAxis /><Tooltip formatter={(value) => [`${formatArea(Number(value))} ha`, "Baseline area"]} /><Bar dataKey="area" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Record history</CardTitle><CardDescription>Separate backend rows preserve baseline, monitoring, and legacy-unclassified records.</CardDescription></CardHeader>
          <CardContent className={`space-y-3 ${reveal}`}>
            {loading && <div className="space-y-3" role="status" aria-label="Loading ecosystem records"><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /></div>}
            {!loading && filteredRecords.length === 0 && <p className="py-5 text-sm text-fg-muted">{error ? "Records are unavailable until the backend can be reached." : "No ecosystem records are available for this filter."}</p>}
            {filteredRecords.map((record) => (
              <div key={record.id} className="flex flex-col gap-3 rounded-md border p-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-fg">{record.mpaName} · {ECOSYSTEM_LABELS[record.ecosystemType]}</span>
                    <Badge variant={record.recordKind === "baseline" ? "default" : record.recordKind === "monitoring" ? "secondary" : "outline"}>{ecosystemRecordKindLabel(record.recordKind)}</Badge>
                    <Badge variant={record.verificationStatus === "verified" ? "default" : "outline"} data-testid="ecosystem-verification-badge">{ecosystemVerificationLabel(record.verificationStatus)}</Badge>
                  </div>
                  <p className="text-sm text-fg-secondary">
                    {record.areaValue === null ? "Area not recorded" : `${formatArea(Number(record.areaValue))} ${record.areaUnit}`}
                    {record.observationDate ? ` · Observed ${record.observationDate}` : ""}
                    {record.status ? ` · ${record.status}` : ""}
                  </p>
                  {record.sourceReference && <p className="text-xs text-fg-muted">Source: {record.sourceReference}</p>}
                  {record.notes && <p className="whitespace-pre-wrap text-sm text-fg-secondary">{record.notes}</p>}
                  <p className="font-mono text-[11px] text-fg-muted">Record ID: {record.id}</p>
                </div>
                {canWrite && (() => {
                  const actions = ecosystemRecordActions(record, canWrite, Boolean(record.mpaId) && activeMpas.some((mpa) => mpa.id === record.mpaId));
                  return (
                    <div className="flex shrink-0 flex-wrap gap-2">
                      {actions.canEdit && <Button type="button" size="sm" variant="secondary" onClick={() => openEdit(record)}>Edit</Button>}
                      {actions.canVerify && <Button type="button" size="sm" variant="secondary" disabled={verifyingId !== null} onClick={() => void changeVerification(record, "verify")}>Verify</Button>}
                      {actions.canUnverify && <Button type="button" size="sm" variant="secondary" disabled={verifyingId !== null} onClick={() => void changeVerification(record, "unverify")}>Return to unreviewed</Button>}
                    </div>
                  );
                })()}
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><BarChart3 className="h-4 w-4 text-fg-secondary" />Historical ecosystem monitoring</CardTitle><CardDescription>Monitoring entries are retained as individual dated observations.</CardDescription></CardHeader>
        <CardContent>
          {filteredRecords.some((record) => record.recordKind === "monitoring")
            ? <p className="text-sm text-fg-secondary">Monitoring history contains {filteredRecords.filter((record) => record.recordKind === "monitoring").length} dated record(s). Add another observation to preserve, not replace, prior records.</p>
            : <p className="text-sm text-fg-secondary">No dated monitoring records are available for the current filter.</p>}
        </CardContent>
      </Card>

      <div className="flex justify-end"><Link to="/dashboard/map"><Button type="button" variant="secondary"><Map className="mr-2 h-4 w-4" />View MPA map</Button></Link></div>

      <Dialog open={formOpen} onOpenChange={(open) => {
        if (!open && !saving) {
          setFormOpen(false);
          setWriteError(null);
        }
      }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editingRecord ? "Edit ecosystem record" : "Add ecosystem record"}</DialogTitle>
            <DialogDescription>Changes are saved to the backend ecosystem record collection. Area units are stored exactly as entered and are not converted.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="ecosystem-mpa">MPA{!editingRecord && <span aria-hidden="true" className="ml-0.5 text-danger">*</span>}</Label>
              {editingRecord
                ? <Input id="ecosystem-mpa" value={editingRecord.mpaName} readOnly />
                : <Select value={form.mpaId} onValueChange={(value) => setField("mpaId", value)}>
                  <SelectTrigger id="ecosystem-mpa"><SelectValue placeholder="Select active MPA" /></SelectTrigger>
                  <SelectContent>{activeMpas.map((mpa) => <SelectItem key={mpa.id} value={mpa.id}>{mpa.name}</SelectItem>)}</SelectContent>
                </Select>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="ecosystem-type">Ecosystem type</Label>
              <Select value={form.ecosystemType} onValueChange={(value) => setField("ecosystemType", value as EcosystemType)}>
                <SelectTrigger id="ecosystem-type"><SelectValue /></SelectTrigger>
                <SelectContent>{ECOSYSTEM_TYPES.map((type) => <SelectItem key={type} value={type}>{ECOSYSTEM_LABELS[type]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="ecosystem-record-kind">Record kind</Label>
              <Select value={form.recordKind ?? "unknown"} onValueChange={(value) => setField("recordKind", value === "unknown" ? null : value as EcosystemRecordKindValue)}>
                <SelectTrigger id="ecosystem-record-kind"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="baseline">Baseline coverage</SelectItem>
                  <SelectItem value="monitoring">Monitoring observation</SelectItem>
                  {editingRecord && <SelectItem value="unknown">Unknown / legacy</SelectItem>}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="ecosystem-area">Area value (optional)</Label>
              <Input id="ecosystem-area" type="number" min="0" step="0.0001" value={form.areaValue} onChange={(event) => setField("areaValue", event.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ecosystem-area-unit">Area unit<span aria-hidden="true" className="ml-0.5 text-danger">*</span></Label>
              <Input id="ecosystem-area-unit" maxLength={32} required aria-required="true" value={form.areaUnit} onChange={(event) => setField("areaUnit", event.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ecosystem-observation-date">Observation date{form.recordKind === "monitoring" ? " (required for monitoring records)" : " (optional)"}</Label>
              <Input id="ecosystem-observation-date" type="date" required={form.recordKind === "monitoring"} value={form.observationDate} onChange={(event) => setField("observationDate", event.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ecosystem-status">Status (optional)</Label>
              <Input id="ecosystem-status" maxLength={32} value={form.status} onChange={(event) => setField("status", event.target.value)} />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="ecosystem-source">Source reference (optional)</Label>
              <Input id="ecosystem-source" value={form.sourceReference} onChange={(event) => setField("sourceReference", event.target.value)} />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="ecosystem-notes">Notes (optional)</Label>
              <Textarea id="ecosystem-notes" value={form.notes} onChange={(event) => setField("notes", event.target.value)} />
            </div>
          </div>
          {writeError && <p className="text-sm text-destructive" role="alert">{writeError}</p>}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setFormOpen(false)} disabled={saving}>Cancel</Button>
            <Button
              type="button"
              onClick={() => void save()}
              disabled={saving || !form.areaUnit.trim() || (form.recordKind === "monitoring" && !form.observationDate)}
            >
              {saving ? "Saving…" : editingRecord ? "Save changes" : "Add record"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
