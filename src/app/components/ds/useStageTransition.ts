import { useCallback, useLayoutEffect, useReducer, useRef, type AnimationEvent, type RefObject } from "react";

import { prefersReducedMotion } from "../../lib/pageTransition";
import { initialStageState, stageReducer, type StagePhase } from "../../lib/stageMachine";

/**
 * Drives one inline region through exit -> swap -> enter (see lib/stageMachine.ts), for `StageSwitch` and `PagedRegion`.
 *
 *  - the exit/enter end is the browser's `animationend` (or `animationcancel`), never a timer; when no animation will run (reduced motion,
 *    animations off) the step completes immediately, so nothing waits for a zero-length animation;
 *  - the outgoing element is `inert` (cannot hold focus or be read) while it leaves;
 *  - the wrapper keeps its height for the whole change (`min-height` captured when the exit starts, released when idle), so the surrounding
 *    layout does not jump between the two contents.
 *
 * `direction === "none"` swaps immediately (initial content, or a change that should not animate).
 */
export function useStageTransition<K extends string | number, D extends string>(options: {
  target: K;
  /** A fixed direction, "none" (swap immediately), or a function of (stage being left, stage being entered). */
  direction: D | "none" | ((from: K, to: K) => D | "none");
  holdHeight?: boolean;
  /** When the held height is released: as soon as the next stage is mounted (card-like regions) or only once idle (lists). Default idle. */
  releaseHeightAt?: "entering" | "idle";
  onShown?: (stage: K, element: HTMLElement | null) => void;
  onEntered?: (stage: K, element: HTMLElement | null) => void;
}) {
  const { target, direction, holdHeight = true, releaseHeightAt = "idle" } = options;
  const resolve = (from: K, to: K): D | "none" => (typeof direction === "function" ? direction(from, to) : direction);
  const [state, dispatch] = useReducer(stageReducer<K, D | "none">, undefined, () => initialStageState<K, D | "none">(target, "none"));
  const stageRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const latest = useRef(options);
  latest.current = options;
  const lastShown = useRef<K>(state.shown);

  // a new target (or direction) from the caller becomes a request before paint
  useLayoutEffect(() => {
    if (!Object.is(target, state.target) || (state.phase === "idle" && !Object.is(target, state.shown))) {
      const resolved = resolve(state.shown, target);
      dispatch({ type: "request", target, direction: resolved, immediate: resolved === "none" || prefersReducedMotion() });
    }
    // `resolve` closes over the latest `direction`; the guard above keeps this from looping
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, state.target, state.phase, state.shown]);

  // the exit starts: outgoing stage inert, height held; finish at once if nothing will animate
  useLayoutEffect(() => {
    const element = stageRef.current;
    const wrapper = wrapperRef.current;
    if (state.phase === "exiting" && element) {
      element.setAttribute("inert", "");
      if (holdHeight && wrapper) wrapper.style.minHeight = `${wrapper.offsetHeight}px`;
      if (!willAnimate(element)) dispatch({ type: "exited" });
    } else if (element) {
      element.removeAttribute("inert");
    }
    if (wrapper && (state.phase === "idle" || (releaseHeightAt === "entering" && state.phase === "entering"))) wrapper.style.minHeight = "";
    if (state.phase === "entering" && element && !willAnimate(element)) dispatch({ type: "entered" });
  }, [state.phase, state.shown, holdHeight, releaseHeightAt]);

  // the next stage is in the DOM (first frame): the place to move focus
  useLayoutEffect(() => {
    if (Object.is(lastShown.current, state.shown)) return;
    lastShown.current = state.shown;
    latest.current.onShown?.(state.shown, stageRef.current);
  }, [state.shown]);

  const wasEntering = useRef<StagePhase>("idle");
  useLayoutEffect(() => {
    if (wasEntering.current === "entering" && state.phase === "idle") latest.current.onEntered?.(state.shown, stageRef.current);
    wasEntering.current = state.phase;
  }, [state.phase, state.shown]);

  // a cancelled animation (display none, element removed from rendering) must not strand the region mid-change
  useLayoutEffect(() => {
    const element = stageRef.current;
    if (!element) return undefined;
    const onCancel = () => dispatch({ type: state.phase === "exiting" ? "exited" : "entered" });
    element.addEventListener("animationcancel", onCancel);
    return () => element.removeEventListener("animationcancel", onCancel);
  }, [state.phase, state.shown]);

  const onAnimationEnd = useCallback((event: AnimationEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.animationName === "motion-stage-exit") dispatch({ type: "exited" });
    else if (event.animationName === "motion-stage-enter") dispatch({ type: "entered" });
  }, []);

  return { shown: state.shown, phase: state.phase, direction: state.direction, stageRef: stageRef as RefObject<HTMLDivElement>, wrapperRef: wrapperRef as RefObject<HTMLDivElement>, onAnimationEnd };
}

/** True when the element currently has a running (non-zero) CSS animation to wait for. */
function willAnimate(element: HTMLElement): boolean {
  // an element that is not rendered (display: none, e.g. the phone list on a desktop screen) never runs its animation, so no animationend will come
  if (element.getClientRects().length === 0) return false;
  const style = getComputedStyle(element);
  if (style.animationName === "none") return false;
  return style.animationDuration.split(",").some((value) => parseFloat(value) > 0);
}
