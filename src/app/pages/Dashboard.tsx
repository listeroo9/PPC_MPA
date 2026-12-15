import { useEffect, useState, type ReactNode } from "react";
import { useLoadReveal } from "../components/ds/useLoadReveal";
import { useNavigate } from "react-router";
import { BarChart3, CheckCircle, CheckCircle2, Clock, Leaf, ShieldAlert, Trees, Waves } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { InlineAlert } from "../components/ds/InlineAlert";
import { EmptyState } from "../components/ds/EmptyState";
import { PageHeader } from "../components/ds/PageHeader";
import { Section } from "../components/ds/Section";
import { Stat, StatStrip, type StatTone } from "../components/ds/Stat";
import { StatusBadge } from "../components/ds/StatusBadge";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { useAuth } from "../contexts/AuthContext";
import { useMpa } from "../contexts/MpaContext";
import { useApprovals } from "../contexts/ApprovalContext";
import { useEcosystems } from "../contexts/EcosystemContext";
import { listAllFieldIncidents, type FieldIncident } from "../api/incidents";
import { getApiErrorMessage } from "../api/errors.ts";
import { listAuditLogs, type AuditLogEntry } from "../api/audit.ts";
import { listAllMeatAssessments, listMeatItems } from "../api/meat.ts";
import { isMeatAssessmentActive, type MeatAssessment } from "../lib/meatAssessment.ts";
import type { EcosystemType } from "../api/ecosystems.ts";
import { formatArea } from "../lib/formatArea";
import { getDashboardAggregates, selectActiveMpas } from "../lib/dashboardReportSelectors";
import { getPendingApprovalRequests } from "../lib/approvalSelectors.ts";
import {
  aggregateBaselineHectares,
  ECOSYSTEM_LABELS,
  ECOSYSTEM_TYPES,
  type BaselineCoverageSummary,
} from "../lib/ecosystemRecords";

const ecosystemIcons: Record<EcosystemType, typeof Trees> = {
  mangrove: Trees,
  seagrass: Leaf,
  "coral-reef": Waves,
};

const formatDate = (value: string) => {
  try {
    return new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  } catch {
    return value;
  }
};

/** A row of small metrics (label under value) used inside the domain sections. */
/** Columns follow the item count so no value is left hanging alone on a row: 2 -> 2, 3 -> 3 (stacked on phones), 4 -> 2x2 beside another section / 4 across. */
const METRIC_COLUMNS: Record<number, string> = {
  2: "grid-cols-2",
  3: "grid-cols-1 min-[480px]:grid-cols-3",
  4: "grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 2xl:grid-cols-4",
};

/** One shared metric layout for every dashboard section: equal columns, labels on the top line, values on a common baseline per row. */
function Metrics({ items, label }: { items: Array<{ label: string; value: ReactNode; tone?: StatTone }>; label: string }) {
  return (
    <div role="group" aria-label={label} className={`grid gap-x-6 gap-y-5 ${METRIC_COLUMNS[items.length] ?? METRIC_COLUMNS[4]}`}>
      {items.map((item) => (
        <Stat key={item.label} size="md" aligned label={item.label} value={item.value} tone={item.tone} className="px-0 py-0 sm:px-0" />
      ))}
    </div>
  );
}

/** One actionable row: type/status badge + title, supporting metadata, and exactly one action. */
function WorkRow({ badge, title, meta, actionLabel, onAction }: { badge: ReactNode; title: string; meta: string; actionLabel: string; onAction: () => void }) {
  return (
    <li className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          {badge}
          <span className="font-medium text-fg">{title}</span>
        </div>
        <p className="text-sm text-fg-muted">{meta}</p>
      </div>
      <Button size="sm" variant="secondary" onClick={onAction} className="self-start sm:self-center">{actionLabel}</Button>
    </li>
  );
}

