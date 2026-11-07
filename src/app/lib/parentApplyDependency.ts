/**
 * Parent-first prerequisite for Admin direct "Apply Boundary".
 *
 * A child component can only become Current once its parent has a Current
 * operational boundary. The backend enforces this (and containment); these
 * helpers only let the UI explain and disable a predictably rejected action.
 */

export interface ParentBoundaryOption {
  id: string;
  name: string;
  boundaryStatus?: string;
  hasCurrentBoundary?: boolean;
}

export interface ParentApplyDependency {
  parentName: string;
  parentBoundaryStatus: string;
  blocked: boolean;
  message?: string;
}

/** Record-form variant: parent options already carry current-boundary availability. */
export function getParentApplyDependency(
  parentComponentId: string | null | undefined,
  parents: ParentBoundaryOption[],
): ParentApplyDependency | undefined {
  if (!parentComponentId) return undefined;
  const parent = parents.find((option) => option.id === parentComponentId);
  if (!parent) {
    return {
      parentName: "Unavailable parent component",
      parentBoundaryStatus: "Not available",
      blocked: true,
      message: "The parent component is not available. Resolve the parent before applying this boundary.",
    };
  }
  const parentBoundaryStatus = parent.boundaryStatus || "No recorded boundary";
  if (parent.hasCurrentBoundary) {
    return { parentName: parent.name, parentBoundaryStatus, blocked: false };
  }
  return {
    parentName: parent.name,
    parentBoundaryStatus,
    blocked: true,
    message: `Apply ${parent.name} first.`,
  };
}

/**
 * Spatial-context variant used by the Map Editor boundary dialog.
 * `parentCurrentBoundary` is `undefined` while not yet loaded, `null` when the
 * backend reported no Current boundary.
 */
export function parentApplyBlockedReason(input: {
  parentComponentId?: string | null;
  parent?: { name?: string; status?: string } | undefined;
  parentCurrentBoundary: unknown | null | undefined;
  parentBoundaryError?: string;
}): string | undefined {
  if (!input.parentComponentId) return undefined;
  if (!input.parent || (input.parent.status ?? "active") !== "active") {
    return "The parent component is not active. Resolve the parent before applying this boundary.";
  }
  if (input.parentCurrentBoundary) return undefined;
  const parentName = input.parent.name?.trim() || "the parent component";
  if (input.parentBoundaryError) {
    return `The Current boundary of ${parentName} could not be confirmed: ${input.parentBoundaryError}`;
  }
  if (input.parentCurrentBoundary === undefined) {
    return `Checking the Current boundary of ${parentName}…`;
  }
  return `Apply ${parentName} first.`;
}
