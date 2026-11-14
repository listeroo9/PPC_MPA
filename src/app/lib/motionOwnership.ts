/**
 * Who owns which motion. A component must not trigger two of these for the same state change: if the page already moves in on route change,
 * a section on screen at that moment does not also scroll-reveal; if a list pages, its rows do not also load-reveal; and so on.
 * `lib/motionOwnership.test.ts` checks that every owner below really exists.
 */
export interface MotionOwner {
  /** The state change it is responsible for. */
  owns: string;
  /** Where it lives. */
  files: string[];
}

export const MOTION_OWNERS: Record<string, MotionOwner> = {
  "route": { owns: "a page's entrance and exit when the route changes (and what is on screen at first render)", files: ["lib/pageTransition.ts", "components/ds/RouteTransition.tsx"] },
  "scroll-reveal": { owns: "a section that starts BELOW the fold appearing, once per page visit", files: ["lib/reveal.ts", "components/ds/Reveal.tsx"] },
  "load-reveal": { owns: "loading placeholders giving way to loaded content", files: ["components/ds/useLoadReveal.ts"] },
  "pagination": { owns: "a paginated list changing page", files: ["components/ds/PagedRegion.tsx", "lib/usePagedList.ts"] },
  "stage": { owns: "one region swapping between stages (Login credentials/code, MEAT levels)", files: ["components/ds/StageSwitch.tsx", "components/ds/useStageTransition.ts"] },
  "dialog": { owns: "overlays opening and closing", files: ["components/ui/dialog.tsx", "components/ds/DialogPresence.tsx"] },
  "control": { owns: "fast tactile feedback of a single control (press, hover, check)", files: ["styles/motion.css"] },
};
