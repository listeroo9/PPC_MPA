/**
 * One semantic status language for the whole interface (UI-1).
 *
 * Every workflow state maps to a semantic variant, a human label and an icon name. A badge ALWAYS shows its text label
 * (colour is never the only signal). Screens must use `statusStyle()` / `<StatusBadge>` instead of choosing colours per
 * screen. Keys are the backend values normalised with `statusKey()` (lower-case, spaces/hyphens -> underscore), so
 * `Open`, `pending_review`, `Pending review` all resolve.
 */

export type StatusVariant = "neutral" | "info" | "success" | "warning" | "danger" | "muted";
export type StatusIcon = "circle" | "clock" | "check" | "alert" | "x" | "archive";

export interface StatusStyle {
  variant: StatusVariant;
  label: string;
  icon: StatusIcon;
}

const ICON_BY_VARIANT: Record<StatusVariant, StatusIcon> = {
  neutral: "circle",
  info: "clock",
  success: "check",
  warning: "alert",
  danger: "x",
  muted: "archive",
};

function entry(variant: StatusVariant, label: string, icon: StatusIcon = ICON_BY_VARIANT[variant]): StatusStyle {
  return { variant, label, icon };
}

/** Explicit map. Values mirror backend/apps/domain/models/enums.py plus the Research request / credential states. */
export const STATUS_STYLES: Record<string, StatusStyle> = {
  // neutral: not started / not yet assessed
  draft: entry("neutral", "Draft"),
  unreviewed: entry("neutral", "Unreviewed"),
  candidate: entry("neutral", "Candidate"),
  open: entry("neutral", "Open"),
  unclaimed: entry("neutral", "Awaiting claim"),
  low: entry("neutral", "Low"),
  // info: in the workflow, waiting for someone
  pending: entry("info", "Pending"),
  pending_review: entry("info", "Pending review"),
  submitted: entry("info", "Submitted"),
  review: entry("info", "In review"),
  needs_review: entry("info", "Needs review"),
  investigating: entry("info", "Investigating"),
  current: entry("info", "Current"),
  medium: entry("info", "Medium"),
  // success: positive / completed
  active: entry("success", "Active"),
  approved: entry("success", "Approved"),
  verified: entry("success", "Verified"),
  published: entry("success", "Published"),
  reviewed: entry("success", "Reviewed"),
  resolved: entry("success", "Resolved"),
  claimed: entry("success", "Claimed"),
  success: entry("success", "Success"),
  // warning: needs attention
  returned: entry("warning", "Returned"),
  suspended: entry("warning", "Suspended"),
  amended: entry("warning", "Amended"),
  unresolved: entry("warning", "Unresolved"),
  expired: entry("warning", "Expired"),
  high: entry("warning", "High"),
  // danger: rejected / failed / critical
  rejected: entry("danger", "Rejected"),
  critical: entry("danger", "Critical"),
  repealed: entry("danger", "Repealed"),
  revoked: entry("danger", "Revoked"),
  invalidated: entry("danger", "Invalidated"),
  failed: entry("danger", "Failed"),
  // muted: no longer live
  archived: entry("muted", "Archived"),
  retired: entry("muted", "Retired"),
  historical: entry("muted", "Historical"),
  replaced: entry("muted", "Replaced"),
  inactive: entry("muted", "Inactive"),
};

/** `Pending review` / `pending-review` / `PENDING_REVIEW` -> `pending_review`. */
export function statusKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function titleCase(value: string): string {
  const text = value.trim().replace(/[_-]+/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
}

/** Style for a backend status. Unknown values stay readable (neutral, title-cased label) instead of throwing. */
export function statusStyle(value: string | null | undefined): StatusStyle {
  if (value === null || value === undefined || value.trim() === "") return entry("neutral", "Unknown", "circle");
  return STATUS_STYLES[statusKey(value)] ?? entry("neutral", titleCase(value), "circle");
}
