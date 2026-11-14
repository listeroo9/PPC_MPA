/**
 * The lifecycle of an inline stage change (one region swaps its content while the page around it stays put): the shown stage EXITS first,
 * then the target stage is mounted and ENTERS. Pure and framework-free so the ordering is unit-tested without a browser.
 *
 *   idle --request--> exiting --exited--> entering --entered--> idle
 *
 * - A request while exiting retargets it (last request wins); asking for the stage that is still shown cancels the exit.
 * - A request while entering starts exiting the stage that just arrived.
 * - `immediate` (reduced motion, or no direction) swaps at once: no exit, no enter.
 */
export type StagePhase = "idle" | "exiting" | "entering";

export interface StageState<K, D extends string = string> {
  shown: K;
  target: K;
  phase: StagePhase;
  direction: D;
}

export type StageAction<K, D extends string = string> =
  | { type: "request"; target: K; direction: D; immediate: boolean }
  | { type: "exited" }
  | { type: "entered" };

export function initialStageState<K, D extends string>(stage: K, direction: D): StageState<K, D> {
  return { shown: stage, target: stage, phase: "idle", direction };
}

export function stageReducer<K, D extends string>(state: StageState<K, D>, action: StageAction<K, D>): StageState<K, D> {
  switch (action.type) {
    case "request": {
      const { target, direction, immediate } = action;
      if (immediate) return { shown: target, target, phase: "idle", direction };
      if (Object.is(target, state.shown)) {
        // asking for what is already shown: cancel a pending exit; leave an entering stage alone
        return state.phase === "exiting" ? { ...state, target, phase: "idle", direction } : { ...state, target };
      }
      if (state.phase === "exiting") return { ...state, target, direction };
      return { shown: state.shown, target, phase: "exiting", direction };
    }
    case "exited":
      return state.phase === "exiting" ? { shown: state.target, target: state.target, phase: "entering", direction: state.direction } : state;
    case "entered":
      return state.phase === "entering" ? { ...state, phase: "idle" } : state;
  }
}

/** Direction between two stages of an ordered flow (credentials -> code is forward). Unknown stages default to forward. */
export function stageDirection<K>(order: readonly K[] | undefined, from: K, to: K): "forward" | "back" {
  if (!order) return "forward";
  const a = order.indexOf(from);
  const b = order.indexOf(to);
  return a !== -1 && b !== -1 && b < a ? "back" : "forward";
}
