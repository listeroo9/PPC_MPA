"use client";

import { useEffect, useState } from "react";
import { useTheme } from "next-themes";
import { Toaster as Sonner, ToasterProps } from "sonner";

const DESKTOP_QUERY = "(min-width: 768px)";

function useIsDesktop() {
  const [desktop, setDesktop] = useState(() => typeof window !== "undefined" && window.matchMedia(DESKTOP_QUERY).matches);
  useEffect(() => {
    const query = window.matchMedia(DESKTOP_QUERY);
    const update = () => setDesktop(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return desktop;
}

/**
 * Placement is chosen so a toast never sits on the primary controls of the screen it appears over:
 *  - desktop: bottom-right. The top-right corner holds page-header actions and the account menu.
 *  - phones: top, below the notch. The bottom holds sticky dialog footers, the map peek bar and mobile controls.
 * Toasts are transient (5s) and dismissible; anything the user must not miss is rendered inline instead.
 */
const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme();
  const desktop = useIsDesktop();

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      position={desktop ? "bottom-right" : "top-center"}
      closeButton
      visibleToasts={3}
      duration={5000}
      offset={{ bottom: "calc(var(--safe-bottom) + 1rem)", right: "calc(var(--safe-right) + 1rem)" }}
      mobileOffset={{ top: "calc(var(--safe-top) + 0.75rem)", left: "calc(var(--safe-left) + 0.75rem)", right: "calc(var(--safe-right) + 0.75rem)" }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
        } as React.CSSProperties
      }
      {...props}
    />
  );
};

export { Toaster };
