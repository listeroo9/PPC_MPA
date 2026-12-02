import { Bell, CheckCheck } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";

import type { Notification } from "../api/notifications.ts";
import { useMpa } from "../contexts/MpaContext";
import { approvalNotificationTarget, notificationDestination, notificationRequestPath } from "../lib/notificationNavigation.ts";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Skeleton } from "./ui/skeleton";
import { cn } from "./ui/utils";

const PREVIEW_COUNT = 5;
const showCount = (count: number) => (count > 99 ? "99+" : String(count));

function formatTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

/**
 * The header bell: a compact preview of the most recent notifications, anchored to the bell, without leaving the page.
 *
 *  - Data, unread count, polling and read state are the existing MpaContext ones (no second store, no extra request when it opens).
 *  - Opening or closing it changes nothing: nothing is marked read, the page underneath keeps its state.
 *  - A notification opens exactly as "Open" does on the Notifications page (mark read, then its destination); a Staff member's approval
 *    decision opens that request's details on the Notifications page. "View more" goes to the full page.
 *  - A failed read update is reported here and the badge keeps the server's count.
 */
export function NotificationBellPopover({ role }: { role: string }) {
  const navigate = useNavigate();
  const {
    notifications,
    unreadNotificationCount,
    notificationError,
    notificationLoading,
    refreshNotifications,
    markNotificationRead,
    markNotificationsRead,
  } = useMpa();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "danger" | "info"; text: string } | null>(null);
  const recent = notifications.slice(0, PREVIEW_COUNT);
  const loadingFirst = notificationLoading && notifications.length === 0 && !notificationError;

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setNotice(null);
  };

  const go = (path: string) => {
    changeOpen(false);
    navigate(path);
  };

  const openNotification = async (notification: Notification) => {
    if (busy) return;
    const canOpen = Boolean(notification.entityId || notification.requestId || notification.mpaId);
    if (!canOpen) {
      // nothing to open: the full page shows it (and offers Mark read), as the Notifications page does for such a notification
      go("/dashboard/notifications");
      return;
    }
    const target = approvalNotificationTarget(notification, role);
    if (target?.kind === "unavailable") {
      setNotice({ tone: "info", text: target.message });
      return;
    }
    setBusy(true);
    setNotice(null);
    // the same order as the page's Open: mark read (only when unread), then go
    const marked = notification.read ? true : await markNotificationRead(notification.id);
    setBusy(false);
    if (!marked) {
      setNotice({ tone: "danger", text: "The notification could not be marked as read. Try again." });
      return;
    }
    if (!target) go(notificationDestination(notification, role));
    else if (target.kind === "route") go(target.path);
    else go(notificationRequestPath(target.requestId));
  };

  const markAll = async () => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    const ok = await markNotificationsRead();
    setBusy(false);
    if (!ok) setNotice({ tone: "danger", text: "Notifications could not be marked as read. Try again." });
  };

  const label = notificationError
    ? "Notifications: could not load the unread count"
    : unreadNotificationCount > 0 ? `Notifications: ${unreadNotificationCount} unread` : "Notifications";

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="relative inline-flex size-10 items-center justify-center rounded-md text-fg-secondary transition-colors hover:bg-hover hover:text-fg pointer-coarse:size-11"
          aria-label={label}
          title={notificationError ?? undefined}
        >
          <Bell className="size-5" aria-hidden="true" />
          {(notificationError || unreadNotificationCount > 0) && (
            <Badge variant={notificationError ? "danger" : "info"} aria-hidden="true" className="motion-pop absolute -right-0.5 -top-0.5 h-5 min-w-5 px-1">
              {notificationError ? "!" : showCount(unreadNotificationCount)}
            </Badge>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        collisionPadding={8}
        aria-label="Notifications preview"
        className="flex max-h-[min(32rem,calc(100dvh-5rem))] w-[min(24rem,calc(100vw-1rem))] flex-col gap-0 overflow-hidden border-line p-0"
      >
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-fg">Notifications</h2>
            <p className="text-xs text-fg-muted">{notificationError && notifications.length === 0 ? "Unread count unavailable" : `${unreadNotificationCount} unread`}</p>
          </div>
          <Button type="button" size="sm" variant="secondary" onClick={() => void markAll()} disabled={busy || unreadNotificationCount === 0}>
            <CheckCheck aria-hidden="true" />Mark all as read
          </Button>
        </div>

        {notice && (
          <p role={notice.tone === "danger" ? "alert" : "status"} className={cn("border-b border-line px-4 py-2 text-sm", notice.tone === "danger" ? "bg-danger-bg text-danger" : "bg-info-bg text-info")}>{notice.text}</p>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {loadingFirst ? (
            <div role="status" aria-label="Loading notifications" className="space-y-3 p-4">
              <Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/2" />
            </div>
          ) : notificationError && notifications.length === 0 ? (
            <div role="alert" className="space-y-2 p-4 text-sm">
              <p className="text-danger">Notifications could not be loaded.</p>
              <Button type="button" size="sm" variant="secondary" onClick={() => void refreshNotifications()}>Retry</Button>
            </div>
          ) : recent.length === 0 ? (
            <p className="p-4 text-sm text-fg-muted">No notifications yet.</p>
          ) : (
            <ul aria-label="Recent notifications" className="divide-y divide-line">
              {recent.map((notification) => {
                const unread = !notification.read;
                return (
                  <li key={notification.id}>
                    <button
                      type="button"
                      onClick={() => void openNotification(notification)}
                      disabled={busy}
                      className={cn("flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:-outline-offset-2", unread && "bg-selected")}
                    >
                      <span className={cn("mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border", unread ? "border-info-line bg-info-bg text-info" : "border-line bg-surface-raised text-fg-muted")} aria-hidden="true">
                        <Bell className="size-3.5" />
                      </span>
                      <span className="min-w-0 flex-1 space-y-0.5">
                        <span className="flex items-start justify-between gap-2">
                          <span className="line-clamp-2 break-words text-sm font-medium text-fg">{notification.title}</span>
                          {unread && <span className="mt-0.5 shrink-0 text-xs font-semibold text-info">New<span className="sr-only">, unread</span></span>}
                        </span>
                        <span className="line-clamp-2 block break-words text-sm text-fg-secondary">{notification.message}</span>
                        <span className="block text-xs text-fg-muted">{formatTime(notification.createdAt)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="border-t border-line p-2">
          <Button type="button" variant="ghost" className="w-full" onClick={() => go("/dashboard/notifications")}>View more</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
