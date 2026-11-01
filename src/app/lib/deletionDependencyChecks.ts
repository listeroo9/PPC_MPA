import type { MPA, Ordinance, OrdinanceRelationship } from "../data/mockData";

export interface DeletionDependency {
  type: string;
  id?: string;
  label: string;
  blocking: boolean;
}

export interface DeletionCheckResult {
  canDeletePermanently: boolean;
  dependencies: DeletionDependency[];
}

export function formatDeletionDependencyCounts(dependencies: DeletionDependency[]): string[] {
  const labels: Record<string, string> = {
    "spatial-component": "spatial component",
    "linked-ordinance": "linked ordinance",
    "ordinance-relationship": "ordinance relationship",
    "meat-assessment": "MEAT assessment",
    "field-incident": "field incident",
    "approval-request": "approval request",
    "approval-history": "approval history record",
  };
  const counts = new Map<string, number>();
  dependencies.forEach((dependency) => counts.set(dependency.type, (counts.get(dependency.type) ?? 0) + 1));
  return Array.from(counts, ([type, count]) => {
    const label = labels[type] ?? "linked record";
    return `${count} ${label}${count === 1 ? "" : "s"}`;
  });
}

export function checkOrdinanceDeletionDependencies({
  ordinance,
  ordinances,
  relationships = [],
  mpas = [],
  approvalRequests = [],
}: {
  ordinance: Ordinance;
  ordinances: Ordinance[];
  relationships?: OrdinanceRelationship[];
  mpas?: MPA[];
  approvalRequests?: Array<{ id: string; ordinanceId?: string; status?: string; mpa?: { id?: string; name?: string } }>;
}): DeletionCheckResult {
  const dependencies: DeletionDependency[] = [];

  const addDependency = (type: string, label: string, id?: string) => {
    dependencies.push({ type, id, label, blocking: true });
  };

  relationships.forEach((relationship) => {
    if (relationship.sourceOrdinanceId !== ordinance.id && relationship.targetOrdinanceId !== ordinance.id) {
      return;
    }

    const relatedOrdinanceId = relationship.sourceOrdinanceId === ordinance.id
      ? relationship.targetOrdinanceId
      : relationship.sourceOrdinanceId;
    const relatedOrdinance = ordinances.find((candidate) => candidate.id === relatedOrdinanceId);
    const label = relatedOrdinance
      ? `${relatedOrdinance.number} (${relationship.type})`
      : `Related ordinance ${relatedOrdinanceId}`;
    addDependency("ordinance-relationship", `Legal relationship references ${label}.`, relationship.id);
  });

  approvalRequests.forEach((request) => {
    if (request.ordinanceId === ordinance.id && request.status !== "rejected") {
      addDependency("ordinance-approval", `Approval request "${request.id}" still references this ordinance.`, request.id);
    }
  });

  mpas.forEach((mpa) => {
    const componentRefs = (mpa.spatialComponents ?? []).filter(
      (component) => component.sourceOrdinanceId === ordinance.id,
    );
    componentRefs.forEach((component) => {
      addDependency(
        "spatial-component",
        `Spatial component "${component.name || component.id}" in "${mpa.name}" uses this ordinance as its source.`,
        component.id,
      );
    });

    const versionRefs = (mpa.spatialComponents ?? []).flatMap((component) =>
      (component.boundaryVersions ?? [])
        .filter((version) => version.sourceOrdinanceId === ordinance.id)
        .map((version) => ({ component, version })),
    );
    versionRefs.forEach(({ component, version }) => {
      addDependency(
        "boundary-version",
        `Boundary version "${version.id}" for "${component.name || component.id}" in "${mpa.name}" still points to this ordinance.`,
        version.id,
      );
    });

    if (mpa.ordinanceDetails?.ordinanceId === ordinance.id) {
      addDependency(
        "mpa-legal-snapshot",
        `The legal snapshot for "${mpa.name}" still references this ordinance.`,
        mpa.id,
      );
    }
  });

  return {
    canDeletePermanently: dependencies.length === 0,
    dependencies,
  };
}

export function checkMpaDeletionDependencies({
  mpaId,
  mpas,
  ordinances = [],
  relationships = [],
  boundaryRequests = [],
  meatAssessments = [],
  fieldIncidents = [],
  approvalHistory = [],
}: {
  mpaId: string;
  mpas: MPA[];
  ordinances?: Ordinance[];
  relationships?: OrdinanceRelationship[];
  boundaryRequests?: Array<{ id: string; mpa: { id: string; name?: string }; status?: string; action?: string }>;
  meatAssessments?: Array<{ id: string; mpaId?: string; mpaName?: string; status?: string }>;
  fieldIncidents?: Array<{ id: string; mpaId?: string; mpaName?: string; status?: string }>;
  approvalHistory?: Array<{ id: string; mpaId?: string; mpa?: { id?: string; name?: string }; data?: { mpaId?: string }; status?: string }>;
}): DeletionCheckResult {
  const dependencies: DeletionDependency[] = [];

  const addDependency = (type: string, label: string, id?: string) => {
    dependencies.push({ type, id, label, blocking: true });
  };

  const mpa = mpas.find((candidate) => candidate.id === mpaId);
  if (!mpa) {
    return { canDeletePermanently: true, dependencies: [] };
  }

  (mpa.spatialComponents ?? []).forEach((component) => {
    addDependency(
      "spatial-component",
      `Spatial component "${component.name || component.id}" still exists on "${mpa.name}".`,
      component.id,
    );
  });

  const linkedOrdinances = ordinances.filter((ordinance) => ordinance.mpaId === mpaId);
  linkedOrdinances.forEach((ordinance) => {
    addDependency(
      "linked-ordinance",
      `Linked ordinance "${ordinance.number} - ${ordinance.title}" remains associated with "${mpa.name}".`,
      ordinance.id,
    );
  });

  relationships.forEach((relationship) => {
    const referencesMpa = linkedOrdinances.some(
      (ordinance) => ordinance.id === relationship.sourceOrdinanceId || ordinance.id === relationship.targetOrdinanceId,
    );
    if (referencesMpa) {
      addDependency(
        "ordinance-relationship",
        `Ordinance relationship "${relationship.type}" still references this MPA's legal history.`,
        relationship.id,
      );
    }
  });

  meatAssessments.forEach((assessment) => {
    if (assessment.mpaId === mpaId) {
      addDependency("meat-assessment", `MEAT assessment "${assessment.id}" remains linked to "${mpa.name}".`, assessment.id);
    }
  });

  fieldIncidents.forEach((incident) => {
    if (incident.mpaId === mpaId) {
      addDependency("field-incident", `Field incident "${incident.id}" remains linked to "${mpa.name}".`, incident.id);
    }
  });

  approvalHistory.forEach((request) => {
    const resolvedMpaId = request.mpaId ?? request.mpa?.id ?? request.data?.mpaId;
    if (resolvedMpaId === mpaId) {
      addDependency("approval-history", `Processed approval history "${request.id}" still references "${mpa.name}".`, request.id);
    }
  });

  boundaryRequests.forEach((request) => {
    if (request.mpa.id === mpaId && request.status !== "rejected") {
      addDependency(
        "approval-request",
        `Pending or active request "${request.id}" still references "${mpa.name}".`,
        request.id,
      );
    }
  });

  return {
    canDeletePermanently: dependencies.length === 0,
    dependencies,
  };
}
