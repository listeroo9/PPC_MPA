import type { MPA, Ordinance } from "../data/mockData";
import type { ImportedOrdinanceData, ImportedLegalRule, ImportedSpatialComponent } from "./ordinanceImport";
import { getMpaCompatiblePolygonArrays, getMpaSpatialComponents, validateMpaSpatialGeometry } from "./mpaSpatialComponents.ts";
import { projectMpaToPublishedBoundary } from "./boundaryPublication.ts";

export interface PublicRuleView {
  type: string;
  description: string;
  source: string;
  icon?: string;
  iconKey?: string;
}

export interface PublicSpatialComponentView {
  name: string;
  type?: string;
  zone?: string;
  site?: string;
  declaredAreas: { value: number; unit: string; scope?: string; areaType: string }[];
  geometryStatus: "none" | "candidate" | "needs-review" | "verified" | "published" | "rejected";
  coordinateTableCount: number;
}

export interface PublicOrdinanceView {
  number: string;
  title: string;
  issuingBody?: string;
  date?: string;
  status: "active" | "amended" | "repealed" | "replaced";
  declaredArea?: { value: number; unit: string };
  locations: string[];
  barangays: string[];
  amendments: { type: string; referencedNumber: string; affectedSection?: string }[];
  sections: { number: number; heading: string; text: string; source: string }[];
  rules: PublicRuleView[];
  spatialComponents: PublicSpatialComponentView[];
  mapReferences: { label: string; type: string; page?: number; description?: string }[];
  source: { fileName?: string; pageCount?: number };
  spatialBoundaryAvailable: boolean;
  fallback: boolean;
}

function sourceLabel(number: string, section?: string, page?: number): string {
  return [`Ordinance No. ${number}`, section, page ? `page ${page}` : undefined].filter(Boolean).join(", ");
}

function verifiedRule(rule: ImportedLegalRule, ordinanceNumber: string): PublicRuleView | undefined {
  if (rule.verification !== "verified") return undefined;
  return { type: rule.type, description: rule.description, source: sourceLabel(ordinanceNumber, rule.section, rule.page) };
}

function publicComponent(component: ImportedSpatialComponent): PublicSpatialComponentView {
  return {
    name: component.name,
    type: component.type,
    zone: component.zone,
    site: component.site,
    declaredAreas: (component.declaredAreas || []).filter((area) => area.verification === "verified").map((area) => ({ value: area.value, unit: area.unit, scope: area.scope, areaType: area.areaType })),
    geometryStatus: component.geometry?.status || "none",
    coordinateTableCount: component.coordinateTables?.length || 0,
  };
}

/** Legacy Leaflet-compatible exterior arrays; explicit component holes are not flattened. */
export function getMpaPolygonRings(mpa: MPA): [number, number][][] {
  return getMpaCompatiblePolygonArrays(mpa);
}

/** Shared ring-validity check (finite lat/lng in range, >=3 unique points) used by both authenticated and public eligibility. */
export function hasValidPublishedPolygon(mpa: MPA): boolean {
  return getMpaSpatialComponents(mpa).some((component) =>
    component.status !== "retired" && validateMpaSpatialGeometry(component.geometry).length === 0,
  );
}

export function isPublicGeometryEligible(mpa: MPA): boolean {
  const publishedMpa = projectMpaToPublishedBoundary(mpa);
  return publishedMpa !== undefined && isEligiblePublicProjection(publishedMpa);
}

function isEligiblePublicProjection(mpa: MPA): boolean {
  if (!hasValidPublishedPolygon(mpa)) return false;
  const data = mpa.importedOrdinanceData;
  if (!data) return true;
  const components = data.spatialComponents || [];
  // Reviewer verification (not the never-elevated internal "published" geometry flag) marks an imported component reviewed and safe to publish.
  return components.length === 0 || components.some((component) => component.verification === "verified");
}

export function getPublicMpaProjections(mpas: MPA[]): MPA[] {
  return mpas.flatMap((mpa) => {
    const publishedMpa = projectMpaToPublishedBoundary(mpa);
    return publishedMpa && isEligiblePublicProjection(publishedMpa) ? [publishedMpa] : [];
  });
}

