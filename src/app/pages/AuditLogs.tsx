import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Input } from '../components/ui/input';
import { Badge } from '../components/ui/badge';
import { Search, FileText, X, ChevronDown } from 'lucide-react';
import { useState, useEffect } from 'react';
import { listAuditLogs, type AuditLogEntry } from '../api/audit';
import { getApiErrorMessage } from '../api/errors';
import { Sheet, SheetContent } from '../components/ui/sheet';
import { ListPagination } from '../components/ListPagination';

interface FilterState {
  searchTerm: string;
  statusFilter: 'All' | 'Success' | 'Failed';
  userFilter: string;
  actionFilter: string;
  moduleFilter: string;
  mpaFilter: string;
  roleFilter: string;
  dateFrom: string;
  dateTo: string;
}

export default function AuditLogs() {
  const [filters, setFilters] = useState<FilterState>({
    searchTerm: '',
    statusFilter: 'All',
    userFilter: '',
    actionFilter: '',
    moduleFilter: '',
    mpaFilter: '',
    roleFilter: '',
    dateFrom: '',
    dateTo: '',
  });
  const [selectedLog, setSelectedLog] = useState<AuditLogEntry | null>(null);
  const [showFilters, setShowFilters] = useState(false);

  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [count, setCount] = useState(0);
  const [page, setPage] = useState(1);
  const [hasPrevious, setHasPrevious] = useState(false);
  const [hasNext, setHasNext] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pageSize = 25;

  useEffect(() => {
    const controller = new AbortController();
    setIsLoading(true);
    setError(null);
    listAuditLogs({
      page,
      pageSize,
      search: filters.searchTerm,
      status: filters.statusFilter === 'All' ? undefined : filters.statusFilter.toLowerCase() as 'success' | 'failed',
      user: filters.userFilter,
      action: filters.actionFilter,
      module: filters.moduleFilter,
      mpaId: filters.mpaFilter,
      role: filters.roleFilter,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
      signal: controller.signal,
    })
      .then((response) => {
        setLogs(response.results);
        setCount(response.count);
        setHasPrevious(response.previous !== null);
        setHasNext(response.next !== null);
      })
      .catch((loadError: unknown) => {
        if (!controller.signal.aborted) {
          setLogs([]);
          setCount(0);
          setHasPrevious(false);
          setHasNext(false);
          setError(getApiErrorMessage(loadError));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });
    return () => controller.abort();
  }, [filters, page]);

  const updateFilter = <K extends keyof FilterState>(key: K, value: FilterState[K]) => {
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(1);
  };
  const filtered = logs;

  const resetFilters = () => {
    setFilters({
      searchTerm: '',
      statusFilter: 'All',
      userFilter: '',
      actionFilter: '',
      moduleFilter: '',
      mpaFilter: '',
      roleFilter: '',
      dateFrom: '',
      dateTo: '',
    });
    setPage(1);
  };

  return (
    <div className="min-h-screen bg-gray-50 p-4 md:p-8">
      <div className="mx-auto max-w-7xl">
        <div className="mb-8 flex items-center gap-3">
          <div className="rounded-lg bg-indigo-100 p-3">
            <FileText className="h-6 w-6 text-indigo-600" />
          </div>
          <div>
            <h1 className="text-3xl font-bold text-gray-900">Audit Logs</h1>
            <p className="text-gray-600">System activity and security monitoring</p>
          </div>
        </div>
        {isLoading && <p className="mb-4 text-sm text-slate-600">Loading audit history…</p>}
        {error && <p className="mb-4 text-sm text-red-700" role="alert">Backend audit history is unavailable: {error}</p>}

        <Card className="mb-6">
          <CardContent className="pt-6">
            <div className="space-y-4">
              {/* Primary search bar */}
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                <Input
                  placeholder="Search logs by user, action, target or details..."
                  value={filters.searchTerm}
                  onChange={(e) => updateFilter('searchTerm', e.target.value)}
                  className="pl-9"
                />
              </div>

              {/* Quick filter row */}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="sr-only" htmlFor="statusFilter">Filter status</label>
                  <select
                    id="statusFilter"
                    value={filters.statusFilter}
                    onChange={(e) => updateFilter('statusFilter', e.target.value as 'All' | 'Success' | 'Failed')}
                    className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
                  >
                    <option value="All">All Status</option>
                    <option value="Success">Success</option>
                    <option value="Failed">Failed</option>
                  </select>
                </div>

                <div>
                  <label className="sr-only" htmlFor="roleFilter">Filter role</label>
                  <select
                    id="roleFilter"
                    value={filters.roleFilter}
                    onChange={(e) => updateFilter('roleFilter', e.target.value)}
                    className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
                  >
                    <option value="">All Roles</option>
                    <option value="admin">Admin</option>
                    <option value="staff">Staff</option>
                  </select>
                </div>

                <button
                  onClick={() => setShowFilters(!showFilters)}
                  className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
                >
                  <div className="flex items-center gap-2">
                    <ChevronDown className="h-4 w-4" />
                    More Filters
                  </div>
                </button>

                {(filters.userFilter || filters.actionFilter || filters.moduleFilter || filters.mpaFilter || filters.dateFrom || filters.dateTo) && (
                  <button
                    onClick={resetFilters}
                    className="h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
                  >
                    <div className="flex items-center gap-2">
                      <X className="h-4 w-4" />
                      Reset
                    </div>
                  </button>
                )}
              </div>

              {/* Expanded filters */}
              {showFilters && (
                <div className="space-y-3 rounded-lg bg-slate-50 p-4 border border-slate-200">
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1" htmlFor="userFilter">User</label>
                      <Input
                        id="userFilter"
                        placeholder="Filter by user"
                        value={filters.userFilter}
                        onChange={(e) => updateFilter('userFilter', e.target.value)}
                        className="h-9 text-xs"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1" htmlFor="actionFilter">Action</label>
                      <Input
                        id="actionFilter"
                        placeholder="Filter by action"
                        value={filters.actionFilter}
                        onChange={(e) => updateFilter('actionFilter', e.target.value)}
                        className="h-9 text-xs"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1" htmlFor="moduleFilter">Module</label>
                      <Input
                        id="moduleFilter"
                        placeholder="Filter by module"
                        value={filters.moduleFilter}
                        onChange={(e) => updateFilter('moduleFilter', e.target.value)}
                        className="h-9 text-xs"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1" htmlFor="mpaFilter">MPA</label>
                      <Input
                        id="mpaFilter"
                        placeholder="Filter by MPA ID"
                        value={filters.mpaFilter}
                        onChange={(e) => updateFilter('mpaFilter', e.target.value)}
                        className="h-9 text-xs"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1" htmlFor="dateFrom">Date From</label>
                      <input
                        id="dateFrom"
                        type="date"
                        value={filters.dateFrom}
                        onChange={(e) => updateFilter('dateFrom', e.target.value)}
                        className="h-9 w-full rounded border border-slate-200 bg-white px-2 text-xs text-slate-700 shadow-sm"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1" htmlFor="dateTo">Date To</label>
                      <input
                        id="dateTo"
                        type="date"
                        value={filters.dateTo}
                        onChange={(e) => updateFilter('dateTo', e.target.value)}
                        className="h-9 w-full rounded border border-slate-200 bg-white px-2 text-xs text-slate-700 shadow-sm"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Results count */}
        <div className="mb-4 text-sm text-gray-600">
          {count === 0 ? (
            <span>
              No audit entries match the selected filters.
            </span>
          ) : (
            <span>
              {count} matching audit {count === 1 ? 'entry' : 'entries'}
            </span>
          )}
        </div>

        {/* Audit Logs Table */}
        {filtered.length > 0 ? (
          <Card>
            <CardHeader>
              <CardTitle>Recent Activity</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b">
                      <th className="px-3 py-3 text-left font-semibold text-xs">Timestamp</th>
                      <th className="px-3 py-3 text-left font-semibold text-xs">User</th>
                      <th className="px-3 py-3 text-left font-semibold text-xs">Action</th>
                      <th className="px-3 py-3 text-left font-semibold text-xs hidden sm:table-cell">Status</th>
                      <th className="px-3 py-3 text-center font-semibold text-xs">Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((log) => (
                      <tr
                        key={log.id}
                        onClick={() => setSelectedLog(log)}
                        className="border-b last:border-0 hover:bg-slate-50 cursor-pointer transition-colors"
                      >
                        <td className="px-3 py-4 font-mono text-xs text-gray-600 whitespace-nowrap">
                          {new Date(log.timestamp).toLocaleString()}
                        </td>
                        <td className="px-3 py-4 text-xs font-medium text-gray-900">{log.user}</td>
                        <td className="px-3 py-4 text-xs text-gray-700">{log.action}</td>
                        <td className="px-3 py-4 text-xs hidden sm:table-cell">
                          <Badge
                            className={log.status === 'Success' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}
                          >
                            {log.status}
                          </Badge>
                        </td>
                        <td className="px-3 py-4 text-center">
                          <button
                            className="text-indigo-600 hover:text-indigo-700 text-xs font-medium"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedLog(log);
                            }}
                          >
                            View
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardContent className="py-12 text-center">
              <div className="rounded-lg bg-gray-100 p-8 inline-block">
                <FileText className="h-8 w-8 text-gray-400 mx-auto mb-3" />
                <p className="text-sm text-gray-600">
                  {logs.length === 0
                    ? 'No audit activity is available.'
                    : 'No audit entries match the selected filters.'}
                </p>
              </div>
            </CardContent>
          </Card>
        )}
        <ListPagination
          count={count}
          page={page}
          pageSize={pageSize}
          hasPrevious={hasPrevious}
          hasNext={hasNext}
          onPageChange={setPage}
        />
      </div>

      {/* Detail View Sheet */}
      <Sheet open={!!selectedLog} onOpenChange={(open) => { if (!open) setSelectedLog(null); }}>
        <SheetContent side="right" className="w-full sm:max-w-md md:max-w-lg p-0 flex flex-col gap-0 border-l shadow-xl bg-white">
          {selectedLog && (
            <div className="flex h-full flex-col overflow-y-auto bg-white">
              {/* Header */}
              <div className="border-b px-6 py-4 pr-12">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-semibold text-gray-900">Event Details</h2>
                </div>
              </div>

              {/* Content */}
              <div className="flex-1 overflow-y-auto px-6 py-4 space-y-6">
                {/* Action Section */}
                <div>
                  <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Action</h3>
                  <p className="text-base font-medium text-gray-900">{selectedLog.action}</p>
                </div>

                {/* Status */}
                <div>
                  <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Status</h3>
                  <Badge
                    className={selectedLog.status === 'Success' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}
                  >
                    {selectedLog.status}
                  </Badge>
                </div>

                {/* User Information */}
                <div>
                  <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">User</h3>
                  <p className="text-sm text-gray-900">{selectedLog.user}</p>
                  {selectedLog.role && (
                    <p className="text-xs text-gray-600 mt-1">Role: {selectedLog.role}</p>
                  )}
                </div>

                {/* Timestamp */}
                <div>
                  <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Timestamp</h3>
                  <p className="text-sm font-mono text-gray-900">
                    {new Date(selectedLog.timestamp).toLocaleString()}
                  </p>
                  <p className="text-xs text-gray-600 mt-1">
                    {new Date(selectedLog.timestamp).toISOString()}
                  </p>
                </div>

                {/* Target */}
                {selectedLog.target && (
                  <div>
                    <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Target</h3>
                    <p className="text-sm text-gray-900 break-words">{selectedLog.target}</p>
                  </div>
                )}

                {/* MPA Information */}
                {(selectedLog.mpaId || selectedLog.mpaName) && (
                  <div className="rounded-lg bg-blue-50 p-4 border border-blue-200">
                    <h3 className="text-xs font-semibold text-blue-900 uppercase tracking-wide mb-3">MPA Information</h3>
                    {selectedLog.mpaId && (
                      <div className="text-sm mb-2">
                        <span className="font-medium text-blue-900">ID:</span>
                        <p className="font-mono text-xs text-blue-800 break-words">{selectedLog.mpaId}</p>
                      </div>
                    )}
                    {selectedLog.mpaName && (
                      <div className="text-sm">
                        <span className="font-medium text-blue-900">Name:</span>
                        <p className="text-sm text-blue-800">{selectedLog.mpaName}</p>
                      </div>
                    )}
                  </div>
                )}

                {/* Module */}
                {selectedLog.module && (
                  <div>
                    <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Module</h3>
                    <p className="text-sm text-gray-900">{selectedLog.module}</p>
                  </div>
                )}

                {/* Details */}
                {selectedLog.details && (
                  <div>
                    <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Details</h3>
                    <p className="text-sm text-gray-700 break-words whitespace-pre-wrap">{selectedLog.details}</p>
                  </div>
                )}

                {/* Technical Information */}
                <div className="rounded-lg bg-gray-50 p-4 border border-gray-200 space-y-3">
                  <h3 className="text-xs font-semibold text-gray-700 uppercase tracking-wide">Technical Info</h3>

                  {selectedLog.device && (
                    <div className="text-xs">
                      <span className="font-medium text-gray-700">Device:</span>
                      <p className="text-gray-600">{selectedLog.device}</p>
                    </div>
                  )}

                  {selectedLog.severity && (
                    <div className="text-xs">
                      <span className="font-medium text-gray-700">Severity:</span>
                      <p className="text-gray-600 capitalize">{selectedLog.severity}</p>
                    </div>
                  )}

                  {selectedLog.browser && (
                    <div className="text-xs">
                      <span className="font-medium text-gray-700">Browser:</span>
                      <p className="text-gray-600 truncate">{selectedLog.browser}</p>
                    </div>
                  )}

                  {selectedLog.ipAddress && (
                    <div className="text-xs">
                      <span className="font-medium text-gray-700">IP Address:</span>
                      <p className="font-mono text-gray-600">{selectedLog.ipAddress}</p>
                    </div>
                  )}

                  <div className="text-xs">
                    <span className="font-medium text-gray-700">Log ID:</span>
                    <p className="font-mono text-gray-600 break-words text-xs">{selectedLog.id}</p>
                  </div>
                </div>
              </div>

              {/* Footer */}
              <div className="border-t px-6 py-4">
                <button
                  onClick={() => setSelectedLog(null)}
                  className="w-full rounded-lg bg-gray-200 hover:bg-gray-300 px-4 py-2 text-sm font-medium text-gray-900 transition-colors"
                >
                  Close
                </button>
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
