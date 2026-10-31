export interface StaffNotification {
  id: string;
  userId: string;
  type: string;
  title: string;
  message: string;
  createdAt: string;
  read: boolean;
  requestId?: string;
  mpaId?: string;
  mpaName?: string;
  ordinanceNumber?: string;
  rejectionReason?: string;
}

export const STAFF_NOTIFICATIONS_STORAGE_KEY = 'mpa_staff_notifications';
export const staffNotificationsUpdatedEvent = 'staff-notifications-updated';

export function loadStaffNotifications(): StaffNotification[] {
  try {
    const stored = localStorage.getItem(STAFF_NOTIFICATIONS_STORAGE_KEY);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((notification) => ({
      ...notification,
      type: notification.type || 'general',
      title: notification.title || (notification.type === 'approved' ? 'MPA request approved' : notification.type === 'rejected' ? 'MPA request rejected' : 'Notification'),
      message: notification.message || '',
      createdAt: notification.createdAt || new Date(0).toISOString(),
      read: notification.read === true,
    })) as StaffNotification[];
  } catch {
    return [];
  }
}

export function saveStaffNotifications(notifications: StaffNotification[]) {
  localStorage.setItem(STAFF_NOTIFICATIONS_STORAGE_KEY, JSON.stringify(notifications));
  window.dispatchEvent(new Event(staffNotificationsUpdatedEvent));
}

export function appendStaffNotification(notification: Omit<StaffNotification, 'id' | 'createdAt' | 'read'>) {
  const existing = loadStaffNotifications();
  const duplicate = notification.requestId
    ? existing.some((item) => item.requestId === notification.requestId && item.type === notification.type)
    : false;

  if (duplicate) return existing;

  const next = [
    ...existing,
    {
      ...notification,
      id: `notif-${notification.requestId || Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      createdAt: new Date().toISOString(),
      read: false,
    },
  ];
  saveStaffNotifications(next);
  return next;
}
