import type { Notification } from "../api/notifications.ts";

export type NotificationTarget =
  /** Leave the page for an existing route. */
  | { kind: "route"; path: string }
  /** Open the signed-in Staff member's own request in the read-only details dialog (the backend decides whether it is available). */
  | { kind: "request"; requestId: string }
  /** The notification has nothing the application can open. The reason is shown; reading it is not navigation. */
  | { kind: "unavailable"; message: string };

const DECISION_TYPES = new Set(["approval_approved", "approval_rejected"]);

export function isApprovalDecision(notification: Pick<Notification, "type">): boolean {
  return DECISION_TYPES.has(notification.type);
}

/**
 * Where "Open" goes for an approval notification. Staff have no per-request page: a decision notification opens that request's read-only details
 * (the backend only returns a request to its requester), and Admins review in Admin Approvals. Other notification
 * types keep their existing destinations (decided by the caller).
 */
export function approvalNotificationTarget(
  notification: Pick<Notification, "type" | "requestId">,
  role: string,
): NotificationTarget | null {
  if (!notification.type.startsWith("approval_")) return null;
  if (notification.type === "approval_submitted") {
    return role === "admin" ? { kind: "route", path: "/dashboard/admin-approvals" } : { kind: "unavailable", message: "This notification is for Administrators." };
  }
  if (!isApprovalDecision(notification)) return { kind: "unavailable", message: "This notification does not point to a request the application can open." };
  if (role === "admin") return { kind: "route", path: "/dashboard/admin-approvals" };
  if (!notification.requestId) {
    return { kind: "unavailable", message: "This notification is not linked to a request, so there is nothing to open." };
  }
  return { kind: "request", requestId: notification.requestId };
}

/** Where "Open" goes for every other notification type (and for Admins' approval notifications). Shared by the Notifications page and the bell preview. */
export function notificationDestination(notification: Notification, role: string) {
  if (notification.type === "approval_submitted" && role === "admin") {
    return "/dashboard/admin-approvals";
  }
  if (notification.type.startsWith("approval_")) {
    // Decision notifications are opened through approvalNotificationTarget (the request"s details open in a modal over this page).
    return "/dashboard/notifications";
  }
  if (notification.type === "research_access_request_submitted" && role === "admin") {
    const requestId = notification.entityId;
    return requestId
      ? `/dashboard/research-data-requests/${encodeURIComponent(requestId)}`
      : "/dashboard/research-data-requests";
  }
  if (notification.type.startsWith("meat_assessment_")) {
    const assessmentId = notification.entityId;
    if (!assessmentId) return "/dashboard/effectiveness";
    const mode = notification.type === "meat_assessment_returned" && role === "staff"
      ? "&meatAssessmentMode=edit"
      : "";
    return `/dashboard/effectiveness?meatAssessmentId=${encodeURIComponent(assessmentId)}${mode}`;
  }
  if (notification.type.startsWith("field_incident_")) {
    const incidentId = notification.entityId;
    return incidentId
      ? `/dashboard/field-incidents?incidentId=${encodeURIComponent(incidentId)}`
      : "/dashboard/field-incidents";
  }
  if (notification.mpaId) return "/dashboard/map";
  return "/dashboard/notifications";
}

/** The Notifications page with one of the signed-in Staff member's own requests to open in its details dialog (used by the bell preview). The id
 * is only a hint: the dialog asks the backend, which returns the request to its requester and to no one else. */
export function notificationRequestPath(requestId: string): string {
  return `/dashboard/notifications?request=${encodeURIComponent(requestId)}`;
}
