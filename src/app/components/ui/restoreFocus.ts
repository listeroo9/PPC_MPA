import * as React from "react";

type AutoFocusHandler = (event: Event) => void;

/**
 * An overlay has finished leaving (Radix unmounted its content after the exit animation, or at once under reduced motion).
 * `DialogPresence` provides this so a parent can unmount, or hand off to the next overlay, at the moment the exit is truly over
 * instead of guessing with a timer.
 */
export const OverlayExitContext = React.createContext<(() => void) | null>(null);
export function useOverlayExit() {
  return React.useContext(OverlayExitContext);
}

/**
 * The controlled `open` of the enclosing Dialog / AlertDialog / Sheet root (`undefined` when uncontrolled). While an overlay animates
 * out its content must not change: callers usually clear the selected record or reset the form in the same update that closes it,
 * which would otherwise swap the dialog for a smaller empty fallback mid-exit.
 */
export const OverlayOpenContext = React.createContext<boolean | undefined>(undefined);

/** Returns `children` while open (or uncontrolled); once closing, returns the last children rendered while it was open. */
export function useFrozenWhileClosed(children: React.ReactNode): React.ReactNode {
  const open = React.useContext(OverlayOpenContext);
  const last = React.useRef(children);
  if (open !== false) last.current = children;
  return open === false ? last.current : children;
}

/**
 * Radix returns focus to its own <Trigger> when a dialog closes. Layers here are usually opened by state (a button
 * calls setOpen), so there is no Trigger and focus would fall to <body>. This remembers the element that had focus when
 * the layer opened and returns focus to it on close. A caller's own handlers still run first and can cancel the default.
 */
export function useRestoreFocusToOpener(onOpenAutoFocus?: AutoFocusHandler, onCloseAutoFocus?: AutoFocusHandler) {
  const opener = React.useRef<HTMLElement | null>(null);
  const exited = useOverlayExit();
  return {
    onOpenAutoFocus: (event: Event) => {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      // the exit is over; the parent may now unmount this overlay or open the next one (after focus has been handed back below)
      if (event.defaultPrevented) { exited?.(); return; }
      const element = opener.current;
      opener.current = null;
      if (element?.isConnected) {
        event.preventDefault();
        element.focus();
      }
      exited?.();
    },
  };
}
