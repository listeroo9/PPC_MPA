import { useEffect, useState } from "react";

import { listPublicLatestMeatAssessments, type PublicMeatAssessmentProjection } from "../../api/meat";

export interface EffectivenessAssessmentsState {
  /** The public (reviewed-only) projections once loaded; null while loading, when not requested, or after a failure. */
  assessments: PublicMeatAssessmentProjection[] | null;
  error: string | null;
}

/**
 * Loads the public reviewed-assessment projections once, only while the Management Effectiveness colouring is selected.
 * The backend decides what is public (reviewed assessments only, the latest per MPA); nothing here widens that.
 * One load feeds the polygons, the legend and the MPA list, so they cannot disagree.
 */
export function useEffectivenessAssessments(enabled: boolean): EffectivenessAssessmentsState {
  const [state, setState] = useState<EffectivenessAssessmentsState>({ assessments: null, error: null });
  useEffect(() => {
    if (!enabled) {
      setState((current) => ({ assessments: null, error: current.error })); // a failure stays visible until the colouring is requested again
      return;
    }
    const controller = new AbortController();
    let active = true;
    setState({ assessments: null, error: null });
    listPublicLatestMeatAssessments(controller.signal)
      .then((assessments) => { if (active) setState({ assessments, error: null }); })
      .catch((error: unknown) => {
        if (active && !controller.signal.aborted) {
          setState({ assessments: null, error: error instanceof Error ? error.message : "Unknown error" });
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [enabled]);
  return state;
}
