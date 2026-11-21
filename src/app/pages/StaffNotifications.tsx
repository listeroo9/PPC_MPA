import { useMemo, useState } from 'react';
import { actionLabel, operationLabel, requestTitle } from '../lib/approvalReview.ts';
import { useLoadReveal } from "../components/ds/useLoadReveal";
import { LoadingState } from "../components/ds/LoadingState";
import { Bell, CheckCircle2, CheckCheck, Clock, ExternalLink, RefreshCw, XCircle } from 'lucide-react';
import { useNavigate } from 'react-router';
import { EmptyState } from '../components/ds/EmptyState';
import { FilterBar } from '../components/ds/FilterBar';
import { InlineAlert } from '../components/ds/InlineAlert';
import { PageHeader } from '../components/ds/PageHeader';
import { RowActions, type RowAction } from '../components/ds/RowActions';
import { Section } from '../components/ds/Section';
import { StatusBadge } from '../components/ds/StatusBadge';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Skeleton } from '../components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { useAuth } from '../contexts/AuthContext';
import { useApprovals } from '../contexts/ApprovalContext';
import { useMpa } from '../contexts/MpaContext';
import type { ApprovalRequestSummary } from '../api/approvals.ts';
import type { Notification } from '../api/notifications.ts';
import { listNotifications } from '../api/notifications.ts';
import { ListPagination } from '../components/ListPagination.tsx';
import { PagedRegion } from '../components/ds/PagedRegion';
import { pagerProps, usePagedList, usePagedView } from '../lib/usePagedList';
import { getPendingApprovalRequests } from '../lib/approvalSelectors.ts';
import { StaffRequestDetailDialog } from '../components/approvals/StaffRequestDetailDialog';
import { approvalNotificationTarget } from '../lib/notificationNavigation.ts';

function formatDate(value: string) {
  return new Date(value).toLocaleString();
}

function requestSubject(request: ApprovalRequestSummary) {
  return requestTitle(request);
}

function requestType(request: ApprovalRequestSummary) {
  return operationLabel(request.requestType, request.action);
}

function notificationDestination(notification: Notification, role: string) {
  if (notification.type === 'approval_submitted' && role === 'admin') {
    return '/dashboard/admin-approvals';
  }
  if (notification.type.startsWith('approval_')) {
    // Decision notifications are opened through approvalNotificationTarget (the request's details open in a modal over this page).
    return '/dashboard/notifications';
  }
  if (notification.type === 'research_access_request_submitted' && role === 'admin') {
    const requestId = notification.entityId;
    return requestId
      ? `/dashboard/research-data-requests/${encodeURIComponent(requestId)}`
      : '/dashboard/research-data-requests';
  }
  if (notification.type.startsWith('meat_assessment_')) {
    const assessmentId = notification.entityId;
    if (!assessmentId) return '/dashboard/effectiveness';
    const mode = notification.type === 'meat_assessment_returned' && role === 'staff'
      ? '&meatAssessmentMode=edit'
      : '';
    return `/dashboard/effectiveness?meatAssessmentId=${encodeURIComponent(assessmentId)}${mode}`;
  }
  if (notification.type.startsWith('field_incident_')) {
    const incidentId = notification.entityId;
    return incidentId
      ? `/dashboard/field-incidents?incidentId=${encodeURIComponent(incidentId)}`
      : '/dashboard/field-incidents';
  }
  if (notification.mpaId) return '/dashboard/map';
  return '/dashboard/notifications';
}

const FILTERS = [
  ['all', 'All'],
  ['unread', 'Unread'],
  ['mpa', 'MPA Requests'],
  ['ordinance', 'Ordinance Requests'],
  ['meat', 'MEAT'],
  ['incident', 'Field Incidents'],
] as const;

type NotificationFilter = (typeof FILTERS)[number][0];

