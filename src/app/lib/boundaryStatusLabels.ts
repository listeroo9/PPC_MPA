const BOUNDARY_STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  pending: "Submitted for Approval",
  current: "Current",
  historical: "Historical",
  rejected: "Rejected",
};

export function boundaryStatusLabel(status: string): string {
  return BOUNDARY_STATUS_LABELS[status] ?? status.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function verificationStatusLabel(status: string | null | undefined): string {
  if (!status) return "Verification status not recorded";
  if (status === "unreviewed") return "Unreviewed";
  return status.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}
