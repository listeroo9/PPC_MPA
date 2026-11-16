import { useCallback, useEffect, useLayoutEffect, useRef, useState, type AnimationEvent, type ReactNode } from "react";

import logo from "../../assets/logo.png";
import { prefersReducedMotion } from "../lib/pageTransition";
import { cn } from "./ui/utils";

/** Reduced motion: the finished scene is shown statically this long (it has no animation to wait for), then it simply goes. */
const REDUCED_MS = 500;
/** Last resort (the whole scene is 4s): a browser that never runs the animations can never leave the page inert or locked. */
const SAFETY_MS = 6_000;

const PHASES = ["background", "logo", "identity", "exit", "dismissed"] as const;
export type BootPhase = typeof PHASES[number];
const rank = (phase: BootPhase) => PHASES.indexOf(phase);

/**
 * The one startup scene behind BOTH welcomes: the public Landing welcome (components/public/PublicWelcome, with the quote) and the authenticated
 * Welcome after sign-in (components/WelcomeOverlay, with the greeting). Each wrapper owns its own lifecycle (once per tab / once per session, inert
 * page or shell, focus handoff); this component owns the choreography and its safe teardown.
 *
 * The choreography is pure CSS (styles/boot.css, every time from the --motion-boot-* tokens), four one-second phases:
 *   0-1s the dark marine background fades in (logo, identity and quote are invisible) | 1-2s the logo fades in | 2-3s the system identity (and the
 *   quote) fade in | 3-4s everything fades out together. The scene ends on the browser's own `animationend` of the exit: there are no JavaScript
 *   timeline timers. `data-boot-phase` mirrors the phase from `animationstart` events.
 *
 *  - Identity: `name` is shown from the moment the identity's entrance BEGINS (its animationstart, at 2s) and is latched then, so a settings response
 *    that arrives later can never change the name on screen. Before that the element is invisible, so an earlier response is simply used.
 *  - No first-frame synchronisation: it was tried (animations paused until the first painted frames) and MEASURED in real playback: it moved the first
 *    visible change from ~250ms to ~340ms after the scene appeared and the end of the sequence ~90ms later, because the mount's main-thread work is
 *    not spent on the animation clock (the compositor runs the opacity). It would only have added delay, so the animations start at once.
 *  - Early dismissal: click/tap, Enter, Space or Escape (nothing else; Tab is held on the layer). The scene fades out from the opacity it has at that
 *    moment (240ms), so nothing pops. Reduced motion: the finished scene is shown statically for half a second and still dismisses at once.
 *  - Teardown: key listeners, the page lock and the timers are all released on finish, dismissal and unmount; `finish` runs at most once.
 *  - It always renders with the dark tokens (`data-theme="dark"`): the same marine scene in either theme.
 *  - lockPage (the public scene): the Landing document behind it neither scrolls nor shows its scrollbar next to the layer, with no layout shift
 *    (styles/boot.css: `html[data-boot-lock]` + scrollbar-gutter: stable). The authenticated document does not scroll, so it does not lock.
 */
