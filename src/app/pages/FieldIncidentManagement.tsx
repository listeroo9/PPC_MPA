import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useMpa } from '../contexts/MpaContext';
import { logAuditEvent } from '../services/auditLogger';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Badge } from '../components/ui/badge';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/ui/dialog';
import { Search, ArrowUpDown, CheckCircle2, ShieldAlert } from 'lucide-react';
import { FieldIncident } from './FieldIncidentLog';

const FIELD_INCIDENTS_KEY = 'field_incidents';
const PRIORITY_OPTIONS = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
const STATUS_OPTIONS = ['Open', 'Investigating', 'Resolved', 'Archived'] as const;
const SORT_OPTIONS = ['newest', 'oldest', 'priority'] as const;

type PriorityOption = typeof PRIORITY_OPTIONS[number];
type StatusOption = typeof STATUS_OPTIONS[number];
type SortOption = typeof SORT_OPTIONS[number];

const getPriorityBadgeClass = (priority: string) => {
  switch (priority) {
    case 'CRITICAL':
      return 'bg-red-100 text-red-800';
    case 'HIGH':
      return 'bg-orange-100 text-orange-800';
    case 'MEDIUM':
      return 'bg-yellow-100 text-yellow-800';
    default:
      return 'bg-green-100 text-green-800';
  }
};

const getStatusBadgeClass = (status: string) => {
  switch (status) {
    case 'Open':
      return 'bg-blue-100 text-blue-800';
    case 'Investigating':
      return 'bg-indigo-100 text-indigo-800';
    case 'Resolved':
      return 'bg-emerald-100 text-emerald-800';
    case 'Archived':
      return 'bg-slate-100 text-slate-700';
    default:
      return 'bg-slate-100 text-slate-700';
  }
};

const priorityRank = (priority: PriorityOption) => {
  switch (priority) {
    case 'CRITICAL':
      return 4;
    case 'HIGH':
      return 3;
    case 'MEDIUM':
      return 2;
    case 'LOW':
      return 1;
    default:
      return 0;
  }
};

const formatDateTime = (value: string) => {
  try {
    return new Date(value).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return value;
  }
};

