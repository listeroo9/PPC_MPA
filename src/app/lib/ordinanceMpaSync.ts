import type { MPA, MpaOrdinanceDetails, Ordinance, OrdinanceRuleEntry, OrdinanceStatus } from "../data/mockData";

type LegacyRule = {
  id: string;
  name?: string;
  offense?: string;
  text?: string;
  description?: string;
  amount?: number;
  iconKey?: string;
  icon?: string;
  scopeType?: "mpa" | "component";
  spatialComponentId?: string;
};

export interface MpaOrdinanceSyncResult {
  mpa: MPA;
  ordinances: Ordinance[];
}

export interface OrdinanceProjectionOptions {
  previousMpaId?: string;
  previousOrdinance?: Ordinance;
  designateSnapshot?: boolean;
}

function ruleEntry(rule: LegacyRule): OrdinanceRuleEntry {
  return {
    id: rule.id,
    name: rule.name || rule.offense || rule.text || undefined,
    description: rule.description || "",
    amount: rule.amount,
    iconKey: rule.iconKey || rule.icon,
    scopeType: rule.scopeType,
    spatialComponentId: rule.spatialComponentId,
  };
}

export function ordinanceStatus(ordinance: Ordinance): OrdinanceStatus {
  return ordinance.legalStatus
    || (ordinance.isRepealed ? "repealed" : ordinance.isReplaced ? "replaced" : ordinance.isAmended ? "amended" : "active");
}

export function syncOrdinanceToMpa(mpa: MPA, ordinance: Ordinance): MPA {
  const details: MpaOrdinanceDetails = {
    ...mpa.ordinanceDetails,
    ordinanceId: ordinance.id,
    relatedLegalBasis: ordinance.sourceReference || mpa.ordinanceDetails?.relatedLegalBasis,
    ordinanceNumber: ordinance.number,
    title: ordinance.title,
    issuingBody: ordinance.issuingBody,
    dateApproved: ordinance.dateEnacted,
    legalStatus: ordinanceStatus(ordinance),
    permittedActivities: (ordinance.permittedActivities || []).map(ruleEntry),
    prohibitedActivities: (ordinance.prohibitedActivities || []).map(ruleEntry),
    restrictions: (ordinance.restrictions || []).map(ruleEntry),
    penalties: (ordinance.penalties || []).map(ruleEntry),
  };

  return {
    ...mpa,
    ordinanceNumber: ordinance.number,
    legislation: ordinance.number,
    ordinanceDetails: details,
  };
}

function hasSnapshotForOrdinance(
  mpa: MPA,
  ordinance: Ordinance,
  ordinances: Ordinance[],
  previousOrdinance?: Ordinance,
): boolean {
  const snapshot = mpa.ordinanceDetails;
  if (!snapshot) return false;
  if (snapshot.ordinanceId) return snapshot.ordinanceId === ordinance.id;
  const sourceMpaId = previousOrdinance?.id === ordinance.id
    ? previousOrdinance.mpaId
    : ordinance.mpaId;
  if (!snapshot.ordinanceNumber || sourceMpaId !== mpa.id) return false;
  const matchingNumber = snapshot.ordinanceNumber === ordinance.number
    ? ordinance.number
    : previousOrdinance?.id === ordinance.id && previousOrdinance.mpaId === mpa.id
      ? previousOrdinance.number
      : undefined;
  if (matchingNumber !== snapshot.ordinanceNumber) return false;
  return ordinances.filter((item) => item.mpaId === mpa.id && item.number === matchingNumber).length === 1;
}

