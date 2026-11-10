import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Badge } from "../components/ui/badge";
import { Progress } from "../components/ui/progress";
import { Button } from "../components/ui/button";
import {
  MapPin,
  TrendingUp,
  Shield,
  AlertCircle,
  Waves,
  Fish,
  Trees,
  Leaf,
  Map as MapIcon,
  FileText,
  Users,
  Settings,
  CheckCircle,
  BarChart3,
  ScrollText
} from "lucide-react";
import { Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";
import { useAuth } from "../contexts/AuthContext";
import { useMpa } from "../contexts/MpaContext";
import { useOrdinances } from "../contexts/OrdinanceContext";
import { useApprovals } from "../contexts/ApprovalContext";
import { useEcosystems } from "../contexts/EcosystemContext";
import { listAllFieldIncidents, type FieldIncident } from "../api/incidents";
import { getApiErrorMessage } from "../api/errors.ts";
import { listAuditLogs, type AuditLogEntry } from "../api/audit.ts";
import { listAllMeatAssessments, listMeatItems } from "../api/meat.ts";
import type { MeatAssessment } from "../lib/meatAssessment.ts";
import { useNavigate } from "react-router";
import type { EcosystemType } from "../api/ecosystems.ts";
import { SimpleMapView } from "../components/SimpleMapView";
import { PenTool } from "lucide-react";
import { formatArea } from "../lib/formatArea";
import { currentMpaAreaHa, getDashboardAggregates, selectActiveMpas } from "../lib/dashboardReportSelectors";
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
    <Card>
      <CardHeader>
        <CardTitle>Baseline Ecosystem Coverage</CardTitle>
        <CardDescription>Declared baseline coverage from backend records; monitoring observations are excluded.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-2xl font-semibold">
          {loading ? "Loading" : error ? "Unavailable" : hasArea ? `${formatArea(total)} ha` : "Not recorded"}
        </p>
        <div className="space-y-2 text-sm">
          {ECOSYSTEM_TYPES.map((type) => {
            const Icon = ecosystemIcons[type];
            return (
              <div key={type} className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2"><Icon className="h-4 w-4" aria-hidden="true" />{ECOSYSTEM_LABELS[type]}</span>
                <b>{valueLabel(type)}</b>
              </div>
            );
          })}
        </div>
        {error && <p className="text-sm text-red-700" role="alert">Backend ecosystem records are unavailable: {error}</p>}
        <Button type="button" size="sm" variant="outline" onClick={onOpen}>View ecosystem inventory</Button>
      </CardContent>
    </Card>
  );
}

