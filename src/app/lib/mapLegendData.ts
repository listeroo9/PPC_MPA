import type { MPA } from "../data/mockData";
import { getMpaComponentMapFeatures } from "./mpaComponentMap.ts";
import { getSpatialComponentTypeStyle, UNRECOGNIZED_COMPONENT_TYPE_STYLE, COMPONENT_TYPE_NOT_RECORDED_STYLE } from "./spatialComponentTypes.ts";

/**
 * What the map legend needs to know about the polygons actually drawn, so its optional rows appear exactly when they describe something
 * on the map (POL-01/02). Read from the same features the renderer draws (getMpaComponentMapFeatures), never from component names.
 */
export interface MapLegendData {
  /** The whole-MPA classifications of the drawn MPAs, as stored (the legend decides which need their own row). */
  classificationValues: string[];
  /** A drawn component has a recorded type outside the supported set. */
  hasUnrecognizedComponentType: boolean;
  /** A drawn polygon has no component type (a legacy whole-MPA boundary, or a blank value). */
  hasComponentTypeNotRecorded: boolean;
}

export const EMPTY_MAP_LEGEND_DATA: MapLegendData = {
  classificationValues: [],
  hasUnrecognizedComponentType: false,
  hasComponentTypeNotRecorded: false,
};

export function summarizeMapLegendData(mpas: readonly MPA[]): MapLegendData {
  const classifications = new Set<string>();
  let unrecognized = false;
  let notRecorded = false;
  for (const mpa of mpas) {
    const features = getMpaComponentMapFeatures(mpa);
    if (features.length === 0) continue;
    classifications.add(mpa.type ?? "");
    for (const feature of features) {
      const style = getSpatialComponentTypeStyle(feature.component?.componentType);
      if (style === UNRECOGNIZED_COMPONENT_TYPE_STYLE) unrecognized = true;
      else if (style === COMPONENT_TYPE_NOT_RECORDED_STYLE) notRecorded = true;
    }
  }
  return {
    classificationValues: [...classifications].sort(),
    hasUnrecognizedComponentType: unrecognized,
    hasComponentTypeNotRecorded: notRecorded,
  };
}
