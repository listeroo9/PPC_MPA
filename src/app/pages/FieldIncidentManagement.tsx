import { useCallback, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { CheckCircle2, Plus, RefreshCw, Search, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "../contexts/AuthContext";
import { approveFieldIncident, changeFieldIncidentStatus, getFieldIncident, listFieldIncidents, returnFieldIncident, type FieldIncident, type IncidentReviewStatus, type IncidentStatus } from "../api/incidents";
import { getApiErrorMessage } from "../api/errors.ts";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Textarea } from "../components/ui/textarea";
import { ListPagination } from "../components/ListPagination";
import { useMpa } from "../contexts/MpaContext";

const staffTransitions: Record<Exclude<IncidentStatus, "Archived">, IncidentStatus[]> = {
  Open: ["Investigating"],
  Investigating: ["Open", "Resolved"],
  Resolved: ["Investigating", "Open"],
};

const statusClass: Record<IncidentStatus, string> = {
  Open: "bg-blue-100 text-blue-800",
  Investigating: "bg-indigo-100 text-indigo-800",
  Resolved: "bg-emerald-100 text-emerald-800",
  Archived: "bg-slate-200 text-slate-700",
};

function formatDate(value: string | null): string {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function transitionOptions(incident: FieldIncident, isAdmin: boolean): IncidentStatus[] {
  if (incident.reviewStatus !== "approved" || incident.status === "Archived") return [];
  const options = staffTransitions[incident.status as Exclude<IncidentStatus, "Archived">] || [];
  return isAdmin ? [...options, "Archived"] : options;
}

export default function FieldIncidentManagement() {
  const { user } = useAuth();
  const { allMpas } = useMpa();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [incidents, setIncidents] = useState<FieldIncident[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | IncidentStatus>("all");
  const [reviewStatusFilter, setReviewStatusFilter] = useState<"all" | IncidentReviewStatus>("all");
  const [mpaFilter, setMpaFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [count, setCount] = useState(0);
  const [hasPrevious, setHasPrevious] = useState(false);
  const [hasNext, setHasNext] = useState(false);
  const pageSize = 25;
  const [selected, setSelected] = useState<FieldIncident | null>(null);
  const [feedback, setFeedback] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const reload = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const results = await listFieldIncidents({
        page,
        pageSize,
        search,
        status: statusFilter === "all" ? undefined : statusFilter,
        reviewStatus: reviewStatusFilter === "all" ? undefined : reviewStatusFilter,
        mpaId: mpaFilter === "all" ? undefined : mpaFilter,
        signal,
      });
      if (!signal?.aborted) {
        setIncidents(results.results);
        setCount(results.count);
        setHasPrevious(results.previous !== null);
        setHasNext(results.next !== null);
      }
    } catch (loadError) {
      if (!signal?.aborted) {
        setIncidents([]);
        setCount(0);
        setHasPrevious(false);
        setHasNext(false);
        setError(getApiErrorMessage(loadError));
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [mpaFilter, page, pageSize, reviewStatusFilter, search, statusFilter]);

  useEffect(() => {
    const controller = new AbortController();
    void reload(controller.signal);
    return () => controller.abort();
  }, [reload]);

  useEffect(() => {
    const incidentId = searchParams.get("incidentId");
    if (!incidentId || loading) return;
    const incident = incidents.find((item) => item.id === incidentId);
    if (incident) {
      setSelected(incident);
      setFeedback("");
      setSearchParams({}, { replace: true });
      return;
    }
    const controller = new AbortController();
    getFieldIncident(incidentId, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setSelected(result);
      setFeedback("");
      setSearchParams({}, { replace: true });
    }).catch((loadError: unknown) => {
      if (!controller.signal.aborted) toast.error(`Unable to open the incident: ${getApiErrorMessage(loadError)}`);
    });
    return () => controller.abort();
  }, [incidents, loading, searchParams, setSearchParams]);

  const updateSelected = (updated: FieldIncident) => {
    setIncidents((current) => current.map((item) => item.id === updated.id ? updated : item));
    setSelected(updated);
  };

  const handleApprove = async () => {
    if (!selected) return;
    setWorking(true);
    try {
      updateSelected(await approveFieldIncident(selected.id));
      toast.success("Incident approved and opened for operations.");
    } catch (actionError) {
      toast.error(getApiErrorMessage(actionError));
    } finally {
      setWorking(false);
    }
  };

  const handleReturn = async () => {
    if (!selected || !feedback.trim()) {
      toast.error("Provide feedback before returning the report.");
      return;
    }
    setWorking(true);
    try {
      updateSelected(await returnFieldIncident(selected.id, feedback));
      setFeedback("");
      toast.success("Incident report returned to Staff.");
    } catch (actionError) {
      toast.error(getApiErrorMessage(actionError));
    } finally {
      setWorking(false);
    }
  };

  const handleStatusChange = async (status: IncidentStatus) => {
    if (!selected) return;
    setWorking(true);
    try {
      updateSelected(await changeFieldIncidentStatus(selected.id, status));
      toast.success(`Operational status changed to ${status}.`);
    } catch (actionError) {
      toast.error(getApiErrorMessage(actionError));
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-4 md:p-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div><h1 className="text-3xl font-bold text-slate-950">Field Incident Management</h1><p className="mt-1 text-slate-600">Review incident reports and track approved operational incidents.</p></div>
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={() => void reload()} disabled={loading}><RefreshCw className="mr-2 h-4 w-4" />Refresh</Button>
          {user?.role === "staff" && <Button type="button" onClick={() => navigate("/dashboard/field-incident-log")}><Plus className="mr-2 h-4 w-4" />New report</Button>}
        </div>
      </header>

      <div className="grid gap-3 sm:grid-cols-4">
        {[
          ["Reports matching filters", count],
          ["Pending review on this page", incidents.filter((incident) => incident.reviewStatus === "pending_review").length],
          ["Open / investigating on this page", incidents.filter((incident) => incident.reviewStatus === "approved" && ["Open", "Investigating"].includes(incident.status)).length],
          ["High priority on this page", incidents.filter((incident) => incident.reviewStatus === "approved" && ["HIGH", "CRITICAL"].includes(incident.priority || "")).length],
        ].map(([label, value]) => <Card key={String(label)}><CardHeader className="pb-2"><CardDescription>{label}</CardDescription><CardTitle className="text-2xl">{value}</CardTitle></CardHeader></Card>)}
      </div>

      <Card>
        <CardHeader><CardTitle>Incident reports</CardTitle><CardDescription>{user?.role === "admin" ? "All reports and operational incidents." : "Your reports and approved operational incidents."}</CardDescription></CardHeader>
        <CardContent>
          <div className="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex gap-2"><Search className="mt-2 h-4 w-4 shrink-0 text-slate-400" /><Input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Search reports" aria-label="Search incidents" /></div>
            <select aria-label="Filter incident status" value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value as "all" | IncidentStatus); setPage(1); }} className="h-10 rounded-md border border-slate-200 bg-white px-3 text-sm">
              <option value="all">All operational statuses</option>
              {(["Open", "Investigating", "Resolved", "Archived"] as const).map((status) => <option key={status} value={status}>{status}</option>)}
            </select>
            <select aria-label="Filter review status" value={reviewStatusFilter} onChange={(event) => { setReviewStatusFilter(event.target.value as "all" | IncidentReviewStatus); setPage(1); }} className="h-10 rounded-md border border-slate-200 bg-white px-3 text-sm">
              <option value="all">All review statuses</option>
              {(["draft", "pending_review", "approved", "returned"] as const).map((status) => <option key={status} value={status}>{status.replace("_", " ")}</option>)}
            </select>
            <select aria-label="Filter MPA" value={mpaFilter} onChange={(event) => { setMpaFilter(event.target.value); setPage(1); }} className="h-10 rounded-md border border-slate-200 bg-white px-3 text-sm">
              <option value="all">All MPAs</option>
              {allMpas.map((mpa) => <option key={mpa.id} value={mpa.id}>{mpa.name}</option>)}
            </select>
          </div>
          {loading && <p className="py-6 text-sm text-slate-500" role="status">Loading incident records…</p>}
          {error && <div className="rounded-md border border-red-300 bg-red-50 p-4 text-sm text-red-900" role="alert">Unable to load incidents: {error}</div>}
          {!loading && !error && incidents.length === 0 && <p className="py-6 text-sm text-slate-500">No incidents match this view.</p>}
          {!loading && !error && incidents.length > 0 && <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] text-left text-sm">
              <thead><tr className="border-b text-xs uppercase text-slate-500"><th className="p-3">Violation</th><th className="p-3">MPA</th><th className="p-3">Reporter</th><th className="p-3">Review</th><th className="p-3">Status</th><th className="p-3">Priority</th><th className="p-3">Reported</th></tr></thead>
              <tbody>{incidents.map((incident) => <tr key={incident.id} className="cursor-pointer border-b hover:bg-slate-50" onClick={() => { setSelected(incident); setFeedback(""); }}>
                <td className="p-3 font-medium">{incident.violationType || "Draft report"}</td>
                <td className="p-3">{incident.mpaName || "Not selected"}</td>
                <td className="p-3">{incident.reportedByName}</td>
                <td className="p-3"><Badge variant="outline">{incident.reviewStatus.replace("_", " ")}</Badge></td>
                <td className="p-3"><Badge className={statusClass[incident.status]}>{incident.status}</Badge></td>
                <td className="p-3">{incident.priority || "Not assessed"}</td>
                <td className="p-3">{formatDate(incident.reportedAt)}</td>
              </tr>)}</tbody>
            </table>
          </div>}
          {!loading && !error && <ListPagination count={count} page={page} pageSize={pageSize} hasPrevious={hasPrevious} hasNext={hasNext} onPageChange={setPage} />}
        </CardContent>
      </Card>

      <Dialog open={selected !== null} onOpenChange={(open) => { if (!open) setSelected(null); }}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle>Field incident report</DialogTitle><DialogDescription>Review status and operational status are managed independently.</DialogDescription></DialogHeader>
          {selected && <div className="space-y-5">
            <div className="flex flex-wrap gap-2"><Badge variant="outline">{selected.reviewStatus.replace("_", " ")}</Badge><Badge className={statusClass[selected.status]}>{selected.status}</Badge></div>
            {selected.reviewFeedback && selected.reviewStatus === "returned" && <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><strong>Admin feedback:</strong> {selected.reviewFeedback}</div>}
            <div className="grid gap-4 md:grid-cols-2">
              <section className="space-y-2 rounded-md border p-4"><h3 className="font-semibold">Report details</h3><p><strong>Type:</strong> {selected.violationType || "Not recorded"}</p><p><strong>MPA:</strong> {selected.mpaName || "Not selected"}</p><p><strong>Severity / priority:</strong> {selected.severity || "—"} / {selected.priority || "—"}</p><p><strong>Source:</strong> {selected.reportSource?.replaceAll("_", " ") || "Not selected"}</p><p><strong>Occurred:</strong> {formatDate(selected.occurredAt)}</p><p><strong>Reported:</strong> {formatDate(selected.reportedAt)}</p><p><strong>Location certainty:</strong> {selected.locationCertainty || "Not recorded"}</p><p><strong>Location:</strong> {selected.locationDescription || "Not recorded"}</p><p><strong>Source wording:</strong> {selected.rawLocationText || "Not recorded"}</p>{selected.latitude !== null && selected.longitude !== null && <p><strong>Coordinates:</strong> {selected.latitude.toFixed(6)}, {selected.longitude.toFixed(6)}</p>}</section>
              <section className="space-y-2 rounded-md border p-4"><h3 className="font-semibold">Narrative and response</h3><p className="whitespace-pre-wrap">{selected.incidentNarrative || "No narrative recorded."}</p><p><strong>Immediate action:</strong> {selected.immediateAction || "None recorded"}</p><p><strong>Immediate response required:</strong> {selected.immediateResponseRequired ? "Yes" : "No"}</p><p><strong>Evidence:</strong> {selected.evidenceDescription || "None recorded"}</p><p><strong>Suspects / involved parties:</strong> {selected.suspects || "None recorded"}</p><p><strong>Internal notes:</strong> {selected.notes || "None recorded"}</p><p><strong>Source context:</strong> {selected.sourceDescription || "None recorded"}</p></section>
            </div>
            {selected.analysis && <section className="rounded-md border bg-slate-50 p-4"><h3 className="font-semibold">Rule-based assessment</h3><p className="mt-2">{selected.analysis.summary}</p><p className="mt-1"><strong>Suggested severity / priority:</strong> {selected.analysis.suggestedSeverity} / {selected.analysis.priorityLevel}</p><p className="mt-1"><strong>Recommended action:</strong> {selected.analysis.recommendedAction}</p><p className="mt-1"><strong>Risk factors:</strong> {selected.analysis.detectedRiskFactors?.join(", ") || "None detected"}</p></section>}

            {user?.role === "admin" && selected.reviewStatus === "pending_review" && <section className="space-y-3 rounded-md border border-amber-200 bg-amber-50 p-4"><h3 className="font-semibold">Admin review</h3><Button disabled={working} onClick={() => void handleApprove()}><CheckCircle2 className="mr-2 h-4 w-4" />Approve report</Button><div className="space-y-2"><Label htmlFor="review-feedback">Feedback required to return report</Label><Textarea id="review-feedback" value={feedback} onChange={(event) => setFeedback(event.target.value)} /><Button type="button" variant="outline" disabled={working || !feedback.trim()} onClick={() => void handleReturn()}><ShieldAlert className="mr-2 h-4 w-4" />Return to Staff</Button></div></section>}

            {selected.reviewStatus === "returned" && user?.role === "staff" && selected.reportedById === user.id && <Button type="button" onClick={() => navigate(`/dashboard/field-incident-log?incidentId=${encodeURIComponent(selected.id)}`)}>Revise returned report</Button>}

            {transitionOptions(selected, user?.role === "admin").length > 0 && <section className="space-y-2 rounded-md border p-4"><h3 className="font-semibold">Operational status</h3><div className="flex flex-wrap gap-2">{transitionOptions(selected, user?.role === "admin").map((status) => <Button key={status} type="button" variant="outline" disabled={working} onClick={() => void handleStatusChange(status)}>Change to {status}</Button>)}</div></section>}
          </div>}
          <DialogFooter><DialogClose asChild><Button variant="outline">Close</Button></DialogClose></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
