import type {
  MPA,
  Ordinance,
  OrdinanceRelationship,
  OrdinanceRelationshipDraft,
  OrdinanceRelationshipType,
} from "../data/mockData";

export const ORDINANCE_RELATIONSHIPS_STORAGE_KEY = "ordinance_relationships";
export const ordinanceRelationshipsUpdatedEvent = "ordinance-relationships-updated";

export type OrdinanceRelationshipValidation =
  | { valid: true }
  | { valid: false; reason: string };

export type CurrentOrdinanceResolution =
  | {
      status: "resolved";
      primaryOrdinance: Ordinance;
      latestInstrument: Ordinance;
      chain: Ordinance[];
    }
  | {
      status: "amended";
      baseOrdinance: Ordinance;
      latestInstrument: Ordinance;
      chain: Ordinance[];
    }
  | {
      status: "repealed-no-successor";
      repealingInstruments: Ordinance[];
      chain: Ordinance[];
    }
  | { status: "ambiguous"; candidates: Ordinance[]; chains: Ordinance[][] }
  | { status: "no-active-ordinance"; chain: Ordinance[] }
  | { status: "invalid"; reason: string; candidates: Ordinance[] };

export interface RelationshipChangeResult {
  relationships: OrdinanceRelationship[];
  error?: string;
}

const relationshipTypes = new Set<OrdinanceRelationshipType>(["amends", "replaces", "repeals"]);

function isRelationship(value: unknown): value is OrdinanceRelationship {
  if (!value || typeof value !== "object") return false;
  const relationship = value as Partial<OrdinanceRelationship>;
  return typeof relationship.id === "string"
    && typeof relationship.sourceOrdinanceId === "string"
    && typeof relationship.targetOrdinanceId === "string"
    && relationshipTypes.has(relationship.type as OrdinanceRelationshipType);
}

export function loadOrdinanceRelationships(): OrdinanceRelationship[] {
  const stored = localStorage.getItem(ORDINANCE_RELATIONSHIPS_STORAGE_KEY);
  if (!stored) return [];
  try {
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) {
      console.error("Stored ordinance relationships are not an array.");
      return [];
    }
    const relationships = parsed.filter(isRelationship);
    if (relationships.length !== parsed.length) {
      console.error("Some stored ordinance relationships were invalid and were ignored.");
    }
    return relationships;
  } catch (error) {
    console.error("Unable to load stored ordinance relationships.", error);
    return [];
  }
}

export function saveOrdinanceRelationships(relationships: OrdinanceRelationship[]): void {
  localStorage.setItem(ORDINANCE_RELATIONSHIPS_STORAGE_KEY, JSON.stringify(relationships));
  window.dispatchEvent(new Event(ordinanceRelationshipsUpdatedEvent));
}

function relationshipKey(sourceId: string, targetId: string, type: OrdinanceRelationshipType): string {
  return `${sourceId}\u0000${targetId}\u0000${type}`;
}

function wouldCreateCycle(
  relationships: OrdinanceRelationship[],
  sourceId: string,
  targetId: string,
): boolean {
  const visited = new Set<string>();
  const pending = [targetId];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (current === sourceId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const relationship of relationships) {
      if (relationship.sourceOrdinanceId === current) {
        pending.push(relationship.targetOrdinanceId);
      }
    }
  }
  return false;
}

