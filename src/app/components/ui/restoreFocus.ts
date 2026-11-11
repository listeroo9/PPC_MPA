import * as React from "react";

type AutoFocusHandler = (event: Event) => void;

/**
 * Radix returns focus to its own <Trigger> when a dialog closes. Layers here are usually opened by state (a button
 * calls setOpen), so there is no Trigger and focus would fall to <body>. This remembers the element that had focus when
 * the layer opened and returns focus to it on close. A caller's own handlers still run first and can cancel the default.
 */
export function useRestoreFocusToOpener(onOpenAutoFocus?: AutoFocusHandler, onCloseAutoFocus?: AutoFocusHandler) {
  const opener = React.useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: (event: Event) => {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented) return;
      const element = opener.current;
      opener.current = null;
      if (element?.isConnected) {
        event.preventDefault();
        element.focus();
      }
    },
  };
}