/** One notification: unread marker + title, message, context, time, and one primary action (more in the menu). */
function NotificationRow({ notification, onMarkRead, onOpen }: {
  notification: Notification;
  onMarkRead: (notification: Notification) => void;
  onOpen: (notification: Notification) => void;
}) {
  const canOpen = Boolean(notification.entityId || notification.requestId || notification.mpaId);
  const unread = !notification.read;
  const subject = notification.title;
  const markRead: RowAction = { label: 'Mark read', icon: CheckCheck, onSelect: () => onMarkRead(notification) };
  return (
    <li className={`flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:justify-between sm:px-5 ${unread ? 'bg-selected' : ''}`}>
      <div className="flex min-w-0 items-start gap-3">
        <span className={`mt-1 flex size-8 shrink-0 items-center justify-center rounded-full border ${unread ? 'border-info-line bg-info-bg text-info' : 'border-line bg-surface-raised text-fg-muted'}`}>
          <Bell className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium text-fg">{notification.title}</h3>
            {unread && <Badge variant="info">Unread</Badge>}
          </div>
          <p className="break-words text-sm text-fg-secondary">{notification.message}</p>
          {(notification.mpaName || notification.ordinanceNumber || notification.requestId) && (
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
              {notification.mpaName && <span>MPA: {notification.mpaName}</span>}
              {notification.ordinanceNumber && <span>Ordinance: {notification.ordinanceNumber}</span>}
              {notification.requestId && <span>Request tracked separately</span>}
            </div>
          )}
          <p className="text-xs text-fg-muted">{formatDate(notification.createdAt)}</p>
        </div>
      </div>
      <div className="shrink-0 self-start">
        {canOpen ? (
          <RowActions
            subject={subject}
            primary={<Button size="sm" variant="secondary" onClick={() => onOpen(notification)}><ExternalLink aria-hidden="true" /> Open</Button>}
            items={unread ? [markRead] : []}
          />
        ) : unread ? (
          <Button size="sm" variant="secondary" onClick={() => onMarkRead(notification)}>Mark read</Button>
        ) : null}
      </div>
    </li>
  );
}

/** A Staff member's own approval request, with the decision (or "awaiting review") spelled out in text. */
function RequestRow({ request, onViewDetails }: { request: ApprovalRequestSummary; onViewDetails: (request: ApprovalRequestSummary) => void }) {
  return (
    <li id={`request-${request.id}`} className="space-y-2 px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold text-fg">{requestSubject(request)}</h3>
            <Badge variant="neutral">{requestType(request)}</Badge>
          </div>
          <p className="mt-1 text-sm text-fg-muted">Submitted {formatDate(request.submittedAt)}</p>
        </div>
        <StatusBadge status={request.status} />
      </div>
      <div>
        <Button type="button" size="sm" variant="secondary" aria-label={`View details of ${requestSubject(request)}`} onClick={() => onViewDetails(request)}>View details</Button>
      </div>
      <p className="text-sm text-fg-secondary">Action: <span className="font-medium text-fg">{actionLabel(request.action)}</span></p>
      {request.targetMpaName && <p className="text-sm text-fg-secondary">MPA: {request.targetMpaName}</p>}
      {request.targetBoundaryVersionId && <p className="break-all text-xs text-fg-muted">Boundary version: {request.targetBoundaryVersionId}</p>}
      {request.reason && <p className="whitespace-pre-wrap text-sm text-fg-secondary">Reason: {request.reason}</p>}
      {request.status === 'pending' && <InlineAlert tone="warning"><p>Awaiting Administrator review. Proposed changes are not official until approved.</p></InlineAlert>}
      {request.status === 'approved' && (
        <InlineAlert tone="success">
          <p>Approved by {request.reviewerName || 'Administrator'} on {request.reviewedAt ? formatDate(request.reviewedAt) : 'an unknown date'}.</p>
          {request.decisionNote && <p>Notes: {request.decisionNote}</p>}
        </InlineAlert>
      )}
      {request.status === 'rejected' && (
        <InlineAlert tone="danger">
          <p>Rejected by {request.reviewerName || 'Administrator'} on {request.reviewedAt ? formatDate(request.reviewedAt) : 'an unknown date'}.</p>
          {request.rejectionReason && <p className="font-medium">Reason: {request.rejectionReason}</p>}
        </InlineAlert>
      )}
    </li>
  );
}

