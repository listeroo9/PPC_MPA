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

export interface MpaDeletionCollections {
  mpas: MPA[];
  ordinances: Ordinance[];
  relationships: OrdinanceRelationship[];
  boundaryRequests: Array<{ id: string; mpa: { id: string; name?: string }; status?: string; action?: string }>;
  meatAssessments: Array<{ id: string; mpaId?: string; mpaName?: string; status?: string }>;
  effectivenessAssessments: Array<{ id: string; mpaId?: string; mpaName?: string; status?: string }>;
  fieldIncidents: Array<{ id: string; mpaId?: string; mpaName?: string; status?: string }>;
  citizenReports: Array<{ id: string; mpaId?: string; mpaName?: string; status?: string }>;
  drafts: Array<{ id: string; mpaId?: string; mpaName?: string }>;
  notifications: Array<{ id: string; mpaId?: string; mpaName?: string }>;
  auditRecords: Array<{ id: string; mpaId?: string; mpaName?: string; action?: string }>;
  approvalHistory: Array<{ id: string; mpaId?: string; mpa?: { id?: string; name?: string }; data?: { mpaId?: string }; status?: string }>;
}

export interface MpaDeletionStorageBase {
  mpas: MPA[];
  ordinances: Ordinance[];
  relationships: OrdinanceRelationship[];
  boundaryRequests: MpaDeletionCollections["boundaryRequests"];
}

export function checkMpaDeletionFromStorage(
  mpaId: string,
  base: MpaDeletionStorageBase,
  readStorage: (key: string) => string | null,
): DeletionCheckResult {
  const keys = {
    meatAssessments: "mpa_meat_assessments",
    effectivenessAssessments: "mpa_effectiveness_assessments",
    fieldIncidents: "field_incidents",
    citizenReports: "citizen_reports",
    drafts: "mpa_draft_store",
    notifications: "mpa_staff_notifications",
    auditRecords: "mpa_audit_logs",
    pending: "mpa_pending",
  } as const;
  const parsed = Object.fromEntries(Object.entries(keys).map(([name, key]) => {
    const raw = readStorage(key);
    if (raw === null) return [name, { values: [], valid: true }];
    try {
      const value: unknown = JSON.parse(raw);
      return [name, Array.isArray(value) ? { values: value, valid: true } : { values: [], valid: false }];
    } catch {
      return [name, { values: [], valid: false }];
    }
  })) as Record<keyof typeof keys, { values: Array<Record<string, unknown>>; valid: boolean }>;

  const collections: MpaDeletionCollections = {
    ...base,
    meatAssessments: parsed.meatAssessments.values as MpaDeletionCollections["meatAssessments"],
    effectivenessAssessments: parsed.effectivenessAssessments.values as MpaDeletionCollections["effectivenessAssessments"],
    fieldIncidents: parsed.fieldIncidents.values as MpaDeletionCollections["fieldIncidents"],
    citizenReports: parsed.citizenReports.values as MpaDeletionCollections["citizenReports"],
    drafts: parsed.drafts.values
      .filter((draft) => typeof draft.id === "string")
      .map((draft) => ({ id: String(draft.id), mpaId: String(draft.id), mpaName: typeof draft.name === "string" ? draft.name : undefined })),
    notifications: parsed.notifications.values as MpaDeletionCollections["notifications"],
    auditRecords: parsed.auditRecords.values as MpaDeletionCollections["auditRecords"],
    approvalHistory: [
      ...parsed.pending.values
        .filter((request) => (request.mpaId ?? (request.data as Record<string, unknown> | undefined)?.mpaId) === mpaId)
        .map((request) => ({
          id: String(request.id ?? "unknown"),
          mpaId: typeof request.mpaId === "string" ? request.mpaId : undefined,
          data: request.data as { mpaId?: string } | undefined,
          status: typeof request.status === "string" ? request.status : undefined,
        })),
      ...base.boundaryRequests
        .filter((request) => request.status !== "pending")
        .map((request) => ({ id: request.id, mpa: { id: request.mpa.id, name: request.mpa.name }, status: request.status })),
    ],
  };
  const result = checkMpaDeletionAgainstCollections(mpaId, collections);
  const invalidCollections = Object.values(parsed).filter((collection) => !collection.valid).length;
  if (invalidCollections) {
    result.dependencies.push({
      type: "storage-integrity",
      label: "A linked history collection could not be verified; permanent deletion is blocked.",
      blocking: true,
    });
    result.canDeletePermanently = false;
  }
  return result;
}

