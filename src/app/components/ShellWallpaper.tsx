import { useEffect, useState, type CSSProperties } from "react";

import darkWallpaper from "../../assets/Dark_Mode.jpg";
import lightWallpaper from "../../assets/Light_Mode.jpg";
import { useTheme, type Theme } from "../lib/theme";

const URLS: Record<Theme, string> = { dark: darkWallpaper, light: lightWallpaper };

/**
 * The marine wave wallpaper behind the whole application: mounted once in App.tsx, so Landing, Login, the public map, the researcher portal and the authenticated shell all inherit it (styles/wallpaper.css explains the layering and the contrast budget). Both themes' images live
 * in the DOM at once and the theme selects one in CSS, so switching themes (the 2s veil, the immediate paths, another tab) changes nothing but a CSS
 * state: no request, no decode, no remount, no flash.
 *
 * Loading is staged so the first authenticated load pays for ONE image: the active theme's image is requested at once, the other at idle. An image is only
 * given to its layer after `decode()` resolves (and the layer only fades in after that), so an undecoded image is never painted; if it fails to load the flat
 * canvas simply stays. Decorative: aria-hidden, no semantics, never focusable, no pointer events.
 */
export function ShellWallpaper() {
  const { resolvedTheme } = useTheme();
  const [ready, setReady] = useState<Record<Theme, boolean>>({ dark: false, light: false });

  useEffect(() => {
    let cancelled = false;
    const load = (theme: Theme) => {
      const image = new Image();
      image.decoding = "async";
      image.src = URLS[theme];
      const done = () => { if (!cancelled) setReady((current) => (current[theme] ? current : { ...current, [theme]: true })); };
      // decode() resolves once the bitmap is ready to paint; where it is unavailable the load event is the best signal there is
      if (typeof image.decode === "function") image.decode().then(done, () => { /* failed to load or decode: the flat canvas stays */ });
      else image.addEventListener("load", done, { once: true });
    };
    load(resolvedTheme);
    const other: Theme = resolvedTheme === "dark" ? "light" : "dark";
    const idleWindow = window as Window & { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number; cancelIdleCallback?: (handle: number) => void };
    const hasIdle = typeof idleWindow.requestIdleCallback === "function";
    const handle = hasIdle ? idleWindow.requestIdleCallback!(() => load(other), { timeout: 4_000 }) : window.setTimeout(() => load(other), 1_500);
    return () => {
      cancelled = true;
      if (hasIdle) idleWindow.cancelIdleCallback?.(handle);
      else window.clearTimeout(handle);
    };
  }, [resolvedTheme]);

  return (
    <div className="shell-wallpaper" aria-hidden="true" data-shell-wallpaper="">
      {(["dark", "light"] as const).map((theme) => (
        <div
          key={theme}
          className="shell-wallpaper__layer"
          data-wallpaper={theme}
          data-ready={ready[theme] ? "" : undefined}
          style={ready[theme] ? ({ "--wallpaper-image": `url("${URLS[theme]}")` } as CSSProperties) : undefined}
        />
      ))}
    </div>
  );
}
