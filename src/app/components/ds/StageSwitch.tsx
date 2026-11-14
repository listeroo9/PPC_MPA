import type { CSSProperties, ReactNode } from "react";

import { stageDirection } from "../../lib/stageMachine";
import { cn } from "../ui/utils";
import { useStageTransition } from "./useStageTransition";

/**
 * Swaps the content of ONE region between named stages (credentials <-> code, a wizard step, ...) with a fade-out then a fade-in. It is not a
 * route transition: the page, header and surrounding card never move.
 *
 *   <StageSwitch stage={stage} order={["credentials", "code"]} onStageMounted={(name, el) => name === "code" && el?.querySelector("input")?.focus()}>
 *     {(name) => name === "credentials" ? <CredentialsForm /> : <CodeForm />}
 *   </StageSwitch>
 *
 *  - exactly ONE stage is mounted at any time: the outgoing stage stays mounted (inert, aria-hidden) only while it exits, then the next stage
 *    mounts and enters, so there is never a second interactive copy and never two focus targets;
 *  - the end of each phase is the animation's own `animationend`; reduced motion (or no animation) hands off immediately;
 *  - `onStageMounted` runs in the first frame the next stage is in the DOM (before it has finished entering): move focus there, do not wait for the animation;
 *  - going to an EARLIER stage in `order` (or `direction="back"`) mirrors the settle;
 *  - the wrapper keeps its height during the change (`holdHeight`, default on); width is whatever the parent gives it.
 */
export function StageSwitch<K extends string>({
  stage,
  children,
  order,
  direction,
  holdHeight = true,
  releaseHeightAt = "entering",
  onStageMounted,
  onStageEntered,
  className,
  style,
}: {
  stage: K;
  children: (stage: K) => ReactNode;
  /** The flow order, so forward/back is derived (default: every change is forward). */
  order?: readonly K[];
  /** Force the direction instead of deriving it from `order`. */
  direction?: "forward" | "back";
  holdHeight?: boolean;
  /** Default `entering`: the card keeps its height while the old stage leaves, then settles as soon as the next stage is mounted (still transparent). */
  releaseHeightAt?: "entering" | "idle";
  /** The next stage is in the DOM (first frame). Move focus here; do not wait for the entrance to finish. */
  onStageMounted?: (stage: K, element: HTMLElement | null) => void;
  /** The entrance finished. */
  onStageEntered?: (stage: K, element: HTMLElement | null) => void;
  className?: string;
  style?: CSSProperties;
}) {
  const { shown, phase, direction: current, stageRef, wrapperRef, onAnimationEnd } = useStageTransition<K, "forward" | "back">({
    target: stage,
    direction: (from, to) => direction ?? stageDirection(order, from, to),
    holdHeight,
    releaseHeightAt,
    onShown: onStageMounted,
    onEntered: onStageEntered,
  });
  return (
    <div ref={wrapperRef} data-stage-switch="" className={className} style={style}>
      <div
        ref={stageRef}
        key={shown}
        data-stage={shown}
        data-stage-phase={phase}
        data-stage-direction={current === "none" ? undefined : current}
        aria-hidden={phase === "exiting" ? true : undefined}
        className={cn(phase === "exiting" && "motion-stage-exit", phase === "entering" && "motion-stage-enter")}
        onAnimationEnd={onAnimationEnd}
      >
        {children(shown)}
      </div>
    </div>
  );
}
