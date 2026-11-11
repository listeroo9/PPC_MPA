import { ChevronDown, FileText } from 'lucide-react';
import { useState, useEffect, type ReactNode } from 'react';
import { listAuditLogs, type AuditLogEntry } from '../api/audit';
import { getApiErrorMessage } from '../api/errors';
import { DataTable, TBody, TableMessageRow, TableSkeletonRows, Td, Th, THead, Tr } from '../components/ds/DataTable';
import { EmptyState } from '../components/ds/EmptyState';
import { FilterBar } from '../components/ds/FilterBar';
import { InlineAlert } from '../components/ds/InlineAlert';
import { PageHeader } from '../components/ds/PageHeader';
import { StatusBadge } from '../components/ds/StatusBadge';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '../components/ui/sheet';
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

const EMPTY_FILTERS: FilterState = {
  searchTerm: '',
  statusFilter: 'All',
  userFilter: '',
  actionFilter: '',
  moduleFilter: '',
  mpaFilter: '',
  roleFilter: '',
  dateFrom: '',
  dateTo: '',
};

const SELECT_CLASS =
  'h-10 rounded-md border border-line-strong bg-surface-raised px-3 text-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] pointer-coarse:h-11';

function DetailBlock({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted">{label}</h3>
      {children}
    </div>
  );
}

function TechRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="text-xs">
      <span className="font-medium text-fg-secondary">{label}:</span>
      <div className="text-fg-muted">{children}</div>
    </div>
  );
}

