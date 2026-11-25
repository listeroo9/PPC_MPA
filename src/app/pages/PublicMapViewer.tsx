import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../contexts/AuthContext';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '../components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu';
import { SimpleMapView } from '../components/SimpleMapView';
import { SpatialWorkspace, SPATIAL_COMPASS_CLASS } from '../components/spatial/SpatialWorkspace';
import { MapLegend } from '../components/spatial/MapLegend';
import { MapColorModeSelector } from '../components/spatial/MapColorModeSelector';
import { PublicHeader } from '../components/public/PublicHeader';
import { LogoutConfirmDialog } from '../components/LogoutConfirmDialog';
import { PublicMpaList } from '../components/public/PublicMpaList';
import { PublicPhoneSheet, usePhoneSheet } from '../components/public/PublicPhoneSheet';
import { getExplicitMpaSpatialComponent } from '../lib/mpaComponentMap';
import { componentLabelFromDisplayOrder, getMpaSpatialComponents } from '../lib/mpaSpatialComponents';
import { spatialComponentTypeLabel } from '../lib/spatialComponentTypes';
import { InlineAlert } from '../components/ds/InlineAlert';
import { usePublicMapController } from '../hooks/usePublicMapController';
import { PHONE_MAP_QUERY, useMediaQuery } from '../hooks/useMediaQuery';
import { PublicPhoneChrome } from '../components/public/PublicPhoneChrome';
import { usePublicSystemSettings } from '../lib/systemSettings';
import type { SystemSettings } from '../lib/systemSettings';
import type { MPA, Ordinance, OrdinanceRelationship } from '../data/mockData';
import { toPublicOrdinanceView } from '../lib/publicOrdinanceView';
import { cleanPenaltyText } from '../lib/ordinanceImport';
import { listPublicLatestMeatAssessments, type PublicMeatAssessmentProjection } from '../api/meat';
import { getPublicMpaIncidentSummary, type PublicIncidentSummary } from '../api/incidents';
import { getPublicMeatEffectivenessFromProjections } from '../lib/publicMeatEffectiveness';
import { loadOrdinanceIconLibrary } from '../lib/ordinanceIconLibrary';
import { formatArea } from '../lib/formatArea';
import {
  currentRuleOrdinances,
  ordinanceRulesForGroup,
  scopedRulesForDisplay,
} from '../lib/ordinanceRuleScope';
import { resolveCurrentOrdinanceForMpa } from '../lib/ordinanceRelationships';
import type { CurrentOrdinanceResolution } from '../lib/ordinanceRelationships';
import { PublicMeatEffectivenessSummary } from '../components/PublicMeatEffectivenessSummary';
import { MpaBoundaryComponentsSection } from '../components/MpaBoundaryComponentsSection';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../components/ui/sheet';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../components/ui/accordion';
import { LogOut, LayoutDashboard, User as UserIcon, Search, LocateFixed, X, ShieldAlert, CheckCircle2, XCircle, Mail, Phone } from 'lucide-react';
import { toast } from "sonner";
import { getPublicContactLinks } from '../lib/publicContact';

