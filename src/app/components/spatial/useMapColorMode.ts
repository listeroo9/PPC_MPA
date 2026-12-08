import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { PublicMeatAssessmentProjection } from "../../api/meat";
import { getPublicEffectivenessStyle, getPublicMeatEffectivenessFromProjections, type PublicEffectivenessStyle } from "../../lib/publicMeatEffectiveness";
import { DEFAULT_MAP_COLOR_MODE, type MapColorMode } from "./MapColorModeSelector";
import { useEffectivenessAssessments, type EffectivenessAssessmentsState } from "./useEffectivenessAssessments";

export interface MapColorModeState {
  /** The mode the person chose. */
  colorMode: MapColorMode;
  setColorMode: (mode: MapColorMode) => void;
  /** What the map, its legend and its list are actually drawn with (Management Effectiveness only once its data has loaded). */
  effectiveMode: MapColorMode;
  effectiveness: EffectivenessAssessmentsState;
  /** The effectiveness style of one MPA; set only while the map is drawn by Management Effectiveness. */
  effectivenessFor: ((mpaId: string) => PublicEffectivenessStyle) | undefined;
}

/**
 * Which colouring the map is drawn with. Management Effectiveness needs its reviewed-only data; until that has loaded (or if it fails)
 * the map stays on the last other mode the person used, so the polygons, the legend and the list can never disagree.
 */
export function resolveEffectiveMapColorMode(
  colorMode: MapColorMode,
  assessments: readonly PublicMeatAssessmentProjection[] | null,
  fallback: Exclude<MapColorMode, "effectiveness"> = DEFAULT_MAP_COLOR_MODE as Exclude<MapColorMode, "effectiveness">,
): MapColorMode {
  if (colorMode !== "effectiveness") return colorMode;
  return assessments ? "effectiveness" : fallback;
}

/**
 * The one map-colour state shared by the public map controller, View Map and the Map Editor (POL-02). It reuses the existing MEAT
 * visualization unchanged: the backend's public, reviewed-only latest-assessment projections (useEffectivenessAssessments) and the one
 * colour mapping (publicMeatEffectiveness). Nothing here calculates or substitutes an assessment result.
 *
 * `loadEffectiveness` loads that data even while another colouring is shown (View Map's selected-MPA summary needs it).
 */
export function useMapColorMode({ loadEffectiveness = false }: { loadEffectiveness?: boolean } = {}): MapColorModeState {
  const [colorMode, setMode] = useState<MapColorMode>(DEFAULT_MAP_COLOR_MODE);
  const lastBaseMode = useRef<Exclude<MapColorMode, "effectiveness">>(DEFAULT_MAP_COLOR_MODE as Exclude<MapColorMode, "effectiveness">);
  const setColorMode = useCallback((mode: MapColorMode) => {
    if (mode !== "effectiveness") lastBaseMode.current = mode;
    setMode(mode);
  }, []);
  const effectiveness = useEffectivenessAssessments(colorMode === "effectiveness" || loadEffectiveness);
  const assessments = effectiveness.assessments;
  const effectiveMode = resolveEffectiveMapColorMode(colorMode, assessments, lastBaseMode.current);
  // A failed load returns the selector to the colouring the map is still drawn with; choosing Management Effectiveness again retries.
  useEffect(() => {
    if (effectiveness.error) setMode((mode) => (mode === "effectiveness" ? lastBaseMode.current : mode));
  }, [effectiveness.error]);
  const effectivenessFor = useMemo(
    () => (effectiveMode === "effectiveness" && assessments
      ? (mpaId: string) => getPublicEffectivenessStyle(getPublicMeatEffectivenessFromProjections(assessments, mpaId))
      : undefined),
    [effectiveMode, assessments],
  );
  return { colorMode, setColorMode, effectiveMode, effectiveness, effectivenessFor };
}
