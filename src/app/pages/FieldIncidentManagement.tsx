import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { CheckCircle2, Plus, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "../contexts/AuthContext";
import { approveFieldIncident, changeFieldIncidentStatus, getFieldIncident, listFieldIncidents, returnFieldIncident, type FieldIncident, type IncidentReviewStatus, type IncidentStatus } from "../api/incidents";
import { getApiErrorMessage } from "../api/errors.ts";
import { DataTable, TBody, TableMessageRow, TableSkeletonRows, Td, Th, THead, Tr } from "../components/ds/DataTable";
import { EmptyState } from "../components/ds/EmptyState";
import { Field } from "../components/ds/Field";
import { FilterBar } from "../components/ds/FilterBar";
import { InlineAlert } from "../components/ds/InlineAlert";
import { PageHeader } from "../components/ds/PageHeader";
import { Stat, StatStrip } from "../components/ds/Stat";
import { StatusBadge } from "../components/ds/StatusBadge";
import { Button } from "../components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Textarea } from "../components/ui/textarea";
import { ListPagination } from "../components/ListPagination";
import { useMpa } from "../contexts/MpaContext";

const staffTransitions: Record<Exclude<IncidentStatus, "Archived">, IncidentStatus[]> = {
  Open: ["Investigating"],
  Investigating: ["Open", "Resolved"],
  Resolved: ["Investigating", "Open"],
};

const SELECT_CLASS =
  "h-10 rounded-md border border-line-strong bg-surface-raised px-3 text-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] pointer-coarse:h-11";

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

/** Priority / severity text from the backend (LOW, MEDIUM, HIGH, CRITICAL) as a semantic badge; never colour alone. */
function PriorityBadge({ value }: { value: string | null | undefined }) {
  return value ? <StatusBadge status={value} /> : <span className="text-fg-muted">Not assessed</span>;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <p><span className="font-medium text-fg-secondary">{label}:</span> <span className="text-fg">{children}</span></p>;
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
  const [actionError, setActionError] = useState<string | null>(null);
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

  const openIncident = (incident: FieldIncident) => {
    setSelected(incident);
    setFeedback("");
    setActionError(null);
  };

  const updateSelected = (updated: FieldIncident) => {
    setIncidents((current) => current.map((item) => item.id === updated.id ? updated : item));
    setSelected(updated);
  };

  const handleApprove = async () => {
    if (!selected) return;
    setWorking(true);
    setActionError(null);
    try {
      updateSelected(await approveFieldIncident(selected.id));
      toast.success("Incident approved and opened for operations.");
    } catch (error) {
      const message = getApiErrorMessage(error);
      setActionError(message);
    } finally {
      setWorking(false);
    }
  };

  const handleReturn = async () => {
    if (!selected || !feedback.trim()) {
      const message = "Provide feedback before returning the report.";
      setActionError(message);
      return;
    }
    setWorking(true);
    setActionError(null);
    try {
      updateSelected(await returnFieldIncident(selected.id, feedback));
      setFeedback("");
      toast.success("Incident report returned to Staff.");
    } catch (error) {
      const message = getApiErrorMessage(error);
      setActionError(message);
    } finally {
      setWorking(false);
    }
  };

  const handleStatusChange = async (status: IncidentStatus) => {
    if (!selected) return;
    setWorking(true);
    setActionError(null);
    try {
      updateSelected(await changeFieldIncidentStatus(selected.id, status));
      toast.success(`Operational status changed to ${status}.`);
    } catch (error) {
      const message = getApiErrorMessage(error);
      setActionError(message);
    } finally {
      setWorking(false);
    }
  };

  const filtersActive = search !== "" || statusFilter !== "all" || reviewStatusFilter !== "all" || mpaFilter !== "all";
  const resetFilters = () => { setSearch(""); setStatusFilter("all"); setReviewStatusFilter("all"); setMpaFilter("all"); setPage(1); };
  const isAdmin = user?.role === "admin";

  return (
    <div className="space-y-6">
      <PageHeader
        size="page"
        title="Field Incident Management"
        description="Review incident reports and track approved operational incidents."
        actions={(
          <>
            <Button type="button" variant="outline" onClick={() => void reload()} disabled={loading}>
              <RefreshCw className={loading ? "animate-spin motion-reduce:animate-none" : ""} aria-hidden="true" />Refresh
            </Button>
            {user?.role === "staff" && <Button type="button" onClick={() => navigate("/dashboard/field-incident-log")}><Plus aria-hidden="true" />New report</Button>}
          </>
        )}
      />

      <StatStrip label="Incident figures">
        <Stat label="Reports matching filters" value={count} />
        <Stat label="Pending review on this page" value={incidents.filter((incident) => incident.reviewStatus === "pending_review").length} tone="info" />
        <Stat label="Open / investigating on this page" value={incidents.filter((incident) => incident.reviewStatus === "approved" && ["Open", "Investigating"].includes(incident.status)).length} tone="warning" />
        <Stat label="High priority on this page" value={incidents.filter((incident) => incident.reviewStatus === "approved" && ["HIGH", "CRITICAL"].includes(incident.priority || "")).length} tone="danger" />
      </StatStrip>

      <FilterBar
        search={{ label: "Search incidents", placeholder: "Search reports", value: search, onChange: (value) => { setSearch(value); setPage(1); } }}
        resetVisible={filtersActive}
        onReset={resetFilters}
        resultCount={loading ? undefined : `${count} report${count === 1 ? "" : "s"}`}
      >
        <select aria-label="Filter incident status" value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value as "all" | IncidentStatus); setPage(1); }} className={SELECT_CLASS}>
          <option value="all">All operational statuses</option>
          {(["Open", "Investigating", "Resolved", "Archived"] as const).map((status) => <option key={status} value={status}>{status}</option>)}
        </select>
        <select aria-label="Filter review status" value={reviewStatusFilter} onChange={(event) => { setReviewStatusFilter(event.target.value as "all" | IncidentReviewStatus); setPage(1); }} className={SELECT_CLASS}>
          <option value="all">All review statuses</option>
          {(["draft", "pending_review", "approved", "returned"] as const).map((status) => <option key={status} value={status}>{status.replace("_", " ")}</option>)}
        </select>
        <select aria-label="Filter MPA" value={mpaFilter} onChange={(event) => { setMpaFilter(event.target.value); setPage(1); }} className={`${SELECT_CLASS} max-w-56`}>
          <option value="all">All MPAs</option>
          {allMpas.map((mpa) => <option key={mpa.id} value={mpa.id}>{mpa.name}</option>)}
        </select>
      </FilterBar>

      <section aria-labelledby="incident-reports-heading" className="space-y-3">
        <div>
          <h2 id="incident-reports-heading" className="text-base font-semibold text-fg">Incident reports</h2>
          <p className="text-sm text-fg-muted">{isAdmin ? "All reports and operational incidents." : "Your reports and approved operational incidents."}</p>
        </div>
        {error && (
          <InlineAlert tone="danger" role="alert">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p>Unable to load incidents: {error}</p>
              <Button type="button" size="sm" variant="outline" onClick={() => void reload()} disabled={loading}>Retry</Button>
            </div>
          </InlineAlert>
        )}
        <DataTable label="Incident reports (scrollable)" tableLabel="Incident reports">
          <THead>
            <tr>
              <Th>Violation</Th>
              <Th>MPA</Th>
              <Th>Reporter</Th>
              <Th>Review</Th>
              <Th>Status</Th>
              <Th>Priority</Th>
              <Th>Reported</Th>
              <Th className="text-right">Details</Th>
            </tr>
          </THead>
          <TBody>
            {loading ? (
              <TableSkeletonRows columns={8} rows={5} />
            ) : !error && incidents.length === 0 ? (
              <TableMessageRow columns={8}>
                <EmptyState
                  icon={ShieldCheck}
                  title="No incidents match this view."
                  description={filtersActive ? "Try clearing the filters." : user?.role === "staff" ? "Reports you file, and approved operational incidents, appear here." : "Incident reports submitted by Staff appear here for review."}
                  action={!filtersActive && user?.role === "staff" ? <Button type="button" size="sm" onClick={() => navigate("/dashboard/field-incident-log")}><Plus aria-hidden="true" />New report</Button> : undefined}
                />
              </TableMessageRow>
            ) : incidents.map((incident) => (
              <Tr key={incident.id} className="cursor-pointer" onClick={() => openIncident(incident)}>
                <Td className="font-medium">{incident.violationType || "Draft report"}</Td>
                <Td>{incident.mpaName || "Not selected"}</Td>
                <Td>{incident.reportedByName}</Td>
                <Td><StatusBadge status={incident.reviewStatus} /></Td>
                <Td><StatusBadge status={incident.status} /></Td>
                <Td><PriorityBadge value={incident.priority} /></Td>
                <Td className="whitespace-nowrap text-fg-secondary">{formatDate(incident.reportedAt)}</Td>
                <Td className="text-right">
                  <Button type="button" size="sm" variant="ghost" onClick={(event) => { event.stopPropagation(); openIncident(incident); }}>
                    View<span className="sr-only"> incident: {incident.violationType || "Draft report"}</span>
                  </Button>
                </Td>
              </Tr>
            ))}
          </TBody>
        </DataTable>
        {!loading && !error && <ListPagination count={count} page={page} pageSize={pageSize} hasPrevious={hasPrevious} hasNext={hasNext} onPageChange={setPage} />}
      </section>

      <Dialog open={selected !== null} onOpenChange={(open) => { if (!open) setSelected(null); }}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>Field incident report</DialogTitle>
            <DialogDescription>Review status and operational status are managed independently.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {selected && <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={selected.reviewStatus} />
                <StatusBadge status={selected.status} />
              </div>
              {selected.reviewFeedback && selected.reviewStatus === "returned" && (
                <InlineAlert tone="warning"><p><strong>Admin feedback:</strong> {selected.reviewFeedback}</p></InlineAlert>
              )}
              <div className="grid gap-4 md:grid-cols-2">
                <section className="space-y-2 rounded-lg border border-line p-4 text-sm">
                  <h3 className="font-semibold text-fg">Report details</h3>
                  <Fact label="Type">{selected.violationType || "Not recorded"}</Fact>
                  <Fact label="MPA">{selected.mpaName || "Not selected"}</Fact>
                  <Fact label="Severity / priority">{selected.severity || "—"} / {selected.priority || "—"}</Fact>
                  <Fact label="Source">{selected.reportSource?.replaceAll("_", " ") || "Not selected"}</Fact>
                  <Fact label="Occurred">{formatDate(selected.occurredAt)}</Fact>
                  <Fact label="Reported">{formatDate(selected.reportedAt)}</Fact>
                  <Fact label="Location certainty">{selected.locationCertainty || "Not recorded"}</Fact>
                  <Fact label="Location">{selected.locationDescription || "Not recorded"}</Fact>
                  <Fact label="Source wording">{selected.rawLocationText || "Not recorded"}</Fact>
                  {selected.latitude !== null && selected.longitude !== null && <Fact label="Coordinates">{selected.latitude.toFixed(6)}, {selected.longitude.toFixed(6)}</Fact>}
                </section>
                <section className="space-y-2 rounded-lg border border-line p-4 text-sm">
                  <h3 className="font-semibold text-fg">Narrative and response</h3>
                  <p className="whitespace-pre-wrap text-fg">{selected.incidentNarrative || "No narrative recorded."}</p>
                  <Fact label="Immediate action">{selected.immediateAction || "None recorded"}</Fact>
                  <Fact label="Immediate response required">{selected.immediateResponseRequired ? "Yes" : "No"}</Fact>
                  <Fact label="Evidence">{selected.evidenceDescription || "None recorded"}</Fact>
                  <Fact label="Suspects / involved parties">{selected.suspects || "None recorded"}</Fact>
                  <Fact label="Internal notes">{selected.notes || "None recorded"}</Fact>
                  <Fact label="Source context">{selected.sourceDescription || "None recorded"}</Fact>
                </section>
              </div>
              {selected.analysis && (
                <section className="space-y-1 rounded-lg border border-line bg-surface-raised p-4 text-sm">
                  <h3 className="font-semibold text-fg">Rule-based assessment</h3>
                  <p className="mt-2 text-fg">{selected.analysis.summary}</p>
                  <Fact label="Suggested severity / priority">{selected.analysis.suggestedSeverity} / {selected.analysis.priorityLevel}</Fact>
                  <Fact label="Recommended action">{selected.analysis.recommendedAction}</Fact>
                  <Fact label="Risk factors">{selected.analysis.detectedRiskFactors?.join(", ") || "None detected"}</Fact>
                </section>
              )}

              {actionError && <InlineAlert tone="danger" role="alert"><p>{actionError}</p></InlineAlert>}

              {user?.role === "admin" && selected.reviewStatus === "pending_review" && (
                <section className="space-y-3 rounded-lg border border-warning-line bg-warning-bg p-4">
                  <h3 className="font-semibold text-fg">Admin review</h3>
                  <Button loading={working} disabled={working} onClick={() => void handleApprove()}><CheckCircle2 aria-hidden="true" />Approve report</Button>
                  <Field id="review-feedback" label="Feedback required to return report">
                    <Textarea id="review-feedback" value={feedback} onChange={(event) => setFeedback(event.target.value)} />
                  </Field>
                  <Button type="button" variant="outline" disabled={working || !feedback.trim()} onClick={() => void handleReturn()}><ShieldAlert aria-hidden="true" />Return to Staff</Button>
                </section>
              )}

              {selected.reviewStatus === "returned" && user?.role === "staff" && selected.reportedById === user.id && (
                <Button type="button" onClick={() => navigate(`/dashboard/field-incident-log?incidentId=${encodeURIComponent(selected.id)}`)}>Revise returned report</Button>
              )}

              {transitionOptions(selected, user?.role === "admin").length > 0 && (
                <section className="space-y-2 rounded-lg border border-line p-4">
                  <h3 className="font-semibold text-fg">Operational status</h3>
                  <div className="flex flex-wrap gap-2">
                    {transitionOptions(selected, user?.role === "admin").map((status) => (
                      <Button key={status} type="button" variant="outline" disabled={working} onClick={() => void handleStatusChange(status)}>Change to {status}</Button>
                    ))}
                  </div>
                </section>
              )}
            </div>}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setSelected(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
