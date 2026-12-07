/**
 * POL-03: plans a Staff "Propose change" made in the shared MPA record form, WITHOUT sending anything.
 *
 * Staff edit the same record form as an Admin, but have no direct write access: each kind of change is proposed through an approval request
 * type that already exists, and each request is approved or rejected on its own (there is no composite "record update" request, so the
 * result is never one atomic record update):
 * - MPA metadata (classification, names, location, dates, declared area, public information) -> one `mpa/update`;
 * - an existing component's name, role, order or parent -> one `mpa_component/update` per component (changed fields only);
 * - a new component whose parent already exists -> one `mpa_component/create` (metadata only);
 * - a boundary correction on an existing component -> the Staff member's own boundary draft, created or updated, then submitted as
 *   `mpa_boundary/update`.
 *
 * Everything that cannot be proposed through those requests is refused here, before the first request, with the reason and (where there is
 * one) the order of steps that works. A refusal therefore sends nothing.
 */
import { ApiError } from "../api/errors.ts";
import type { BoundaryDraftInput } from "../api/spatial.ts";
import type { MPA, MpaSpatialComponent } from "../data/mockData.ts";
import { planManualSpatialSave } from "./manualRecordSavePlan.ts";
import { getMpaSpatialComponents } from "./mpaSpatialComponents.ts";
import { recordMetadataChanges, type RecordMetadataChanges } from "./recordMetadataPatch.ts";

export type RecordProposalStep =
  | { key: string; kind: "mpa-update"; label: string; changes: RecordMetadataChanges }
  | { key: string; kind: "component-update"; label: string; componentId: string; payload: Record<string, unknown> }
  | { key: string; kind: "component-create"; label: string; payload: Record<string, unknown> }
  | { key: string; kind: "boundary"; label: string; componentId: string; ownDraftId?: string; input: BoundaryDraftInput };

export interface RecordProposalPlan {
  steps: RecordProposalStep[];
}

const componentName = (component: MpaSpatialComponent | undefined) => component?.name?.trim() || "Unnamed component";

function unsupported(problems: string[]): ApiError {
  return new ApiError(
    `Nothing was submitted. ${problems.join(" ")}`,
    { code: "RECORD_PROPOSAL_UNSUPPORTED", details: { problems } },
  );
}

function hasBoundaryData(component: MpaSpatialComponent): boolean {
  return component.geometry.polygons.length > 0
    || Boolean(component.coordinateSource)
    || component.declaredAreaHa !== undefined;
}

/** The boundary draft input for a component's edited geometry, exactly as the Admin record save builds it. */
function boundaryInput(component: MpaSpatialComponent): BoundaryDraftInput {
  return {
    geometry: {
      type: "MultiPolygon",
      coordinates: component.geometry.polygons.map((polygon) => [polygon.exterior, ...(polygon.holes || [])]),
    },
    coordinateSource: component.coordinateSource ?? null,
    declaredAreaHa: component.declaredAreaHa === undefined ? null : String(component.declaredAreaHa),
  };
}