export function checkMpaDeletionAgainstCollections(
  mpaId: string,
  collections: MpaDeletionCollections,
): DeletionCheckResult {
  return checkMpaDeletionDependencies({ mpaId, ...collections });
}

export function formatDeletionDependencyCounts(dependencies: DeletionDependency[]): string[] {
  const labels: Record<string, string> = {
    "spatial-component": "spatial component",
    "linked-ordinance": "linked ordinance",
    "ordinance-relationship": "ordinance relationship",
    "meat-assessment": "MEAT assessment",
    "effectiveness-assessment": "effectiveness assessment",
    "field-incident": "field incident",
    "citizen-report": "citizen report",
    draft: "draft",
    notification: "notification",
    "audit-record": "audit/history record",
    "approval-request": "approval request",
    "approval-history": "approval history record",
    "storage-integrity": "unverified history collection",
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
  effectivenessAssessments = [],
  fieldIncidents = [],
  citizenReports = [],
  drafts = [],
  notifications = [],
  auditRecords = [],
  approvalHistory = [],
}: {
  mpaId: string;
  mpas: MPA[];
  ordinances?: Ordinance[];
  relationships?: OrdinanceRelationship[];
  boundaryRequests?: Array<{ id: string; mpa: { id: string; name?: string }; status?: string; action?: string }>;
  meatAssessments?: Array<{ id: string; mpaId?: string; mpaName?: string; status?: string }>;
  effectivenessAssessments?: Array<{ id: string; mpaId?: string; mpaName?: string; status?: string }>;
  fieldIncidents?: Array<{ id: string; mpaId?: string; mpaName?: string; status?: string }>;
  citizenReports?: Array<{ id: string; mpaId?: string; mpaName?: string; status?: string }>;
  drafts?: Array<{ id: string; mpaId?: string; mpaName?: string }>;
  notifications?: Array<{ id: string; mpaId?: string; mpaName?: string }>;
  auditRecords?: Array<{ id: string; mpaId?: string; mpaName?: string; action?: string }>;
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

  effectivenessAssessments.forEach((assessment) => {
    if (assessment.mpaId === mpaId) {
      addDependency("effectiveness-assessment", `Effectiveness assessment "${assessment.id}" remains linked to "${mpa.name}".`, assessment.id);
    }
  });

  fieldIncidents.forEach((incident) => {
    if (incident.mpaId === mpaId) {
      addDependency("field-incident", `Field incident "${incident.id}" remains linked to "${mpa.name}".`, incident.id);
    }
  });

  citizenReports.forEach((report) => {
    if (report.mpaId === mpaId) {
      addDependency("citizen-report", `Citizen report "${report.id}" remains linked to "${mpa.name}".`, report.id);
    }
  });

  drafts.forEach((draft) => {
    if (draft.mpaId === mpaId) {
      addDependency("draft", `Draft record "${draft.id}" remains linked to "${mpa.name}".`, draft.id);
    }
  });

  notifications.forEach((notification) => {
    if (notification.mpaId === mpaId) {
      addDependency("notification", `Notification "${notification.id}" still references "${mpa.name}".`, notification.id);
    }
  });

  auditRecords.forEach((record) => {
    if (record.mpaId === mpaId) {
      addDependency("audit-record", `Audit record "${record.id}" still references "${mpa.name}".`, record.id);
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
