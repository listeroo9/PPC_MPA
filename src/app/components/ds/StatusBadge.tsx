import { Archive, CheckCircle2, Circle, Clock, TriangleAlert, XCircle } from "lucide-react";
import type { ComponentProps } from "react";

import { statusStyle, type StatusIcon } from "../../lib/statusStyles";
import { Badge } from "../ui/badge";

const ICONS: Record<StatusIcon, typeof Circle> = {
  circle: Circle,
  clock: Clock,
  check: CheckCircle2,
  alert: TriangleAlert,
  x: XCircle,
  archive: Archive,
};

export interface StatusBadgeProps extends Omit<ComponentProps<typeof Badge>, "variant" | "children"> {
  /** Backend status value, e.g. "pending_review", "Open", "verified". */
  status: string | null | undefined;
  /** Overrides the default human label (the label is always rendered; colour is never the only signal). */
  label?: string;
  /** Hide the leading icon when space is tight (the text label stays). */
  hideIcon?: boolean;
}

/** The only way screens should render a workflow status: semantic colour + icon + visible text. */
export function StatusBadge({ status, label, hideIcon = false, ...props }: StatusBadgeProps) {
  const style = statusStyle(status);
  const Icon = ICONS[style.icon];
  return (
    <Badge variant={style.variant} data-status={status ?? undefined} {...props}>
      {!hideIcon && <Icon aria-hidden="true" />}
      {label ?? style.label}
    </Badge>
  );
}
