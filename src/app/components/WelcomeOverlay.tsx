import { useCallback, useEffect, useLayoutEffect, useRef, useState, type AnimationEvent } from "react";

import logo from "../../assets/logo.png";
import { prefersReducedMotion } from "../lib/pageTransition";
import { cn } from "./ui/utils";

/** How long the greeting is held between its entrance and its exit (the whole automatic timeline is about 1.35s). */
const HOLD_MS = 750;
/** Reduced motion: a static greeting this long, then it simply goes. */
const REDUCED_MS = 550;
/** Last resort so a browser that never runs the animations can never leave the shell inert. */
const SAFETY_MS = 4_000;

type Phase = "enter" | "hold" | "exit";

/**
 * The one-time Welcome shown right after a fresh authenticated entry (see lib/welcomeSession.ts for "once"). It is a presentation LAYER over the
 * authenticated shell, not a modal and not a route: the shell mounts and loads its data underneath as normal, and the parent makes it `inert`
 * while this is visible. It is intentionally not a Radix Dialog (no second focus trap): it owns the keyboard itself.
 *
 *  - Timeline: fade in + 8px settle (320ms), hold (750ms), fade out (270ms). Click/tap, Enter, Space or Escape dismiss it early; nothing else
 *    does (Tab, arrows, letters and modifier keys are ignored; Tab is held so focus cannot leave to the page underneath).
 *  - Reduced motion: no animation, a static greeting for about half a second, early dismissal still works.
 *  - Shows only the role label and the display name. Never the email, the id or any account metadata.
 */
export function WelcomeOverlay({ name, role, onDone }: { name: string; role: "Admin" | "Staff"; onDone: () => void }) {
  const reduced = useRef(prefersReducedMotion()).current;
  const [phase, setPhase] = useState<Phase>("enter");
  const root = useRef<HTMLDivElement>(null);
  const finished = useRef(false);

  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    onDone();
  }, [onDone]);

  /** Begin leaving now. Without animation (reduced motion) leaving IS finishing. */
  const dismiss = useCallback(() => {
    if (reduced) finish();
    else setPhase("exit");
  }, [reduced, finish]);

  // Focus belongs to the greeting while it is up (the shell is inert), so Enter/Space/Escape land here.
  useLayoutEffect(() => { root.current?.focus({ preventScroll: true }); }, []);

  // No animation will play (animations disabled): do not wait for an animationend that cannot come.
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || reduced) return;
    if (getComputedStyle(element).animationName === "none") setPhase((current) => (current === "enter" ? "hold" : current));
  }, [reduced]);
  useLayoutEffect(() => {
    const element = root.current;
    if (phase === "exit" && element && getComputedStyle(element).animationName === "none") finish();
  }, [phase, finish]);

  // The automatic timeline: hold, then leave. (Entrance and exit end on the browser's own animationend.)
  useEffect(() => {
    if (reduced) {
      const timer = window.setTimeout(finish, REDUCED_MS);
      return () => window.clearTimeout(timer);
    }
    if (phase !== "hold") return undefined;
    const timer = window.setTimeout(() => setPhase("exit"), HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [reduced, phase, finish]);

  useEffect(() => {
    const timer = window.setTimeout(finish, SAFETY_MS);
    return () => window.clearTimeout(timer);
  }, [finish]);

  // Only these keys act. Everything else is left alone; Tab is held on the greeting so focus can never reach the inert page underneath.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Enter" || event.key === " " || event.key === "Escape") {
        event.preventDefault();
        dismiss();
      } else if (event.key === "Tab") {
        event.preventDefault();
        root.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [dismiss]);

  const onAnimationEnd = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.animationName === "motion-fade-in") setPhase((current) => (current === "enter" ? "hold" : current));
    else if (event.animationName === "motion-welcome-out") finish();
  };

  return (
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-greeting"
      tabIndex={-1}
      data-welcome=""
      data-welcome-phase={phase}
      onClick={dismiss}
      onAnimationEnd={onAnimationEnd}
      className={cn(
        "fixed inset-0 z-[1200] flex cursor-default items-center justify-center overflow-clip bg-canvas pb-[var(--safe-bottom)] pl-[max(1.5rem,var(--safe-left))] pr-[max(1.5rem,var(--safe-right))] pt-[var(--safe-top)] text-center text-fg outline-none",
        phase === "exit" ? "motion-welcome-out" : "motion-welcome-in",
      )}
    >
      <div className="motion-welcome-rise flex w-full max-w-lg flex-col items-center">
        <img src={logo} alt="" aria-hidden="true" width={48} height={48} className="size-12 shrink-0 object-contain opacity-80" />
        <p className="mt-6 text-sm font-medium uppercase tracking-[0.18em] text-fg-muted">Puerto Princesa MPA</p>
        <h2 id="welcome-greeting" className="mt-4 text-4xl font-semibold leading-tight text-fg sm:text-5xl">Welcome, {role}</h2>
        {name && <p className="mt-3 max-w-full break-words text-xl text-fg-secondary sm:text-2xl" data-welcome-name="">{name}</p>}
      </div>
    </div>
  );
}
