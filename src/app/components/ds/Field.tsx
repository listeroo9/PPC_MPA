import type { ReactNode } from "react";

import { Label } from "../ui/label";
import { cn } from "../ui/utils";

/** `aria-describedby` value for a control rendered inside <Field id="x">. */
export function describedBy(id: string, parts: { hint?: boolean; error?: boolean }): string | undefined {
  const ids = [parts.hint ? `${id}-hint` : null, parts.error ? `${id}-error` : null].filter(Boolean);
  return ids.length > 0 ? ids.join(" ") : undefined;
}

export interface FieldProps {
  /** Id of the control (the label points at it; hint/error get `${id}-hint` / `${id}-error`). */
  id: string;
  label: string;
  /** Persistent helper text under the control. */
  hint?: ReactNode;
  /** Error text under the control. Rendered as an alert so it is announced once, next to the field. */
  error?: string | null;
  /** Shows "(optional)" next to the label. */
  optional?: boolean;
  /** Always required: a decorative `*` (hidden from screen readers; put `aria-required` on the control itself). */
  required?: boolean;
  /** Conditionally required: plain text such as "Required to submit" or "Required when location is exact". Never a `*`. */
  requiredNote?: string;
  className?: string;
  children: ReactNode;
}

/**
 * The inline message of an invalid control (`${id}-error`, referenced by its `aria-describedby`; see lib/guidedValidation). Not an alert:
 * a blocked submission can mark several fields at once, and focus moves to the first, which reads its own message.
 */
export function FieldErrorText({ id, error, className }: { id: string; error?: string | null; className?: string }) {
  return error ? <p id={`${id}-error`} data-field-error="" className={cn("text-sm text-danger", className)}>{error}</p> : null;
}

/** Label + control + helper + error with the ARIA wiring done once. */
export function Field({ id, label, hint, error, optional, required, requiredNote, className, children }: FieldProps) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={id} className="leading-snug">
        {label}
        {required && <span aria-hidden="true" className="ml-0.5 text-danger">*</span>}
        {optional && <span className="ml-1 font-normal text-fg-muted">(optional)</span>}
        {requiredNote && !required && <span className="ml-1 font-normal text-fg-muted">({requiredNote})</span>}
      </Label>
      {children}
      {hint && <p id={`${id}-hint`} className="text-sm text-fg-muted">{hint}</p>}
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-danger">{error}</p>}
    </div>
  );
}