export function toPublicOrdinanceView(ordinance: Ordinance | undefined, mpa: MPA): PublicOrdinanceView | undefined {
  if (!ordinance || !ordinance.isActive || ordinance.isRepealed || ordinance.isReplaced) return undefined;
  const data = ordinance.importedData;
  const linkedRuleSource = (entry: { sourceReference?: string; section?: string; page?: number }) =>
    entry.sourceReference || sourceLabel(ordinance.number, entry.section, entry.page);
  const manualRuleSource = () => `Ordinance No. ${ordinance.number}`;
  const linkedRules: PublicRuleView[] = [
    ...(ordinance.permittedActivities?.length
      ? ordinance.permittedActivities.map((entry) => ({ type: "permitted", description: [entry.name, entry.description].filter(Boolean).join(": "), source: manualRuleSource(), iconKey: entry.iconKey }))
      : (ordinance.conditionalActivities || []).map((entry) => ({ type: "permitted", description: entry.text, source: linkedRuleSource(entry) }))),
    ...(ordinance.prohibitedActivities || []).map((entry) => ({ type: "prohibited", description: entry.description || entry.text, source: linkedRuleSource(entry), icon: entry.iconKey || entry.icon, iconKey: entry.iconKey || entry.icon })),
    ...(ordinance.restrictions || []).map((entry) => ({ type: "restriction", description: [entry.name, entry.description].filter(Boolean).join(": "), source: manualRuleSource() })),
    ...(ordinance.penalties || []).map((entry) => ({
      type: "penalty",
      description: entry.description || `${entry.offense || "Penalty"}${entry.amount === undefined ? "" : `: PHP ${entry.amount.toLocaleString()}`}`,
      source: manualRuleSource(),
    })),
  ];
  if (!data) return {
    number: ordinance.number,
    title: ordinance.title,
    issuingBody: ordinance.issuingBody,
    date: ordinance.dateEnacted || undefined,
    status: ordinance.isReplaced ? "replaced" : ordinance.isRepealed ? "repealed" : ordinance.isAmended ? "amended" : "active",
    locations: mpa.barangay ? [mpa.barangay] : [],
    barangays: mpa.barangay ? [mpa.barangay] : [],
    amendments: [],
    sections: [],
    rules: linkedRules,
    spatialComponents: [],
    mapReferences: [],
    source: {},
    spatialBoundaryAvailable: !data,
    fallback: true,
  };

  const rules = [
    ...linkedRules,
    ...(data.legalRules || []).map((rule) => verifiedRule(rule, ordinance.number)).filter((rule): rule is PublicRuleView => Boolean(rule)),
    ...data.prohibitedActivities.map((rule) => ({ type: "prohibited", description: rule.description || rule.name, source: sourceLabel(ordinance.number, rule.section, rule.page), icon: rule.icon })),
    ...data.conditionalActivities.map((rule) => ({ type: "conditional", description: rule.description || rule.name, source: sourceLabel(ordinance.number, rule.section, rule.page) })),
    ...data.penalties.map((rule) => {
      let desc = (rule.originalText && rule.originalText.trim().length > 10) ? rule.originalText.trim() : rule.offense;
      if (!rule.originalText || rule.originalText.trim().length <= 10) {
        if (rule.amount !== undefined && Number.isFinite(rule.amount)) {
          desc += `: ${rule.currency || "PHP"} ${rule.amount.toLocaleString()}`;
        }
        if (rule.additionalConsequences && rule.additionalConsequences.length > 0) {
          const extra = rule.additionalConsequences.join("; ");
          if (!desc.includes(extra)) {
            desc += ` — ${extra}`;
          }
        }
      }
      return {
        type: "penalty",
        description: desc,
        source: sourceLabel(ordinance.number, rule.section, rule.page),
      };
    }),
  ];
  const components = (data.spatialComponents || []).map(publicComponent);
  return {
    number: ordinance.number,
    title: ordinance.title,
    issuingBody: data.issuingBody,
    date: ordinance.dateEnacted || data.dateAdopted || undefined,
    status: ordinance.isReplaced ? "replaced" : ordinance.isRepealed ? "repealed" : ordinance.isAmended ? "amended" : "active",
    declaredArea: data.declaredAreaHa === undefined ? undefined : { value: data.declaredAreaHa, unit: "hectares" },
    locations: [...new Set([...(data.locations || []), data.location, ordinance.location].filter((value): value is string => Boolean(value)))],
    barangays: [...new Set([...(data.barangays || []), data.barangay].filter((value): value is string => Boolean(value)))],
    amendments: (data.amendmentRelationships || []).filter((relationship) => relationship.verification === "verified").map((relationship) => ({ type: relationship.amendmentType, referencedNumber: relationship.referencedOrdinanceNumber, affectedSection: relationship.affectedSection })),
    sections: data.sections.filter((section) => section.verification === "verified" && section.status === "confirmed").map((section) => ({ number: section.number, heading: section.heading, text: section.text, source: sourceLabel(ordinance.number, section.section, section.page) })),
    rules,
    spatialComponents: components,
    mapReferences: (data.mapReferences || []).filter((reference) => reference.verification === "verified").map((reference) => ({ label: reference.label, type: reference.type, page: reference.page, description: reference.description })),
    source: { fileName: data.sourceDocument.fileName, pageCount: data.sourceDocument.pageCount },
    spatialBoundaryAvailable: components.some((component) => component.geometryStatus === "published"),
    fallback: false,
  };
}