function ordinanceFromMpa(mpa: MPA, existing?: Ordinance, id = existing?.id ?? ""): Ordinance | null {
  const details = mpa.ordinanceDetails;
  const number = details?.ordinanceNumber || mpa.ordinanceNumber;
  if (!number?.trim() || !id) return null;

  const legalStatus = details?.legalStatus || existing?.legalStatus || "active";
  const ruleText = (entry: { name?: string; offense?: string; description: string; amount?: number }) => {
    const heading = entry.name || entry.offense;
    const amount = entry.amount === undefined ? "" : `: PHP ${entry.amount.toLocaleString()}`;
    return [heading, entry.description].filter(Boolean).join(": ") + amount;
  };

  return {
    ...existing,
    id,
    number,
    title: details?.title || mpa.importedOrdinanceData?.title || existing?.title || `Establishment of ${mpa.name}`,
    dateEnacted: details?.dateApproved || mpa.importedOrdinanceData?.dateAdopted || existing?.dateEnacted || mpa.dateEstablished,
    location: mpa.importedOrdinanceData?.location ?? existing?.location,
    sourceReference: details?.relatedLegalBasis || existing?.sourceReference,
    issuingBody: details?.issuingBody || existing?.issuingBody,
    legalStatus,
    isActive: legalStatus === "active" || legalStatus === "amended",
    isAmended: legalStatus === "amended" || existing?.isAmended === true,
    isRepealed: legalStatus === "repealed" || legalStatus === "replaced",
    isReplaced: legalStatus === "replaced" || existing?.isReplaced === true,
    mpaId: mpa.id,
    summary: mpa.importedOrdinanceData?.purpose ?? existing?.summary ?? `Establishment of ${mpa.name} under ordinance ${number}.`,
    importedData: mpa.importedOrdinanceData ?? existing?.importedData,
    ...(!existing ? reviewedLegalContent(mpa.importedOrdinanceData) : {}),
    permittedActivities: details?.permittedActivities?.map((entry) => ({ ...entry, text: ruleText(entry) })) ?? existing?.permittedActivities,
    conditionalActivities: existing?.conditionalActivities,
    prohibitedActivities: details?.prohibitedActivities?.map((entry) => ({ ...entry, text: ruleText(entry) })) ?? existing?.prohibitedActivities,
    restrictions: details?.restrictions?.map((entry) => ({ ...entry, text: ruleText(entry) })) ?? existing?.restrictions,
    penalties: details?.penalties?.map((entry) => ({ ...entry, text: ruleText(entry) })) ?? existing?.penalties,
  };
}

function reviewedLegalContent(data?: MPA["importedOrdinanceData"]): Pick<Ordinance, "sections" | "prohibitedActivities" | "conditionalActivities" | "penalties"> {
  if (!data) return {};
  return {
    sections: data.sections.map((section) => ({ id: `section-${section.number}`, number: String(section.number), title: section.heading, content: section.text, section: section.section })),
    prohibitedActivities: data.prohibitedActivities.map((item, index) => ({ id: `prohibited-${index}`, text: item.description || item.name, section: item.section, icon: item.icon })),
    conditionalActivities: data.conditionalActivities.map((item, index) => ({ id: `conditional-${index}`, text: item.description || item.name, section: item.section })),
    penalties: data.penalties.map((item, index) => {
      let description = item.offense;
      if (item.amount !== undefined) description += `: ${item.currency || "PHP"} ${item.amount.toLocaleString()}`;
      if (item.additionalConsequences?.length) {
        const extra = item.additionalConsequences.join("; ");
        if (!description.includes(extra)) description += ` — ${extra}`;
      } else if (item.originalText && item.originalText.trim().length > description.length + 5) {
        const original = item.originalText.trim().replace(/\s+/g, " ");
        if (!description.toLowerCase().includes(original.toLowerCase())) description += ` — ${original}`;
      }
      return { id: `penalty-${index}`, text: description, section: item.section };
    }),
  };
}

function nextOrdinanceId(mpa: MPA, ordinances: Ordinance[]): string {
  const baseId = `ord-${mpa.id}`;
  if (!ordinances.some((ordinance) => ordinance.id === baseId)) return baseId;
  let suffix = 2;
  while (ordinances.some((ordinance) => ordinance.id === `${baseId}-${suffix}`)) suffix += 1;
  return `${baseId}-${suffix}`;
}