export function validateOrdinanceRelationship(
  relationships: OrdinanceRelationship[],
  ordinances: Ordinance[],
  sourceOrdinanceId: string,
  type: OrdinanceRelationshipType,
  targetOrdinanceId: string,
  replacingRelationshipId?: string,
): OrdinanceRelationshipValidation {
  if (sourceOrdinanceId === targetOrdinanceId) {
    return { valid: false, reason: "An ordinance cannot be related to itself." };
  }

  const sourceMatches = ordinances.filter((ordinance) => ordinance.id === sourceOrdinanceId);
  const targetMatches = ordinances.filter((ordinance) => ordinance.id === targetOrdinanceId);
  if (sourceMatches.length !== 1 || targetMatches.length !== 1) {
    return { valid: false, reason: "Both ordinances must exist with unique record IDs." };
  }

  const remaining = relationships.filter((relationship) => relationship.id !== replacingRelationshipId);
  const key = relationshipKey(sourceOrdinanceId, targetOrdinanceId, type);
  if (remaining.some((relationship) =>
    relationshipKey(relationship.sourceOrdinanceId, relationship.targetOrdinanceId, relationship.type) === key,
  )) {
    return { valid: false, reason: "This ordinance relationship already exists." };
  }

  if (wouldCreateCycle(remaining, sourceOrdinanceId, targetOrdinanceId)) {
    return { valid: false, reason: "This relationship would create a circular legal history." };
  }

  return { valid: true };
}

export function ordinanceRelationshipTargets(
  source: Ordinance,
  ordinances: Ordinance[],
): Ordinance[] {
  if (!source.mpaId) return [];
  return ordinances.filter((candidate) =>
    candidate.id !== source.id && candidate.mpaId === source.mpaId,
  );
}

export function applyOrdinanceRelationshipChange(
  relationships: OrdinanceRelationship[],
  ordinances: Ordinance[],
  sourceOrdinanceId: string,
  draft?: OrdinanceRelationshipDraft,
): RelationshipChangeResult {
  if (!draft) return { relationships };
  const existing = draft.relationshipId
    ? relationships.find((relationship) => relationship.id === draft.relationshipId)
    : undefined;
  if (draft.relationshipId && !existing) {
    return { relationships, error: "The ordinance relationship being edited no longer exists." };
  }

  const remaining = existing
    ? relationships.filter((relationship) => relationship.id !== existing.id)
    : relationships;
  if (!draft.type) return { relationships: remaining };
  if (!draft.targetOrdinanceId) {
    return { relationships, error: "Select a target ordinance for this relationship." };
  }

  const validation = validateOrdinanceRelationship(
    relationships,
    ordinances,
    sourceOrdinanceId,
    draft.type,
    draft.targetOrdinanceId,
    existing?.id,
  );
  if (!validation.valid) return { relationships, error: validation.reason };

  const relationship: OrdinanceRelationship = {
    ...existing,
    id: existing?.id ?? `rel-${crypto.randomUUID()}`,
    sourceOrdinanceId,
    targetOrdinanceId: draft.targetOrdinanceId,
    type: draft.type,
  };
  return { relationships: [...remaining, relationship] };
}

export function relationshipsForOrdinance(
  ordinanceId: string,
  relationships: OrdinanceRelationship[],
): OrdinanceRelationship[] {
  return relationships.filter((relationship) =>
    relationship.sourceOrdinanceId === ordinanceId || relationship.targetOrdinanceId === ordinanceId,
  );
}

export function relationshipDeletionBlocker(
  ordinanceId: string,
  relationships: OrdinanceRelationship[],
): string | undefined {
  if (relationshipsForOrdinance(ordinanceId, relationships).length === 0) return undefined;
  return "This ordinance is referenced by other ordinance records and cannot be deleted until those relationships are resolved.";
}

export function removeRelationshipsForOrdinances(
  relationships: OrdinanceRelationship[],
  ordinanceIds: Set<string>,
): OrdinanceRelationship[] {
  return relationships.filter((relationship) =>
    !ordinanceIds.has(relationship.sourceOrdinanceId)
    && !ordinanceIds.has(relationship.targetOrdinanceId),
  );
}

function isOperationallyActive(ordinance: Ordinance): boolean {
  return ordinance.isActive
    && !ordinance.isRetired
    && !ordinance.isRepealed
    && !ordinance.isReplaced
    && ordinance.legalStatus !== "repealed"
    && ordinance.legalStatus !== "replaced";
}