export function planRecordProposal(original: MPA, edited: MPA, actorId: string | undefined): RecordProposalPlan {
  const originalComponents = getMpaSpatialComponents(original);
  const editedComponents = getMpaSpatialComponents(edited);
  // The same local validation as the Admin save (incomplete boundaries, a source or area without geometry, unresolvable parents).
  const spatialPlan = planManualSpatialSave(originalComponents, editedComponents);
  const originalById = new Map(originalComponents.map((component) => [component.id, component]));
  const newIds = new Set(editedComponents.filter((component) => !originalById.has(component.id)).map((component) => component.id));
  const problems: string[] = [];
  const steps: RecordProposalStep[] = [];

  const metadata = recordMetadataChanges(original, edited);
  if (Object.keys(metadata).length > 0) {
    steps.push({ key: "mpa-update", kind: "mpa-update", label: "MPA details", changes: metadata });
  }

  for (const component of editedComponents) {
    const previous = originalById.get(component.id);
    if (!previous) continue;
    if ((previous.status ?? "active") !== (component.status ?? "active")) {
      problems.push(`Retiring or reactivating “${componentName(previous)}” is a separate lifecycle request with its own reason: use Retire component or Reactivate component in the map workspace.`);
      continue;
    }
    const payload: Record<string, unknown> = {};
    if ((previous.name ?? "") !== (component.name ?? "")) payload.name = component.name ?? "";
    if ((previous.componentType ?? "") !== (component.componentType ?? "")) payload.component_type = component.componentType ?? "";
    if (previous.displayOrder !== component.displayOrder) payload.display_order = component.displayOrder;
    if ((previous.parentComponentId ?? null) !== (component.parentComponentId ?? null)) {
      if (component.parentComponentId && newIds.has(component.parentComponentId)) {
        const parent = editedComponents.find((item) => item.id === component.parentComponentId);
        problems.push(`“${componentName(component)}” cannot be placed under the new component “${componentName(parent)}” in the same proposal: propose “${componentName(parent)}” first, and change the parent after it is approved.`);
        continue;
      }
      payload.parent_component_id = component.parentComponentId ?? null;
    }
    if (Object.keys(payload).length === 0) continue;
    if (previous.compatibility) {
      problems.push(`“${componentName(previous)}” is unmigrated legacy geometry; it cannot be changed by a proposal until an Admin saves it as a component.`);
      continue;
    }
    steps.push({
      key: `component-update:${component.id}`,
      kind: "component-update",
      label: `Component “${componentName(component)}”`,
      componentId: component.id,
      payload,
    });
  }

  for (const component of spatialPlan.creationOrder) {
    if (component.parentComponentId && newIds.has(component.parentComponentId)) {
      const parent = editedComponents.find((item) => item.id === component.parentComponentId);
      problems.push(`The new component “${componentName(component)}” cannot be proposed under the new component “${componentName(parent)}”: a parent must exist before its child is proposed. Propose “${componentName(parent)}” first, then this component after it is approved.`);
      continue;
    }
    if (hasBoundaryData(component)) {
      problems.push(`The new component “${componentName(component)}” has boundary coordinates, a coordinate source or a declared area. A new component is proposed without a boundary: remove them here, and propose its boundary after the component is approved.`);
      continue;
    }
    steps.push({
      key: `component-create:${component.id}`,
      kind: "component-create",
      label: `New component “${componentName(component)}”`,
      payload: {
        name: component.name ?? "",
        component_type: component.componentType ?? "",
        parent_component_id: component.parentComponentId ?? null,
        display_order: component.displayOrder,
      },
    });
  }

  for (const { component, previous } of spatialPlan.changedBoundaryComponents) {
    if (!previous || component.geometry.polygons.length === 0) continue;
    if (previous.compatibility) {
      problems.push(`“${componentName(previous)}” is unmigrated legacy geometry; its boundary cannot be proposed from here.`);
      continue;
    }
    const versions = previous.boundaryVersions ?? [];
    if (versions.some((version) => version.status === "pending")) {
      problems.push(`“${componentName(previous)}” already has a boundary waiting for Admin review; its boundary cannot be proposed again until that review is finished.`);
      continue;
    }
    const drafts = versions.filter((version) => version.status === "draft");
    const othersDraft = drafts.find((version) => !actorId || !version.createdBy || version.createdBy !== actorId);
    if (othersDraft) {
      problems.push(`“${componentName(previous)}” has a boundary draft by another user. Only its author or an Admin can change it, so this boundary correction cannot be proposed until that draft is submitted or resolved.`);
      continue;
    }
    steps.push({
      key: `boundary:${component.id}`,
      kind: "boundary",
      label: `Boundary correction for “${componentName(component)}”`,
      componentId: component.id,
      ...(drafts[0] ? { ownDraftId: drafts[0].id } : {}),
      input: boundaryInput(component),
    });
  }

  if (problems.length > 0) throw unsupported(problems);
  if (steps.length === 0) throw new ApiError("No changes to propose.", { code: "RECORD_PROPOSAL_EMPTY" });
  return { steps };
}

/** A stable fingerprint of a step's content, so a retry never re-sends a filed step whose content has since changed (or vice versa). */
export function stepFingerprint(step: RecordProposalStep): string {
  return JSON.stringify(step);
}
