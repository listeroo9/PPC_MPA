import { useEffect, useMemo, useState } from "react";
import {
  associateOrdinanceWithMpa,
  createOrdinanceRelationship,
  createOrdinanceRule,
  createOrdinanceSection,
  listOrdinanceSections,
  listOrdinances,
  reactivateOrdinance,
  retireOrdinance,
  updateOrdinanceMpaAssociation,
  updateOrdinanceRelationship,
  updateOrdinanceRule,
  updateOrdinanceSection,
  type OrdinanceRelationshipType,
  type OrdinanceListFilters,
  type OrdinanceRule,
  type OrdinanceRuleType,
  type OrdinanceSection,
} from "../api/ordinances.ts";
import { getApiErrorMessage } from "../api/errors.ts";
import { useMpa } from "../contexts/MpaContext";
import { useOrdinances } from "../contexts/OrdinanceContext";
import { useSpatial } from "../contexts/SpatialContext";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";

const RULE_TYPES: { value: OrdinanceRuleType; label: string }[] = [
  { value: "permitted", label: "Permitted activity" },
  { value: "prohibited", label: "Prohibited activity" },
  { value: "conditional", label: "Restriction / condition" },
  { value: "exception", label: "Exception" },
  { value: "penalty", label: "Penalty / fine" },
  { value: "management", label: "Management" },
  { value: "governance", label: "Governance" },
  { value: "other", label: "Other" },
];

const RELATIONSHIP_TYPES: { value: OrdinanceRelationshipType; label: string }[] = [
  { value: "amends", label: "amends" },
  { value: "replaces", label: "replaces" },
  { value: "repeals", label: "repeals" },
  { value: "references", label: "references" },
];

const RULE_EMPTY: OrdinanceRuleType = "permitted";
const RELATION_EMPTY: OrdinanceRelationshipType = "references";