function hasCycleInGraph(relationships: OrdinanceRelationship[]): boolean {
  const state = new Map<string, 0 | 1 | 2>();
  const targetsBySource = new Map<string, string[]>();
  for (const relationship of relationships) {
    const targets = targetsBySource.get(relationship.sourceOrdinanceId) ?? [];
    targets.push(relationship.targetOrdinanceId);
    targetsBySource.set(relationship.sourceOrdinanceId, targets);
  }
  const visit = (id: string): boolean => {
    const currentState = state.get(id) ?? 0;
    if (currentState === 1) return true;
    if (currentState === 2) return false;
    state.set(id, 1);
    for (const target of targetsBySource.get(id) ?? []) {
      if (visit(target)) return true;
    }
    state.set(id, 2);
    return false;
  };
  return [...targetsBySource.keys()].some(visit);
}

function compareOrdinances(left: Ordinance, right: Ordinance): number {
  return left.dateEnacted.localeCompare(right.dateEnacted)
    || left.number.localeCompare(right.number)
    || left.id.localeCompare(right.id);
}

function orderedChain(
  ordinances: Ordinance[],
  relationships: OrdinanceRelationship[],
): Ordinance[] {
  const byId = new Map(ordinances.map((ordinance) => [ordinance.id, ordinance]));
  const indegree = new Map(ordinances.map((ordinance) => [ordinance.id, 0]));
  const newerByOlder = new Map<string, string[]>();
  for (const relationship of relationships) {
    if (!byId.has(relationship.sourceOrdinanceId) || !byId.has(relationship.targetOrdinanceId)) continue;
    const successors = newerByOlder.get(relationship.targetOrdinanceId) ?? [];
    successors.push(relationship.sourceOrdinanceId);
    newerByOlder.set(relationship.targetOrdinanceId, successors);
    indegree.set(relationship.sourceOrdinanceId, (indegree.get(relationship.sourceOrdinanceId) ?? 0) + 1);
  }

  const ready = ordinances.filter((ordinance) => indegree.get(ordinance.id) === 0).sort(compareOrdinances);
  const ordered: Ordinance[] = [];
  while (ready.length > 0) {
    const next = ready.shift()!;
    ordered.push(next);
    for (const successorId of newerByOlder.get(next.id) ?? []) {
      const nextIndegree = (indegree.get(successorId) ?? 0) - 1;
      indegree.set(successorId, nextIndegree);
      if (nextIndegree === 0) {
        const successor = byId.get(successorId);
        if (successor) {
          ready.push(successor);
          ready.sort(compareOrdinances);
        }
      }
    }
  }
  return ordered;
}

function relationshipComponents(
  ordinances: Ordinance[],
  relationships: OrdinanceRelationship[],
): Array<{ ordinances: Ordinance[]; relationships: OrdinanceRelationship[] }> {
  const byId = new Map(ordinances.map((ordinance) => [ordinance.id, ordinance]));
  const neighbors = new Map<string, Set<string>>();
  for (const relationship of relationships) {
    if (!byId.has(relationship.sourceOrdinanceId) || !byId.has(relationship.targetOrdinanceId)) continue;
    const sourceNeighbors = neighbors.get(relationship.sourceOrdinanceId) ?? new Set<string>();
    const targetNeighbors = neighbors.get(relationship.targetOrdinanceId) ?? new Set<string>();
    sourceNeighbors.add(relationship.targetOrdinanceId);
    targetNeighbors.add(relationship.sourceOrdinanceId);
    neighbors.set(relationship.sourceOrdinanceId, sourceNeighbors);
    neighbors.set(relationship.targetOrdinanceId, targetNeighbors);
  }

  const visited = new Set<string>();
  const components: Array<{ ordinances: Ordinance[]; relationships: OrdinanceRelationship[] }> = [];
  for (const ordinance of ordinances) {
    if (visited.has(ordinance.id)) continue;
    const ids = new Set<string>();
    const pending = [ordinance.id];
    while (pending.length > 0) {
      const id = pending.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      ids.add(id);
      for (const neighbor of neighbors.get(id) ?? []) pending.push(neighbor);
    }
    const componentOrdinances = ordinances.filter((item) => ids.has(item.id));
    const componentRelationships = relationships.filter((relationship) =>
      ids.has(relationship.sourceOrdinanceId) && ids.has(relationship.targetOrdinanceId),
    );
    components.push({
      ordinances: orderedChain(componentOrdinances, componentRelationships),
      relationships: componentRelationships,
    });
  }
  return components;
}