export function StartupScene({ variant, name, quote, greeting, labelledBy, lockPage = false, onDone }: {
  variant: "public" | "authenticated";
  /** The system identity (settings.systemInformation.name). */
  name: string;
  /** Public only: shown under the identity. */
  quote?: string;
  /** Authenticated only: shown under the identity, in the same phase. */
  greeting?: ReactNode;
  /** id of the element that names the dialog (default: the system name). */
  labelledBy?: string;
  lockPage?: boolean;
  onDone: () => void;
}) {
  const reduced = useRef(prefersReducedMotion()).current;
  const [phase, setPhaseState] = useState<BootPhase>(reduced ? "identity" : "background");
  const [latched, setLatched] = useState<string | null>(reduced ? name : null);
  const phaseRef = useRef<BootPhase>(phase);
  const root = useRef<HTMLDivElement>(null);
  const finished = useRef(false);

  const advance = useCallback((next: BootPhase) => {
    if (rank(next) <= rank(phaseRef.current)) return;
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    onDone();
  }, [onDone]);

  const dismiss = useCallback(() => {
    if (finished.current || phaseRef.current === "dismissed") return;
    if (reduced) { finish(); return; }
    const element = root.current;
    if (element) element.style.setProperty("--boot-from", getComputedStyle(element).opacity);
    advance("dismissed");
  }, [reduced, finish, advance]);

  // Focus belongs to the layer while it is up (the page or shell behind it is inert), so Enter/Space/Escape land here.
  useLayoutEffect(() => { root.current?.focus({ preventScroll: true }); }, []);

  // Animations switched off some other way: there is no animationend to wait for.
  useLayoutEffect(() => {
    const element = root.current;
    if (element && !reduced && getComputedStyle(element).animationName === "none") finish();
  }, [reduced, finish]);

  // The page lock (public scene): hold -> tinted gutter once the background is in -> released as the exit fade begins. Always removed on teardown.
  const leaving = phase === "exit" || phase === "dismissed";
  useLayoutEffect(() => {
    if (!lockPage) return;
    document.documentElement.setAttribute("data-boot-lock", leaving ? "fade" : phase === "background" ? "on" : "tint");
  }, [lockPage, leaving, phase]);
  useLayoutEffect(() => () => document.documentElement.removeAttribute("data-boot-lock"), []);

  useEffect(() => {
    if (!reduced) return undefined;
    const timer = window.setTimeout(finish, REDUCED_MS);
    return () => window.clearTimeout(timer);
  }, [reduced, finish]);

  useEffect(() => {
    const timer = window.setTimeout(finish, SAFETY_MS);
    return () => window.clearTimeout(timer);
  }, [finish]);

  // Only these keys act. Everything else is left alone; Tab is held on the layer so focus can never reach the inert page underneath.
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

  const onAnimationStart = (event: AnimationEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (event.animationName === "boot-logo") advance("logo");
    else if (event.animationName === "boot-rise" && target.dataset.bootPart === "identity") {
      advance("identity");
      setLatched((current) => current ?? name);
    } else if (event.animationName === "boot-out" && target === event.currentTarget) advance("exit");
  };

  const onAnimationEnd = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.animationName === "boot-out" || event.animationName === "boot-dismiss") finish();
  };

  const variantAttributes = variant === "public" ? { "data-public-welcome": "" } : { "data-welcome": "" };

  return (
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy ?? "startup-scene-name"}
      tabIndex={-1}
      data-theme="dark"
      data-startup-scene=""
      data-boot-phase={phase}
      {...variantAttributes}
      onClick={dismiss}
      onAnimationStart={onAnimationStart}
      onAnimationEnd={onAnimationEnd}
      className="boot-scene fixed inset-0 z-[1250] flex cursor-default flex-col items-center justify-center gap-6 overflow-clip bg-canvas pb-[var(--safe-bottom)] pl-[max(1.5rem,var(--safe-left))] pr-[max(1.5rem,var(--safe-right))] pt-[var(--safe-top)] text-center text-fg outline-none"
    >
      <img src={logo} alt="" aria-hidden="true" width={88} height={88} data-startup-logo="" className="boot-logo size-[5.5rem] shrink-0 object-contain" />
      <div data-boot-part="identity" data-startup-identity="" className="boot-identity flex max-w-md flex-col items-center">
        <h2 id="startup-scene-name" data-startup-name="" className="text-balance font-display text-2xl font-semibold leading-snug tracking-tight text-fg sm:text-3xl">{latched ?? name}</h2>
        {greeting}
      </div>
      {quote && <p data-boot-part="quote" data-startup-quote="" className={cn("boot-quote -mt-1 font-script text-3xl leading-tight text-brand-text sm:text-4xl")}>{quote}</p>}
    </div>
  );
}