export function BackendOrdinanceAdminTools({
  ordinanceId,
  filters,
}: {
  ordinanceId: string;
  filters: OrdinanceListFilters;
}) {
  const { allMpas } = useMpa();
  const {
    componentsByMpaId,
    refreshComponents,
  } = useSpatial();
  const {
    details,
    relationships: relationshipsByOrdinance,
    rules: rulesByKey,
    refreshOrdinance,
    refreshOrdinances,
    refreshRelationships,
    refreshRules,
    refreshMpaLegalData,
  } = useOrdinances();
  const detail = details[ordinanceId];
  const relationships = relationshipsByOrdinance[ordinanceId] ?? [];
  const rules = rulesByKey[`${ordinanceId}::all`] ?? [];
  const [targets, setTargets] = useState<{ id: string; number: string; title: string; lifecycleStatus: string }[]>([]);
  const [sections, setSections] = useState<OrdinanceSection[]>([]);
  const [sectionLabel, setSectionLabel] = useState("");
  const [sectionSequence, setSectionSequence] = useState("0");
  const [sectionTitle, setSectionTitle] = useState("");
  const [sectionContent, setSectionContent] = useState("");
  const [sectionCategory, setSectionCategory] = useState("");
  const [editingSectionId, setEditingSectionId] = useState("");
  const [editingRuleId, setEditingRuleId] = useState("");
  const [editingRelationshipId, setEditingRelationshipId] = useState("");
  const [associationMpaId, setAssociationMpaId] = useState("");
  const [associationScope, setAssociationScope] = useState("applicable");
  const [associationPrimary, setAssociationPrimary] = useState(false);
  const [editingAssociationId, setEditingAssociationId] = useState("");
  const [ruleType, setRuleType] = useState<OrdinanceRuleType>(RULE_EMPTY);
  const [ruleDescription, setRuleDescription] = useState("");
  const [ruleScopeType, setRuleScopeType] = useState<"entire_mpa" | "component">("entire_mpa");
  const [ruleScope, setRuleScope] = useState("");
  const [ruleComponentId, setRuleComponentId] = useState("");
  const [ruleSectionId, setRuleSectionId] = useState("");
  const [ruleIconKey, setRuleIconKey] = useState("");
  const [relationshipTargetId, setRelationshipTargetId] = useState("");
  const [relationshipType, setRelationshipType] = useState<OrdinanceRelationshipType>(RELATION_EMPTY);
  const [relationshipEffectiveDate, setRelationshipEffectiveDate] = useState("");
  const [relationshipNote, setRelationshipNote] = useState("");
  const [retirementReason, setRetirementReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const linkedMpaIds = useMemo(
    () => new Set(detail?.linkedMpas.map((link) => link.mpa.id) ?? []),
    [detail],
  );
  const availableMpas = allMpas.filter(
    (mpa) => mpa.status === "active" && !mpa.archived && !linkedMpaIds.has(mpa.id),
  );
  const linkedComponents = useMemo(
    () => (detail?.linkedMpas ?? []).flatMap((link) =>
      (componentsByMpaId[link.mpa.id] ?? [])
        .filter((component) => component.status === "active")
        .map((component) => ({ component, mpaName: link.mpa.name })),
    ),
    [componentsByMpaId, detail],
  );
  const selectedRule = rules.find((rule) => rule.id === editingRuleId);
  const selectedSection = sections.find((section) => section.id === editingSectionId);
  const editableRelationships = relationships.filter(
    (relationship) => relationship.direction === "outgoing",
  );
  const selectedRelationship = editableRelationships.find(
    (relationship) => relationship.id === editingRelationshipId,
  );

  useEffect(() => {
    const controller = new AbortController();
    void refreshOrdinance(ordinanceId, controller.signal).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(getApiErrorMessage(cause));
    });
    void Promise.all([
      listOrdinances({}, controller.signal),
      listOrdinanceSections(ordinanceId, controller.signal),
    ]).then(([ordinanceResponse, loadedSections]) => {
      if (controller.signal.aborted) return;
      setTargets(ordinanceResponse.results.map((ordinance) => ({
        id: ordinance.id,
        number: ordinance.number,
        title: ordinance.title,
        lifecycleStatus: ordinance.lifecycleStatus,
      })));
      setSections(loadedSections);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(getApiErrorMessage(cause));
    });
    return () => controller.abort();
  }, [ordinanceId, refreshOrdinance]);

  useEffect(() => {
    if (!detail) return;
    detail.linkedMpas.forEach((link) => {
      void refreshComponents(link.mpa.id).catch((cause: unknown) => {
        setError(`Could not load component scope for ${link.mpa.name}: ${getApiErrorMessage(cause)}`);
      });
    });
  }, [detail, refreshComponents]);

  useEffect(() => {
    if (!selectedRule) return;
    setRuleType(selectedRule.type);
    setRuleDescription(selectedRule.description);
    setRuleScopeType(selectedRule.scopeType);
    setRuleScope(selectedRule.scope ?? "");
    setRuleComponentId(selectedRule.spatialComponentId ?? "");
    setRuleSectionId(selectedRule.sectionReference?.id ?? "");
    setRuleIconKey(selectedRule.iconKey ?? "");
  }, [selectedRule]);

  useEffect(() => {
    if (!selectedRelationship) return;
    setRelationshipTargetId(selectedRelationship.targetOrdinance.id);
    setRelationshipType(selectedRelationship.type);
    setRelationshipEffectiveDate(selectedRelationship.effectiveDate ?? "");
    setRelationshipNote(selectedRelationship.note ?? "");
  }, [selectedRelationship]);

  useEffect(() => {
    if (!selectedSection) return;
    setSectionLabel(selectedSection.label);
    setSectionSequence(String(selectedSection.sequenceNumber));
    setSectionTitle(selectedSection.title ?? "");
    setSectionContent(selectedSection.content);
    setSectionCategory(selectedSection.category ?? "");
  }, [selectedSection]);

  const reload = async (changedMpaIds: string[] = []) => {
    const updated = await refreshOrdinance(ordinanceId);
    await Promise.all([
      refreshOrdinances(filters),
      refreshRelationships(ordinanceId),
      refreshRules(ordinanceId),
      ...[...new Set([
        ...updated.linkedMpas.map((link) => link.mpa.id),
        ...changedMpaIds,
      ])].map((mpaId) => refreshMpaLegalData(mpaId)),
    ]);
  };

  const run = async (key: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(getApiErrorMessage(cause));
    } finally {
      setBusy(null);
    }
  };

  const saveAssociation = () => run("association", async () => {
    if (associationMpaId) {
      await associateOrdinanceWithMpa(ordinanceId, {
        mpaId: associationMpaId,
        relationshipScope: associationScope,
        isPrimary: associationPrimary,
      });
      await reload([associationMpaId]);
      setAssociationMpaId("");
      setAssociationScope("applicable");
      setAssociationPrimary(false);
    } else {
      const current = detail?.linkedMpas.find((link) => link.mpa.id === editingAssociationId);
      if (!current) throw new Error("Select an existing MPA association to update.");
      await updateOrdinanceMpaAssociation(ordinanceId, current.mpa.id, {
        relationshipScope: associationScope,
        isPrimary: associationPrimary,
      });
      await reload([current.mpa.id]);
      setEditingAssociationId("");
    }
  });

  const saveRule = () => run("rule", async () => {
    if (!ruleDescription.trim()) throw new Error("Enter a rule description.");
    const payload = {
      type: ruleType,
      description: ruleDescription.trim(),
      scopeType: ruleScopeType,
      scope: ruleScope.trim() || null,
      spatialComponentId: ruleScopeType === "component" ? ruleComponentId : null,
      sectionId: ruleSectionId || null,
      iconKey: ruleIconKey.trim() || null,
    };
    if (editingRuleId) {
      await updateOrdinanceRule(ordinanceId, editingRuleId, payload);
    } else {
      await createOrdinanceRule(ordinanceId, payload as typeof payload & { type: OrdinanceRuleType });
    }
    await refreshRules(ordinanceId);
    setEditingRuleId("");
    setRuleDescription("");
    setRuleScopeType("entire_mpa");
    setRuleScope("");
    setRuleComponentId("");
    setRuleSectionId("");
    setRuleIconKey("");
  });

  const saveRelationship = () => run("relationship", async () => {
    if (!relationshipTargetId || relationshipTargetId === ordinanceId) {
      throw new Error("Choose a different target ordinance.");
    }
    const target = await refreshOrdinance(relationshipTargetId);
    const effectiveDate = relationshipEffectiveDate || null;
    const note = relationshipNote || null;
    if (editingRelationshipId) {
      await updateOrdinanceRelationship(editingRelationshipId, {
        targetOrdinanceId: relationshipTargetId,
        type: relationshipType,
        effectiveDate,
        note,
      });
      await Promise.all([
        refreshRelationships(ordinanceId),
        refreshRelationships(relationshipTargetId),
        ...[...new Set([
          ...(detail?.linkedMpas.map((link) => link.mpa.id) ?? []),
          ...target.linkedMpas.map((link) => link.mpa.id),
        ])].map((mpaId) => refreshMpaLegalData(mpaId)),
      ]);
    } else {
      await createOrdinanceRelationship(ordinanceId, {
        targetOrdinanceId: relationshipTargetId,
        type: relationshipType,
        effectiveDate,
        note,
      });
      await Promise.all([
        refreshRelationships(ordinanceId),
        refreshRelationships(relationshipTargetId),
        ...[...new Set([
          ...(detail?.linkedMpas.map((link) => link.mpa.id) ?? []),
          ...target.linkedMpas.map((link) => link.mpa.id),
        ])].map((mpaId) => refreshMpaLegalData(mpaId)),
      ]);
    }
    await refreshOrdinances();
    setEditingRelationshipId("");
    setRelationshipTargetId("");
    setRelationshipNote("");
    setRelationshipEffectiveDate("");
  });

  const saveSection = () => run("section", async () => {
    const sequenceNumber = Number(sectionSequence);
    if (!Number.isInteger(sequenceNumber) || sequenceNumber < 0) {
      throw new Error("Section sequence must be a non-negative integer.");
    }
    if (editingSectionId) {
      const updated = await updateOrdinanceSection(ordinanceId, editingSectionId, {
        label: sectionLabel,
        sequenceNumber,
        title: sectionTitle || null,
        content: sectionContent,
        category: sectionCategory || null,
      });
      setSections((current) => current.map((section) => section.id === updated.id ? updated : section)
        .sort((left, right) => left.sequenceNumber - right.sequenceNumber));
    } else {
      const created = await createOrdinanceSection(ordinanceId, {
        label: sectionLabel,
        sequenceNumber,
        title: sectionTitle || null,
        content: sectionContent,
        category: sectionCategory || null,
      });
      setSections((current) => [...current, created].sort((left, right) => left.sequenceNumber - right.sequenceNumber));
    }
    setEditingSectionId("");
    setSectionLabel("");
    setSectionSequence(String(sections.length));
    setSectionTitle("");
    setSectionContent("");
    setSectionCategory("");
  });

  const changeLifecycle = () => run("lifecycle", async () => {
    if (detail?.lifecycleStatus === "retired") {
      await reactivateOrdinance(ordinanceId);
    } else {
      if (!retirementReason.trim()) throw new Error("Enter a reason before retiring this ordinance.");
      await retireOrdinance(ordinanceId, retirementReason.trim());
    }
    await reload();
    setRetirementReason("");
  });

  if (!detail) return null;

  const isEditingAssociation = editingAssociationId !== "";
  const resetAssociation = () => {
    setAssociationMpaId("");
    setEditingAssociationId("");
    setAssociationScope("applicable");
    setAssociationPrimary(false);
  };

  return (
    <section className="space-y-4 rounded-md border border-info-line bg-info-bg p-4" aria-label="Admin ordinance commands">
      <div>
        <h3 className="text-sm font-semibold">Admin ordinance commands</h3>
        <p className="text-xs text-muted-foreground">
          Writes persist to the management service. Association removal is unavailable to preserve the existing legal history.
        </p>
      </div>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      {detail.lifecycleStatus === "retired" && (
        <p className="text-sm text-muted-foreground" role="status">
          Ordinance metadata and legal records are read-only while this ordinance is administratively retired.
        </p>
      )}

      <fieldset disabled={Boolean(busy) || detail.lifecycleStatus === "retired"} className="space-y-4 disabled:opacity-70">
      <details className="rounded border bg-background p-3">
        <summary className="cursor-pointer text-sm font-medium">MPA associations</summary>
        <div className="mt-3 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={`association-mpa-${ordinanceId}`}>{isEditingAssociation ? "Association to update" : "Related MPA"}</Label>
              <select
                id={`association-mpa-${ordinanceId}`}
                value={isEditingAssociation ? editingAssociationId : associationMpaId}
                onChange={(event) => {
                  if (isEditingAssociation) {
                    setEditingAssociationId(event.target.value);
                    const link = detail.linkedMpas.find((item) => item.mpa.id === event.target.value);
                    setAssociationScope(link?.relationshipScope ?? "applicable");
                    setAssociationPrimary(link?.isPrimary ?? false);
                  } else {
                    setAssociationMpaId(event.target.value);
                  }
                }}
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="">Select an MPA</option>
                {(isEditingAssociation ? detail.linkedMpas.map((link) => link.mpa) : availableMpas)
                  .map((mpa) => <option key={mpa.id} value={mpa.id}>{mpa.name}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor={`association-scope-${ordinanceId}`}>Relationship scope</Label>
              <Input id={`association-scope-${ordinanceId}`} value={associationScope} onChange={(event) => setAssociationScope(event.target.value)} />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={associationPrimary} onChange={(event) => setAssociationPrimary(event.target.checked)} />
            Primary association
          </label>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={saveAssociation} disabled={Boolean(busy) || (!associationMpaId && !editingAssociationId)}>
              {busy === "association" ? "Saving…" : isEditingAssociation ? "Update association" : "Associate MPA"}
            </Button>
            {isEditingAssociation && <Button type="button" size="sm" variant="secondary" onClick={resetAssociation}>Cancel edit</Button>}
            {!isEditingAssociation && detail.linkedMpas.length > 0 && (
              <Button type="button" size="sm" variant="secondary" onClick={() => {
                const link = detail.linkedMpas[0];
                setEditingAssociationId(link.mpa.id);
                setAssociationScope(link.relationshipScope);
                setAssociationPrimary(link.isPrimary);
              }}>Edit existing association</Button>
            )}
          </div>
        </div>
      </details>

      <details className="rounded border bg-background p-3">
        <summary className="cursor-pointer text-sm font-medium">Rules and exact scope</summary>
        <div className="mt-3 space-y-3">
          {rules.map((rule) => (
            <div key={rule.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-2 text-sm">
              <span>{rule.type}: {rule.description} · {rule.scopeType === "entire_mpa" ? "Entire MPA" : rule.component?.name ?? rule.spatialComponentId}</span>
              <Button type="button" size="sm" variant="secondary" onClick={() => setEditingRuleId(rule.id)}>Edit</Button>
            </div>
          ))}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={`rule-type-${ordinanceId}`}>Rule type</Label>
              <select id={`rule-type-${ordinanceId}`} value={ruleType} onChange={(event) => setRuleType(event.target.value as OrdinanceRuleType)} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
                {RULE_TYPES.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor={`rule-scope-type-${ordinanceId}`}>Scope</Label>
              <select
                id={`rule-scope-type-${ordinanceId}`}
                value={ruleScopeType}
                onChange={(event) => {
                  const value = event.target.value as "entire_mpa" | "component";
                  setRuleScopeType(value);
                  if (value === "entire_mpa") setRuleComponentId("");
                }}
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="entire_mpa">Entire MPA</option>
                <option value="component">Exact component</option>
              </select>
            </div>
            {ruleScopeType === "component" && (
              <div className="space-y-1">
                <Label htmlFor={`rule-component-${ordinanceId}`}>Spatial component</Label>
                <select id={`rule-component-${ordinanceId}`} value={ruleComponentId} onChange={(event) => setRuleComponentId(event.target.value)} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
                  <option value="">Select exact component</option>
                  {linkedComponents.map(({ component, mpaName }) => (
                    <option key={component.id} value={component.id}>{mpaName} · {component.name}</option>
                  ))}
                </select>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor={`rule-section-${ordinanceId}`}>Section reference (optional)</Label>
              <select id={`rule-section-${ordinanceId}`} value={ruleSectionId} onChange={(event) => setRuleSectionId(event.target.value)} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
                <option value="">No section</option>
                {sections.map((section) => <option key={section.id} value={section.id}>{section.label}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor={`rule-icon-${ordinanceId}`}>Activity icon key (optional)</Label>
              <Input id={`rule-icon-${ordinanceId}`} value={ruleIconKey} onChange={(event) => setRuleIconKey(event.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`rule-description-${ordinanceId}`}>Rule description</Label>
            <Textarea id={`rule-description-${ordinanceId}`} value={ruleDescription} onChange={(event) => setRuleDescription(event.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`rule-scope-label-${ordinanceId}`}>Scope label (optional)</Label>
            <Input id={`rule-scope-label-${ordinanceId}`} value={ruleScope} onChange={(event) => setRuleScope(event.target.value)} placeholder="e.g. Entire MPA or zone label" />
          </div>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={saveRule} disabled={Boolean(busy) || !ruleDescription.trim() || (ruleScopeType === "component" && !ruleComponentId)}>
              {busy === "rule" ? "Saving…" : editingRuleId ? "Update rule" : "Add rule"}
            </Button>
            {editingRuleId && <Button type="button" size="sm" variant="secondary" onClick={() => setEditingRuleId("")}>Cancel edit</Button>}
          </div>
        </div>
      </details>

      <details className="rounded border bg-background p-3">
        <summary className="cursor-pointer text-sm font-medium">Sections</summary>
        <div className="mt-3 space-y-3">
          {sections.map((section) => (
            <Button key={section.id} type="button" size="sm" variant={editingSectionId === section.id ? "secondary" : "secondary"} onClick={() => setEditingSectionId(section.id)}>
              {section.sequenceNumber}. {section.label}{section.title ? ` · ${section.title}` : ""}
            </Button>
          ))}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label htmlFor={`section-label-${ordinanceId}`}>Section label</Label><Input id={`section-label-${ordinanceId}`} value={sectionLabel} onChange={(event) => setSectionLabel(event.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor={`section-sequence-${ordinanceId}`}>Sequence number</Label><Input id={`section-sequence-${ordinanceId}`} inputMode="numeric" value={sectionSequence} onChange={(event) => setSectionSequence(event.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor={`section-title-${ordinanceId}`}>Title (optional)</Label><Input id={`section-title-${ordinanceId}`} value={sectionTitle} onChange={(event) => setSectionTitle(event.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor={`section-category-${ordinanceId}`}>Category (optional)</Label><Input id={`section-category-${ordinanceId}`} value={sectionCategory} onChange={(event) => setSectionCategory(event.target.value)} /></div>
          </div>
          <div className="space-y-1"><Label htmlFor={`section-content-${ordinanceId}`}>Content</Label><Textarea id={`section-content-${ordinanceId}`} value={sectionContent} onChange={(event) => setSectionContent(event.target.value)} /></div>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={saveSection} disabled={Boolean(busy) || !sectionLabel.trim() || !sectionContent.trim()}>{busy === "section" ? "Saving…" : editingSectionId ? "Update section" : "Add section"}</Button>
            {editingSectionId && <Button type="button" size="sm" variant="secondary" onClick={() => setEditingSectionId("")}>Cancel edit</Button>}
          </div>
        </div>
      </details>

      <details className="rounded border bg-background p-3">
        <summary className="cursor-pointer text-sm font-medium">Legal relationships</summary>
        <div className="mt-3 space-y-3">
          {editableRelationships.map((relationship) => (
            <Button key={relationship.id} type="button" size="sm" variant={editingRelationshipId === relationship.id ? "secondary" : "secondary"} onClick={() => setEditingRelationshipId(relationship.id)}>
              This ordinance {relationship.type} Ordinance No. {relationship.targetOrdinance.number}
            </Button>
          ))}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={`relationship-type-${ordinanceId}`}>This ordinance…</Label>
              <select id={`relationship-type-${ordinanceId}`} value={relationshipType} onChange={(event) => setRelationshipType(event.target.value as OrdinanceRelationshipType)} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
                {RELATIONSHIP_TYPES.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor={`relationship-target-${ordinanceId}`}>Target ordinance</Label>
              <select id={`relationship-target-${ordinanceId}`} value={relationshipTargetId} onChange={(event) => setRelationshipTargetId(event.target.value)} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
                <option value="">Select target ordinance</option>
                {targets.filter((target) => target.id !== ordinanceId && target.lifecycleStatus === "active").map((target) => (
                  <option key={target.id} value={target.id}>Ordinance No. {target.number} — {target.title}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1"><Label htmlFor={`relationship-date-${ordinanceId}`}>Effective date (optional)</Label><Input id={`relationship-date-${ordinanceId}`} type="date" value={relationshipEffectiveDate} onChange={(event) => setRelationshipEffectiveDate(event.target.value)} /></div>
            <div className="space-y-1"><Label htmlFor={`relationship-note-${ordinanceId}`}>Note (optional)</Label><Input id={`relationship-note-${ordinanceId}`} value={relationshipNote} onChange={(event) => setRelationshipNote(event.target.value)} /></div>
          </div>
          <p className="text-xs text-muted-foreground">Direction is explicit: this ordinance is the source and the selected ordinance is the target. The backend resolver determines the resulting legal state.</p>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={saveRelationship} disabled={Boolean(busy) || !relationshipTargetId}>{busy === "relationship" ? "Saving…" : editingRelationshipId ? "Update relationship" : "Create relationship"}</Button>
            {editingRelationshipId && <Button type="button" size="sm" variant="secondary" onClick={() => setEditingRelationshipId("")}>Cancel edit</Button>}
          </div>
        </div>
      </details>
      </fieldset>

      <details className="rounded border border-warning-line bg-background p-3">
        <summary className="cursor-pointer text-sm font-medium">Administrative lifecycle</summary>
        <p className="mt-2 text-xs text-muted-foreground">
          Administrative retirement does not set legal status to repealed or replaced.
        </p>
        {detail.lifecycleStatus === "active" && (
          <div className="mt-3 space-y-2">
            <Label htmlFor={`retirement-reason-${ordinanceId}`}>Retirement reason</Label>
            <Textarea id={`retirement-reason-${ordinanceId}`} value={retirementReason} onChange={(event) => setRetirementReason(event.target.value)} />
          </div>
        )}
        <Button type="button" size="sm" variant="secondary" className="mt-3" onClick={changeLifecycle} disabled={Boolean(busy) || (detail.lifecycleStatus === "active" && !retirementReason.trim())}>
          {busy === "lifecycle" ? "Saving…" : detail.lifecycleStatus === "retired" ? "Reactivate ordinance" : "Retire ordinance"}
        </Button>
      </details>
    </section>
  );
}