function predecessorClosure(
  targetIds: string[],
  relationships: OrdinanceRelationship[],
): Set<string> {
  const closure = new Set(targetIds);
  const pending = [...targetIds];
  while (pending.length > 0) {
    const targetId = pending.pop()!;
    for (const relationship of relationships) {
      const predecessorId = relationship.sourceOrdinanceId === targetId
        && (relationship.type === "amends" || relationship.type === "replaces")
        ? relationship.targetOrdinanceId
        : relationship.type === "amends" && relationship.targetOrdinanceId === targetId
          ? relationship.sourceOrdinanceId
          : undefined;
      if (predecessorId && !closure.has(predecessorId)) {
        closure.add(predecessorId);
        pending.push(predecessorId);
      }
    }
  }
  return closure;
}

function amendmentBase(
  latest: Ordinance,
  ordinances: Ordinance[],
  relationships: OrdinanceRelationship[],
): Ordinance {
  const byId = new Map(ordinances.map((ordinance) => [ordinance.id, ordinance]));
  let base = latest;
  const visited = new Set<string>();
  let current = latest;
  while (!visited.has(current.id)) {
    visited.add(current.id);
    const predecessor = relationships
      .filter((relationship) =>
        relationship.sourceOrdinanceId === current.id && relationship.type === "amends",
      )
      .map((relationship) => byId.get(relationship.targetOrdinanceId))
      .filter((ordinance): ordinance is Ordinance => Boolean(ordinance))
      .sort(compareOrdinances)[0];
    if (!predecessor) break;
    base = predecessor;
    current = predecessor;
  }
  return base;
}