export function syncOrdinanceForMpa(
  mpa: MPA,
  ordinances: Ordinance[],
  createIfMissing = false,
): MpaOrdinanceSyncResult {
  const snapshot = mpa.ordinanceDetails;
  let target: Ordinance | undefined;

  if (snapshot?.ordinanceId) {
    const idMatches = ordinances.filter((ordinance) => ordinance.id === snapshot.ordinanceId);
    if (idMatches.length > 1) return { mpa, ordinances };
    target = idMatches[0];
    if (target && target.mpaId && target.mpaId !== mpa.id) {
      return { mpa, ordinances };
    }
  } else {
    const number = snapshot?.ordinanceNumber || mpa.ordinanceNumber;
    const matches = number
      ? ordinances.filter((ordinance) => ordinance.mpaId === mpa.id && ordinance.number === number)
      : [];
    if (matches.length === 1) target = matches[0];
    else if (matches.length > 1) return { mpa, ordinances };
  }

  if (target) {
    const updated = ordinanceFromMpa(mpa, target, target.id);
    if (!updated) return { mpa, ordinances };
    const updatedMpa = syncOrdinanceToMpa(mpa, updated);
    return {
      mpa: updatedMpa,
      ordinances: ordinances.map((ordinance) => ordinance.id === target!.id ? updated : ordinance),
    };
  }

  if (!createIfMissing || !snapshot && !mpa.ordinanceNumber?.trim()) return { mpa, ordinances };
  const id = snapshot?.ordinanceId || nextOrdinanceId(mpa, ordinances);
  const created = ordinanceFromMpa(mpa, undefined, id);
  if (!created) return { mpa, ordinances };
  return {
    mpa: syncOrdinanceToMpa(mpa, created),
    ordinances: [...ordinances, created],
  };
}

export function clearOrdinanceProjection(
  mpa: MPA,
  ordinance: Ordinance,
  ordinances: Ordinance[],
  previousOrdinance?: Ordinance,
): MPA {
  if (!hasSnapshotForOrdinance(mpa, ordinance, ordinances, previousOrdinance)) return mpa;
  const deletedNumber = previousOrdinance?.number || ordinance.number;
  const snapshotNumber = mpa.ordinanceDetails?.ordinanceNumber;
  return {
    ...mpa,
    ordinanceNumber: mpa.ordinanceNumber === deletedNumber || mpa.ordinanceNumber === snapshotNumber ? "" : mpa.ordinanceNumber,
    legislation: mpa.legislation === deletedNumber || mpa.legislation === snapshotNumber ? undefined : mpa.legislation,
    ordinanceDetails: undefined,
  };
}

export function updateOrdinanceProjection(
  mpas: MPA[],
  existingOrdinances: Ordinance[],
  ordinance: Ordinance,
  options: OrdinanceProjectionOptions = {},
): MPA[] {
  const moved = options.previousMpaId !== undefined && options.previousMpaId !== ordinance.mpaId;
  let updatedMpas = mpas;

  if (moved && options.previousMpaId) {
    const previousMpa = updatedMpas.find((mpa) => mpa.id === options.previousMpaId);
    if (previousMpa) {
      const cleared = clearOrdinanceProjection(previousMpa, ordinance, existingOrdinances, options.previousOrdinance);
      if (cleared !== previousMpa) updatedMpas = updatedMpas.map((mpa) => mpa.id === cleared.id ? cleared : mpa);
    }
  }

  if (!ordinance.mpaId) return updatedMpas;
  const targetMpa = updatedMpas.find((mpa) => mpa.id === ordinance.mpaId);
  if (!targetMpa) return updatedMpas;
  const shouldProject = moved
    || options.designateSnapshot === true
    || hasSnapshotForOrdinance(targetMpa, ordinance, existingOrdinances, options.previousOrdinance);
  if (!shouldProject) return updatedMpas;
  const projected = syncOrdinanceToMpa(targetMpa, ordinance);
  return updatedMpas.map((mpa) => mpa.id === projected.id ? projected : mpa);
}
