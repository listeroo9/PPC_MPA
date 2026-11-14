import { CheckCircle2, Info, TriangleAlert, XCircle } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";

import { cn } from "../ui/utils";

const TONES = {
  info: { box: "border-info-line bg-info-bg", icon: "text-info", Icon: Info },
  success: { box: "border-success-line bg-success-bg", icon: "text-success", Icon: CheckCircle2 },
  warning: { box: "border-warning-line bg-warning-bg", icon: "text-warning", Icon: TriangleAlert },
  danger: { box: "border-danger-line bg-danger-bg", icon: "text-danger", Icon: XCircle },
} as const;

export interface InlineAlertProps extends Omit<HTMLAttributes<HTMLDivElement>, "role" | "children"> {
  tone: keyof typeof TONES;
  /** `alert` interrupts (use for failures); `status` is announced politely; omit for static notes. */
  role?: "alert" | "status";
  id?: string;
  className?: string;
  /**
   * Alerts are static by default. Pass "enter" only for a message that appears in response to a user action or an async
   * result (a failed submit, an error that replaces a loading state): opacity + 4px, once, 150ms, no exit. Leave it off for
   * banners that are present on first render or that stay for a long time.
   */
  motion?: "enter";
  children: ReactNode;
}

/** Inline message with a semantic tint, an icon and text: the state is never colour alone. */
export function InlineAlert({ tone, role, id, className, motion, children, ...rest }: InlineAlertProps) {
  const { box, icon, Icon } = TONES[tone];
  return (
    <div {...rest} id={id} role={role} className={cn("flex items-start gap-3 rounded-lg border px-4 py-3 text-sm text-fg", box, motion === "enter" && "motion-enter-up-fast", className)}>
      <Icon className={cn("mt-0.5 size-4 shrink-0", icon)} aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1 break-words">{children}</div>
    </div>
  );
}
