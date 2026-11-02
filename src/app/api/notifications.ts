import { api } from "./client.ts";
import { ApiError } from "./errors.ts";
import {
  buildListQuery,
  parsePaginatedResult,
  type PaginatedResult,
  type PaginationOptions,
} from "./pagination.ts";

export interface Notification {
  id: string;
  userId: string;
  type: string;
  title: string;
  message: string;
  rejectionReason: string | null;
  read: boolean;
  createdAt: string;
  readAt: string | null;
  requestId: string | null;
  mpaId: string | null;
  mpaName: string | null;
  ordinanceId: string | null;
  ordinanceNumber: string | null;
  spatialComponentId: string | null;
  boundaryVersionId: string | null;
  entityId: string | null;
}

export interface NotificationList extends PaginatedResult<Notification> {
  notifications: Notification[];
  unreadCount: number;
}

export interface NotificationListOptions extends PaginationOptions {
  category?: "all" | "unread" | "mpa" | "ordinance" | "meat" | "incident";
  signal?: AbortSignal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function parseNotification(value: unknown): Notification {
  if (
    !isRecord(value)
    || typeof value.id !== "string"
    || typeof value.userId !== "string"
    || typeof value.type !== "string"
    || typeof value.title !== "string"
    || typeof value.message !== "string"
    || typeof value.read !== "boolean"
    || typeof value.createdAt !== "string"
    || !isNullableString(value.rejectionReason)
    || !isNullableString(value.readAt)
    || !isNullableString(value.requestId)
    || !isNullableString(value.mpaId)
    || !isNullableString(value.mpaName)
    || !isNullableString(value.ordinanceId)
    || !isNullableString(value.ordinanceNumber)
    || !isNullableString(value.spatialComponentId)
    || !isNullableString(value.boundaryVersionId)
    || !isNullableString(value.entityId)
  ) {
    throw new ApiError("The server returned an invalid notification.", {
      code: "INVALID_NOTIFICATION_RESPONSE",
    });
  }
  return {
    id: value.id,
    userId: value.userId,
    type: value.type,
    title: value.title,
    message: value.message,
    rejectionReason: value.rejectionReason,
    read: value.read,
    createdAt: value.createdAt,
    readAt: value.readAt,
    requestId: value.requestId,
    mpaId: value.mpaId,
    mpaName: value.mpaName,
    ordinanceId: value.ordinanceId,
    ordinanceNumber: value.ordinanceNumber,
    spatialComponentId: value.spatialComponentId,
    boundaryVersionId: value.boundaryVersionId,
    entityId: value.entityId,
  };
}

function parseUnreadCount(value: unknown): number {
  if (
    !isRecord(value)
    || typeof value.unreadCount !== "number"
    || !Number.isInteger(value.unreadCount)
    || value.unreadCount < 0
  ) {
    throw new ApiError("The server returned an invalid notification count.", {
      code: "INVALID_NOTIFICATION_COUNT",
    });
  }
  return value.unreadCount;
}

export async function listNotifications(options: NotificationListOptions = {}): Promise<NotificationList> {
  const query = buildListQuery({
    category: options.category,
    page: options.page,
    page_size: options.pageSize,
  });
  const result = await api.get<unknown>(`/notifications/${query}`, { signal: options.signal });
  const page = parsePaginatedResult(
    result,
    parseNotification,
    "The server returned an invalid notification list.",
    "INVALID_NOTIFICATION_LIST",
  );
  return {
    ...page,
    notifications: page.results,
    unreadCount: parseUnreadCount(result),
  };
}

export async function getUnreadNotificationCount(): Promise<number> {
  const result = await api.get<unknown>("/notifications/unread-count/");
  return parseUnreadCount(result);
}

export async function markNotificationRead(notificationId: string): Promise<number> {
  const result = await api.post<unknown>(
    `/notifications/${encodeURIComponent(notificationId)}/read/`,
  );
  if (!isRecord(result)) {
    throw new ApiError("The server returned an invalid notification response.", {
      code: "INVALID_NOTIFICATION_RESPONSE",
    });
  }
  parseNotification(result.notification);
  return parseUnreadCount(result);
}

export async function markAllNotificationsRead(): Promise<number> {
  const result = await api.post<unknown>("/notifications/read-all/");
  return parseUnreadCount(result);
}
