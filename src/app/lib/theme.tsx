import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

/**
 * The one theme mechanism: `data-theme` on <html> ("dark" is the default, "light" the alternative). The preference is a non-sensitive string in
 * localStorage under `mpa-theme`; `index.html` applies it before the first paint (no flash), and this provider keeps React, the attribute and other
 * tabs in step. Changing the theme only sets that attribute: it never remounts, reloads, animates or moves focus (a transition-free swap).
 */
export type Theme = "dark" | "light";
export const THEME_KEY = "mpa-theme";

const read = (): Theme => {
  try { return window.localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark"; } catch { return "dark"; }
};

function apply(theme: Theme) {
  const root = document.documentElement;
  // no colour transition runs while the tokens swap (everything changes in one frame)
  const style = document.createElement("style");
  style.textContent = "*,*::before,*::after{transition:none!important;animation-duration:0s!important}";
  document.head.appendChild(style);
  root.setAttribute("data-theme", theme);
  void window.getComputedStyle(root).opacity; // flush styles before the guard is removed
  window.setTimeout(() => style.remove(), 0);
}

const ThemeContext = createContext<{ theme: Theme; resolvedTheme: Theme; setTheme: (theme: Theme) => void }>({ theme: "dark", resolvedTheme: "dark", setTheme: () => undefined });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => (typeof document === "undefined" ? "dark" : document.documentElement.getAttribute("data-theme") === "light" ? "light" : read()));

  const setTheme = useCallback((next: Theme) => {
    try { window.localStorage.setItem(THEME_KEY, next); } catch { /* private mode: the choice still applies for this visit */ }
    apply(next);
    setThemeState(next);
  }, []);

  // another tab (or the test harness) changed the preference
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_KEY) return;
      const next = event.newValue === "light" ? "light" : "dark";
      apply(next);
      setThemeState(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // make sure the attribute matches the state on first mount (it already does when index.html ran)
  useEffect(() => { if (document.documentElement.getAttribute("data-theme") !== theme) document.documentElement.setAttribute("data-theme", theme); }, [theme]);

  const value = useMemo(() => ({ theme, resolvedTheme: theme, setTheme }), [theme, setTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export const useTheme = () => useContext(ThemeContext);