export function resolveCurrentOrdinanceForMpa(
  mpaId: MPA["id"],
  ordinances: Ordinance[],
  relationships: OrdinanceRelationship[],
): CurrentOrdinanceResolution {
  const linked = ordinances.filter((ordinance) => ordinance.mpaId === mpaId);
  const ids = new Set(linked.map((ordinance) => ordinance.id));
  if (ids.size !== linked.length) {
    return { status: "invalid", reason: "Linked ordinances contain duplicate record IDs.", candidates: [] };
  }

  const relevantRelationships = relationships.filter((relationship) =>
    ids.has(relationship.sourceOrdinanceId) && ids.has(relationship.targetOrdinanceId),
  );
  const relationshipKeys = relevantRelationships.map((relationship) =>
    relationshipKey(relationship.sourceOrdinanceId, relationship.targetOrdinanceId, relationship.type),
  );
  if (new Set(relationshipKeys).size !== relationshipKeys.length || hasCycleInGraph(relevantRelationships)) {
    return { status: "invalid", reason: "Recorded legal relationships contain duplicates or a circular history.", candidates: [] };
  }

  const components = relationshipComponents(linked, relevantRelationships);
  const candidates: Array<{ ordinance: Ordinance; component: typeof components[number] }> = [];
  const repealOnlyComponents: typeof components = [];
  const allChain = components.flatMap((component) => component.ordinances);

  for (const component of components) {
    const active = component.ordinances.filter(isOperationallyActive);
    const activeIds = new Set(active.map((ordinance) => ordinance.id));
    const activeRelationships = component.relationships.filter((relationship) =>
      activeIds.has(relationship.sourceOrdinanceId),
    );
    const replacedIds = predecessorClosure(
      activeRelationships.filter((relationship) => relationship.type === "replaces")
        .map((relationship) => relationship.targetOrdinanceId),
      activeRelationships,
    );
    const repealedIds = predecessorClosure(
      activeRelationships.filter((relationship) => relationship.type === "repeals")
        .map((relationship) => relationship.targetOrdinanceId),
      activeRelationships,
    );
    const amendedTargets = new Set(activeRelationships
      .filter((relationship) => relationship.type === "amends")
      .map((relationship) => relationship.targetOrdinanceId));
    const repealerOnlyIds = new Set(activeRelationships
      .filter((relationship) => relationship.type === "repeals")
      .filter((relationship) => !activeRelationships.some((other) =>
        other.sourceOrdinanceId === relationship.sourceOrdinanceId
        && (other.type === "amends" || other.type === "replaces"),
      ))
      .map((relationship) => relationship.sourceOrdinanceId));

    for (const ordinance of active) {
      if (
        replacedIds.has(ordinance.id)
        || repealedIds.has(ordinance.id)
        || repealerOnlyIds.has(ordinance.id)
        || amendedTargets.has(ordinance.id)
      ) continue;
      candidates.push({ ordinance, component });
    }

    if (
      candidates.every((candidate) => candidate.component !== component)
      && activeRelationships.some((relationship) => relationship.type === "repeals")
    ) {
      repealOnlyComponents.push(component);
    }
  }

  if (candidates.length > 1 || (candidates.length > 0 && repealOnlyComponents.length > 0)) {
    return {
      status: "ambiguous",
      candidates: candidates.map((candidate) => candidate.ordinance),
      chains: [
        ...candidates.map((candidate) => candidate.component.ordinances),
        ...repealOnlyComponents.map((component) => component.ordinances),
      ],
    };
  }

  if (candidates.length === 0 && repealOnlyComponents.length > 0) {
    return {
      status: "repealed-no-successor",
      repealingInstruments: [...new Map(repealOnlyComponents.flatMap((component) =>
        component.relationships
          .filter((relationship) => relationship.type === "repeals")
          .map((relationship) => component.ordinances.find((ordinance) => ordinance.id === relationship.sourceOrdinanceId))
          .filter((ordinance): ordinance is Ordinance => Boolean(ordinance)),
      ).map((ordinance) => [ordinance.id, ordinance])).values()],
      chain: repealOnlyComponents.flatMap((component) => component.ordinances),
    };
  }

  const selected = candidates[0];
  if (!selected) return { status: "no-active-ordinance", chain: allChain };

  const { ordinance: latestInstrument, component } = selected;
  const hasActiveReplacement = component.relationships.some((relationship) =>
    relationship.type === "replaces" && isOperationallyActive(
      component.ordinances.find((item) => item.id === relationship.sourceOrdinanceId)!,
    ),
  );
  const amendmentRelationships = component.relationships.filter((relationship) =>
    relationship.type === "amends"
    && isOperationallyActive(component.ordinances.find((item) => item.id === relationship.sourceOrdinanceId)!),
  );
  if (!hasActiveReplacement && amendmentRelationships.some((relationship) =>
    relationship.sourceOrdinanceId === latestInstrument.id,
  )) {
    return {
      status: "amended",
      baseOrdinance: amendmentBase(latestInstrument, component.ordinances, amendmentRelationships),
      latestInstrument,
      chain: component.ordinances,
    };
  }
  return {
    status: "resolved",
    primaryOrdinance: latestInstrument,
    latestInstrument,
    chain: component.ordinances,
  };
}

export function currentOrdinanceStatusForMpa(
  ordinance: Ordinance,
  ordinances: Ordinance[],
  relationships: OrdinanceRelationship[],
): "current" | "amended-basis" | "historical" | "repealed" | "unresolved" {
  if (!ordinance.mpaId) return "unresolved";
  const resolution = resolveCurrentOrdinanceForMpa(ordinance.mpaId, ordinances, relationships);
  if (resolution.status === "resolved") {
    return resolution.primaryOrdinance.id === ordinance.id ? "current" : "historical";
  }
  if (resolution.status === "amended") {
    return resolution.chain.some((item) => item.id === ordinance.id) ? "amended-basis" : "historical";
  }
  if (resolution.status === "repealed-no-successor") {
    return resolution.chain.some((item) => item.id === ordinance.id) ? "repealed" : "unresolved";
  }
  return "unresolved";
}
