/**
 * Guided validation feedback (in the manner of Google Forms): after a submission is blocked by field validation, every invalid control
 * carries `aria-invalid="true"` and an inline message (`${id}-error`), and the first one in document order (the form's logical order) is
 * revealed, scrolled into view inside its own scroll container and focused.
 *
 * Contract:
 *  - Errors are shown only after an attempted submission (or by a form's existing touched/blur rule): never on an untouched form.
 *  - Shown errors are recomputed from the current values, so each one disappears as soon as its value becomes valid. Focus moves only
 *    on a blocked submission, never while typing.
 *  - Values are never changed. Errors that belong to no single control stay in the form's general warning.
 */

export type FieldErrors = Readonly<Record<string, string | null | undefined | false>>;

/** The ids that currently have a message, in insertion order. */
export function fieldErrorIds(errors: FieldErrors): string[] {
  return Object.keys(errors).filter((id) => Boolean(errors[id]));
}

export function hasFieldErrors(errors: FieldErrors): boolean {
  return fieldErrorIds(errors).length > 0;
}

/** `aria-invalid` / `aria-describedby` for a control; keeps any existing description ids (hints) and adds `${id}-error`. */
export function invalidControlProps(id: string, error: string | null | undefined | false, describedBy?: string) {
  const ids = [describedBy, error ? `${id}-error` : undefined].filter(Boolean).join(" ");
  return {
    "aria-invalid": error ? (true as const) : undefined,
    "aria-describedby": ids || undefined,
  };
}

interface FocusableElement {
  parentElement: FocusableElement | null;
  tagName?: string;
  open?: boolean;
  scrollIntoView?: (options?: ScrollIntoViewOptions) => void;
  focus?: (options?: FocusOptions) => void;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Reveals (opens any closed `<details>` ancestor), scrolls into view and focuses the first `[aria-invalid="true"]` control under `root`.
 * The browser scrolls every scroll container on the way (a dialog body, the app's main region); the scroll is instant under reduced motion.
 * Returns the focused control, or null when nothing is invalid.
 */
export function focusFirstInvalid(root: { querySelector: (selector: string) => unknown } | null | undefined): HTMLElement | null {
  const target = root?.querySelector('[aria-invalid="true"]') as (FocusableElement & HTMLElement) | null | undefined;
  if (!target) return null;
  for (let element = target.parentElement as FocusableElement | null; element; element = element.parentElement) {
    if (element.tagName === "DETAILS" && element.open === false) element.open = true;
  }
  target.scrollIntoView?.({ block: "center", inline: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  target.focus?.({ preventScroll: true });
  return target;
}
