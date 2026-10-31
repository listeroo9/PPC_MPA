import { useMemo, useState } from 'react';
import { Bell, CheckCircle2, Clock, ExternalLink, FileText, XCircle } from 'lucide-react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { useAuth } from '../contexts/AuthContext';
import { useApprovals } from '../contexts/ApprovalContext';
import { useMpa, type StaffNotification } from '../contexts/MpaContext';
import type { ApprovalRequestSummary } from '../api/approvals.ts';
import { getPendingApprovalRequests } from '../lib/approvalSelectors.ts';

function formatDate(value: string) {
  return new Date(value).toLocaleString();
}

function requestSubject(request: ApprovalRequestSummary) {
  return request.targetComponentName || request.targetMpaName || request.targetOrdinanceId || request.id;
}

function requestType(request: ApprovalRequestSummary) {
  if (request.requestType === 'mpa_boundary') return 'MPA boundary update';
  if (request.requestType === 'mpa_component') return 'MPA component lifecycle';
  if (request.requestType === 'mpa') return 'MPA lifecycle';
  return 'Unsupported ordinance approval';
}

export default function StaffNotifications() {
  const { user } = useAuth();
  const { requests: myRequests, listLoading: requestsLoading, listError: requestsError, refreshRequests } = useApprovals();
  const { getNotificationsForUser, getUnreadNotificationsCount, markNotificationRead, markNotificationsRead } = useMpa();
  const navigate = useNavigate();
  const [notificationFilter, setNotificationFilter] = useState<'all' | 'unread' | 'mpa' | 'ordinance'>('all');

  const notifications = useMemo(
    () => (user ? getNotificationsForUser(user.id) : []),
    [getNotificationsForUser, user],
  );
  const filteredNotifications = useMemo(() => notifications.filter((notification) => {
    if (notificationFilter === 'unread') return !notification.read;
    if (notificationFilter === 'mpa') return notification.type.startsWith('mpa-') || Boolean(notification.mpaId);
    if (notificationFilter === 'ordinance') return notification.type.startsWith('ordinance-') || Boolean(notification.ordinanceNumber);
    return true;
  }), [notificationFilter, notifications]);

  if (!user || user.role !== 'staff') {
    return null;
  }

  const unreadCount = getUnreadNotificationsCount(user.id);
  const markRead = (notification: StaffNotification) => {
    if (!notification.read) markNotificationRead(user.id, notification.id);
  };

  const NotificationItem = ({ notification }: { notification: StaffNotification }) => (
    <div className={`border-b px-4 py-4 last:border-0 ${notification.read ? 'bg-white' : 'bg-blue-50/60'}`}>
      <div className="flex items-start gap-3">
        <div className={`mt-0.5 rounded-full p-2 ${notification.read ? 'bg-slate-100 text-slate-500' : 'bg-blue-100 text-blue-700'}`}>
          <Bell className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium text-slate-900">{notification.title}</h3>
            {!notification.read && <Badge className="bg-blue-600 text-white">Unread</Badge>}
          </div>
          <p className="mt-1 break-words text-sm text-slate-700">{notification.message}</p>
          {(notification.mpaName || notification.ordinanceNumber || notification.requestId) && (
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
              {notification.mpaName && <span>MPA: {notification.mpaName}</span>}
              {notification.ordinanceNumber && <span>Ordinance: {notification.ordinanceNumber}</span>}
              {notification.requestId && <span>Request tracked separately</span>}
            </div>
          )}
          <p className="mt-2 text-xs text-slate-500">{formatDate(notification.createdAt)}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          {!notification.read && (
            <Button size="sm" variant="outline" onClick={() => markRead(notification)}>
              Mark read
            </Button>
          )}
          {notification.mpaId && (
            <Button size="sm" variant="ghost" onClick={() => { markRead(notification); navigate('/dashboard/map'); }}>
              <ExternalLink className="mr-1 h-3.5 w-3.5" /> View MPA
            </Button>
          )}
        </div>
      </div>
    </div>
  );

  const RequestCard = ({ request }: { request: ApprovalRequestSummary }) => {
    const title = requestSubject(request);
    const requestLabel = requestType(request);
    const actionLabel = request.action;

    return (
      <Card>
        <CardContent className="p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-semibold text-slate-900">{title}</h3>
                <Badge variant="outline">{requestLabel}</Badge>
              </div>
              <p className="mt-1 text-sm text-slate-500">Submitted {formatDate(request.submittedAt)}</p>
            </div>
            <Badge className={request.status === 'approved' ? 'bg-green-100 text-green-800' : request.status === 'rejected' ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800'}>
              {request.status}
            </Badge>
          </div>
          <p className="mt-4 text-sm text-slate-700">Action: <span className="font-medium capitalize">{actionLabel}</span></p>
          {request.targetMpaName && <p className="mt-1 text-sm text-slate-600">MPA: {request.targetMpaName}</p>}
          {request.targetBoundaryVersionId && <p className="mt-1 break-all text-xs text-slate-500">Boundary version: {request.targetBoundaryVersionId}</p>}
          {request.reason && <p className="mt-2 whitespace-pre-wrap text-sm text-slate-600">Reason: {request.reason}</p>}
          {request.status === 'pending' && <p className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">Awaiting Administrator review.</p>}
          {request.status === 'approved' && (
            <div className="mt-3 rounded-md bg-green-50 p-3 text-sm text-green-900">
              <p>Approved by {request.reviewerName || 'Administrator'} on {request.reviewedAt ? formatDate(request.reviewedAt) : 'an unknown date'}.</p>
              {request.decisionNote && <p className="mt-1">Notes: {request.decisionNote}</p>}
            </div>
          )}
          {request.status === 'rejected' && (
            <div className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-900">
              <p>Rejected by {request.reviewerName || 'Administrator'} on {request.reviewedAt ? formatDate(request.reviewedAt) : 'an unknown date'}.</p>
              {request.rejectionReason && <p className="mt-1 font-medium">Reason: {request.rejectionReason}</p>}
            </div>
          )}
        </CardContent>
      </Card>
    );
  };

  const requestGroups = {
    pending: getPendingApprovalRequests(myRequests),
    approved: myRequests.filter((request) => request.status === 'approved'),
    rejected: myRequests.filter((request) => request.status === 'rejected'),
  };

  return (
    <div className="min-h-screen bg-gray-50 p-4 md:p-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-teal-700">Staff workspace</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-950">Notifications</h1>
            <p className="mt-2 text-sm text-slate-600">Notifications are prototype-local; submitted request status comes from your backend approval records.</p>
          </div>
          <Badge className="bg-blue-100 text-blue-800">{unreadCount} unread</Badge>
        </header>

        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle>Notification center</CardTitle>
                <CardDescription>Locally stored notifications are separate from backend request status.</CardDescription>
              </div>
              {unreadCount > 0 && <Button variant="outline" onClick={() => markNotificationsRead(user.id)}>Mark all read</Button>}
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <div className="border-y px-4 py-3">
              <div className="flex flex-wrap gap-2">
                {(['all', 'unread', 'mpa', 'ordinance'] as const).map((filter) => (
                  <Button key={filter} size="sm" variant={notificationFilter === filter ? 'default' : 'outline'} onClick={() => setNotificationFilter(filter)}>
                    {filter === 'all' ? 'All' : filter === 'unread' ? 'Unread' : filter === 'mpa' ? 'MPA Requests' : 'Ordinance Requests'}
                  </Button>
                ))}
              </div>
            </div>
            {filteredNotifications.length === 0 ? (
              <div className="p-10 text-center">
                <Bell className="mx-auto h-10 w-10 text-slate-300" />
                <p className="mt-3 text-sm text-slate-600">{notifications.length === 0 ? 'No notifications yet.' : notificationFilter === 'unread' ? "You're all caught up." : 'No notifications match your filter.'}</p>
              </div>
            ) : filteredNotifications.map((notification) => <NotificationItem key={notification.id} notification={notification} />)}
          </CardContent>
        </Card>

        <section>
          <div className="mb-4 flex items-center gap-2">
            <FileText className="h-5 w-5 text-slate-600" />
            <div>
              <h2 className="text-xl font-semibold text-slate-950">Request tracking</h2>
              <p className="text-sm text-slate-600">Your request list is scoped by the backend to your authenticated account.</p>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => void refreshRequests()} disabled={requestsLoading}>Refresh requests</Button>
          </div>
          {requestsError && <div className="mb-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900" role="alert">
            Requests could not be loaded: {requestsError}
            <Button className="ml-2" size="sm" variant="outline" onClick={() => void refreshRequests()}>Retry</Button>
          </div>}
          {requestsLoading && <p className="mb-4 text-sm text-slate-600" role="status">Loading your backend requests…</p>}
          <Tabs defaultValue="pending">
            <TabsList className="mb-4">
              <TabsTrigger value="pending"><Clock className="mr-1 h-4 w-4" />Pending ({requestGroups.pending.length})</TabsTrigger>
              <TabsTrigger value="approved"><CheckCircle2 className="mr-1 h-4 w-4" />Approved ({requestGroups.approved.length})</TabsTrigger>
              <TabsTrigger value="rejected"><XCircle className="mr-1 h-4 w-4" />Rejected ({requestGroups.rejected.length})</TabsTrigger>
            </TabsList>
            {(['pending', 'approved', 'rejected'] as const).map((status) => (
              <TabsContent key={status} value={status}>
                {requestsError ? null : requestsLoading ? (
                  <Card><CardContent className="p-10 text-center text-sm text-slate-600">Loading your requests…</CardContent></Card>
                ) : requestGroups[status].length === 0 ? (
                  <Card><CardContent className="p-10 text-center text-sm text-slate-600">No {status} requests.</CardContent></Card>
                ) : <div className="space-y-4">{requestGroups[status].map((request) => <RequestCard key={request.id} request={request} />)}</div>}
              </TabsContent>
            ))}
          </Tabs>
        </section>
      </div>
    </div>
  );
}
