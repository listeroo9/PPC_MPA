import { Moon, Sun } from "lucide-react";
import { useTheme } from "../../lib/theme";

import { Button } from "../ui/button";

/**
 * The theme control: one icon button that switches between the Dark and Light themes. It only changes `data-theme` on <html> (lib/theme.tsx, stored in
 * localStorage under `mpa-theme`; nothing sensitive), so switching never reloads or remounts anything: the route, forms, dialogs, pagination, focus
 * and the Welcome state are untouched. The accessible name states the action, `aria-pressed` states the current state, and the icon is decorative.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const { resolvedTheme, setTheme } = useTheme();
  const light = resolvedTheme === "light";
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={className}
      aria-label={light ? "Switch to dark theme" : "Switch to light theme"}
      aria-pressed={light}
      data-testid="theme-toggle"
      onClick={() => setTheme(light ? "dark" : "light")}
    >
      {light ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
    </Button>
  );
}
