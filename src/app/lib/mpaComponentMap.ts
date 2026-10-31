import type { MPA, MpaSpatialComponent, MpaSpatialPolygon } from "../data/mockData";
import { getMpaSpatialComponents } from "./mpaSpatialComponents.ts";

export interface MpaComponentMapFeature {
  mpaId: string;
  componentId?: string;
  displayOrder?: number;
  parentComponentId?: string;
  polygon: MpaSpatialPolygon;
  component?: MpaSpatialComponent;
}

export interface MpaMapSelection {
  selectedMpaId: string | null;
  selectedComponentId: string | null;
}

export function selectMpaOnMap(_selection: MpaMapSelection, mpaId: string): MpaMapSelection {
  return { selectedMpaId: mpaId, selectedComponentId: null };
}

export function selectComponentOnMap(
  _selection: MpaMapSelection,
  mpaId: string,
  componentId: string,
): MpaMapSelection {
  return { selectedMpaId: mpaId, selectedComponentId: componentId };
}

export function clearMapSelection(): MpaMapSelection {
  return { selectedMpaId: null, selectedComponentId: null };
}

export function getMpaComponentMapFeatures(mpa: MPA): MpaComponentMapFeature[] {
  const explicitComponents = mpa.spatialComponents && mpa.spatialComponents.length > 0;
  return getMpaSpatialComponents(mpa).filter((component) => component.status !== "retired").flatMap((component) =>
    component.geometry.polygons.filter((polygon) => polygon.exterior.length >= 3).map((polygon) => ({
      mpaId: mpa.id,
      ...(explicitComponents
        ? {
          componentId: component.id,
          displayOrder: component.displayOrder,
          parentComponentId: component.parentComponentId,
          component,
        }
        : {}),
      polygon,
    })),
  );
}

export function getExplicitMpaSpatialComponent(
  mpa: MPA,
  componentId: string,
): MpaSpatialComponent | undefined {
  return getMpaSpatialComponents(mpa).find((component) =>
    !component.compatibility && component.status !== "retired" && component.id === componentId,
  );
}

export function componentFocusPositions(component: MpaSpatialComponent): Array<[number, number]> {
  return component.geometry.polygons.flatMap((polygon) =>
    polygon.exterior.map(([longitude, latitude]) => [latitude, longitude] as [number, number]),
  );
}