function ActivityRow({ title, meta, time }: { title: string; meta: string; time: string }) {
  return (
    <li className="flex flex-col gap-0.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <p className="font-medium text-fg">{title}</p>
        <p className="text-sm text-fg-muted">{meta}</p>
      </div>
      <time className="shrink-0 text-sm text-fg-muted">{time}</time>
    </li>
  );
}

function DashboardEcosystemCard({
  coverage,
  loading,
  error,
  onOpen,
}: {
  coverage: BaselineCoverageSummary;
  loading: boolean;
  error: string | null;
  onOpen: () => void;
}) {
  const total = Object.values(coverage.totalsByType).reduce((sum, area) => sum + area, 0);
  const hasArea = Object.values(coverage.recordCountsByType).some((count) => count > 0);
  const valueLabel = (type: EcosystemType) => loading
    ? "Loading"
    : error
      ? "Unavailable"
      : coverage.recordCountsByType[type] > 0
        ? `${formatArea(coverage.totalsByType[type])} ha`
        : "Not recorded";

  return (
    <Section
      title="Baseline Ecosystem Coverage"
      description="Declared baseline coverage from backend records; monitoring observations are excluded."
      action={<Button type="button" size="sm" variant="secondary" onClick={onOpen}>View ecosystem inventory</Button>}
    >
      <p className="mb-3 text-2xl font-semibold tabular-nums text-fg">
        {loading ? "Loading" : error ? "Unavailable" : hasArea ? `${formatArea(total)} ha` : "Not recorded"}
      </p>
      <ul className="divide-y divide-line text-sm">
        {ECOSYSTEM_TYPES.map((type) => {
          const Icon = ecosystemIcons[type];
          return (
            <li key={type} className="flex items-center justify-between gap-3 py-2">
              <span className="flex items-center gap-2 text-fg-secondary"><Icon className="size-4 text-fg-muted" aria-hidden="true" />{ECOSYSTEM_LABELS[type]}</span>
              <span className="font-medium tabular-nums text-fg">{valueLabel(type)}</span>
            </li>
          );
        })}
      </ul>
      {error && <InlineAlert tone="danger" role="alert" motion="enter" className="mt-3"><p>Backend ecosystem records are unavailable: {error}</p></InlineAlert>}
    </Section>
  );
}