export default function AuditLogs() {
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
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

  const resetFilters = () => {
    setFilters(EMPTY_FILTERS);
    setPage(1);
  };

  const filtersActive = (Object.keys(EMPTY_FILTERS) as Array<keyof FilterState>).some((key) => filters[key] !== EMPTY_FILTERS[key]);
  const anyFilterSet = filtersActive;

  return (
    <div className="space-y-6">
      <PageHeader size="page" title="Audit Logs" description="System activity and security monitoring" />

      {error && <InlineAlert tone="danger" role="alert"><p>Backend audit history is unavailable: {error}</p></InlineAlert>}

      <div className="space-y-2">
        <FilterBar
          search={{ label: 'Search audit logs', placeholder: 'Search logs by user, action, target or details...', value: filters.searchTerm, onChange: (value) => updateFilter('searchTerm', value) }}
          resetVisible={anyFilterSet}
          onReset={resetFilters}
          resultCount={isLoading ? 'Loading audit history…' : count === 0 ? 'No audit entries match the selected filters.' : `${count} matching audit ${count === 1 ? 'entry' : 'entries'}`}
        >
          <label className="sr-only" htmlFor="statusFilter">Filter status</label>
          <select
            id="statusFilter"
            value={filters.statusFilter}
            onChange={(e) => updateFilter('statusFilter', e.target.value as 'All' | 'Success' | 'Failed')}
            className={SELECT_CLASS}
          >
            <option value="All">All Status</option>
            <option value="Success">Success</option>
            <option value="Failed">Failed</option>
          </select>
          <label className="sr-only" htmlFor="roleFilter">Filter role</label>
          <select
            id="roleFilter"
            value={filters.roleFilter}
            onChange={(e) => updateFilter('roleFilter', e.target.value)}
            className={SELECT_CLASS}
          >
            <option value="">All Roles</option>
            <option value="admin">Admin</option>
            <option value="staff">Staff</option>
          </select>
          <Button type="button" variant="outline" aria-expanded={showFilters} aria-controls="audit-more-filters" onClick={() => setShowFilters(!showFilters)}>
            <ChevronDown className={showFilters ? 'rotate-180' : ''} aria-hidden="true" />
            More Filters
          </Button>
        </FilterBar>

        {showFilters && (
          <div id="audit-more-filters" className="grid gap-3 rounded-lg border border-line bg-surface p-4 sm:grid-cols-2 lg:grid-cols-3">
            {([
              ['userFilter', 'User', 'Filter by user'],
              ['actionFilter', 'Action', 'Filter by action'],
              ['moduleFilter', 'Module', 'Filter by module'],
              ['mpaFilter', 'MPA', 'Filter by MPA ID'],
            ] as const).map(([key, label, placeholder]) => (
              <div key={key} className="space-y-1">
                <label className="block text-xs font-medium text-fg-secondary" htmlFor={key}>{label}</label>
                <Input id={key} placeholder={placeholder} value={filters[key]} onChange={(e) => updateFilter(key, e.target.value)} />
              </div>
            ))}
            {([['dateFrom', 'Date From'], ['dateTo', 'Date To']] as const).map(([key, label]) => (
              <div key={key} className="space-y-1">
                <label className="block text-xs font-medium text-fg-secondary" htmlFor={key}>{label}</label>
                <Input id={key} type="date" value={filters[key]} onChange={(e) => updateFilter(key, e.target.value)} />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Dense log table: scrolls inside its own region on narrow screens rather than turning into cards. */}
      <DataTable label="Recent activity (scrollable)" tableLabel="Audit log entries">
        <THead>
          <tr>
            <Th>Timestamp</Th>
            <Th>User</Th>
            <Th>Action</Th>
            <Th>Module</Th>
            <Th>Target</Th>
            <Th>Status</Th>
            <Th className="text-right">Details</Th>
          </tr>
        </THead>
        <TBody>
          {isLoading ? (
            <TableSkeletonRows columns={7} rows={6} />
          ) : logs.length === 0 ? (
            <TableMessageRow columns={7}>
              <EmptyState
                icon={FileText}
                title={filtersActive ? 'No audit entries match the selected filters.' : 'No audit activity is available.'}
                description={filtersActive ? 'Try clearing the filters.' : 'System events are recorded here as people work in the system.'}
              />
            </TableMessageRow>
          ) : (
            logs.map((log) => (
              <Tr key={log.id} onClick={() => setSelectedLog(log)} className="cursor-pointer">
                <Td className="whitespace-nowrap font-mono text-xs text-fg-secondary">{new Date(log.timestamp).toLocaleString()}</Td>
                <Td className="text-xs font-medium">
                  {log.user}
                  {log.role && <span className="block font-normal capitalize text-fg-muted">{log.role}</span>}
                </Td>
                <Td className="text-xs">{log.action}</Td>
                <Td className="text-xs text-fg-secondary">{log.module || '—'}</Td>
                <Td className="max-w-[18rem] truncate text-xs text-fg-secondary" title={log.target || undefined}>{log.target || '—'}</Td>
                <Td><StatusBadge status={log.status} /></Td>
                <Td className="text-right">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedLog(log);
                    }}
                  >
                    View<span className="sr-only"> audit entry: {log.action}</span>
                  </Button>
                </Td>
              </Tr>
            ))
          )}
        </TBody>
      </DataTable>
      <ListPagination
        count={count}
        page={page}
        pageSize={pageSize}
        hasPrevious={hasPrevious}
        hasNext={hasNext}
        onPageChange={setPage}
      />

      {/* Detail view */}
      <Sheet open={!!selectedLog} onOpenChange={(open) => { if (!open) setSelectedLog(null); }}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 border-line bg-overlay p-0 pr-[var(--safe-right)] sm:max-w-md md:max-w-lg">
          <SheetTitle className="sr-only">Event Details</SheetTitle>
          <SheetDescription className="sr-only">Details of the selected audit log entry</SheetDescription>
          {selectedLog && (
            <div className="flex h-full min-h-0 flex-col">
              <div className="border-b border-line px-6 py-4 pr-14 pt-[calc(1rem+var(--safe-top))]">
                <h2 className="text-lg font-semibold text-fg">Event Details</h2>
              </div>

              <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-5">
                <DetailBlock label="Action"><p className="text-base font-medium text-fg">{selectedLog.action}</p></DetailBlock>
                <DetailBlock label="Status"><StatusBadge status={selectedLog.status} /></DetailBlock>
                <DetailBlock label="User">
                  <p className="text-sm text-fg">{selectedLog.user}</p>
                  {selectedLog.role && <p className="mt-1 text-xs text-fg-muted">Role: {selectedLog.role}</p>}
                </DetailBlock>
                <DetailBlock label="Timestamp">
                  <p className="font-mono text-sm text-fg">{new Date(selectedLog.timestamp).toLocaleString()}</p>
                  <p className="mt-1 font-mono text-xs text-fg-muted">{new Date(selectedLog.timestamp).toISOString()}</p>
                </DetailBlock>
                {selectedLog.target && <DetailBlock label="Target"><p className="break-words text-sm text-fg">{selectedLog.target}</p></DetailBlock>}
                {(selectedLog.mpaId || selectedLog.mpaName) && (
                  <div className="rounded-lg border border-line bg-surface-raised p-4">
                    <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-fg-muted">MPA Information</h3>
                    {selectedLog.mpaId && (
                      <div className="mb-2 text-sm">
                        <span className="font-medium text-fg-secondary">ID:</span>
                        <p className="break-words font-mono text-xs text-fg">{selectedLog.mpaId}</p>
                      </div>
                    )}
                    {selectedLog.mpaName && (
                      <div className="text-sm">
                        <span className="font-medium text-fg-secondary">Name:</span>
                        <p className="text-sm text-fg">{selectedLog.mpaName}</p>
                      </div>
                    )}
                  </div>
                )}
                {selectedLog.module && <DetailBlock label="Module"><p className="text-sm text-fg">{selectedLog.module}</p></DetailBlock>}
                {selectedLog.details && <DetailBlock label="Details"><p className="whitespace-pre-wrap break-words text-sm text-fg-secondary">{selectedLog.details}</p></DetailBlock>}

                <div className="space-y-3 rounded-lg border border-line bg-surface-raised p-4">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">Technical Info</h3>
                  {selectedLog.device && <TechRow label="Device">{selectedLog.device}</TechRow>}
                  {selectedLog.severity && <TechRow label="Severity"><span className="capitalize">{selectedLog.severity}</span></TechRow>}
                  {selectedLog.browser && <TechRow label="Browser"><span className="block truncate">{selectedLog.browser}</span></TechRow>}
                  {selectedLog.ipAddress && <TechRow label="IP Address"><span className="font-mono">{selectedLog.ipAddress}</span></TechRow>}
                  <TechRow label="Log ID"><span className="break-words font-mono">{selectedLog.id}</span></TechRow>
                </div>
              </div>

              <div className="border-t border-line px-6 py-4 pb-[calc(1rem+var(--safe-bottom))]">
                <Button type="button" variant="outline" className="w-full" onClick={() => setSelectedLog(null)}>Close</Button>
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
