/**
 * Plans the component and boundary writes of an Admin full-record save, WITHOUT writing anything.
 *
 * The save is several independent requests, so every check that can be made locally runs here first (before the first request): a boundary
 * that is incomplete, a declared area or coordinate source without geometry, and a new component whose parent cannot be resolved. A local
 * validation error therefore saves nothing. The creation order is simulated so a parent that would not exist yet is caught up front.
 */
import { ApiError } from "../api/errors.ts";
import type { MpaSpatialComponent } from "../data/mockData.ts";

export interface ManualSpatialSavePlan {
  /** Components whose boundary data is new or changed, with the previous version (undefined for new components). */
  changedBoundaryComponents: Array<{ component: MpaSpatialComponent; previous: MpaSpatialComponent | undefined }>;
  /** New components in an order where every parent already exists when its child is created. */
  creationOrder: MpaSpatialComponent[];
}

function invalid(message: string): ApiError {
  return new ApiError(message, { code: "MANUAL_RECORD_VALIDATION" });
}

export function planManualSpatialSave(
  originalComponents: readonly MpaSpatialComponent[],
  updatedComponents: readonly MpaSpatialComponent[],
): ManualSpatialSavePlan {
  const originalById = new Map(originalComponents.map((component) => [component.id, component]));
  const changedBoundaryComponents = updatedComponents.flatMap((component) => {
    const previous = originalById.get(component.id);
    const changed = !previous
      || JSON.stringify(previous.geometry) !== JSON.stringify(component.geometry)
      || JSON.stringify(previous.coordinateSource ?? null) !== JSON.stringify(component.coordinateSource ?? null)
      || previous.declaredAreaHa !== component.declaredAreaHa;
    return changed ? [{ component, previous }] : [];
  });
  for (const { component, previous } of changedBoundaryComponents) {
    if (component.geometry.polygons.length > 0) continue;
    if (previous?.geometry.polygons.length) {
      throw invalid(`${component.name || "Component"} needs a valid boundary before its changes can be saved.`);
    }
    if (component.declaredAreaHa !== undefined) {
      throw invalid(`${component.name || "Component"} needs a valid boundary before its declared area can be saved.`);
    }
    if (component.coordinateSource) {
      throw invalid(`${component.name || "Component"} source coordinates could not be saved without valid boundary geometry.`);
    }
  }

  const persisted = new Set(originalComponents.map((component) => component.id));
  const pending = updatedComponents
    .filter((component) => !originalById.has(component.id))
    .sort((left, right) => left.displayOrder - right.displayOrder);
  const creationOrder: MpaSpatialComponent[] = [];
  while (pending.length > 0) {
    const index = pending.findIndex((component) => !component.parentComponentId || persisted.has(component.parentComponentId));
    if (index < 0) throw invalid("Resolve each new component's parent before saving.");
    const [component] = pending.splice(index, 1);
    creationOrder.push(component);
    persisted.add(component.id);
  }
  return { changedBoundaryComponents, creationOrder };
}
