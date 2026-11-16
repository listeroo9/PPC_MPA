import { Moon, Sun } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, type AnimationEvent } from "react";

import type { Theme } from "../../lib/theme";

/** Last resort: a browser that never fires the animation events must not leave the veil (or an unapplied theme) behind. */
const SAFETY_MS = 3_000;

const LABEL: Record<Theme, string> = { dark: "Dark mode", light: "Light mode" };

/**
 * The visual transition for an explicit Light <-> Dark switch (see lib/theme.tsx for when it runs). A short full-screen layer above the app:
 *   1. it fades in over the CURRENT theme's canvas (500ms, the icon and label at rest);
 *   2. the moment it is opaque (`animationend` of theme-veil-in) the NEW theme is applied behind it, so the wrong theme is never seen;
 *   3. the current icon turns away and the other turns in (Dark -> Light: the moon turns CLOCKWISE into the sun; Light -> Dark: the sun turns
 *      COUNTER-CLOCKWISE into the moon) while the two labels pass each other (Dark -> Light: "Dark mode" leaves to the RIGHT and "Light mode"
 *      arrives from the LEFT; mirrored the other way) and the layer's colour moves to the destination theme;
 *   4. it fades away (`animationend` of theme-veil-out) and is removed. 2,000ms in all.
 * Timeline (exactly 2,000ms, all from the --motion-veil-* tokens): A 0-500ms fade in, the icon and label static; the new theme is applied at the end of A;
 * B 500-1500ms one coordinated transformation (icon, labels and colour share delay, duration and easing); C 1500-2000ms the destination holds, then the
 * layer fades away.
 * It is purely decorative: aria-hidden, no role, never focusable, and it never moves focus. It sits above the app and the Welcome layers (z 1300),
 * blocks pointer input only while it is up, and is never rendered at all under reduced motion (the provider switches the theme immediately instead).
 */
export function ThemeVeil({ from, to, onApply, onDone }: { from: Theme; to: Theme; onApply: () => void; onDone: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const applied = useRef(false);
  const done = useRef(false);

  const apply = useCallback(() => {
    if (applied.current) return;
    applied.current = true;
    onApply();
  }, [onApply]);

  const finish = useCallback(() => {
    apply();
    if (done.current) return;
    done.current = true;
    onDone();
  }, [apply, onDone]);

  // Animations switched off some other way: there is nothing to wait for, so switch and leave at once.
  useLayoutEffect(() => {
    const element = root.current;
    if (element && getComputedStyle(element).animationName === "none") finish();
  }, [finish]);

  useEffect(() => {
    const timer = window.setTimeout(finish, SAFETY_MS);
    return () => window.clearTimeout(timer);
  }, [finish]);

  const onAnimationEnd = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.animationName === "theme-veil-in") apply();
    else if (event.animationName === "theme-veil-out") finish();
  };

  const Outgoing = from === "dark" ? Moon : Sun;
  const Incoming = to === "dark" ? Moon : Sun;

  return (
    <div
      ref={root}
      aria-hidden="true"
      data-theme-veil=""
      data-from={from}
      data-to={to}
      onAnimationEnd={onAnimationEnd}
      className="theme-veil fixed inset-0 z-[1300] flex cursor-default select-none flex-col items-center justify-center gap-6 overflow-clip"
    >
      <div className="grid size-20 place-items-center">
        <Outgoing data-veil-icon="out" strokeWidth={1.5} className="theme-veil-icon-out col-start-1 row-start-1 size-full" />
        <Incoming data-veil-icon="in" strokeWidth={1.5} className="theme-veil-icon-in col-start-1 row-start-1 size-full" />
      </div>
      <div className="relative grid h-8 w-56 place-items-center overflow-clip text-xl font-medium tracking-wide">
        <span data-veil-label="out" className="theme-veil-label-out col-start-1 row-start-1">{LABEL[from]}</span>
        <span data-veil-label="in" className="theme-veil-label-in col-start-1 row-start-1">{LABEL[to]}</span>
      </div>
    </div>
  );
}