export function Dashboard() {
  const { user } = useAuth();
  const { notifications, unreadNotificationCount, notificationError, allMpas, draftMpas, mpaCount } = useMpa();
  const { requests: approvalRequests, pendingCount, listLoading: approvalLoading, listError: approvalError } = useApprovals();
  const attentionReveal = useLoadReveal(approvalLoading);
  const { records: ecosystemRecords, error: ecosystemError, loading: ecosystemLoading } = useEcosystems();
  const navigate = useNavigate();
  const ecosystemCoverageForDashboard = aggregateBaselineHectares(
    ecosystemRecords,
    new Set(selectActiveMpas(allMpas).map((mpa) => mpa.id)),
  );
  const ecosystemSummaryCard = (
    <DashboardEcosystemCard
      coverage={ecosystemCoverageForDashboard}
      loading={ecosystemLoading}
      error={ecosystemError}
      onOpen={() => navigate("/dashboard/ecosystem")}
    />
  );
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [incidents, setIncidents] = useState<FieldIncident[]>([]);
  const [incidentError, setIncidentError] = useState<string | null>(null);
  const [assessments, setAssessments] = useState<MeatAssessment[]>([]);
  const [meatError, setMeatError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const reload = () => {
      if (user?.role === "admin") {
        listAuditLogs({ page: 1, pageSize: 100, signal: controller.signal })
          .then((response) => {
            if (!controller.signal.aborted) {
              setAuditLogs(response.results);
              setAuditError(null);
            }
          })
          .catch((error: unknown) => {
            if (!controller.signal.aborted) {
              setAuditLogs([]);
              setAuditError(getApiErrorMessage(error));
            }
          });
      } else {
        setAuditLogs([]);
        setAuditError(null);
      }
      listMeatItems(controller.signal)
        .then((catalog) => listAllMeatAssessments(catalog, controller.signal))
        .then((records) => {
          if (!controller.signal.aborted) {
            setAssessments(records);
            setMeatError(null);
          }
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) {
            setAssessments([]);
            setMeatError(getApiErrorMessage(error));
          }
        });
      listAllFieldIncidents({ signal: controller.signal })
        .then((records) => {
          if (!controller.signal.aborted) {
            setIncidents(records);
            setIncidentError(null);
          }
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) setIncidentError(getApiErrorMessage(error));
        });
    };
    reload();
    window.addEventListener("mpa-updated", reload);
    return () => {
      controller.abort();
      window.removeEventListener("mpa-updated", reload);
    };
  }, [user?.role]);

  // ROLE-BASED RENDERING (the application only has Admin and Staff users)

  if (user?.role === "admin") {
    // Inactive (Admin-deactivated) assessments are history only: never counted, never awaiting action.
    const activeAssessments = assessments.filter(isMeatAssessmentActive);
    const reviewedAssessments = activeAssessments.filter((assessment) => assessment.status === "Reviewed");
    const submittedAssessments = activeAssessments.filter((assessment) => assessment.status === "Submitted");
    const approvedIncidents = incidents.filter((incident) => incident.reviewStatus === "approved");
    const aggregates = getDashboardAggregates(allMpas, [], approvedIncidents);
    const pendingApprovalRequests = getPendingApprovalRequests(approvalRequests);
    const openIncidents = aggregates.openIncidents;
    const highPriorityIncidents = aggregates.highPriorityIncidents;
    const recentActivity = auditLogs.filter((entry) => entry.status === "Success").slice(0, 6);
    const attentionItems = [
      ...pendingApprovalRequests.map((request) => ({
        type: `${request.requestType} · ${request.action}`,
        title: request.targetComponentName || request.targetMpaName || request.id,
        submittedBy: request.requesterName,
        date: request.submittedAt,
        route: "/dashboard/admin-approvals",
      })),
      ...submittedAssessments.map((assessment) => ({ type: "MEAT assessment", title: assessment.mpaName, submittedBy: assessment.submittedByName || "Staff", date: assessment.assessmentDate, route: "/dashboard/effectiveness" })),
    ].slice(0, 8);
    const draftOrPending = new Set([...draftMpas.map((mpa) => mpa.id), ...allMpas.filter((mpa) => mpa.status === "pending" || mpa.status === "review").map((mpa) => mpa.id)]).size;

    const kpis: Array<{ label: string; value: ReactNode; description: string; route: string; icon: LucideIcon; tone: StatTone }> = [
      { label: "Active MPAs", value: aggregates.activeCount, description: "MPAs currently in active status", route: "/dashboard/map", icon: Waves, tone: "info" },
      { label: "Pending Approvals", value: approvalError ? "Unavailable" : approvalLoading ? "…" : pendingCount, description: approvalError ? "Backend approval queue unavailable" : "Backend requests requiring review", route: "/dashboard/admin-approvals", icon: CheckCircle, tone: "warning" },
      { label: "Open Incidents", value: openIncidents.length, description: `${highPriorityIncidents.length} high priority`, route: "/dashboard/field-incidents", icon: ShieldAlert, tone: "danger" },
      { label: "Reviewed MEAT Assessments", value: meatError ? "Unavailable" : reviewedAssessments.length, description: meatError ? "Backend MEAT data unavailable" : "Backend assessments reviewed by Admin", route: "/dashboard/effectiveness", icon: BarChart3, tone: "success" },
    ];

    return (
      <div className="space-y-8">
        <PageHeader
          size="page"
          title="Management Overview"
          description="Monitor Marine Protected Area activities, pending actions, assessments, and system activity."
          summary={(
            <StatStrip label="Key figures" embedded>
              {kpis.map((kpi) => (
                <Stat key={kpi.label} label={kpi.label} value={kpi.value} description={kpi.description} icon={kpi.icon} tone={kpi.tone} onClick={() => navigate(kpi.route)} />
              ))}
            </StatStrip>
          )}
        />
        {incidentError && <InlineAlert tone="danger" role="alert" motion="enter"><p>Backend incident data unavailable: {incidentError}</p></InlineAlert>}
        {auditError && <InlineAlert tone="danger" role="alert" motion="enter"><p>Backend audit history unavailable: {auditError}</p></InlineAlert>}

        <Section
          variant="framed"
          title="Requires Attention"
          description="Backend approval requests and submitted assessments awaiting Admin action."
          action={<Button variant="secondary" size="sm" onClick={() => navigate("/dashboard/admin-approvals")}>Review Approvals</Button>}
        >
          {approvalLoading && (
            <div role="status" aria-label="Loading backend approval requests" className="space-y-3 py-3">
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-5 w-1/2" />
            </div>
          )}
          {approvalError && <InlineAlert tone="danger" role="alert" motion="enter" className="my-3"><p>Approval requests unavailable: {approvalError}</p></InlineAlert>}
          {!approvalLoading && !approvalError && attentionItems.length === 0 ? (
            <EmptyState icon={CheckCircle2} title="No pending actions" description="All current requests have been reviewed." className="py-6" />
          ) : (
            <ul className={`divide-y divide-line ${attentionReveal}`}>
              {attentionItems.map((item, index) => (
                <WorkRow
                  key={`${item.type}-${item.title}-${index}`}
                  badge={<Badge variant="neutral">{item.type}</Badge>}
                  title={item.title}
                  meta={`Submitted by ${item.submittedBy || "Staff"} · ${formatDate(item.date)}`}
                  actionLabel="Review"
                  onAction={() => navigate(item.route)}
                />
              ))}
            </ul>
          )}
        </Section>

        <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
          <Section
            title="MPA Management"
            description="Operational lifecycle counts and retained MPA records."
            action={<Button size="sm" variant="secondary" onClick={() => navigate("/dashboard/map")}>View MPA Map</Button>}
            className="border-t border-line pt-5"
          >
            <Metrics
              label="MPA records"
              items={[
                { label: "Total retained", value: mpaCount },
                { label: "Active", value: aggregates.activeCount, tone: "success" },
                { label: "Archived", value: aggregates.archivedCount },
                { label: "Draft / pending", value: draftOrPending, tone: "warning" },
              ]}
            />
          </Section>

          <Section
            title="Management Effectiveness"
            description="Backend MEAT assessment workflow."
            action={<Button size="sm" variant="secondary" onClick={() => navigate("/dashboard/effectiveness")}>View Effectiveness</Button>}
            className="border-t border-line pt-5"
          >
            {meatError ? (
              <InlineAlert tone="danger" role="alert" motion="enter"><p>Backend MEAT data is unavailable: {meatError}</p></InlineAlert>
            ) : (
              <Metrics label="MEAT assessments" items={[{ label: "Reviewed assessments", value: reviewedAssessments.length, tone: "success" }, { label: "Awaiting Admin review", value: submittedAssessments.length, tone: "info" }]} />
            )}
          </Section>

          <Section
            title="Field Operations"
            description="Current incident workload from backend records."
            action={<Button size="sm" variant="secondary" onClick={() => navigate("/dashboard/field-incidents")}>View Field Incidents</Button>}
            className="border-t border-line pt-5"
          >
            <Metrics
              label="Field incidents"
              items={[
                { label: "Open / investigating", value: openIncidents.length, tone: "danger" },
                { label: "High priority", value: highPriorityIncidents.length, tone: "warning" },
                { label: "Approved records", value: approvedIncidents.length },
              ]}
            />
            <p className="mt-4 text-sm text-fg-muted">{approvedIncidents.filter((incident) => incident.status === "Resolved").length} resolved incidents are retained in the operational log.</p>
          </Section>

          <div className="border-t border-line pt-5">{ecosystemSummaryCard}</div>
        </div>

        <Section
          variant="framed"
          title="Recent Activity"
          description="Recent successful events from the system audit log."
          action={<Button size="sm" variant="secondary" onClick={() => navigate("/dashboard/audit-logs")}>View Audit Logs</Button>}
        >
          {recentActivity.length === 0 ? (
            <EmptyState title="No recent system activity recorded" className="py-6" />
          ) : (
            <ul className="divide-y divide-line">
              {recentActivity.map((entry) => (
                <ActivityRow key={entry.id} title={entry.action} meta={`${entry.user}${entry.target ? ` · ${entry.target}` : ""}`} time={formatDate(entry.timestamp)} />
              ))}
            </ul>
          )}
        </Section>
      </div>
    );
  }

  if (user?.role === "staff") {
    const myAssessments = assessments.filter((assessment) => assessment.submittedBy === user.id && isMeatAssessmentActive(assessment));
    const myPendingRequests = getPendingApprovalRequests(approvalRequests);
    const incidentsForStaff = incidents.filter((incident) => incident.reportedById === user.id);
    const operationalIncidents = incidentsForStaff.filter((incident) => incident.reviewStatus === "approved");
    const openIncidents = operationalIncidents.filter((incident) => incident.status === "Open" || incident.status === "Investigating");
    const highPriorityIncidents = openIncidents.filter((incident) => incident.priority === "HIGH" || incident.priority === "CRITICAL");
    const returnedAssessments = myAssessments.filter((assessment) => assessment.status === "Returned");
    const pendingAssessments = myAssessments.filter((assessment) => assessment.status === "Submitted");
    const draftAssessments = myAssessments.filter((assessment) => assessment.status === "Draft");
    const reviewedAssessments = myAssessments.filter((assessment) => assessment.status === "Reviewed").sort((a, b) => b.assessmentDate.localeCompare(a.assessmentDate));
    const myPendingWork = [
      ...returnedAssessments.map((assessment) => ({ type: "Action required", title: assessment.mpaName, statusKey: "returned", status: "Returned for revision", date: assessment.assessmentDate, route: "/dashboard/effectiveness", urgent: true })),
      ...draftAssessments.map((assessment) => ({ type: "MEAT draft", title: assessment.mpaName, statusKey: "draft", status: "Draft", date: assessment.assessmentDate, route: "/dashboard/effectiveness", urgent: false })),
      ...pendingAssessments.map((assessment) => ({ type: "MEAT assessment", title: assessment.mpaName, statusKey: "pending_review", status: "Awaiting Admin review", date: assessment.assessmentDate, route: "/dashboard/effectiveness", urgent: false })),
      ...myPendingRequests.map((request) => ({
        type: `${request.requestType} · ${request.action}`,
        title: request.targetComponentName || request.targetMpaName || request.id,
        statusKey: "pending_review",
        status: "Awaiting Admin review",
        date: request.submittedAt,
        route: "/dashboard/notifications",
        urgent: false,
      })),
    ];
    const staffActivity = auditLogs.filter((entry) => entry.status === "Success" && (entry.user === user.email || entry.role === "staff")).slice(0, 5);

    const kpis: Array<{ label: string; value: ReactNode; description: string; route: string; icon: LucideIcon; tone: StatTone }> = [
      { label: "Active MPAs", value: allMpas.filter((mpa) => mpa.status === "active").length, description: "Areas available for staff work", route: "/dashboard/map", icon: Waves, tone: "info" },
      { label: "My Pending Work", value: myPendingWork.length, description: "Requests and assessments", route: "/dashboard/notifications", icon: Clock, tone: "warning" },
      { label: "Open Incidents", value: openIncidents.length, description: `${highPriorityIncidents.length} high priority`, route: "/dashboard/field-incidents", icon: ShieldAlert, tone: "danger" },
      { label: "Assessments", value: returnedAssessments.length, description: `${pendingAssessments.length} awaiting review`, route: "/dashboard/effectiveness", icon: BarChart3, tone: "success" },
    ];

    return (
      <div className="space-y-8">
        <PageHeader
          size="page"
          title="Staff Overview"
          description="Monitor your MPA activities, field operations, assessments, and submitted requests."
          actions={(
            <>
              <Button onClick={() => navigate("/dashboard/effectiveness?new=1")}>New Assessment</Button>
              <Button variant="secondary" onClick={() => navigate("/dashboard/field-incident-log")}>Log Field Incident</Button>
            </>
          )}
          summary={(
            <StatStrip label="Key figures" embedded>
              {kpis.map((kpi) => (
                <Stat key={kpi.label} label={kpi.label} value={kpi.value} description={kpi.description} icon={kpi.icon} tone={kpi.tone} onClick={() => navigate(kpi.route)} />
              ))}
            </StatStrip>
          )}
        />
        {notificationError && <InlineAlert tone="danger" role="alert" motion="enter"><p>Backend notifications are unavailable: {notificationError}</p></InlineAlert>}
        {incidentError && <InlineAlert tone="danger" role="alert" motion="enter"><p>Backend incident data unavailable: {incidentError}</p></InlineAlert>}
        {meatError && <InlineAlert tone="danger" role="alert" motion="enter"><p>Backend MEAT data unavailable: {meatError}</p></InlineAlert>}
        {auditError && <InlineAlert tone="danger" role="alert" motion="enter"><p>Backend audit history unavailable: {auditError}</p></InlineAlert>}

        {returnedAssessments.length > 0 && (
          <InlineAlert tone="warning">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-semibold">Action required: returned MEAT assessment</p>
                <p className="text-fg-secondary">{returnedAssessments[0].assessmentDate} - {returnedAssessments[0].mpaName}. Admin feedback is available.</p>
              </div>
              <Button size="sm" onClick={() => navigate("/dashboard/effectiveness")}>Continue Assessment</Button>
            </div>
          </InlineAlert>
        )}

        <Section
          variant="framed"
          title="My Pending Work"
          description="Requests and assessments associated with your Staff account."
          action={<Button size="sm" variant="secondary" onClick={() => navigate("/dashboard/notifications")}>View Requests</Button>}
        >
          {myPendingWork.length === 0 ? (
            <EmptyState icon={CheckCircle2} title="You're all caught up" description="Nothing is waiting on you right now." className="py-6" />
          ) : (
            <ul className="divide-y divide-line">
              {myPendingWork.slice(0, 8).map((item, index) => (
                <WorkRow
                  key={`${item.type}-${item.title}-${index}`}
                  badge={<StatusBadge status={item.statusKey} label={item.status} />}
                  title={item.title}
                  meta={`${item.type} · ${formatDate(item.date)}`}
                  actionLabel={item.urgent || item.type.includes("assessment") ? "Continue" : "View"}
                  onAction={() => navigate(item.route)}
                />
              ))}
            </ul>
          )}
        </Section>

        <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
          <Section
            title="Field Operations"
            description="Incidents recorded by your Staff account."
            action={<Button size="sm" variant="secondary" onClick={() => navigate("/dashboard/field-incidents")}>View Field Incidents</Button>}
            className="border-t border-line pt-5"
          >
            <Metrics
              label="Field incidents"
              items={[
                { label: "Open", value: openIncidents.length, tone: "danger" },
                { label: "High priority", value: highPriorityIncidents.length, tone: "warning" },
                { label: "Investigating", value: operationalIncidents.filter((incident) => incident.status === "Investigating").length, tone: "info" },
              ]}
            />
            {incidentsForStaff.length === 0 && <p className="mt-4 text-sm text-fg-muted">No incident reports recorded.</p>}
          </Section>

          <Section
            title="Management Effectiveness"
            description="Your backend MEAT assessment workflow status."
            action={<Button size="sm" variant="secondary" onClick={() => navigate("/dashboard/effectiveness")}>Open Effectiveness</Button>}
            className="border-t border-line pt-5"
          >
            {meatError ? (
              <InlineAlert tone="danger" role="alert" motion="enter"><p>Backend MEAT data is unavailable.</p></InlineAlert>
            ) : (
              <Metrics
                label="My MEAT assessments"
                items={[
                  { label: "Drafts", value: draftAssessments.length },
                  { label: "Awaiting review", value: pendingAssessments.length, tone: "info" },
                  { label: "Returned", value: returnedAssessments.length, tone: "warning" },
                  { label: "Reviewed", value: reviewedAssessments.length, tone: "success" },
                ]}
              />
            )}
          </Section>

          <Section
            title="MPA Management"
            description="Backend MPA records and approval requests from the backend workflow."
            action={<Button size="sm" variant="secondary" onClick={() => navigate("/dashboard/map")}>Open MPA Map</Button>}
            className="border-t border-line pt-5"
          >
            <Metrics
              label="MPA records"
              items={[
                { label: "Active MPAs", value: allMpas.filter((mpa) => mpa.status === "active" && !mpa.archived && !mpa.archivedAt).length, tone: "info" },
                { label: "Draft boundaries", value: draftMpas.length, tone: "warning" },
                { label: "My pending requests", value: myPendingRequests.length },
              ]}
            />
            {approvalError && <InlineAlert tone="danger" role="alert" motion="enter" className="mt-3"><p>Approval requests could not be loaded: {approvalError}</p></InlineAlert>}
          </Section>

          <Section
            title="Ordinances"
            description="Published ordinance records are managed separately from approval workflows."
            action={<Button size="sm" variant="secondary" onClick={() => navigate("/dashboard/ordinances")}>View Ordinances</Button>}
            className="border-t border-line pt-5"
          >
            <p className="text-sm text-fg-muted">Ordinance submissions are not available in the backend approval workflow.</p>
          </Section>
        </div>

        <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
          <Section
            variant="framed"
            title="Notifications"
            description="System updates for your account."
            action={<Button size="sm" variant="secondary" onClick={() => navigate("/dashboard/notifications")}>View Notifications{unreadNotificationCount > 0 ? ` (${unreadNotificationCount})` : ""}</Button>}
          >
            {notifications.length === 0 ? (
              <EmptyState title="No notifications yet" className="py-6" />
            ) : (
              <ul className="divide-y divide-line">
                {notifications.slice(0, 5).map((notification) => (
                  <li key={notification.id} className="py-3">
                    <div className="flex items-start gap-2">
                      <Badge variant={notification.read ? "muted" : "info"} className="mt-0.5">{notification.read ? "Read" : "New"}</Badge>
                      <p className="font-medium text-fg">{notification.message}</p>
                    </div>
                    <p className="mt-1 text-sm text-fg-muted">{formatDate(notification.createdAt)}</p>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section variant="framed" title="Recent Staff Activity" description="Your recent successful system actions.">
            {staffActivity.length === 0 ? (
              <EmptyState title="No recent system activity recorded" className="py-6" />
            ) : (
              <ul className="divide-y divide-line">
                {staffActivity.map((entry) => (
                  <ActivityRow key={entry.id} title={entry.action} meta={entry.target || entry.module || "Staff workspace"} time={formatDate(entry.timestamp)} />
                ))}
              </ul>
            )}
          </Section>
        </div>

        <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
          <div className="border-t border-line pt-5">{ecosystemSummaryCard}</div>
        </div>
      </div>
    );
  }

  return null;
}