export function Dashboard() {
  const { user } = useAuth();
  const { notifications, unreadNotificationCount, notificationError, allMpas, draftMpas, mpaCount } = useMpa();
  const { requests: approvalRequests, pendingCount, listLoading: approvalLoading, listError: approvalError } = useApprovals();
  const { ordinances, listLoading: ordinanceLoading, listError: ordinanceError } = useOrdinances();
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
    window.addEventListener('mpa-updated', reload);
    return () => {
      controller.abort();
      window.removeEventListener('mpa-updated', reload);
    };
  }, [user?.role]);

  // ROLE-BASED RENDERING

  // Admin users see consolidated administrative tools
  if (user?.role === 'admin') {
    const reviewedAssessments = assessments.filter((assessment) => assessment.status === 'Reviewed');
    const submittedAssessments = assessments.filter((assessment) => assessment.status === 'Submitted');
    const approvedIncidents = incidents.filter((incident) => incident.reviewStatus === "approved");
    const aggregates = getDashboardAggregates(allMpas, [], approvedIncidents);
    const pendingApprovalRequests = getPendingApprovalRequests(approvalRequests);
    const openIncidents = aggregates.openIncidents;
    const highPriorityIncidents = aggregates.highPriorityIncidents;
    const recentActivity = auditLogs.filter((entry) => entry.status === 'Success').slice(0, 6);
    const formatDate = (value: string) => { try { return new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch { return value; } };
    const attentionItems = [
      ...pendingApprovalRequests.map((request) => ({
        type: `${request.requestType} · ${request.action}`,
        title: request.targetComponentName || request.targetMpaName || request.id,
        submittedBy: request.requesterName,
        date: request.submittedAt,
        route: '/dashboard/admin-approvals',
      })),
      ...submittedAssessments.map((assessment) => ({ type: 'MEAT assessment', title: assessment.mpaName, submittedBy: assessment.submittedByName || 'Staff', date: assessment.assessmentDate, route: '/dashboard/effectiveness' })),
    ].slice(0, 8);

    return (
      <div className="space-y-6">
        <div><h2 className="text-2xl font-bold text-slate-950 md:text-3xl">Management Overview</h2><p className="mt-1 text-sm text-slate-600 md:text-base">Monitor Marine Protected Area activities, pending actions, assessments, and system activity.</p></div>
        {incidentError && <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900" role="alert">Backend incident data unavailable: {incidentError}</p>}
        {auditError && <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900" role="alert">Backend audit history unavailable: {auditError}</p>}
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[['Active MPAs', aggregates.activeCount, 'MPAs currently in active status', '/dashboard/map', 'text-blue-700'], ['Pending Approvals', approvalError ? 'Unavailable' : approvalLoading ? '…' : pendingCount, approvalError ? 'Backend approval queue unavailable' : 'Backend requests requiring review', '/dashboard/admin-approvals', 'text-amber-700'], ['Open Incidents', openIncidents.length, `${highPriorityIncidents.length} high priority`, '/dashboard/field-incidents', 'text-red-700'], ['Reviewed MEAT Assessments', meatError ? 'Unavailable' : reviewedAssessments.length, meatError ? 'Backend MEAT data unavailable' : 'Backend assessments reviewed by Admin', '/dashboard/effectiveness', 'text-teal-700']].map(([label, value, description, route, color]) => (
            <button
              key={String(label)}
              type="button"
              onClick={() => navigate(String(route))}
              className="w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2"
              aria-label={`${label}: ${String(value)}. ${String(description)}`}
            >
              <Card className="h-full cursor-pointer border-t-4 border-t-slate-200 transition-shadow hover:shadow-md">
                <CardHeader className="pb-2">
                  <CardDescription className="text-slate-800">{label}</CardDescription>
                  <CardTitle className={`text-3xl ${color}`}>{value}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-sm text-slate-800">{description}</p>
                </CardContent>
              </Card>
            </button>
          ))}
        </div>
        <Card><CardHeader><div className="flex items-center justify-between gap-3"><div><CardTitle>Requires Attention</CardTitle><CardDescription>Backend approval requests and submitted assessments awaiting Admin action.</CardDescription></div><Button variant="outline" size="sm" onClick={() => navigate('/dashboard/admin-approvals')}>Review Approvals</Button></div></CardHeader><CardContent>{approvalLoading && <p className="py-3 text-sm text-slate-600" role="status">Loading backend approval requests…</p>}{approvalError && <p className="py-3 text-sm text-red-700" role="alert">Approval requests unavailable: {approvalError}</p>}{!approvalLoading && !approvalError && attentionItems.length === 0 ? <p className="py-5 text-sm text-slate-600">No pending actions. All current requests have been reviewed.</p> : <div className="divide-y">{attentionItems.map((item, index) => <div key={`${item.type}-${item.title}-${index}`} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{item.type}</Badge><span className="font-medium text-slate-900">{item.title}</span></div><p className="mt-1 text-sm text-slate-500">Submitted by {item.submittedBy || 'Staff'} · {formatDate(item.date)}</p></div><Button size="sm" variant="outline" onClick={() => navigate(item.route)}>Review</Button></div>)}</div>}</CardContent></Card>
        <div className="grid gap-6 lg:grid-cols-2">
          <Card><CardHeader><div className="flex items-center justify-between gap-3"><div><CardTitle>MPA Management</CardTitle><CardDescription>Operational lifecycle counts and retained MPA records.</CardDescription></div><Button size="sm" variant="outline" onClick={() => navigate('/dashboard/map')}>View MPA Map</Button></div></CardHeader><CardContent><div className="grid grid-cols-2 gap-3 text-center sm:grid-cols-4">          <div className="rounded-md bg-blue-50 p-3"><p className="text-2xl font-semibold text-blue-700">{mpaCount}</p><p className="kpi-light-card-label text-xs font-medium text-slate-900">Total retained</p></div><div className="rounded-md bg-green-50 p-3"><p className="text-2xl font-semibold text-green-700">{aggregates.activeCount}</p><p className="kpi-light-card-label text-xs font-medium text-slate-900">Active</p></div><div className="rounded-md bg-slate-100 p-3"><p className="text-2xl font-semibold text-slate-700">{aggregates.archivedCount}</p><p className="kpi-light-card-label text-xs font-medium text-slate-900">Archived</p></div><div className="rounded-md bg-amber-50 p-3"><p className="text-2xl font-semibold text-amber-700">{new Set([...draftMpas.map((mpa) => mpa.id), ...allMpas.filter((mpa) => mpa.status === 'pending' || mpa.status === 'review').map((mpa) => mpa.id)]).size}</p><p className="kpi-light-card-label text-xs font-medium text-slate-900">Draft / pending</p></div></div></CardContent></Card>
          <Card><CardHeader><div className="flex items-center justify-between gap-3"><div><CardTitle>Management Effectiveness</CardTitle><CardDescription>Backend MEAT assessment workflow.</CardDescription></div><Button size="sm" variant="outline" onClick={() => navigate('/dashboard/effectiveness')}>View Effectiveness</Button></div></CardHeader><CardContent>{meatError ? <p className="py-4 text-sm text-red-700" role="alert">Backend MEAT data is unavailable: {meatError}</p> : <div className="grid grid-cols-2 gap-3 text-sm"><div><p className="text-2xl font-semibold text-teal-700">{reviewedAssessments.length}</p><p className="text-slate-500">Reviewed assessments</p></div><div><p className="text-2xl font-semibold text-slate-800">{submittedAssessments.length}</p><p className="text-slate-500">Awaiting Admin review</p></div></div>}</CardContent></Card>
          <Card><CardHeader><div className="flex items-center justify-between gap-3"><div><CardTitle>Field Operations</CardTitle><CardDescription>Current incident workload from backend records.</CardDescription></div><Button size="sm" variant="outline" onClick={() => navigate('/dashboard/field-incidents')}>View Field Incidents</Button></div></CardHeader><CardContent><div className="mb-4 grid grid-cols-3 gap-3 text-center"><div><p className="text-2xl font-semibold text-red-700">{openIncidents.length}</p><p className="text-xs text-slate-500">Open / investigating</p></div><div><p className="text-2xl font-semibold text-orange-700">{highPriorityIncidents.length}</p><p className="text-xs text-slate-500">High priority</p></div><div><p className="text-2xl font-semibold text-slate-800">{approvedIncidents.length}</p><p className="text-xs text-slate-500">Approved records</p></div></div><p className="text-sm text-slate-600">{approvedIncidents.filter((incident) => incident.status === 'Resolved').length} resolved incidents are retained in the operational log.</p></CardContent></Card>
          <Card><CardHeader><div className="flex items-center justify-between gap-3"><div><CardTitle>Quick Actions</CardTitle><CardDescription>Open the working modules used for administration.</CardDescription></div></div></CardHeader><CardContent className="flex flex-wrap gap-2">{[['Approvals', '/dashboard/admin-approvals'], ['Map', '/dashboard/map'], ['Effectiveness', '/dashboard/effectiveness'], ['Ordinances', '/dashboard/ordinances'], ['Reports', '/dashboard/reports'], ['Audit Logs', '/dashboard/audit-logs'], ['System Settings', '/dashboard/system-settings']].map(([label, route]) => <Button key={label} size="sm" variant="outline" onClick={() => navigate(route)}>{label}</Button>)}</CardContent></Card>
          {ecosystemSummaryCard}
        </div>
        <Card><CardHeader><div className="flex items-center justify-between gap-3"><div><CardTitle>Recent Activity</CardTitle><CardDescription>Recent successful events from the system audit log.</CardDescription></div><Button size="sm" variant="outline" onClick={() => navigate('/dashboard/audit-logs')}>View Audit Logs</Button></div></CardHeader><CardContent>{recentActivity.length === 0 ? <p className="py-4 text-sm text-slate-600">No recent system activity recorded.</p> : <div className="divide-y">{recentActivity.map((entry) => <div key={entry.id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between"><div><p className="font-medium text-slate-900">{entry.action}</p><p className="text-sm text-slate-500">{entry.user}{entry.target ? ` · ${entry.target}` : ''}</p></div><time className="text-sm text-slate-500">{formatDate(entry.timestamp)}</time></div>)}</div>}</CardContent></Card>
      </div>
    );
  }

  // Staff users see field tools
  if (user?.role === 'staff') {
    const myAssessments = assessments.filter((assessment) => assessment.submittedBy === user.id);
    const myPendingRequests = getPendingApprovalRequests(approvalRequests);
    const myNotifications = notifications;
    const incidentsForStaff = incidents.filter((incident) => incident.reportedById === user.id);
    const operationalIncidents = incidentsForStaff.filter((incident) => incident.reviewStatus === "approved");
    const openIncidents = operationalIncidents.filter((incident) => incident.status === 'Open' || incident.status === 'Investigating');
    const highPriorityIncidents = openIncidents.filter((incident) => incident.priority === 'HIGH' || incident.priority === 'CRITICAL');
    const returnedAssessments = myAssessments.filter((assessment) => assessment.status === 'Returned');
    const pendingAssessments = myAssessments.filter((assessment) => assessment.status === 'Submitted');
    const draftAssessments = myAssessments.filter((assessment) => assessment.status === 'Draft');
    const reviewedAssessments = myAssessments.filter((assessment) => assessment.status === 'Reviewed').sort((a, b) => b.assessmentDate.localeCompare(a.assessmentDate));
    const myPendingWork = [
      ...returnedAssessments.map((assessment) => ({ type: 'Action required', title: assessment.mpaName, status: 'Returned for revision', date: assessment.assessmentDate, route: '/dashboard/effectiveness', urgent: true })),
      ...draftAssessments.map((assessment) => ({ type: 'MEAT draft', title: assessment.mpaName, status: 'Draft', date: assessment.assessmentDate, route: '/dashboard/effectiveness', urgent: false })),
      ...pendingAssessments.map((assessment) => ({ type: 'MEAT assessment', title: assessment.mpaName, status: 'Awaiting Admin review', date: assessment.assessmentDate, route: '/dashboard/effectiveness', urgent: false })),
      ...myPendingRequests.map((request) => ({
        type: `${request.requestType} · ${request.action}`,
        title: request.targetComponentName || request.targetMpaName || request.id,
        status: 'Awaiting Admin review',
        date: request.submittedAt,
        route: '/dashboard/notifications',
        urgent: false,
      })),
    ];
    const staffActivity = auditLogs.filter((entry) => entry.status === 'Success' && (entry.user === user.email || entry.role === 'staff')).slice(0, 5);
    const formatDate = (value: string) => { try { return new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch { return value; } };

    return (
      <div className="space-y-6">
        <div><h2 className="text-2xl font-bold text-slate-950 md:text-3xl">Staff Overview</h2><p className="mt-1 text-sm text-slate-600 md:text-base">Monitor your MPA activities, field operations, assessments, and submitted requests.</p></div>
        {notificationError && <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900" role="alert">Backend notifications are unavailable: {notificationError}</p>}
        {incidentError && <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900" role="alert">Backend incident data unavailable: {incidentError}</p>}
        {meatError && <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900" role="alert">Backend MEAT data unavailable: {meatError}</p>}
        {auditError && <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900" role="alert">Backend audit history unavailable: {auditError}</p>}
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[['Active MPAs', allMpas.filter((mpa) => mpa.status === 'active').length, 'Areas available for staff work', '/dashboard/map', 'text-blue-700'], ['My Pending Work', myPendingWork.length, 'Requests and assessments', '/dashboard/notifications', 'text-amber-700'], ['Open Incidents', openIncidents.length, `${highPriorityIncidents.length} high priority`, '/dashboard/field-incidents', 'text-red-700'], ['Assessments', returnedAssessments.length, `${pendingAssessments.length} awaiting review`, '/dashboard/effectiveness', 'text-teal-700']].map(([label, value, description, route, color]) => <Card key={String(label)} className="cursor-pointer border-t-4 border-t-slate-200 transition-shadow hover:shadow-md" onClick={() => navigate(String(route))}><CardHeader className="pb-2"><CardDescription className="text-fg">{label}</CardDescription><CardTitle className={`text-3xl ${color}`}>{value}</CardTitle></CardHeader><CardContent><p className="text-sm text-fg">{description}</p></CardContent></Card>)}</div>
        {returnedAssessments.length > 0 && <Card className="border-l-4 border-l-amber-500 bg-amber-50"><CardContent className="flex flex-col gap-3 pt-6 sm:flex-row sm:items-center sm:justify-between"><div><Badge className="bg-amber-200 text-amber-900">Action Required</Badge><h3 className="mt-2 font-semibold text-amber-950">Returned MEAT assessment</h3><p className="text-sm text-amber-900">{returnedAssessments[0].assessmentDate} - {returnedAssessments[0].mpaName}. Admin feedback is available.</p></div><Button size="sm" onClick={() => navigate('/dashboard/effectiveness')}>Continue Assessment</Button></CardContent></Card>}
        <Card><CardHeader><div className="flex items-center justify-between gap-3"><div><CardTitle>My Pending Work</CardTitle><CardDescription>Requests and assessments associated with your Staff account.</CardDescription></div><Button size="sm" variant="outline" onClick={() => navigate('/dashboard/notifications')}>View Requests</Button></div></CardHeader><CardContent>{myPendingWork.length === 0 ? <p className="py-4 text-sm text-slate-600">You're all caught up.</p> : <div className="divide-y">{myPendingWork.slice(0, 8).map((item, index) => <div key={`${item.type}-${item.title}-${index}`} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"><div><div className="flex flex-wrap items-center gap-2"><Badge className={item.urgent ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700'}>{item.type}</Badge><span className="font-medium text-slate-900">{item.title}</span></div><p className="mt-1 text-sm text-slate-500">{item.status} · {formatDate(item.date)}</p></div><Button size="sm" variant="outline" onClick={() => navigate(item.route)}>{item.urgent || item.type.includes('assessment') ? 'Continue' : 'View'}</Button></div>)}</div>}</CardContent></Card>
        <div className="grid gap-6 lg:grid-cols-2"><Card><CardHeader><div className="flex items-center justify-between gap-3"><div><CardTitle>Field Operations</CardTitle><CardDescription>Incidents recorded by your Staff account.</CardDescription></div><Button size="sm" variant="outline" onClick={() => navigate('/dashboard/field-incidents')}>View Field Incidents</Button></div></CardHeader><CardContent><div className="grid grid-cols-3 gap-3 text-center"><div><p className="text-2xl font-semibold text-red-700">{openIncidents.length}</p><p className="text-xs text-slate-500">Open</p></div><div><p className="text-2xl font-semibold text-orange-700">{highPriorityIncidents.length}</p><p className="text-xs text-slate-500">High priority</p></div><div><p className="text-2xl font-semibold text-indigo-700">{operationalIncidents.filter((incident) => incident.status === 'Investigating').length}</p><p className="text-xs text-slate-500">Investigating</p></div></div>{incidentsForStaff.length === 0 && <p className="mt-4 text-sm text-slate-600">No incident reports recorded.</p>}</CardContent></Card>
        <Card><CardHeader><div className="flex items-center justify-between gap-3"><div><CardTitle>Management Effectiveness</CardTitle><CardDescription>Your backend MEAT assessment workflow status.</CardDescription></div><Button size="sm" variant="outline" onClick={() => navigate('/dashboard/effectiveness')}>Open Effectiveness</Button></div></CardHeader><CardContent>{meatError ? <p className="text-sm text-red-700" role="alert">Backend MEAT data is unavailable.</p> : <div className="grid grid-cols-2 gap-3 text-sm"><div><p className="text-2xl font-semibold text-slate-800">{draftAssessments.length}</p><p className="text-slate-500">Drafts</p></div><div><p className="text-2xl font-semibold text-blue-700">{pendingAssessments.length}</p><p className="text-slate-500">Awaiting review</p></div><div><p className="text-2xl font-semibold text-amber-700">{returnedAssessments.length}</p><p className="text-slate-500">Returned</p></div><div><p className="text-2xl font-semibold text-green-700">{reviewedAssessments.length}</p><p className="text-slate-500">Reviewed</p></div></div>}</CardContent></Card>
        <Card><CardHeader><div className="flex items-center justify-between gap-3"><div><CardTitle>MPA Management</CardTitle><CardDescription>Backend MPA records and approval requests from the backend workflow.</CardDescription></div><Button size="sm" variant="outline" onClick={() => navigate('/dashboard/map')}>Open MPA Map</Button></div></CardHeader><CardContent><div className="grid grid-cols-3 gap-3 text-center"><div><p className="text-2xl font-semibold text-blue-700">{allMpas.filter((mpa) => mpa.status === 'active' && !mpa.archived && !mpa.archivedAt).length}</p><p className="text-xs text-slate-500">Active MPAs</p></div><div><p className="text-2xl font-semibold text-amber-700">{draftMpas.length}</p><p className="text-xs text-slate-500">Draft boundaries</p></div><div><p className="text-2xl font-semibold text-indigo-700">{myPendingRequests.length}</p><p className="text-xs text-slate-500">My pending requests</p></div></div>{approvalError && <p role="alert" className="mt-3 text-sm text-red-700">Approval requests could not be loaded: {approvalError}</p>}</CardContent></Card>
        <Card><CardHeader><div className="flex items-center justify-between gap-3"><div><CardTitle>Ordinances</CardTitle><CardDescription>Published ordinance records are managed separately from approval workflows.</CardDescription></div><Button size="sm" variant="outline" onClick={() => navigate('/dashboard/ordinances')}>View Ordinances</Button></div></CardHeader><CardContent><p className="text-sm text-slate-600">Ordinance submissions are not available in the backend approval workflow.</p></CardContent></Card></div>
        <div className="grid gap-6 lg:grid-cols-2">                <Card><CardHeader><div className="flex items-center justify-between gap-3"><div><CardTitle>Notifications</CardTitle><CardDescription>System updates for your account.</CardDescription></div><Button size="sm" variant="outline" onClick={() => navigate('/dashboard/notifications')}>View Notifications</Button></div></CardHeader><CardContent>{myNotifications.length === 0 ? <p className="py-4 text-sm text-slate-600">No notifications yet.</p> : <div className="divide-y">{myNotifications.slice(0, 5).map((notification) => <div key={notification.id} className="py-3"><div className="flex items-center gap-2"><Badge className={notification.read ? 'bg-slate-100 text-slate-700' : 'bg-blue-100 text-blue-800'}>{notification.read ? 'Read' : 'New'}</Badge><p className="font-medium text-slate-900">{notification.message}</p></div><p className="mt-1 text-sm text-slate-500">{formatDate(notification.createdAt)}</p></div>)}</div>}</CardContent></Card><Card><CardHeader><CardTitle>Recent Staff Activity</CardTitle><CardDescription>Your recent successful system actions.</CardDescription></CardHeader><CardContent>{staffActivity.length === 0 ? <p className="py-4 text-sm text-slate-600">No recent system activity recorded.</p> : <div className="divide-y">{staffActivity.map((entry) => <div key={entry.id} className="py-3"><p className="font-medium text-slate-900">{entry.action}</p><p className="text-sm text-slate-500">{entry.target || entry.module || 'Staff workspace'} · {formatDate(entry.timestamp)}</p></div>)}</div>}</CardContent></Card></div>
        <Card><CardHeader><CardTitle>Quick Actions</CardTitle><CardDescription>Open the tools used in daily MPA field work.</CardDescription></CardHeader><CardContent className="flex flex-wrap gap-2"><Button onClick={() => navigate('/dashboard/effectiveness?new=1')}>New Assessment</Button><Button variant="outline" onClick={() => navigate('/dashboard/field-incident-log')}>Log Field Incident</Button><Button variant="outline" onClick={() => navigate('/dashboard/map')}>MPA Map</Button><Button variant="outline" onClick={() => navigate('/dashboard/ordinances')}>Ordinances</Button><Button variant="outline" onClick={() => navigate('/dashboard/notifications')}>Notifications{unreadNotificationCount > 0 ? ` (${unreadNotificationCount})` : ''}</Button></CardContent></Card>
        <div className="grid gap-6 lg:grid-cols-2">{ecosystemSummaryCard}</div>
      </div>
    );
  }

  const aggregates = getDashboardAggregates(allMpas, [], incidents.filter((incident) => incident.reviewStatus === "approved"));
  const activeMpas = aggregates.activeMpas;
  const totalArea = aggregates.activeAreaHa;
  const knownAreaDenominator = totalArea ?? 0;
  const activeMpasWithCalculatedArea = aggregates.activeMpas.filter((mpa) => currentMpaAreaHa(mpa) !== undefined).length;
  const ecosystemCoverage = aggregateBaselineHectares(
    ecosystemRecords,
    new Set(activeMpas.map((mpa) => mpa.id)),
  );
  const ecosystemTotals = ecosystemCoverage.totalsByType;
  const hasRecordedEcosystemArea = Object.values(ecosystemCoverage.recordCountsByType)
    .some((count) => count > 0);
  const totalEcosystemArea = ecosystemTotals.mangrove
    + ecosystemTotals.seagrass
    + ecosystemTotals["coral-reef"];
  const reviewedMeatAssessments = assessments.filter((assessment) => assessment.status === "Reviewed");
  const activeOrdinances = ordinances.filter((ordinance) =>
    ordinance.lifecycleStatus === "active"
    && (ordinance.legalStatus === "active" || ordinance.legalStatus === "amended"));
  const recentMpaActivity = auditLogs.filter((entry) => entry.mpaId || entry.module === "MPA System").slice(0, 3);

  // Data for MPA type distribution
  const typeColors = ['#0ea5e9', '#14b8a6', '#22c55e', '#eab308', '#8b5cf6', '#f97316'];
  const mpaTypeData = [...activeMpas.reduce((counts, mpa) => {
    counts.set(mpa.type, (counts.get(mpa.type) || 0) + 1);
    return counts;
  }, new Map<string, number>())].map(([type, value], index) => ({
    name: type.replace(/-/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()),
    value,
    color: typeColors[index % typeColors.length],
    id: `type-${type}`,
  }));

  // Ecosystem composition data
  const ecosystemData = [
    { habitat: 'Mangrove', area: ecosystemCoverage.recordCountsByType.mangrove ? ecosystemTotals.mangrove : undefined, color: '#16a34a', id: 'eco-mangrove' },
    { habitat: 'Seagrass', area: ecosystemCoverage.recordCountsByType.seagrass ? ecosystemTotals.seagrass : undefined, color: '#14b8a6', id: 'eco-seagrass' },
    { habitat: 'Coral Reef', area: ecosystemCoverage.recordCountsByType["coral-reef"] ? ecosystemTotals["coral-reef"] : undefined, color: '#f97316', id: 'eco-coral' },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h2 className="text-2xl md:text-3xl font-bold text-gray-900">
          MPA Management Dashboard
        </h2>
        <p className="text-sm md:text-base text-gray-600 mt-1">
          Real-time overview of Puerto Princesa's Marine Protected Areas
        </p>
      </div>
      {auditError && <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900" role="alert">Backend audit history unavailable: {auditError}</p>}

      <div className="grid gap-6 md:grid-cols-3">
        <Card className="cursor-pointer transition-shadow hover:shadow-lg hover:border-indigo-400">
          <CardHeader>
            <PenTool className="h-8 w-8 text-indigo-600 mb-2" />
            <CardTitle>Map Editor</CardTitle>
            <CardDescription>View approved MPA boundaries and directly manage spatial data</CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              onClick={() => navigate('/dashboard/map')}
              className="w-full gap-2 bg-gradient-to-r from-blue-600 to-teal-600"
            >
              <PenTool className="h-4 w-4" />
              Open Map Editor
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* Key Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <Card className="border-l-4 border-l-blue-600">
          <CardHeader className="pb-3">
            <CardDescription>Total Protected Area</CardDescription>
            <CardTitle className="text-3xl">{totalArea === undefined ? "Not available" : `${formatArea(totalArea)} ha`}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2 text-sm text-blue-600">
              <MapPin className="w-4 h-4" />
              <span>{activeMpasWithCalculatedArea} of {aggregates.activeCount} active MPAs with calculated area · overlaps counted once</span>
            </div>
          </CardContent>
        </Card>

        <Card className="border-l-4 border-l-teal-600">
          <CardHeader className="pb-3">
            <CardDescription>Reviewed MEAT Assessments</CardDescription>
            <CardTitle className="text-3xl">{meatError ? "Unavailable" : reviewedMeatAssessments.length}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2 text-sm text-teal-600">
              <TrendingUp className="w-4 h-4" />
              <span>{meatError ? "Backend MEAT data is unavailable" : "Backend assessments reviewed by Admin"}</span>
            </div>
          </CardContent>
        </Card>

        <Card className="border-l-4 border-l-green-600">
          <CardHeader className="pb-3">
            <CardDescription>Baseline Ecosystem Coverage</CardDescription>
            <CardTitle className="text-3xl">
              {ecosystemLoading
                ? "Loading"
                : ecosystemError
                  ? "Unavailable"
                  : hasRecordedEcosystemArea
                    ? `${formatArea(totalEcosystemArea)} ha`
                    : "Not recorded"}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2 text-sm text-green-600">
              <Trees className="w-4 h-4" />
              <span>
                {ecosystemError
                  ? "Backend ecosystem records are unavailable"
                  : ecosystemLoading
                    ? "Loading backend ecosystem records"
                    : "Declared baseline coverage; not monitoring observations"}
              </span>
            </div>
          </CardContent>
        </Card>

        <Card className="border-l-4 border-l-amber-600">
          <CardHeader className="pb-3">
            <CardDescription>Compliance Status</CardDescription>
            <CardTitle className="text-3xl">{ordinanceError ? "—" : ordinanceLoading ? "…" : activeOrdinances.length}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2 text-sm text-amber-600">
              <Shield className="w-4 h-4" />
              <span>{ordinanceError ? "Backend ordinance count unavailable" : "Backend legal records: active or amended, not retired"}</span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Management Effectiveness</CardTitle>
            <CardDescription>Backend MEAT assessments are available in the assessment workspace.</CardDescription>
          </CardHeader>
          <CardContent>
            {meatError
              ? <p className="py-4 text-sm text-red-700" role="alert">Backend MEAT data is unavailable: {meatError}</p>
              : <p className="py-4 text-sm text-slate-600">{reviewedMeatAssessments.length} reviewed backend assessments. Open the assessment workspace for MEAT results.</p>}
            <Button size="sm" variant="outline" onClick={() => navigate('/dashboard/effectiveness')}>Open MEAT Assessments</Button>
          </CardContent>
        </Card>

        {/* MPA Type Distribution */}
        <Card>
          <CardHeader>
            <CardTitle>MPA Type Distribution</CardTitle>
            <CardDescription>Classification of Protected Areas</CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={300}>
              <PieChart>
                <Pie
                  data={mpaTypeData}
                  cx="50%"
                  cy="50%"
                  labelLine={false}
                  label={({ name, value }) => `${name}: ${value}`}
                  outerRadius={100}
                  fill="#8884d8"
                  dataKey="value"
                >
                  {mpaTypeData.map((entry) => (
                    <Cell key={entry.id} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      {/* Ecosystem Breakdown */}
      <Card>
        <CardHeader>
          <CardTitle>Baseline Ecosystem Coverage</CardTitle>
          <CardDescription>Declared ecosystem coverage across active MPAs; not monitoring observations</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            {ecosystemData.map((ecosystem) => (
              <div key={ecosystem.habitat} className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {ecosystem.habitat === 'Mangrove' && <Trees className="w-4 h-4 text-green-600" />}
                    {ecosystem.habitat === 'Seagrass' && <Leaf className="w-4 h-4 text-teal-600" />}
                    {ecosystem.habitat === 'Coral Reef' && <Waves className="w-4 h-4 text-orange-600" />}
                    <span className="font-medium">{ecosystem.habitat}</span>
                  </div>
                  <span className="font-bold" style={{ color: ecosystem.color }}>
                    {ecosystemLoading
                      ? "Loading"
                      : ecosystemError
                        ? "Unavailable"
                        : ecosystem.area === undefined
                          ? "Not recorded"
                          : `${formatArea(ecosystem.area)} ha`}
                  </span>
                </div>
                <Progress 
                  value={ecosystem.area === undefined || knownAreaDenominator <= 0 ? 0 : (ecosystem.area / knownAreaDenominator) * 100}
                  className="h-3"
                  style={{ 
                    backgroundColor: `${ecosystem.color}20`,
                  }}
                />
                <p className="text-xs text-gray-500">
                  {ecosystemLoading
                    ? "Loading ecosystem totals"
                    : ecosystemError
                      ? "Totals are unavailable until backend data can be loaded"
                      : ecosystem.area === undefined
                        ? "No recorded coverage"
                        : knownAreaDenominator > 0
                          ? `${((ecosystem.area / knownAreaDenominator) * 100).toFixed(1)}% of known calculated MPA area`
                          : "MPA area is not available"}
                </p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Recent MPA activity */}
      <Card>
        <CardHeader>
          <CardTitle>Recent MPA Activity</CardTitle>
          <CardDescription>Latest backend audit entries related to MPA records</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            {recentMpaActivity.map((entry) => (
              <div key={entry.id} className="flex items-center justify-between gap-3 p-4 rounded-lg bg-gray-50">
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    <h4 className="font-semibold text-gray-900">{entry.mpaName || entry.target || "MPA record"}</h4>
                    <Badge variant={entry.status === "Success" ? "default" : "secondary"} className="text-xs">{entry.status}</Badge>
                  </div>
                  <p className="text-sm text-gray-600 mt-1">
                    {entry.action} · {entry.details || ""}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-gray-500">{entry.timestamp ? new Date(entry.timestamp).toLocaleDateString() : "Date unavailable"}</p>
                </div>
              </div>
            ))}
            {recentMpaActivity.length === 0 && <p className="py-4 text-sm text-slate-500">No recent MPA audit activity is available.</p>}
          </div>
        </CardContent>
      </Card>

    </div>
  );
}