export default function StaffNotifications() {
  const { user } = useAuth();
  const { requests: myRequests, listLoading: requestsLoading, listError: requestsError, refreshRequests } = useApprovals();
  const {
    unreadNotificationCount: unreadCount,
    notificationError,
    refreshNotifications,
    markNotificationRead,
    markNotificationsRead,
  } = useMpa();
  const navigate = useNavigate();
  const [notificationFilter, setNotificationFilter] = useState<NotificationFilter>('all');
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [openNotice, setOpenNotice] = useState<string | null>(null);
  const [detailRequestId, setDetailRequestId] = useState<string | null>(null);
  const notificationPageSize = 25;
  // Server pagination stays. Notifications change on their own (they are polled elsewhere) and reading one changes the next response, so this
  // list is CONSERVATIVE: no cache reuse (`ttlMs: 0`), no prefetch. It keeps the rows on screen while the next page loads, joins identical
  // in-flight requests and lets the latest request win (a superseded request is actually aborted). Mark-read / mark-all / Refresh call
  // `list.reload()`; switching the filter is a new query.
  const list = usePagedList<Notification>({
    queryKey: notificationFilter,
    pageSize: notificationPageSize,
    ttlMs: 0,
    fetchPage: ({ page, pageSize, signal }) => listNotifications({ category: notificationFilter, page, pageSize, signal }),
  });
  const notifications = useMemo(() => list.data?.results ?? [], [list.data]);
  const notificationCount = list.count;
  const notificationLoading = list.loading;
  const notificationsReveal = useLoadReveal(list.data === null && list.error === null);
  const requestsReveal = useLoadReveal(requestsLoading);
  const notificationListError = list.error ? (list.error instanceof Error ? list.error.message : 'Unable to load notifications.') : null;
  const view = usePagedView(list);
  const loadNotifications = async () => { list.reload(); };

  if (!user) {
    return null;
  }

  const markRead = async (notification: Notification) => {
    if (!notification.read) {
      await markNotificationRead(notification.id);
      await loadNotifications();
    }
    return true;
  };

  const requestGroups = {
    pending: getPendingApprovalRequests(myRequests),
    approved: myRequests.filter((request) => request.status === 'approved'),
    rejected: myRequests.filter((request) => request.status === 'rejected'),
  };

  return (
    <div className="space-y-6">
      <PageHeader
        size="page"
        title="Notifications"
        description="In-app updates for approval, MEAT, and field incident workflows."
        actions={(
          <>
            {user.role === 'admin' && <Button variant="secondary" onClick={() => navigate('/dashboard/admin-approvals')}>Review approvals</Button>}
            <Button variant="secondary" onClick={() => { void loadNotifications(); void refreshNotifications(); }} disabled={notificationLoading}>
              <RefreshCw className={notificationLoading ? 'animate-spin motion-reduce:animate-none' : ''} aria-hidden="true" />Refresh
            </Button>
            <Badge variant="info">{unreadCount} unread</Badge>
          </>
        )}
      />

      {notificationError && (
        <InlineAlert tone="danger" role="alert" motion="enter">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>Notifications could not be loaded or updated: {notificationError}</p>
            <Button size="sm" variant="secondary" onClick={() => void refreshNotifications()}>Retry</Button>
          </div>
        </InlineAlert>
      )}

      {openNotice && (
        <InlineAlert tone="warning" role="status" motion="enter">
          <p>{openNotice}</p>
        </InlineAlert>
      )}

      <FilterBar resultCount={list.data === null && list.error === null ? undefined : `${notificationCount} notification${notificationCount === 1 ? '' : 's'}`}>
        <div role="group" aria-label="Filter notifications" className="flex flex-wrap gap-2">
          {FILTERS.map(([filter, label]) => (
            <Button key={filter} size="sm" variant={notificationFilter === filter ? 'default' : 'secondary'} aria-pressed={notificationFilter === filter} onClick={() => { setNotificationFilter(filter); }}>
              {label}
            </Button>
          ))}
        </div>
        {unreadCount > 0 && (
          // acknowledged at once: the button shows its pending state and cannot be pressed twice while the request and the refetch run
          <Button variant="secondary" size="sm" className="sm:ml-auto" loading={markingAllRead} onClick={async () => {
            setMarkingAllRead(true);
            try { await markNotificationsRead(); await loadNotifications(); } finally { setMarkingAllRead(false); }
          }}>
            <CheckCheck aria-hidden="true" />Mark all read
          </Button>
        )}
      </FilterBar>

      <Section
        variant="framed"
        title="Notification center"
        description="Notifications are private to your authenticated account and stored by the backend."
        className="[&>div:last-child]:p-0"
      >
        {notificationListError && <InlineAlert tone="danger" role="alert" motion="enter" className="m-4"><p>{notificationListError}</p></InlineAlert>}
        {list.data === null && list.error === null ? (
          <div role="status" aria-label="Loading notifications" className="space-y-4 p-5">
            {[0, 1, 2].map((row) => <div key={row} className="space-y-2"><Skeleton className="h-5 w-1/2" /><Skeleton className="h-4 w-3/4" /></div>)}
          </div>
        ) : notifications.length === 0 ? (
          <EmptyState
            icon={Bell}
            title={notificationFilter === 'unread' ? "You're all caught up." : 'No notifications match your filter.'}
            description={notificationFilter === 'all' ? 'Updates about approvals, assessments and incidents will appear here.' : undefined}
          />
        ) : (
          <PagedRegion pageKey={view.pageKey} direction={view.direction}>
          <ul className={`divide-y divide-line ${notificationsReveal}`}>
            {notifications.map((notification) => (
              <NotificationRow
                key={notification.id}
                notification={notification}
                onMarkRead={(item) => void markRead(item)}
                onOpen={(item) => {
                  setOpenNotice(null);
                  const target = approvalNotificationTarget(item, user.role);
                  void markRead(item);
                  if (!target) navigate(notificationDestination(item, user.role));
                  else if (target.kind === 'route') navigate(target.path);
                  else if (target.kind === 'request') setDetailRequestId(target.requestId);
                  else setOpenNotice(target.message);
                }}
              />
            ))}
          </ul>
          </PagedRegion>
        )}
        <div className="px-4 pb-4">
          <ListPagination {...pagerProps(list)} />
        </div>
      </Section>

      {user.role === 'staff' && (
        <Section
          title="Request tracking"
          description="Your request list is scoped by the backend to your authenticated account."
          action={<Button type="button" size="sm" variant="secondary" onClick={() => void refreshRequests()} disabled={requestsLoading}>Refresh requests</Button>}
        >
          {requestsError && (
            <InlineAlert tone="danger" role="alert" motion="enter" className="mb-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p>Requests could not be loaded: {requestsError}</p>
                <Button size="sm" variant="secondary" onClick={() => void refreshRequests()}>Retry</Button>
              </div>
            </InlineAlert>
          )}
          {requestsLoading && <LoadingState label="Loading your backend requests…" className="mb-4" />}
          <Tabs defaultValue="pending">
            <TabsList className="mb-4 h-auto max-w-full flex-wrap">
              <TabsTrigger value="pending"><Clock aria-hidden="true" />Pending ({requestGroups.pending.length})</TabsTrigger>
              <TabsTrigger value="approved"><CheckCircle2 aria-hidden="true" />Approved ({requestGroups.approved.length})</TabsTrigger>
              <TabsTrigger value="rejected"><XCircle aria-hidden="true" />Rejected ({requestGroups.rejected.length})</TabsTrigger>
            </TabsList>
            {(['pending', 'approved', 'rejected'] as const).map((status) => (
              <TabsContent key={status} value={status}>
                {requestsError ? null : requestsLoading ? (
                  <div className="space-y-3 rounded-lg border border-line bg-surface p-5"><Skeleton className="h-5 w-1/2" /><Skeleton className="h-4 w-2/3" /></div>
                ) : requestGroups[status].length === 0 ? (
                  <div className="rounded-lg border border-line bg-surface"><EmptyState title={`No ${status} requests.`} className="py-8" /></div>
                ) : (
                  <ul className={`divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface ${requestsReveal}`}>
                    {requestGroups[status].map((request) => <RequestRow key={request.id} request={request} onViewDetails={(item) => setDetailRequestId(item.id)} />)}
                  </ul>
                )}
              </TabsContent>
            ))}
          </Tabs>
        </Section>
      )}
      <StaffRequestDetailDialog requestId={detailRequestId} onClose={() => setDetailRequestId(null)} />
    </div>
  );
}
