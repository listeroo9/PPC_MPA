import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { ThemeVeil } from "../components/ds/ThemeVeil";
import { prefersReducedMotion } from "./pageTransition";

/**
 * The one theme mechanism: `data-theme` on <html> ("dark" is the default, "light" the alternative). The preference is a non-sensitive string in
 * localStorage under `mpa-theme`; `index.html` applies it before the first paint (no flash), and this provider keeps React, the attribute and other
 * tabs in step. Changing the theme only sets that attribute: it never remounts, reloads or moves focus (a transition-free swap).
 *
 * `setTheme` is that immediate swap (storage sync, tests, reduced motion). `requestTheme` is what the toggle calls: it plays the short ThemeVeil
 * transition (exactly 2,000ms) and applies the theme once the veil is opaque. A request made while a transition is running is IGNORED (never queued,
 * never stacked), so rapid presses resolve to exactly one transition and the first requested destination. Under reduced motion it is `setTheme`.
 */
export type Theme = "dark" | "light";
export const THEME_KEY = "mpa-theme";

const read = (): Theme => {
  try { return window.localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark"; } catch { return "dark"; }
};

/** The browser/OS chrome colour of the installed app follows the active theme's canvas token (read from the computed style, never duplicated here). */
function syncThemeColor() {
  const canvas = window.getComputedStyle(document.documentElement).getPropertyValue("--bg-canvas").trim();
  if (canvas) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", canvas);
}

/**
 * Swap the tokens. By default no colour transition or animation runs while they change (a one-task guard style zeroes every duration, so everything
 * changes in one frame). The animated switch passes `guard: false`: the guard is GLOBAL, and while the veil is playing it would put every veil
 * animation (its background colour, icons and labels) at its END state for one painted frame and then snap it back, a visible full-screen flash
 * (measured: icon-area brightness 21.7 -> 232.8 -> 21.6). Behind the opaque veil the colour transitions that the guard would suppress finish long
 * before the veil leaves, so nothing visible is lost.
 */
function apply(theme: Theme, options: { guard?: boolean } = {}) {
  const root = document.documentElement;
  if (options.guard === false) { root.setAttribute("data-theme", theme); return; }
  const style = document.createElement("style");
  style.textContent = "*,*::before,*::after{transition:none!important;animation-duration:0s!important}";
  document.head.appendChild(style);
  root.setAttribute("data-theme", theme);
  void window.getComputedStyle(root).opacity; // flush styles before the guard is removed
  window.setTimeout(() => style.remove(), 0);
}

interface ThemeContextValue { theme: Theme; resolvedTheme: Theme; setTheme: (theme: Theme) => void; requestTheme: (theme: Theme) => void }
const ThemeContext = createContext<ThemeContextValue>({ theme: "dark", resolvedTheme: "dark", setTheme: () => undefined, requestTheme: () => undefined });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => (typeof document === "undefined" ? "dark" : document.documentElement.getAttribute("data-theme") === "light" ? "light" : read()));

  const commit = useCallback((next: Theme, guard: boolean) => {
    try { window.localStorage.setItem(THEME_KEY, next); } catch { /* private mode: the choice still applies for this visit */ }
    apply(next, { guard });
    syncThemeColor();
    setThemeState(next);
  }, []);
  const setTheme = useCallback((next: Theme) => commit(next, true), [commit]);

  // the animated switch: one transition at a time
  const [veil, setVeil] = useState<{ from: Theme; to: Theme } | null>(null);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const running = useRef(false);
  const requestTheme = useCallback((next: Theme) => {
    if (running.current || next === themeRef.current) return;
    if (prefersReducedMotion() || typeof document === "undefined" || document.hidden) { setTheme(next); return; }
    running.current = true;
    setVeil({ from: themeRef.current, to: next });
  }, [setTheme]);
  const applyVeil = useCallback(() => { if (veil) commit(veil.to, false); }, [veil, commit]);
  const endVeil = useCallback(() => { running.current = false; setVeil(null); }, []);

  // another tab (or the test harness) changed the preference
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_KEY) return;
      const next = event.newValue === "light" ? "light" : "dark";
      apply(next);
      syncThemeColor();
      setThemeState(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // make sure the attribute matches the state on first mount (it already does when index.html ran)
  useEffect(() => { if (document.documentElement.getAttribute("data-theme") !== theme) document.documentElement.setAttribute("data-theme", theme); }, [theme]);

  const value = useMemo(() => ({ theme, resolvedTheme: theme, setTheme, requestTheme }), [theme, setTheme, requestTheme]);
  return (
    <ThemeContext.Provider value={value}>
      {children}
      {veil && <ThemeVeil from={veil.from} to={veil.to} onApply={applyVeil} onDone={endVeil} />}
    </ThemeContext.Provider>
  );
}

export const useTheme = () => useContext(ThemeContext);