export default function FieldIncidentManagement() {
  const { user } = useAuth();
  const { activeMpas } = useMpa();
  const [incidents, setIncidents] = useState<FieldIncident[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<'All' | PriorityOption>('All');
  const [statusFilter, setStatusFilter] = useState<'All' | StatusOption>('All');
  const [violationFilter, setViolationFilter] = useState<'All' | string>('All');
  const [mpaFilter, setMpaFilter] = useState<'All' | string>('All');
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [detailOpen, setDetailOpen] = useState(false);
  const [selectedIncident, setSelectedIncident] = useState<FieldIncident | null>(null);
  const [selectedStatus, setSelectedStatus] = useState<StatusOption>('Open');

  useEffect(() => {
    try {
      const stored = localStorage.getItem(FIELD_INCIDENTS_KEY);
      if (!stored) {
        setIncidents([]);
        return;
      }
      setIncidents(JSON.parse(stored) as FieldIncident[]);
    } catch {
      setIncidents([]);
    }
  }, []);

  const violationTypes = useMemo(
    () =>
      Array.from(
        new Set(
          incidents
            .map((incident) => incident.violationType)
            .filter((violation) => violation && violation.trim() !== ''),
        ),
      ).sort(),
    [incidents],
  );

  const filteredIncidents = useMemo(() => {
    const normalizedSearch = searchTerm.trim().toLowerCase();

    return incidents
      .filter((incident) => {
        const id = incident.id || '';
        const violationType = incident.violationType || '';
        const location = incident.location || '';
        const mpaName = incident.mpaName || '';
        const createdBy = incident.createdBy || '';
        const priority = incident.priority || 'LOW';
        const status = incident.status || 'Open';

        const searchMatches =
          normalizedSearch.length === 0 ||
          id.toLowerCase().includes(normalizedSearch) ||
          violationType.toLowerCase().includes(normalizedSearch) ||
          location.toLowerCase().includes(normalizedSearch) ||
          mpaName.toLowerCase().includes(normalizedSearch) ||
          createdBy.toLowerCase().includes(normalizedSearch);

        const priorityMatches = priorityFilter === 'All' || priority === priorityFilter;
        const statusMatches = statusFilter === 'All' || status === statusFilter;
        const violationMatches =
          violationFilter === 'All' || violationType === violationFilter;
        const mpaMatches = mpaFilter === 'All' || (mpaFilter === 'UNMAPPED' ? !incident.mpaId : incident.mpaId === mpaFilter);

        return searchMatches && priorityMatches && statusMatches && violationMatches && mpaMatches;
      })
      .sort((a, b) => {
        if (sortBy === 'oldest') {
          return new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
        }

        if (sortBy === 'priority') {
          return priorityRank((b.priority || 'LOW') as PriorityOption) - priorityRank((a.priority || 'LOW') as PriorityOption);
        }

        return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
      });
  }, [incidents, priorityFilter, statusFilter, violationFilter, mpaFilter, searchTerm, sortBy]);

  const summary = useMemo(
    () => ({
      total: incidents.length,
      critical: incidents.filter((incident) => incident.priority === 'CRITICAL').length,
      open: incidents.filter((incident) => incident.status === 'Open').length,
      resolved: incidents.filter((incident) => incident.status === 'Resolved').length,
    }),
    [incidents],
  );

  const canEditStatus = user?.role === 'admin';
  const canUpdateStatus = canEditStatus || user?.role === 'staff';
  const availableStatuses = canEditStatus
    ? STATUS_OPTIONS
    : (['Open', 'Investigating', 'Resolved'] as const);

  const handleOpenDetails = (incident: FieldIncident) => {
    setSelectedIncident(incident);
    setSelectedStatus(incident.status as StatusOption);
    setDetailOpen(true);
  };

  const closeDetails = () => {
    setDetailOpen(false);
    setSelectedIncident(null);
  };

  const saveStatusUpdate = () => {
    if (!selectedIncident || selectedStatus === selectedIncident.status) {
      closeDetails();
      return;
    }

    const updatedIncidents = incidents.map((incident) =>
      incident.id === selectedIncident.id ? { ...incident, status: selectedStatus } : incident,
    );

    setIncidents(updatedIncidents);
    localStorage.setItem(FIELD_INCIDENTS_KEY, JSON.stringify(updatedIncidents));

    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: 'Incident Status Updated',
      target: selectedIncident.id,
      details: `${selectedIncident.status} -> ${selectedStatus}`,
      status: 'Success',
      module: 'Incident Management',
    });

    setSelectedIncident({ ...selectedIncident, status: selectedStatus });
    closeDetails();
  };

  return (
    <div className="min-h-screen bg-gray-50 p-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div className="mb-4 flex min-w-0 flex-col gap-4 rounded-3xl bg-white p-4 shadow-sm sm:p-6 2xl:flex-row 2xl:items-center 2xl:justify-between">
          <div className="min-w-0">
            <h1 className="text-3xl font-bold text-slate-950">Field Incident Management</h1>
            <p className="mt-2 text-sm text-slate-500">
              Manage all staff-submitted field incidents and track operational response status.
            </p>
          </div>
          <div className="grid w-full min-w-0 grid-cols-2 gap-3 sm:grid-cols-4 2xl:w-auto 2xl:flex-1">
            <Card className="min-w-0 bg-slate-50 p-3 sm:p-4">
              <CardTitle className="break-words text-center text-xs font-semibold leading-tight text-slate-900 sm:text-sm">Total Incidents</CardTitle>
              <CardContent className="p-0 pt-2">
                <p className="text-center text-2xl font-semibold leading-none tabular-nums text-slate-900 sm:text-3xl">{summary.total}</p>
              </CardContent>
            </Card>
            <Card className="min-w-0 bg-red-50 p-3 sm:p-4">
              <CardTitle className="break-words text-center text-xs font-semibold leading-tight text-slate-900 sm:text-sm">Critical</CardTitle>
              <CardContent className="p-0 pt-2">
                <p className="text-center text-2xl font-semibold leading-none tabular-nums text-red-800 sm:text-3xl">{summary.critical}</p>
              </CardContent>
            </Card>
            <Card className="min-w-0 bg-blue-50 p-3 sm:p-4">
              <CardTitle className="break-words text-center text-xs font-semibold leading-tight text-slate-900 sm:text-sm">Open Cases</CardTitle>
              <CardContent className="p-0 pt-2">
                <p className="text-center text-2xl font-semibold leading-none tabular-nums text-slate-900 sm:text-3xl">{summary.open}</p>
              </CardContent>
            </Card>
            <Card className="min-w-0 bg-emerald-50 p-3 sm:p-4">
              <CardTitle className="break-words text-center text-xs font-semibold leading-tight text-slate-900 sm:text-sm">Resolved</CardTitle>
              <CardContent className="p-0 pt-2">
                <p className="text-center text-2xl font-semibold leading-none tabular-nums text-emerald-800 sm:text-3xl">{summary.resolved}</p>
              </CardContent>
            </Card>
          </div>
        </div>

        <Card className="shadow-sm">
          <CardContent className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr_1fr_1fr]">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input
                  value={searchTerm}
                  onChange={(event) => setSearchTerm(event.target.value)}
                  placeholder="Search incident ID, violation, location, created by..."
                  className="pl-10"
                />
              </div>
              <Select value={priorityFilter} onValueChange={(value) => setPriorityFilter(value as 'All' | PriorityOption)}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Filter by priority" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="All">All Priorities</SelectItem>
                  {PRIORITY_OPTIONS.map((priority) => (
                    <SelectItem key={priority || 'unknown'} value={priority || 'unknown'}>
                      {priority}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value as 'All' | StatusOption)}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Filter by status" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="All">All Statuses</SelectItem>
                  {STATUS_OPTIONS.map((status) => (
                    <SelectItem key={status || 'unknown'} value={status || 'unknown'}>
                      {status}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={violationFilter} onValueChange={(value) => setViolationFilter(value as 'All' | string)}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Filter by violation" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="All">All Violation Types</SelectItem>
                  {violationTypes.map((violation) => (
                    <SelectItem key={violation || 'unknown'} value={violation || 'unknown'}>
                      {violation}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={mpaFilter} onValueChange={(value) => setMpaFilter(value as 'All' | string)}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Filter by MPA" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="All">All MPAs</SelectItem>
                  <SelectItem value="UNMAPPED">Outside MPA</SelectItem>
                  {activeMpas.map((mpa) => (
                    <SelectItem key={mpa.id} value={mpa.id}>
                      {mpa.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="text-sm text-slate-500">
                Showing {filteredIncidents.length} of {incidents.length} incidents
              </div>
              <div className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 shadow-sm">
                <ArrowUpDown className="h-4 w-4" />
                <span>Sort:</span>
                <Select value={sortBy} onValueChange={(value) => setSortBy(value as SortOption)}>
                  <SelectTrigger className="w-40">
                    <SelectValue placeholder="Sort order" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="newest">Newest First</SelectItem>
                    <SelectItem value="oldest">Oldest First</SelectItem>
                    <SelectItem value="priority">Highest Priority</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardContent>
        </Card>

        {incidents.length === 0 ? (
          <Card className="border-dashed border-slate-300 bg-white p-12 text-center">
            <div className="mx-auto flex max-w-md flex-col items-center justify-center gap-4 text-slate-600">
              <ShieldAlert className="h-12 w-12 text-slate-400" />
              <h2 className="text-2xl font-semibold text-slate-900">No field incidents found</h2>
              <p className="max-w-sm text-sm leading-6">
                Field incidents will appear here once staff submit them from the operational incident logging page.
              </p>
            </div>
          </Card>
        ) : (
          <Card className="overflow-x-auto bg-white shadow-sm">
            <table className="min-w-full border-separate border-spacing-y-2">
              <thead>
                <tr className="bg-slate-50 text-left text-sm uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-3">Incident ID</th>
                  <th className="px-4 py-3">Violation</th>
                  <th className="px-4 py-3">MPA</th>
                  <th className="px-4 py-3">Priority</th>
                  <th className="px-4 py-3">Severity</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Location</th>
                  <th className="px-4 py-3">Created By</th>
                  <th className="px-4 py-3">Created Date</th>
                </tr>
              </thead>
              <tbody>
                {filteredIncidents.map((incident) => (
                  <tr
                    key={incident.id}
                    className="cursor-pointer rounded-3xl border border-slate-200 bg-white shadow-sm transition hover:border-slate-300 hover:bg-slate-50"
                    onClick={() => handleOpenDetails(incident)}
                  >
                    <td className="px-4 py-4 font-mono text-sm text-slate-800">{incident.id}</td>
                    <td className="px-4 py-4 text-sm text-slate-800">{incident.violationType}</td>
                    <td className="px-4 py-4 text-sm text-slate-700">{incident.mpaName || <span className="text-slate-400">—</span>}</td>
                    <td className="px-4 py-4">
                      <Badge className={getPriorityBadgeClass(incident.priority)}>{incident.priority}</Badge>
                    </td>
                    <td className="px-4 py-4 text-sm text-slate-700">{incident.severity}</td>
                    <td className="px-4 py-4">
                      <Badge className={getStatusBadgeClass(incident.status)}>{incident.status}</Badge>
                    </td>
                    <td className="px-4 py-4 text-sm text-slate-700">{incident.location}</td>
                    <td className="px-4 py-4 text-sm text-slate-700">{incident.createdBy}</td>
                    <td className="px-4 py-4 text-sm text-slate-600">{formatDateTime(incident.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}

        <Dialog open={detailOpen} onOpenChange={(open) => { if (!open) closeDetails(); }}>
          <DialogContent className="max-w-4xl max-h-[70vh] overflow-hidden">
            <DialogHeader>
              <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <DialogTitle>Incident details</DialogTitle>
                  <DialogDescription>
                    Review the full field incident report and update status where needed.
                  </DialogDescription>
                </div>
                <DialogClose asChild>
                  <Button variant="ghost" size="sm">Close</Button>
                </DialogClose>
              </div>
            </DialogHeader>

            {selectedIncident ? (
              <div className="flex flex-col overflow-hidden">
                <div className="overflow-y-auto pr-2 pb-4 space-y-6" style={{ maxHeight: 'calc(70vh - 8rem)' }}>
                  <div className="grid gap-4 lg:grid-cols-2">
                    <div className="space-y-4 rounded-3xl border border-slate-200 bg-slate-50 p-4">
                      <div className="flex items-center justify-between gap-4">
                        <div>
                          <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Incident ID</p>
                          <p className="text-sm font-semibold text-slate-900">{selectedIncident.id}</p>
                        </div>
                        <Badge className={getStatusBadgeClass(selectedIncident.status)}>{selectedIncident.status}</Badge>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Violation Type</p>
                          <p className="text-sm font-medium text-slate-900">{selectedIncident.violationType}</p>
                        </div>
                        <div>
                          <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Location</p>
                          <p className="text-sm font-medium text-slate-900">{selectedIncident.location}</p>
                        </div>
                        <div>
                          <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Marine Protected Area</p>
                          <p className="text-sm font-medium text-slate-900">{selectedIncident.mpaName || <span className="text-slate-400">Not linked</span>}</p>
                        </div>
                        <div>
                          <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Priority</p>
                          <Badge className={getPriorityBadgeClass(selectedIncident.priority)}>{selectedIncident.priority}</Badge>
                        </div>
                        <div>
                          <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Severity</p>
                          <p className="text-sm font-medium text-slate-900">{selectedIncident.severity}</p>
                        </div>
                        {selectedIncident.latitude && selectedIncident.longitude && (
                          <div>
                            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Coordinates</p>
                            <p className="text-sm font-medium text-slate-900">{selectedIncident.latitude.toFixed(4)}, {selectedIncident.longitude.toFixed(4)}</p>
                          </div>
                        )}
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Created By</p>
                          <p className="text-sm font-medium text-slate-900">{selectedIncident.createdBy}</p>
                        </div>
                        <div>
                          <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Created At</p>
                          <p className="text-sm font-medium text-slate-900">{formatDateTime(selectedIncident.createdAt)}</p>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-4 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm">
                      <div>
                        <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Suspects</p>
                        <p className="text-sm text-slate-800">{selectedIncident.suspects || 'No details provided'}</p>
                      </div>
                      <div>
                        <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Evidence</p>
                        <p className="text-sm text-slate-800">{selectedIncident.evidence || 'No evidence details provided'}</p>
                      </div>
                      <div>
                        <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Staff Notes</p>
                        <p className="text-sm text-slate-800">{selectedIncident.notes || 'No notes provided'}</p>
                      </div>
                    </div>
                  </div>

                  <Card className="bg-slate-50">
                    <CardHeader>
                      <CardTitle>Rule-Based Assessment</CardTitle>
                      <CardDescription>Deterministic analysis results and recommended actions for this incident.</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      {selectedIncident.ruleBasedAnalysis ? (
                        <>
                          <div className="grid gap-4 md:grid-cols-2">
                            <div className="rounded-2xl bg-white p-4 shadow-sm">
                              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Assessment Summary</p>
                              <p className="mt-2 text-sm text-slate-700">{selectedIncident.ruleBasedAnalysis.summary || 'No summary available'}</p>
                            </div>
                            <div className="rounded-2xl bg-white p-4 shadow-sm">
                              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Recommended Action</p>
                              <p className="mt-2 text-sm text-slate-700">{selectedIncident.ruleBasedAnalysis.recommendedAction || 'No recommended action'}</p>
                            </div>
                          </div>
                          <div className="grid gap-4 md:grid-cols-3">
                            <div className="rounded-2xl bg-white p-4 shadow-sm">
                              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Suggested Severity</p>
                              <p className="mt-2 text-sm text-slate-700">{selectedIncident.ruleBasedAnalysis.suggestedSeverity || selectedIncident.severity || 'Unspecified'}</p>
                            </div>
                            <div className="rounded-2xl bg-white p-4 shadow-sm md:col-span-2">
                              <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Detected Factors</p>
                              <div className="mt-2 flex flex-wrap gap-2">
                                {selectedIncident.ruleBasedAnalysis.detectedRiskFactors && selectedIncident.ruleBasedAnalysis.detectedRiskFactors.length > 0 ? (
                                  selectedIncident.ruleBasedAnalysis.detectedRiskFactors.map((factor) => (
                                    <Badge key={factor} className="bg-amber-100 text-amber-800">{factor}</Badge>
                                  ))
                                ) : (
                                  <p className="text-sm text-slate-500">No factors detected.</p>
                                )}
                              </div>
                            </div>
                          </div>
                        </>
                      ) : (
                        <div className="rounded-2xl bg-white p-4 text-center shadow-sm">
                          <p className="text-sm text-slate-500">No analysis available for this incident record.</p>
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-[1fr_240px]">
                    <div className="rounded-3xl border border-slate-200 bg-slate-50 p-4">
                      <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Status management</p>
                      <p className="mt-1 text-sm text-slate-600">
                        {canUpdateStatus
                          ? 'Update the incident response status and record the decision in audit logs.'
                          : 'Your role can view incident details but cannot change status.'}
                      </p>
                      <div className="mt-4 space-y-3">
                        <Select
                          value={selectedStatus}
                          onValueChange={(value) => setSelectedStatus(value as StatusOption)}
                          disabled={!canUpdateStatus || selectedIncident.status === 'Archived'}
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue placeholder="Select status" />
                          </SelectTrigger>
                          <SelectContent>
                            {availableStatuses.map((status) => (
                              <SelectItem key={status || 'unknown'} value={status || 'unknown'}>
                                {status}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Button
                          type="button"
                          disabled={!canUpdateStatus || selectedIncident.status === 'Archived'}
                          onClick={saveStatusUpdate}
                          className="w-full"
                        >
                          Save status update
                        </Button>
                      </div>
                    </div>

                    <div className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm">
                      <div className="flex items-center gap-3 text-slate-700">
                        <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                        <div>
                          <p className="text-sm font-semibold">Audit & status tracking</p>
                          <p className="text-sm text-slate-500">Status changes are persisted immediately and logged under Incident Management.</p>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <DialogFooter>
                  <DialogClose asChild>
                    <Button variant="outline">Close</Button>
                  </DialogClose>
                </DialogFooter>
              </div>
            ) : (
              <div className="rounded-3xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-slate-500">
                <ShieldAlert className="mx-auto mb-3 h-10 w-10" />
                <p className="text-sm">Select an incident from the table to view full details.</p>
              </div>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
