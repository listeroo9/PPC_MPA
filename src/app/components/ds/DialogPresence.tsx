import { cloneElement, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import { OverlayExitContext } from "../ui/restoreFocus";

/**
 * Keeps the last open dialog mounted (frozen, with `open={false}`) until its exit animation has finished, instead of unmounting it
 * the moment the controlling state is cleared (which removes the exit animation and, if the content is derived from state that was
 * cleared in the same update, flashes a smaller fallback dialog).
 *
 *   <DialogPresence show={activeModal === "editor"} onExited={handoff.flush}>
 *     <OrdinanceRecordEditor open ... />
 *   </DialogPresence>
 *
 * While `show` is true the child renders as given. When it becomes false the LAST rendered element is re-rendered with `open={false}`
 * (its props are frozen, so title, body and size cannot change during the exit) until Radix reports that the content has unmounted,
 * which is observed through the overlay exit signal, never a timer. Under reduced motion that signal arrives immediately.
 */
export function DialogPresence({ show: showProp, onExited, children }: { show?: boolean; onExited?: () => void; children: ReactElement<{ open?: boolean }> | false | null | undefined }) {
  const show = showProp ?? Boolean(children);
  const last = useRef(children);
  const [leaving, setLeaving] = useState(false);
  const [previous, setPrevious] = useState(show);
  if (show && children) last.current = children;
  // derive the exit phase from the show -> hide edge (render-phase update of own state; safe under StrictMode)
  if (previous !== show) { setPrevious(show); setLeaving(!show); }

  const callback = useRef(onExited);
  callback.current = onExited;
  const exited = useCallback(() => {
    setLeaving(false);
    callback.current?.();
  }, []);

  if (show) return children ? <OverlayExitContext.Provider value={exited}>{children}</OverlayExitContext.Provider> : null;
  if (!leaving || !last.current) return null;
  return <OverlayExitContext.Provider value={exited}>{cloneElement(last.current, { open: false })}</OverlayExitContext.Provider>;
}

/**
 * Ordered hand-off between modal "slots" (View -> Edit, Editor -> Delete confirmation, ...): the current one closes with its normal
 * exit, and only when that exit has finished does the next one open, so two dialogs are never active (two focus traps) at once.
 * `goTo(null)` just closes. A last-resort guard releases the hand-off if no exit signal ever arrives (nothing was open).
 */
export function useModalHandoff<T>(current: T | null, setCurrent: (next: T | null) => void, options: { guardMs?: number } = {}) {
  const pending = useRef<{ next: T | null } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentRef = useRef(current);
  currentRef.current = current;

  const flush = useCallback(() => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const job = pending.current;
    if (!job) return;
    pending.current = null;
    setCurrent(job.next);
  }, [setCurrent]);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const goTo = useCallback((next: T | null) => {
    if (currentRef.current === null || currentRef.current === undefined) { setCurrent(next); return; }
    pending.current = { next };
    setCurrent(null);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, options.guardMs ?? 1500);
  }, [flush, setCurrent, options.guardMs]);

  return useMemo(() => ({ goTo, flush }), [goTo, flush]);
}

/**
 * The last non-empty value. A dialog whose body is derived from selected state keeps rendering the record it was showing while it
 * animates out, even though the selection was cleared when the dialog was dismissed. Mounted content only exists while open or
 * exiting, so the stale value is never shown once the dialog is gone.
 */
export function useRetained<T>(value: T | null | undefined): T | null {
  const ref = useRef<T | null>(null);
  if (value !== null && value !== undefined) ref.current = value;
  return value ?? ref.current;
}