const threatIconUrls = import.meta.glob('../../assets/threats/*.png', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

function getThreatIcon(icon: string): string | undefined {
  return threatIconUrls[`../../assets/threats/${icon}`];
}

function PublicIncidentContact({
  settings,
  loading,
  error,
}: {
  settings: SystemSettings;
  loading: boolean;
  error: string | null;
}) {
  const { organization, contactEmail, contactPhone } = settings.systemInformation;
  const office = organization.trim();
  const email = contactEmail.trim();
  const phone = contactPhone.trim();
  const links = getPublicContactLinks(phone, email);
  const linkClass = "inline-flex min-h-11 min-w-0 items-center gap-2 rounded-md border border-line-strong bg-surface-raised px-3 text-sm text-fg outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand";

  const sectionHeading = "text-sm font-semibold text-fg";
  const listClass = "mt-2 list-disc space-y-1 pl-5 text-sm leading-5 text-fg-secondary marker:text-fg-muted";

  return (
    <div className="space-y-5" data-testid="reporting-info">
      <p className="text-sm leading-5 text-fg-secondary">
        This map does not submit reports. Reports are handled by the responsible office through its official channels.
      </p>

      <section aria-labelledby="reporting-what">
        <h3 id="reporting-what" className={sectionHeading}>What can be reported?</h3>
        <ul className={listClass}>
          <li>Suspected illegal fishing or other prohibited activities.</li>
          <li>Damage to coral reefs, seagrass or mangroves.</li>
          <li>Marine pollution or waste dumping.</li>
          <li>Suspected violations of MPA regulations.</li>
        </ul>
        <p className="mt-2 text-xs leading-5 text-fg-muted">These examples are illustrative only. They are not a legal determination of what is or is not a violation.</p>
      </section>

      <section aria-labelledby="reporting-prepare">
        <h3 id="reporting-prepare" className={sectionHeading}>Information to prepare</h3>
        <p className="mt-1 text-sm leading-5 text-fg-secondary">Whatever you can share helps. You do not need every item to contact the office.</p>
        <ul className={listClass}>
          <li>MPA name, barangay, landmark or approximate location.</li>
          <li>Date and time of the observation.</li>
          <li>A description of what happened.</li>
          <li>Photos or videos, only if they can be taken safely.</li>
          <li>Your contact details for follow-up, when appropriate.</li>
        </ul>
      </section>

      <section aria-labelledby="reporting-how">
        <h3 id="reporting-how" className={sectionHeading}>How to report</h3>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-5 text-fg-secondary marker:text-fg-muted">
          <li>Contact the responsible office using the official channels below.</li>
          <li>Describe the incident and give the details you have.</li>
          <li>Follow the office's instructions for sending evidence or for any further action.</li>
        </ol>
        <div className="mt-3 rounded-lg border border-line bg-surface-raised p-3" data-testid="reporting-contact">
          <h4 className="text-sm font-semibold text-fg">Responsible office</h4>
          {loading ? (
            <p className="mt-2 text-sm text-fg-muted" role="status">Loading public contact details...</p>
          ) : error ? (
            <p className="mt-2 text-sm text-fg-muted" role="status">Public contact information is temporarily unavailable.</p>
          ) : office || links.emailHref || links.phoneHref ? (
            <>
              {office && <p className="mt-2 text-sm font-medium text-fg">{office}</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                {links.phoneHref && (
                  <a className={linkClass} href={links.phoneHref}>
                    <Phone className="size-4" aria-hidden="true" />
                    <span>{phone}</span>
                  </a>
                )}
                {links.emailHref && (
                  <a className={linkClass} href={links.emailHref}>
                    <Mail className="size-4 shrink-0" aria-hidden="true" />
                    <span className="break-all">{email}</span>
                  </a>
                )}
              </div>
              <p className="mt-3 text-xs leading-5 text-fg-muted">
                These are the public contact details configured for this system. Confirm they are current with the responsible office.
              </p>
            </>
          ) : (
            <p className="mt-2 text-sm text-fg-muted">Reporting contact information is not currently configured.</p>
          )}
        </div>
      </section>

      <InlineAlert tone="warning">
        <h3 id="reporting-safety" className="text-sm font-semibold">Stay safe</h3>
        <ul className="list-disc space-y-1 pl-4 leading-5">
          <li>Do not confront suspected violators.</li>
          <li>Do not put yourself at risk to gather evidence.</li>
          <li>If there is immediate danger, contact the appropriate emergency authorities.</li>
        </ul>
      </InlineAlert>
    </div>
  );
}

function typeLabel(type: string): string {
  return type.replace(/-/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatSourceRef(src?: string): string | undefined {
  if (!src) return undefined;
  const clean = src.trim();
  if (!clean) return undefined;
  if (clean.startsWith('Source:')) return clean;
  if (clean.startsWith('Ordinance No.')) return `Source: ${clean}`;
  if (/^section/i.test(clean)) return `Source: ${clean}`;
  return `Source: Section ${clean}`;
}

function isMeaningfulPenalty(title: string): boolean {
  if (!title || title.trim().length < 6) return false;
  const lower = title.toLowerCase().trim();

  // Discard structural/procedural fragments and broken text pieces
  if (/^(?:secution|prosecution|provided|however|in addition to|hereof|thereof|under section|section \d+)\b/i.test(lower)) {
    if (!/\b(offense|fine|imprisonment|confiscat|penalty|pesos|p\s*\d+)\b/i.test(lower)) {
      return false;
    }
  }

  // Discard incomplete fragments with no sanction/offense/fine details
  if (
    !/\b(first|second|third|fourth|fifth)\s+offense\b/i.test(lower) &&
    !/\b(fine|penalty|penalized|imprisonment|confiscat|impound|revocation|punish|prosecut)\b/i.test(lower) &&
    !/p\s*[0-9,]+/i.test(lower)
  ) {
    return false;
  }

  return true;
}

function getPenaltyTierRank(title: string): number {
  const lower = title.toLowerCase();
  if (/\bfirst\s+offense\b/i.test(lower)) return 1;
  if (/\bsecond\s+offense\b/i.test(lower)) return 2;
  if (/\bthird\s+offense\b/i.test(lower)) return 3;
  if (/\bfourth\s+offense\b/i.test(lower)) return 4;
  if (/\bfifth\s+offense\b/i.test(lower)) return 5;
  return 10;
}

function mergePenaltyItem(
  items: Array<{ title: string; source?: string }>,
  newItem: { title: string; source?: string }
) {
  if (!newItem.title || !newItem.title.trim()) return;
  const cleanedTitle = cleanPenaltyText(newItem.title);
  if (!cleanedTitle || !isMeaningfulPenalty(cleanedTitle)) return;
  const newTitleClean = cleanedTitle;
  const newTitleLower = newTitleClean.toLowerCase();

  const tierMatch = newTitleLower.match(/\b(first|second|third|fourth|fifth)\s+offense\b/i);
  const tierKey = tierMatch ? tierMatch[1].toLowerCase() : null;

  if (tierKey) {
    const existingIndex = items.findIndex((item) =>
      item.title.toLowerCase().includes(`${tierKey} offense`)
    );
    if (existingIndex >= 0) {
      if (newTitleClean.length > items[existingIndex].title.length) {
        items[existingIndex] = { title: newTitleClean, source: newItem.source || items[existingIndex].source };
      }
      return;
    }
  } else {
    const existingIndex = items.findIndex((item) => {
      const existingLower = item.title.toLowerCase();
      if (existingLower.includes('confiscat') && newTitleLower.includes('confiscat')) return true;
      return existingLower.includes(newTitleLower) || newTitleLower.includes(existingLower);
    });

    if (existingIndex >= 0) {
      if (newTitleClean.length > items[existingIndex].title.length) {
        items[existingIndex] = { title: newTitleClean, source: newItem.source || items[existingIndex].source };
      }
      return;
    }
  }

  items.push({ title: newTitleClean, source: newItem.source });
}

function parsePenaltyTiersFromSectionText(text: string, defaultSource?: string): Array<{ title: string; source?: string }> {
  const results: Array<{ title: string; source?: string }> = [];
  if (!text || !text.trim()) return results;

  const cleaned = text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();

  const tierRegex = /(?:[a-hA-H0-9]\s*[\.\)]\s*)?\b(First|Second|Third|Fourth|Fifth)\s+Offense\b/gi;
  const matches: Array<{ name: string; index: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = tierRegex.exec(cleaned)) !== null) {
    matches.push({ name: m[1], index: m.index });
  }

  if (matches.length > 0) {
    for (let i = 0; i < matches.length; i++) {
      const startIndex = matches[i].index;
      const endIndex = (i + 1 < matches.length) ? matches[i + 1].index : cleaned.length;
      let rawClause = cleaned.slice(startIndex, endIndex).trim();
      const cleanedClause = cleanPenaltyText(rawClause);

      if (cleanedClause.length > 5) {
        results.push({
          title: cleanedClause,
          source: defaultSource,
        });
      }
    }
  } else {
    const lines = cleaned.split(/(?:\. |\.\n)/).map(s => s.trim()).filter(s => s.length > 10);
    lines.forEach(line => {
      if (/fine|penalty|imprisonment|confiscat|punish|prosecut/i.test(line)) {
        if (!/^section\s+\d+\.?\s*penalt/i.test(line)) {
          const cleanedLine = cleanPenaltyText(line);
          if (cleanedLine.length > 5) {
            results.push({
              title: cleanedLine,
              source: defaultSource,
            });
          }
        }
      }
    });
  }

  return results;
}

export function PublicMpaDetails({
  mpa,
  resolution,
  showEcosystem,
  showOrdinance,
  showEffectivenessSummary = true,
  scrollRequest,
  ordinances = [],
  selectedComponentId,
  selectionRevealRequest = 0,
  onComponentSelect,
  authenticatedDetails = false,
}: {
  mpa: MPA;
  resolution: CurrentOrdinanceResolution;
  showEcosystem: boolean;
  showOrdinance: boolean;
  showEffectivenessSummary?: boolean;
  scrollRequest?: { target: 'permitted' | 'prohibited'; nonce: number } | null;
  ordinances?: Ordinance[];
  selectedComponentId?: string | null;
  /** Bumped on every boundary click/tap on the map; re-opens and re-reveals the selected component's card. */
  selectionRevealRequest?: number;
  onComponentSelect?: (componentId: string) => void;
  authenticatedDetails?: boolean;
}) {
  const ordinance = resolution.status === "resolved" ? resolution.primaryOrdinance : undefined;
  const governingOrdinanceUnresolved = resolution.status === "ambiguous" || resolution.status === "invalid";
  const publicOrdinance = toPublicOrdinanceView(ordinance, mpa);
  const [meatAssessments, setMeatAssessments] = useState<PublicMeatAssessmentProjection[]>([]);
  const [incidentSummary, setIncidentSummary] = useState<PublicIncidentSummary | null>(null);
  const [incidentSummaryError, setIncidentSummaryError] = useState<string | null>(null);
  const [meatError, setMeatError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    listPublicLatestMeatAssessments(controller.signal)
      .then((assessments) => {
        if (active) setMeatAssessments(assessments);
      })
      .catch((error: unknown) => {
        if (active && !controller.signal.aborted) {
          setMeatError(error instanceof Error ? error.message : 'Unknown error');
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setIncidentSummary(null);
    setIncidentSummaryError(null);
    getPublicMpaIncidentSummary(mpa.id, controller.signal)
      .then((summary) => {
        if (active) {
          setIncidentSummary(summary);
          setIncidentSummaryError(null);
        }
      })
      .catch((error: unknown) => {
        if (active && !controller.signal.aborted) {
          setIncidentSummaryError(error instanceof Error ? error.message : 'Unknown error');
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [mpa.id]);
  const publicEffectiveness = getPublicMeatEffectivenessFromProjections(meatAssessments, mpa.id);
  const [iconUrls, setIconUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    let cancelled = false;
    let release: (() => void) | undefined;
    loadOrdinanceIconLibrary().then((library) => {
      release = library.release;
      if (!cancelled) {
        setIconUrls(Object.fromEntries(library.icons.flatMap((icon) => icon.imageUrl ? [[icon.iconKey, icon.imageUrl], [icon.id, icon.imageUrl]] : [])));
      } else {
        library.release();
      }
    }).catch(() => setIconUrls({}));
    return () => { cancelled = true; release?.(); };
  }, []);
  const resolveActivityIcon = (icon?: string) => icon ? iconUrls[icon] || getThreatIcon(icon.replace(/^bundled:/, '')) : undefined;

  const [accordionValue, setAccordionValue] = useState<string[]>(['overview', 'legal', 'activities-penalties', 'boundary-components']);
  const permittedRef = useRef<HTMLDivElement>(null);
  const prohibitedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!selectedComponentId) return;
    setAccordionValue((prev) => (prev.includes('boundary-components') ? prev : [...prev, 'boundary-components']));
  }, [selectedComponentId, selectionRevealRequest]);

  useEffect(() => {
    if (!scrollRequest) return;
    setAccordionValue((prev) => (prev.includes('activities-penalties') ? prev : [...prev, 'activities-penalties']));
    const timer = window.setTimeout(() => {
      const target = scrollRequest.target === 'permitted' ? permittedRef.current : prohibitedRef.current;
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [scrollRequest]);

  const manualDetails = resolution.status === "resolved"
    && ordinance
    && mpa.ordinanceDetails?.ordinanceId === ordinance.id
    ? mpa.ordinanceDetails
    : undefined;
  const legacyPermittedItems = manualDetails?.permittedActivities.map((entry) => ({
    name: entry.name || "Permitted activity",
    description: entry.description,
    iconKey: entry.iconKey,
  })) || ordinance?.permittedActivities?.map((entry: any) => ({
    name: entry.name || entry.text || "Permitted activity",
    description: entry.description || "",
    iconKey: entry.iconKey || entry.icon,
  })) || [];
  const legacyProhibitedItems = manualDetails?.prohibitedActivities.map((entry) => ({
    name: entry.name || entry.offense || "Prohibited activity",
    description: entry.description,
    iconKey: entry.iconKey,
  })) || ordinance?.prohibitedActivities?.map((entry: any) => ({
    name: entry.text || entry.name || entry.description || "Prohibited activity",
    description: entry.description || "",
    iconKey: entry.iconKey || entry.icon,
  })) || [];
  const legacyRestrictionItems = manualDetails?.restrictions.map((entry) => ({
    name: entry.name || "Restriction",
    description: entry.description,
  })) || ordinance?.restrictions?.map((entry: any) => ({
    name: entry.name || entry.text || "Restriction",
    description: entry.description || "",
  })) || [];
  const legacyPenaltyItems = manualDetails?.penalties.map((entry) => ({
    offense: entry.offense || "Penalty / violation",
    description: entry.description,
    amount: entry.amount,
  })) || ordinance?.penalties?.map((entry) => ({
    offense: entry.offense || entry.text || "Penalty / violation",
    description: entry.description || "",
    amount: entry.amount,
  })) || [];

  const ruleSources = currentRuleOrdinances(resolution, ordinances);
  const scopedItems = (group: "permittedActivities" | "prohibitedActivities" | "restrictions" | "penalties") =>
    scopedRulesForDisplay(ruleSources, group, mpa, selectedComponentId).map(({ ordinance: source, rule, scopeLabel }) => ({
      sourceLabel: `Ordinance No. ${source.number} — ${source.title}`,
      scopeLabel,
      name: rule.name || rule.offense || rule.text || rule.description || "Rule not specified",
      offense: rule.offense || rule.text || rule.name || "Penalty / violation",
      description: rule.description || "",
      amount: rule.amount,
      iconKey: rule.iconKey || rule.icon,
    }));
  const savedRulesFor = (group: "permittedActivities" | "prohibitedActivities" | "restrictions" | "penalties") =>
    ruleSources.some((source) => ordinanceRulesForGroup(source, group).length > 0);
  const permittedItems = savedRulesFor("permittedActivities") ? scopedItems("permittedActivities") : legacyPermittedItems.map((item) => ({
    ...item, offense: "", amount: undefined, sourceLabel: ordinance ? `Ordinance No. ${ordinance.number} — ${ordinance.title}` : "Manual ordinance record", scopeLabel: "Entire MPA",
  }));
  const prohibitedItems = savedRulesFor("prohibitedActivities") ? scopedItems("prohibitedActivities") : legacyProhibitedItems.map((item) => ({
    ...item, offense: "", amount: undefined, sourceLabel: ordinance ? `Ordinance No. ${ordinance.number} — ${ordinance.title}` : "Manual ordinance record", scopeLabel: "Entire MPA",
  }));
  const restrictionItems = savedRulesFor("restrictions") ? scopedItems("restrictions") : legacyRestrictionItems.map((item) => ({
    ...item, iconKey: undefined, offense: "", amount: undefined, sourceLabel: ordinance ? `Ordinance No. ${ordinance.number} — ${ordinance.title}` : "Manual ordinance record", scopeLabel: "Entire MPA",
  }));
  const penaltyItems = savedRulesFor("penalties") ? scopedItems("penalties") : legacyPenaltyItems.map((item) => ({
    ...item, name: item.offense, iconKey: undefined, sourceLabel: ordinance ? `Ordinance No. ${ordinance.number} — ${ordinance.title}` : "Manual ordinance record", scopeLabel: "Entire MPA",
  }));
  const displayLocation = (publicOrdinance?.locations && publicOrdinance.locations.length > 0)
    ? publicOrdinance.locations.join(", ")
    : ordinance?.location || (mpa.barangay ? `${mpa.barangay}, Puerto Princesa` : "Puerto Princesa");
  const declaredAreaText = mpa.declaredAreaHa !== undefined
    ? `${formatArea(mpa.declaredAreaHa)} ha`
    : publicOrdinance?.declaredArea
      ? `${publicOrdinance.declaredArea.unit.toLowerCase().includes("hectare") ? formatArea(publicOrdinance.declaredArea.value) : publicOrdinance.declaredArea.value.toLocaleString()} ${publicOrdinance.declaredArea.unit}`
      : undefined;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-surface px-4 pb-8 text-fg">
      <Accordion type="multiple" value={accordionValue} onValueChange={setAccordionValue} className="w-full">
        <MpaBoundaryComponentsSection
          mpa={mpa}
          ordinances={ordinances}
          selectedComponentId={selectedComponentId}
          revealRequest={selectionRevealRequest}
          onComponentSelect={onComponentSelect}
          authenticatedDetails={authenticatedDetails}
        />
        <AccordionItem value="overview" className="border-line-strong">
          <AccordionTrigger className="text-fg hover:text-fg hover:no-underline">Overview</AccordionTrigger>
          <AccordionContent>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="rounded-md border border-line-strong bg-surface p-3"><span className="text-fg-muted">Location</span><p className="mt-1 font-medium text-fg">{displayLocation}</p></div>
              <div className="rounded-md border border-line-strong bg-surface p-3"><span className="text-fg-muted">{declaredAreaText ? "Declared legal area" : "Calculated map area"}</span><p className="mt-1 font-medium text-fg">{declaredAreaText || (Number.isFinite(mpa.area) ? `${formatArea(mpa.area)} ha` : "Unavailable")}</p>{declaredAreaText && <p className="mt-1 text-xs text-fg-muted">Calculated map area: {Number.isFinite(mpa.area) ? `${formatArea(mpa.area)} ha` : "Unavailable"}</p>}</div>
              <div className="rounded-md border border-line-strong bg-surface p-3"><span className="text-fg-muted">MPA / Zone Type</span><p className="mt-1 font-medium text-fg">{typeLabel(mpa.managementType || mpa.type)}</p></div>
              <div className="rounded-md border border-line-strong bg-surface p-3"><span className="text-fg-muted">Status</span><p className="mt-1 font-medium capitalize text-fg">{mpa.status}</p></div>
              <div className="col-span-2 rounded-md border border-line-strong bg-surface p-3"><span className="text-fg-muted">Established</span><p className="mt-1 font-medium text-fg">{mpa.dateEstablished || "Not recorded"}</p></div>
            </div>
            <section className="mt-3 rounded-md border border-line-strong bg-surface p-3" aria-label="Approved field incidents">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-medium text-fg">Approved Field Incidents</h3>
                {incidentSummary && <Badge variant="outline">{incidentSummary.activeCount} active</Badge>}
              </div>
              <p className="mt-1 text-xs text-fg-muted">Publicly approved reports only; locations are generalized.</p>
              {incidentSummaryError
                ? <p className="mt-2 text-sm text-danger" role="alert">Incident summary unavailable: {incidentSummaryError}</p>
                : incidentSummary
                  ? <div className="mt-2 space-y-2">
                    {incidentSummary.incidents.slice(0, 5).map((incident) => (
                      <div key={incident.id} className="rounded border border-line-strong p-2 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-fg">{incident.violationType || "Incident report"}</span>
                          <Badge variant="outline">{incident.status}</Badge>
                        </div>
                        <p className="mt-1 text-xs text-fg-muted">{incident.generalLocation} · {incident.occurredOn || incident.reportedOn}</p>
                      </div>
                    ))}
                    {incidentSummary.incidents.length === 0 && <p className="text-sm text-fg-muted">No approved field incidents are recorded for this MPA.</p>}
                    {incidentSummary.incidents.length > 5 && <p className="text-xs text-fg-muted">Showing 5 of {incidentSummary.totalApprovedCount} approved reports.</p>}
                  </div>
                  : <p className="mt-2 text-sm text-fg-muted">Loading incident summary…</p>}
            </section>
          </AccordionContent>
        </AccordionItem>
        {showEcosystem && <AccordionItem value="ecosystems" className="border-line-strong">
          <AccordionTrigger className="text-fg hover:text-fg hover:no-underline">Ecosystems</AccordionTrigger>
          <AccordionContent>{(() => {
            const ecosystemRows = [
              ["Mangrove", mpa.ecosystemsProtected?.includes("Mangrove") || mpa.ecosystems.mangrove > 0, mpa.ecosystems.mangrove],
              ["Seagrass", mpa.ecosystemsProtected?.includes("Seagrass") || mpa.ecosystems.seagrass > 0, mpa.ecosystems.seagrass],
              ["Coral Reef", mpa.ecosystemsProtected?.includes("Coral reef") || mpa.ecosystems.coralReef > 0, mpa.ecosystems.coralReef],
            ].filter(([, exists]) => exists) as Array<[string, boolean, number]>;
            return ecosystemRows.length > 0 ? <div className="grid grid-cols-3 gap-2 text-center text-xs">{ecosystemRows.map(([label, , value]) => <div key={label} className="rounded-md border border-line-strong bg-surface p-3"><b className="block text-base text-fg">{formatArea(value)} ha</b><span className="mt-1 block text-fg-muted">{label}</span></div>)}</div> : <p className="text-sm text-fg-muted">No ecosystem coverage data has been recorded.</p>;
          })()}</AccordionContent>
        </AccordionItem>}
        {showOrdinance && <AccordionItem value="legal" className="border-line-strong">
          <AccordionTrigger className="text-fg hover:text-fg hover:no-underline">Legal Basis</AccordionTrigger>
          <AccordionContent>
              {resolution.status === "amended" ? (
                <div className="space-y-2 rounded-md border border-info-line bg-surface p-3 text-sm text-fg">
                  <p>Legal basis: Ordinance {resolution.baseOrdinance.number}, as amended by Ordinance {resolution.latestInstrument.number}.</p>
                  <p className="text-fg-secondary">The original remains legally relevant. Amendment details are separate; rules from these ordinances are not automatically merged.</p>
                </div>
              ) : resolution.status === "repealed-no-successor" ? (
                <p className="rounded-md border border-warning-line bg-warning-bg p-3 text-sm text-warning">The recorded governing ordinance has been repealed and no successor ordinance is currently identified.</p>
              ) : governingOrdinanceUnresolved ? (
                <p className="rounded-md border border-warning-line bg-warning-bg p-3 text-sm text-warning">Current governing ordinance could not be determined from the recorded legal relationships.</p>
              ) : resolution.status === "no-active-ordinance" ? (
                <p className="rounded-md border border-line-strong bg-surface p-3 text-sm text-fg-secondary">No active ordinance is recorded for this MPA.</p>
              ) : (
              <div className="rounded-md border border-line-strong bg-surface p-3 text-sm">
                <div className="space-y-2">
                  <div><span className="text-xs text-fg-muted">Ordinance Number</span><p className="mt-0.5 font-semibold text-fg">{publicOrdinance?.number || "Not recorded"}</p></div>
                  <div><span className="text-xs text-fg-muted">Ordinance Title</span><p className="mt-0.5 font-medium text-fg">{manualDetails?.title || publicOrdinance?.title || "Not recorded"}</p></div>
                  <div><span className="text-xs text-fg-muted">Issuing Body</span><p className="mt-0.5 text-fg-secondary">{manualDetails?.issuingBody || publicOrdinance?.issuingBody || "Not recorded"}</p></div>
                  <div><span className="text-xs text-fg-muted">Approval Date</span><p className="mt-0.5 text-fg-secondary">{manualDetails?.dateApproved || publicOrdinance?.date || "Not recorded"}</p></div>
                  <div><span className="text-xs text-fg-muted">Recorded Legal Status</span><p className="mt-0.5 capitalize text-fg-secondary">{manualDetails?.legalStatus || publicOrdinance?.status || "Not recorded"}</p></div>
                  {manualDetails?.relatedLegalBasis && <div><span className="text-xs text-fg-muted">Related Legal Reference</span><p className="mt-0.5 text-fg-secondary">{manualDetails.relatedLegalBasis}</p></div>}
                </div>
              </div>
              )}
          </AccordionContent>
        </AccordionItem>}
        {showOrdinance && (
          <AccordionItem value="activities-penalties" className="border-line-strong">
            <AccordionTrigger className="text-fg hover:text-fg hover:no-underline">Activities, Restrictions & Penalties</AccordionTrigger>
            <AccordionContent className="space-y-5">
              {resolution.status === "amended" ? (
                <p className="rounded-md border border-info-line bg-surface p-3 text-sm text-fg-secondary">The legal basis includes an original ordinance and a separate amendment. Rules below remain separated and attributed to their source ordinance; they are not merged.</p>
              ) : resolution.status === "repealed-no-successor" ? (
                <p className="rounded-md border border-warning-line bg-warning-bg p-3 text-sm text-warning">No rules are shown because the recorded governing ordinance was repealed and no successor is identified.</p>
              ) : governingOrdinanceUnresolved ? (
                <p className="rounded-md border border-warning-line bg-warning-bg p-3 text-sm text-warning">Legal rules are not displayed because the current governing ordinance is unresolved.</p>
              ) : resolution.status === "no-active-ordinance" ? (
                <p className="rounded-md border border-line-strong bg-surface p-3 text-sm text-fg-secondary">Public legal data is unavailable because no safe public ordinance projection is configured.</p>
              ) : null}
              {(resolution.status === "resolved" || resolution.status === "amended") && <>
              <div ref={permittedRef} className="scroll-mt-3">
                <h4 className="mb-2 text-sm font-semibold text-fg">Permitted / Allowed Activities</h4>
                {permittedItems.length > 0 ? (
                  <div className="space-y-2">
                    {permittedItems.map((item, idx) => {
                      const iconUrl = resolveActivityIcon(item.iconKey);
                      return <div key={idx} className="flex items-center gap-3 rounded-md border border-success-line bg-surface p-3 text-sm">
                        {iconUrl && <img src={iconUrl} alt="" className="size-10 shrink-0 rounded-sm border border-line-strong bg-surface object-contain p-1" />}
                        <div className="min-w-0"><p className="font-semibold text-fg">{item.name}</p><p className="mt-1 text-xs text-fg-muted">{item.scopeLabel} · {item.sourceLabel}</p>{item.description && <p className="mt-1 text-xs leading-5 text-fg-secondary">{item.description}</p>}</div>
                      </div>;
                    })}
                  </div>
                ) : <p className="text-sm text-fg-muted">No permitted activities have been recorded.</p>}
              </div>

              <div ref={prohibitedRef} className="scroll-mt-3">
                <h4 className="mb-2 text-sm font-semibold text-fg">Prohibited Activities</h4>
                {prohibitedItems.length > 0 ? (
                  <div className="space-y-2">
                    {prohibitedItems.map((item, idx) => {
                      const iconUrl = resolveActivityIcon(item.iconKey);
                      return <div key={idx} className="flex items-center gap-3 rounded-md border border-danger-line bg-surface p-3 text-sm">
                        {iconUrl && <img src={iconUrl} alt="" className="size-10 shrink-0 rounded-sm border border-line-strong bg-surface object-contain p-1" />}
                        <div className="min-w-0"><p className="font-semibold text-fg">{item.name}</p><p className="mt-1 text-xs text-fg-muted">{item.scopeLabel} · {item.sourceLabel}</p>{item.description && <p className="mt-1 text-xs leading-5 text-fg-secondary">{item.description}</p>}</div>
                      </div>;
                    })}
                  </div>
                ) : <p className="text-sm text-fg-muted">No prohibited activities have been recorded.</p>}
              </div>

              <div>
                <h4 className="mb-2 text-sm font-semibold text-fg">Restrictions / Conditions</h4>
                {restrictionItems.length > 0 ? <div className="space-y-2">{restrictionItems.map((item, idx) => <div key={idx} className="rounded-md border border-line-strong bg-surface p-3 text-sm"><p className="font-semibold text-fg">{item.name}</p><p className="mt-1 text-xs text-fg-muted">{item.scopeLabel} · {item.sourceLabel}</p>{item.description && <p className="mt-1 text-xs leading-5 text-fg-secondary">{item.description}</p>}</div>)}</div> : <p className="text-sm text-fg-muted">No restrictions or conditions have been recorded.</p>}
              </div>

              <div>
                <h4 className="mb-2 text-sm font-semibold text-fg">Penalties / Fines</h4>
                {penaltyItems.length > 0 ? (
                  <div className="space-y-2">
                    {penaltyItems.map((item, idx) => <div key={idx} className="rounded-md border border-warning-line bg-surface p-3 text-sm"><p className="font-semibold text-fg">{item.offense}</p><p className="mt-1 text-xs text-fg-muted">{item.scopeLabel} · {item.sourceLabel}</p>{item.description && <p className="mt-1 text-xs leading-5 text-fg-secondary">{item.description}</p>}{item.amount !== undefined && <p className="mt-2 text-sm font-semibold text-warning">PHP {item.amount.toLocaleString()}</p>}</div>)}
                  </div>
                ) : <p className="text-sm text-fg-muted">No penalties or fines have been recorded.</p>}
              </div>
              </>}
            </AccordionContent>
          </AccordionItem>
        )}
        {showEffectivenessSummary && <AccordionItem value="effectiveness" className="border-line-strong"><AccordionTrigger className="text-fg hover:text-fg hover:no-underline">Management Effectiveness</AccordionTrigger><AccordionContent>{meatError && <p className="mb-2 text-sm text-danger" role="alert">Management effectiveness results unavailable: {meatError}</p>}<PublicMeatEffectivenessSummary effectiveness={publicEffectiveness} /></AccordionContent></AccordionItem>}
      </Accordion>
    </div>
  );
}

export default function PublicMapViewer() {
  const { isAuthenticated, user, logout } = useAuth();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const loggingOut = useRef(false);
  const { settings, loading: publicSettingsLoading, error: publicSettingsError } = usePublicSystemSettings();
  const navigate = useNavigate();
  const [contactOpen, setContactOpen] = useState(false);
  const [detailsScrollRequest, setDetailsScrollRequest] = useState<{ target: 'permitted' | 'prohibited'; nonce: number } | null>(null);
  const ordinances: Ordinance[] = [];
  const relationships: OrdinanceRelationship[] = [];
  // Everything about WHAT is shown (data, search, selection, camera requests, colours, basemap, incidents) lives in the controller, so the
  // desktop workspace and any later phone layout share one copy. This page only composes it with the details content and the header.
  const {
    publishedMpas, loading: publicMpasLoading, error: publicMpaError, retry: retryPublicMpas,
    query, setQuery, matches,
    selectedMpa, selectedComponentId, selectMpa, selectComponent, selectMpaFromMap, selectComponentFromMap, dismissSelection, mapSelectionRequest,
    focusMpaId, focusMpaNonce, focusMpa, focusComponentRequest, fitAllRequest, requestFitAll, selectionPulseToken, refocusSelection,
    colorMode, setColorMode, effectiveMode, effectiveness, effectivenessFor,
    basemap, setBasemap,
    showIncidents, toggleIncidents,
  } = usePublicMapController({ defaultBasemap: settings.publicMap.defaultBasemap });
  const effectivenessAssessments = effectiveness.assessments;
  // Phone presentation (Phase 2F-I-C): only the controls around the map change. The workspace, the single map element and every handler
  // below are the same at every size, so the Leaflet map is never remounted by a viewport change. the sheet state below is UI-only.
  const phone = useMediaQuery(PHONE_MAP_QUERY);
  // Phase 2F-I-D: presentation state of the phone bottom sheet (position and list/summary view). Selection itself stays in the controller.
  const sheet = usePhoneSheet();
  // Leaving the phone layout while the modal full details are open closes them (the tablet layout has its own details sheet); coming back lands on the half sheet, never on a surprise dialog.
  const { position: sheetPosition, setPosition: setSheetPosition } = sheet;
  // After a MEANINGFUL sheet transition (reaching half by the visitor's own action) or a settled resize, the map checks that the selection is still
  // visible above the sheet. It never tracks the sheet's height continuously, and a transition that comes with a new selection is left to that
  // selection's own focus request.
  const [visibleRequest, setVisibleRequest] = useState(0);
  useEffect(() => { if (!phone && sheetPosition === 'full') setSheetPosition('half'); }, [phone, sheetPosition, setSheetPosition]);
  const sheetTransitionRef = useRef<{ position: string; key: string }>({ position: sheetPosition, key: '' });
  const selectionKey = `${selectedMpa?.id ?? ''}|${selectedComponentId ?? ''}|${focusMpaNonce}|${focusComponentRequest?.nonce ?? 0}`;
  useEffect(() => {
    const previous = sheetTransitionRef.current;
    sheetTransitionRef.current = { position: sheetPosition, key: selectionKey };
    if (phone && selectedMpa && sheetPosition === 'half' && previous.position !== 'half' && previous.key === selectionKey) setVisibleRequest((value) => value + 1);
  }, [sheetPosition, selectionKey, phone, selectedMpa]);
  useEffect(() => {
    if (!phone || !selectedMpa) return;
    let timer: number | undefined;
    const onResize = () => { window.clearTimeout(timer); timer = window.setTimeout(() => setVisibleRequest((value) => value + 1), 400); };
    window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('resize', onResize); window.clearTimeout(timer); };
  }, [phone, selectedMpa]);

  const jumpToOrdinanceSection = (target: 'permitted' | 'prohibited') => {
    setDetailsScrollRequest({ target, nonce: Date.now() });
  };
  const selectedResolution = selectedMpa
    ? resolveCurrentOrdinanceForMpa(selectedMpa.id, ordinances, relationships)
    : undefined;
  const selectedOrdinanceNumber = selectedResolution?.status === "resolved"
    ? selectedResolution.primaryOrdinance.number
    : selectedResolution?.status === "amended"
      ? `${selectedResolution.baseOrdinance.number}, as amended by ${selectedResolution.latestInstrument.number}`
      : selectedResolution?.status === "repealed-no-successor"
        ? "Repealed; no successor identified"
        : selectedResolution?.status === "ambiguous" || selectedResolution?.status === "invalid"
          ? "Current ordinance unresolved"
          : "Public legal data unavailable";

  const handleLogout = async () => {
    try {
      await logout();
    } catch {
      toast.error("You were logged out on this device, but the server could not confirm session revocation.");
    } finally {
      navigate('/login', { replace: true });
    }
  };

  const requestLogout = () => setLogoutOpen(true);
  const cancelLogout = () => setLogoutOpen(false);
  /** Confirmed: run the EXISTING handleLogout exactly once. The ref (not only state) blocks a second call in the same tick. */
  const confirmLogout = async () => {
    if (loggingOut.current) return;
    loggingOut.current = true;
    setLogoutBusy(true);
    try {
      await handleLogout();
    } finally {
      loggingOut.current = false;
      setLogoutBusy(false);
      setLogoutOpen(false);
    }
  };

  const getInitials = (name: string) => name.split(' ').map((n) => n[0]).join('').toUpperCase().slice(0, 2);
  const roleLabel = (role: string) => (role === 'admin' ? 'Admin' : 'Staff');

  const toggleClass = (on: boolean) => on ? "border-brand bg-selected text-fg hover:bg-selected" : "";

  const profileMenu = isAuthenticated && user ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`Account: ${user.name}`} className="flex min-h-10 items-center justify-center gap-2 rounded-lg p-1 text-fg outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand pointer-coarse:min-h-11 pointer-coarse:min-w-11">
          <Avatar className="size-8 border border-line-strong">
            <AvatarImage src={user.avatar} alt="" />
            <AvatarFallback className="bg-surface-raised text-xs text-fg">{getInitials(user.name)}</AvatarFallback>
          </Avatar>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>{user.name} · {roleLabel(user.role)}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => navigate('/dashboard')}><LayoutDashboard className="mr-2 size-4" aria-hidden="true" />Dashboard</DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate('/dashboard/profile')}><UserIcon className="mr-2 size-4" aria-hidden="true" />Profile</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={requestLogout} className="text-danger"><LogOut className="mr-2 size-4" aria-hidden="true" />Log out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;

  // A selection (list or map) updates the controller and, in the same batch, asks the sheet for its summary, so the camera request and the
  // sheet's final height are applied in one commit. Dragging, panning, colour mode, basemap and the like never touch the sheet.
  const selectPhoneMpaFromMap = (mpa: MPA) => { selectMpaFromMap(mpa); focusMpa(mpa); sheet.showSummary(); };
  const selectPhoneComponentFromMap = (mpa: MPA, componentId: string) => { selectComponentFromMap(mpa, componentId); sheet.showSummary(); };
  const selectPhoneMpaFromList = (mpa: MPA) => { selectMpa(mpa); focusMpa(mpa); sheet.showSummary(); };
  const selectedComponentName = selectedMpa && selectedComponentId ? getExplicitMpaSpatialComponent(selectedMpa, selectedComponentId)?.name : undefined;

  // The letters on the map (a component whose name has no room keeps its letter) are explained right here, at the same zoom: letter, full official
  // name, tap to select and frame that component. Same letters as the details list.
  const phoneComponents = selectedMpa
    ? getMpaSpatialComponents(selectedMpa).filter((component) => !component.compatibility && component.status !== "retired")
    : [];
  const phoneSummary = selectedMpa ? (
    <div className="space-y-2 p-3 text-sm">
      <p className="break-words text-base font-semibold leading-snug text-fg">{selectedMpa.name}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{typeLabel(selectedMpa.managementType ?? selectedMpa.type)}</Badge>
        <span className="text-fg-secondary">{selectedMpa.barangay}, Puerto Princesa City</span>
      </div>
      {phoneComponents.length >= 2 && (
        <div>
          <h3 className="mb-1 mt-1 text-xs font-medium text-fg-secondary">Boundary components ({phoneComponents.length})</h3>
          <ul aria-label="Boundary components" className="divide-y divide-line rounded-md border border-line">
            {phoneComponents.map((component) => {
              const letter = componentLabelFromDisplayOrder(component.displayOrder);
              const name = component.name?.trim() || (component.componentType ? spatialComponentTypeLabel(component.componentType) : "") || "Unnamed boundary area";
              const selected = selectedComponentId === component.id;
              return (
                <li key={component.id}>
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => selectComponent(selectedMpa, component.id)}
                    className={`flex min-h-11 w-full items-start gap-2 px-2 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand ${selected ? 'bg-selected' : 'hover:bg-hover'}`}
                  >
                    <span aria-hidden="true" className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface-raised text-xs font-semibold text-fg">{letter}</span>
                    <span className="min-w-0 break-words text-sm text-fg">{letter && <span className="sr-only">{`Component ${letter}: `}</span>}{name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {selectedComponentName && <p className="break-words text-fg"><span className="text-xs font-medium text-fg-secondary">Selected component: </span>{selectedComponentName}</p>}
      <p className="text-fg"><span className="text-xs font-medium text-fg-secondary">Calculated GIS area: </span>{Number.isFinite(selectedMpa.area) ? `${formatArea(selectedMpa.area)} ha` : "Not available"}</p>
      <Button type="button" variant="secondary" size="sm" className="min-h-11" onClick={refocusSelection}>
        <LocateFixed aria-hidden="true" />{selectedComponentId ? "Zoom to component" : "Zoom to MPA"}
      </Button>
    </div>
  ) : null;

  // The list is drawn in up to two places on tablets (the peek panel and the hidden wide-screen aside), so each copy's search field gets its own id.
  const renderMpaList = (placement: "panel" | "aside" | "sheet") => {
    const searchId = placement === "panel" ? "public-map-search-panel" : "public-map-search";
    return (
  <div>
    {!phone && (
      <div className="space-y-1.5 border-b border-line p-4">
        <Label htmlFor={searchId} className="text-xs font-medium text-fg-secondary">Search public MPAs</Label>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-fg-muted" aria-hidden="true" />
          <Input id={searchId} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by name or barangay" className="pl-8" />
        </div>
      </div>
    )}
    <PublicMpaList
      mpas={matches}
      selectedId={selectedMpa?.id ?? null}
      loading={publicMpasLoading}
      emptyMessage={query.trim() ? "No public MPAs match that search." : "No active MPAs are published on the map yet."}
      onSelect={phone ? selectPhoneMpaFromList : selectMpa}
      effectivenessFor={effectiveMode === 'effectiveness' ? effectivenessFor : undefined}
    />
  </div>
    );
  };

  const detailPanel = selectedMpa && selectedResolution && settings.publicMap.showMpaInformation ? (
    <div className="divide-y divide-line">
      <div className="space-y-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Badge variant="outline" className="mb-2">{typeLabel(selectedMpa.managementType ?? selectedMpa.type)}</Badge>
            <p className="break-words text-base font-semibold leading-snug text-fg">{selectedMpa.name}</p>
            <p className="mt-1 text-sm text-fg-secondary">{selectedMpa.barangay}, Puerto Princesa City</p>
          </div>
          {/* On the phone this panel sits in the full-details dialog, which already has its own close X and hides the map: a "zoom" here would
              move the map behind the dialog (it looked like it did nothing) and a second X would clear the selection. The phone summary has Zoom to MPA
              and Exit selection instead. */}
          {!phone && (
            <div className="flex shrink-0 gap-1">
              <Button type="button" variant="secondary" size="icon" onClick={refocusSelection} aria-label={selectedComponentId ? "Zoom to selected boundary component" : "Zoom to selected MPA"}><LocateFixed aria-hidden="true" /></Button>
              <Button type="button" variant="ghost" size="icon" onClick={dismissSelection} aria-label="Dismiss selected MPA"><X aria-hidden="true" /></Button>
            </div>
          )}
        </div>
        <dl className="grid gap-3 text-sm">
          <div>
            <dt className="text-xs font-medium text-fg-secondary">Calculated GIS area</dt>
            <dd className="font-medium text-fg">{Number.isFinite(selectedMpa.area) ? `${formatArea(selectedMpa.area)} ha` : "Not available"}</dd>
          </div>
          {selectedMpa.declaredAreaHa !== undefined && (
            <div>
              <dt className="text-xs font-medium text-fg-secondary">Declared legal area</dt>
              <dd className="font-medium text-fg">{formatArea(selectedMpa.declaredAreaHa)} ha<span className="block text-xs font-normal text-fg-muted">Stated in the ordinance; not derived from the map.</span></dd>
            </div>
          )}
        </dl>
        {settings.publicMap.showOrdinanceInformation && <p className="text-xs text-fg-secondary">Ordinance: {selectedOrdinanceNumber}</p>}
        {settings.publicMap.showOrdinanceInformation && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Ordinance quick actions for selected MPA">
            <Button type="button" variant="secondary" size="sm" className="min-h-9 pointer-coarse:min-h-11" onClick={() => jumpToOrdinanceSection('permitted')} aria-label={`Do's: view allowed activities for ${selectedMpa.name}`}><CheckCircle2 className="text-success" aria-hidden="true" />Do&apos;s</Button>
            <Button type="button" variant="secondary" size="sm" className="min-h-9 pointer-coarse:min-h-11" onClick={() => jumpToOrdinanceSection('prohibited')} aria-label={`Don'ts: view prohibited activities for ${selectedMpa.name}`}><XCircle className="text-danger" aria-hidden="true" />Don&apos;ts</Button>
          </div>
        )}
      </div>
      <PublicMpaDetails
        mpa={selectedMpa}
        resolution={selectedResolution}
        showEcosystem={settings.publicMap.showEcosystemLayer}
        showOrdinance={settings.publicMap.showOrdinanceInformation}
        scrollRequest={detailsScrollRequest}
        ordinances={ordinances}
        selectedComponentId={selectedComponentId}
        selectionRevealRequest={mapSelectionRequest}
        onComponentSelect={(componentId) => selectComponent(selectedMpa, componentId)}
      />
    </div>
  ) : undefined;

  return (
    <div className="page-wash min-h-dvh text-fg">
      <PublicHeader
        systemName={settings.systemInformation.name}
        current="map"
        about="link"
        links={["home", "researchers"]}
        wide
        signedIn={isAuthenticated}
        trailing={(
          <>
            <Button type="button" variant="secondary" size="sm" className="gap-2" aria-expanded={contactOpen} onClick={() => setContactOpen(true)}>
              <Phone aria-hidden="true" />
              <span className="hidden sm:inline">Reporting Info</span>
              <span className="sr-only sm:hidden">Reporting Info</span>
            </Button>
            {profileMenu}
          </>
        )}
      />
      <main id="main" className={phone ? "mx-auto w-full max-w-[1600px] px-2 pb-[calc(0.5rem+var(--safe-bottom))] pt-2" : "mx-auto w-full max-w-[1600px] px-4 pb-[calc(1rem+var(--safe-bottom))] pt-4 sm:px-6"}>
        <SpatialWorkspace
          title="Public map"
          description="Explore published marine protected areas. This map is read-only."
          compact={phone}
          pageActions={phone ? (
            <PublicPhoneChrome
              query={query}
              onQueryChange={setQuery}
              onSearchActive={sheet.showList}
              colorMode={colorMode}
              onColorModeChange={setColorMode}
              showIncidents={showIncidents}
              onToggleIncidents={toggleIncidents}
            />
          ) : (
            <>
              <MapColorModeSelector value={colorMode} onChange={setColorMode} />
              <Button type="button" variant="secondary" aria-pressed={showIncidents} className={toggleClass(showIncidents)} onClick={toggleIncidents}>
                <ShieldAlert aria-hidden="true" />Approved incidents
              </Button>
            </>
          )}
          mapAction={(
            <Button type="button" variant="secondary" aria-label="Fit all public MPAs" disabled={publishedMpas.length === 0} data-glass-map-control={phone ? "" : undefined} className={phone ? "min-h-11 text-fg shadow-none" : "shadow-[var(--shadow-2)]"} onClick={requestFitAll}>
              <LocateFixed aria-hidden="true" />Fit all
            </Button>
          )}
          alerts={(publicMpaError || effectiveness.error) ? (
            <>
              {publicMpaError && (
                <InlineAlert tone="danger" role="alert" motion="enter">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span>Public MPA data is unavailable: {publicMpaError}</span>
                    <Button type="button" size="sm" variant="secondary" onClick={retryPublicMpas}>Retry</Button>
                  </div>
                </InlineAlert>
              )}
              {effectiveness.error && (
                <InlineAlert tone="warning" role="alert" motion="enter">
                  Management effectiveness results unavailable: {effectiveness.error}. The map keeps the MPA classification colours; choose Management Effectiveness again to retry.
                </InlineAlert>
              )}
            </>
          ) : undefined}
          map={(
            <SimpleMapView
              mpas={publishedMpas}
              onMpaSelect={phone ? selectPhoneMpaFromMap : selectMpaFromMap}
              onComponentSelect={phone ? selectPhoneComponentFromMap : selectComponentFromMap}
              nameLabels
              mapLabel="Map of published marine protected areas"
              selectedMpaId={selectedMpa?.id}
              selectedComponentId={selectedComponentId}
              selectionPulseToken={selectionPulseToken}
              focusMpaId={focusMpaId}
              focusMpaNonce={focusMpaNonce}
              ensureVisibleRequest={phone ? visibleRequest : undefined}
              focusComponentRequest={focusComponentRequest}
              fitAllRequest={fitAllRequest || undefined}
              frameInitially
              hideLegend
              hideBaseMapControls
              colorMode={colorMode}
              effectivenessAssessments={effectivenessAssessments}
              showIncidentOverlay={showIncidents}
              componentLabelMode="selected-multi"
              compassClassName={phone ? "z-[1000] right-3 top-3" : SPATIAL_COMPASS_CLASS}
              hideZoomControl={phone}
              keepViewOnClear={phone}
              externalComponentLabels
              publicSettings
              baseMapStyle={basemap}
              onBaseMapStyleChange={setBasemap}
                />
          )}
          basemap={basemap}
          onBasemapChange={setBasemap}
          legend={(
            <MapLegend showRecorded={false} showClassification colorMode={effectiveMode} showComponentTypes glassWhenClosed={phone} />
          )}
          listTitle="Protected areas"
          listCount={matches.length}
          list={renderMpaList}
          phoneSheet={phone ? (
            <PublicPhoneSheet
              position={sheet.position}
              view={sheet.view}
              onPosition={sheet.setPosition}
              onBackToList={sheet.backToList}
              onClearSelection={dismissSelection}
              listTitle="Protected areas"
              listCount={matches.length}
              selectedName={selectedMpa?.name}
              list={renderMpaList("sheet")}
              summary={phoneSummary}
              details={detailPanel}
              detailsTitle="Selected MPA"
            />
          ) : undefined}
          selectedLabel={selectedMpa?.name}
          detailTitle="Selected MPA"
          detail={detailPanel}
          detailOpenRequest={mapSelectionRequest}
        />
      </main>

      <Sheet open={contactOpen} onOpenChange={setContactOpen}>
        <SheetContent side="right" className="w-full gap-0 border-line bg-surface p-0 pb-[var(--safe-bottom)] pr-[var(--safe-right)] sm:max-w-md">
          <SheetHeader className="border-b border-line text-left">
            <SheetTitle>Reporting Info</SheetTitle>
            <SheetDescription>What to report, what to prepare, and how to reach the responsible office.</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4" data-testid="reporting-info-scroll">
            <PublicIncidentContact settings={settings} loading={publicSettingsLoading} error={publicSettingsError} />
          </div>
        </SheetContent>
      </Sheet>

      <LogoutConfirmDialog open={logoutOpen} busy={logoutBusy} onCancel={cancelLogout} onConfirm={() => void confirmLogout()} returnFocusTo={() => document.querySelector<HTMLElement>('button[aria-label^="Account:"]')} />
    </div>
  );
}
