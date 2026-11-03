import { useEffect, useMemo, useRef, useState } from 'react';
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
import { PublicMpaTypeLegend, SimpleMapView } from '../components/SimpleMapView';
import { usePublicMpas } from '../hooks/usePublicMpas';
import { usePublicMapVisualViewport } from '../hooks/usePublicMapVisualViewport';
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
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../components/ui/sheet';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../components/ui/accordion';
import { ArrowLeft, Waves, User as UserIcon, LogOut, LayoutDashboard, Search, LocateFixed, MapPin, X, Activity, ShieldAlert, CheckCircle2, XCircle, Map, Mail, Phone } from 'lucide-react';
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

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-4">
      <h3 className="font-semibold text-[var(--text-primary)]">Report an Incident</h3>
      <p className="mt-1 text-sm leading-5 text-[var(--text-secondary)]">
        This map does not submit reports. Contact the responsible office directly; staff can record reports through official channels.
      </p>
      {loading ? (
        <p className="mt-3 text-sm text-[var(--text-muted)]" role="status">Loading public contact details...</p>
      ) : error ? (
        <p className="mt-3 text-sm text-[var(--text-muted)]" role="status">Public contact information is temporarily unavailable.</p>
      ) : office || links.emailHref || links.phoneHref ? (
        <>
          {office && <p className="mt-3 text-sm font-medium text-[var(--text-primary)]">{office}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            {links.phoneHref && (
              <a className="map-ui-control inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm" href={links.phoneHref}>
                <Phone className="h-4 w-4" />
                <span>{phone}</span>
              </a>
            )}
            {links.emailHref && (
              <a className="map-ui-control inline-flex min-h-11 min-w-0 items-center gap-2 rounded-md border px-3 text-sm" href={links.emailHref}>
                <Mail className="h-4 w-4 shrink-0" />
                <span className="break-all">{email}</span>
              </a>
            )}
          </div>
          <p className="mt-3 text-xs leading-5 text-[var(--text-muted)]">
            These are the public contact details configured for this system. Confirm they are current with the responsible office.
          </p>
        </>
      ) : (
        <p className="mt-3 text-sm text-[var(--text-muted)]">Reporting contact information is not currently configured.</p>
      )}
    </section>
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
  onComponentSelect?: (componentId: string) => void;
  authenticatedDetails?: boolean;
}) {
  const ordinance = resolution.status === "resolved" ? resolution.primaryOrdinance : undefined;
  const governingOrdinanceUnresolved = resolution.status === "ambiguous" || resolution.status === "invalid";
  const publicOrdinance = toPublicOrdinanceView(ordinance, mpa);
  const [meatAssessments, setMeatAssessments] = useState<PublicMeatAssessmentProjection[]>([]);
  const [incidentSummary, setIncidentSummary] = useState<PublicIncidentSummary | null>(null);
  const [incidentSummaryError, setIncidentSummaryError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    listPublicLatestMeatAssessments(controller.signal)
      .then((assessments) => {
        if (active) setMeatAssessments(assessments);
      })
      .catch((error: unknown) => {
        if (active && !controller.signal.aborted) {
          toast.error(`Unable to load public MEAT results: ${error instanceof Error ? error.message : 'Unknown error'}`);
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
  }, [selectedComponentId]);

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
    <div className="min-h-0 flex-1 overflow-y-auto bg-slate-950 px-4 pb-8 text-slate-100">
      <Accordion type="multiple" value={accordionValue} onValueChange={setAccordionValue} className="w-full">
        <MpaBoundaryComponentsSection
          mpa={mpa}
          ordinances={ordinances}
          selectedComponentId={selectedComponentId}
          onComponentSelect={onComponentSelect}
          authenticatedDetails={authenticatedDetails}
        />
        <AccordionItem value="overview" className="border-slate-700">
          <AccordionTrigger className="text-slate-100 hover:text-white hover:no-underline">Overview</AccordionTrigger>
          <AccordionContent>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="rounded-md border border-slate-700 bg-slate-900 p-3"><span className="text-slate-400">Location</span><p className="mt-1 font-medium text-white">{displayLocation}</p></div>
              <div className="rounded-md border border-slate-700 bg-slate-900 p-3"><span className="text-slate-400">{declaredAreaText ? "Declared legal area" : "Calculated map area"}</span><p className="mt-1 font-medium text-white">{declaredAreaText || (Number.isFinite(mpa.area) ? `${formatArea(mpa.area)} ha` : "Unavailable")}</p>{declaredAreaText && <p className="mt-1 text-xs text-slate-400">Calculated map area: {Number.isFinite(mpa.area) ? `${formatArea(mpa.area)} ha` : "Unavailable"}</p>}</div>
              <div className="rounded-md border border-slate-700 bg-slate-900 p-3"><span className="text-slate-400">MPA / Zone Type</span><p className="mt-1 font-medium text-white">{typeLabel(mpa.managementType || mpa.type)}</p></div>
              <div className="rounded-md border border-slate-700 bg-slate-900 p-3"><span className="text-slate-400">Status</span><p className="mt-1 font-medium capitalize text-white">{mpa.status}</p></div>
              <div className="col-span-2 rounded-md border border-slate-700 bg-slate-900 p-3"><span className="text-slate-400">Established</span><p className="mt-1 font-medium text-white">{mpa.dateEstablished || "Not recorded"}</p></div>
            </div>
            <section className="mt-3 rounded-md border border-slate-700 bg-slate-900 p-3" aria-label="Approved field incidents">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-medium text-white">Approved Field Incidents</h3>
                {incidentSummary && <Badge variant="outline">{incidentSummary.activeCount} active</Badge>}
              </div>
              <p className="mt-1 text-xs text-slate-400">Publicly approved reports only; locations are generalized.</p>
              {incidentSummaryError
                ? <p className="mt-2 text-sm text-red-300" role="alert">Incident summary unavailable: {incidentSummaryError}</p>
                : incidentSummary
                  ? <div className="mt-2 space-y-2">
                    {incidentSummary.incidents.slice(0, 5).map((incident) => (
                      <div key={incident.id} className="rounded border border-slate-700 p-2 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-white">{incident.violationType || "Incident report"}</span>
                          <Badge variant="outline">{incident.status}</Badge>
                        </div>
                        <p className="mt-1 text-xs text-slate-400">{incident.generalLocation} · {incident.occurredOn || incident.reportedOn}</p>
                      </div>
                    ))}
                    {incidentSummary.incidents.length === 0 && <p className="text-sm text-slate-400">No approved field incidents are recorded for this MPA.</p>}
                    {incidentSummary.incidents.length > 5 && <p className="text-xs text-slate-400">Showing 5 of {incidentSummary.totalApprovedCount} approved reports.</p>}
                  </div>
                  : <p className="mt-2 text-sm text-slate-400">Loading incident summary…</p>}
            </section>
          </AccordionContent>
        </AccordionItem>
        {showEcosystem && <AccordionItem value="ecosystems" className="border-slate-700">
          <AccordionTrigger className="text-slate-100 hover:text-white hover:no-underline">Ecosystems</AccordionTrigger>
          <AccordionContent>{(() => {
            const ecosystemRows = [
              ["Mangrove", mpa.ecosystemsProtected?.includes("Mangrove") || mpa.ecosystems.mangrove > 0, mpa.ecosystems.mangrove],
              ["Seagrass", mpa.ecosystemsProtected?.includes("Seagrass") || mpa.ecosystems.seagrass > 0, mpa.ecosystems.seagrass],
              ["Coral Reef", mpa.ecosystemsProtected?.includes("Coral reef") || mpa.ecosystems.coralReef > 0, mpa.ecosystems.coralReef],
            ].filter(([, exists]) => exists) as Array<[string, boolean, number]>;
            return ecosystemRows.length > 0 ? <div className="grid grid-cols-3 gap-2 text-center text-xs">{ecosystemRows.map(([label, , value]) => <div key={label} className="rounded-md border border-slate-700 bg-slate-900 p-3"><b className="block text-base text-white">{formatArea(value)} ha</b><span className="mt-1 block text-slate-400">{label}</span></div>)}</div> : <p className="text-sm text-slate-400">No ecosystem coverage data has been recorded.</p>;
          })()}</AccordionContent>
        </AccordionItem>}
        {showOrdinance && <AccordionItem value="legal" className="border-slate-700">
          <AccordionTrigger className="text-slate-100 hover:text-white hover:no-underline">Legal Basis</AccordionTrigger>
          <AccordionContent>
              {resolution.status === "amended" ? (
                <div className="space-y-2 rounded-md border border-sky-800 bg-slate-900 p-3 text-sm text-slate-100">
                  <p>Legal basis: Ordinance {resolution.baseOrdinance.number}, as amended by Ordinance {resolution.latestInstrument.number}.</p>
                  <p className="text-slate-300">The original remains legally relevant. Amendment details are separate; rules from these ordinances are not automatically merged.</p>
                </div>
              ) : resolution.status === "repealed-no-successor" ? (
                <p className="rounded-md border border-amber-700 bg-amber-950/50 p-3 text-sm text-amber-200">The recorded governing ordinance has been repealed and no successor ordinance is currently identified.</p>
              ) : governingOrdinanceUnresolved ? (
                <p className="rounded-md border border-amber-700 bg-amber-950/50 p-3 text-sm text-amber-200">Current governing ordinance could not be determined from the recorded legal relationships.</p>
              ) : resolution.status === "no-active-ordinance" ? (
                <p className="rounded-md border border-slate-700 bg-slate-900 p-3 text-sm text-slate-200">No active ordinance is recorded for this MPA.</p>
              ) : (
              <div className="rounded-md border border-slate-700 bg-slate-900 p-3 text-sm">
                <div className="space-y-2">
                  <div><span className="text-xs text-slate-400">Ordinance Number</span><p className="mt-0.5 font-semibold text-white">{publicOrdinance?.number || "Not recorded"}</p></div>
                  <div><span className="text-xs text-slate-400">Ordinance Title</span><p className="mt-0.5 font-medium text-white">{manualDetails?.title || publicOrdinance?.title || "Not recorded"}</p></div>
                  <div><span className="text-xs text-slate-400">Issuing Body</span><p className="mt-0.5 text-slate-200">{manualDetails?.issuingBody || publicOrdinance?.issuingBody || "Not recorded"}</p></div>
                  <div><span className="text-xs text-slate-400">Approval Date</span><p className="mt-0.5 text-slate-200">{manualDetails?.dateApproved || publicOrdinance?.date || "Not recorded"}</p></div>
                  <div><span className="text-xs text-slate-400">Legal Status</span><p className="mt-0.5 capitalize text-slate-200">{manualDetails?.legalStatus || publicOrdinance?.status || "Not recorded"}</p></div>
                  {manualDetails?.relatedLegalBasis && <div><span className="text-xs text-slate-400">Related Legal Reference</span><p className="mt-0.5 text-slate-200">{manualDetails.relatedLegalBasis}</p></div>}
                </div>
              </div>
              )}
          </AccordionContent>
        </AccordionItem>}
        {showOrdinance && (
          <AccordionItem value="activities-penalties" className="border-slate-700">
            <AccordionTrigger className="text-slate-100 hover:text-white hover:no-underline">Activities, Restrictions & Penalties</AccordionTrigger>
            <AccordionContent className="space-y-5">
              {resolution.status === "amended" ? (
                <p className="rounded-md border border-sky-800 bg-slate-900 p-3 text-sm text-slate-200">The legal basis includes an original ordinance and a separate amendment. Rules below remain separated and attributed to their source ordinance; they are not merged.</p>
              ) : resolution.status === "repealed-no-successor" ? (
                <p className="rounded-md border border-amber-700 bg-amber-950/50 p-3 text-sm text-amber-200">No rules are shown because the recorded governing ordinance was repealed and no successor is identified.</p>
              ) : governingOrdinanceUnresolved ? (
                <p className="rounded-md border border-amber-700 bg-amber-950/50 p-3 text-sm text-amber-200">Legal rules are not displayed because the current governing ordinance is unresolved.</p>
              ) : resolution.status === "no-active-ordinance" ? (
                <p className="rounded-md border border-slate-700 bg-slate-900 p-3 text-sm text-slate-200">Public legal data is unavailable because no safe public ordinance projection is configured.</p>
              ) : null}
              {(resolution.status === "resolved" || resolution.status === "amended") && <>
              <div ref={permittedRef} className="scroll-mt-3">
                <h4 className="mb-2 text-sm font-semibold text-white">Permitted / Allowed Activities</h4>
                {permittedItems.length > 0 ? (
                  <div className="space-y-2">
                    {permittedItems.map((item, idx) => {
                      const iconUrl = resolveActivityIcon(item.iconKey);
                      return <div key={idx} className="flex items-center gap-3 rounded-md border border-emerald-800/70 bg-slate-900 p-3 text-sm">
                        {iconUrl && <img src={iconUrl} alt="" className="size-10 shrink-0 rounded-sm border border-slate-700 bg-slate-950 object-contain p-1" />}
                        <div className="min-w-0"><p className="font-semibold text-white">{item.name}</p><p className="mt-1 text-xs text-slate-400">{item.scopeLabel} · {item.sourceLabel}</p>{item.description && <p className="mt-1 text-xs leading-5 text-slate-300">{item.description}</p>}</div>
                      </div>;
                    })}
                  </div>
                ) : <p className="text-sm text-slate-400">No permitted activities have been recorded.</p>}
              </div>

              <div ref={prohibitedRef} className="scroll-mt-3">
                <h4 className="mb-2 text-sm font-semibold text-white">Prohibited Activities</h4>
                {prohibitedItems.length > 0 ? (
                  <div className="space-y-2">
                    {prohibitedItems.map((item, idx) => {
                      const iconUrl = resolveActivityIcon(item.iconKey);
                      return <div key={idx} className="flex items-center gap-3 rounded-md border border-red-900/70 bg-slate-900 p-3 text-sm">
                        {iconUrl && <img src={iconUrl} alt="" className="size-10 shrink-0 rounded-sm border border-slate-700 bg-slate-950 object-contain p-1" />}
                        <div className="min-w-0"><p className="font-semibold text-white">{item.name}</p><p className="mt-1 text-xs text-slate-400">{item.scopeLabel} · {item.sourceLabel}</p>{item.description && <p className="mt-1 text-xs leading-5 text-slate-300">{item.description}</p>}</div>
                      </div>;
                    })}
                  </div>
                ) : <p className="text-sm text-slate-400">No prohibited activities have been recorded.</p>}
              </div>

              <div>
                <h4 className="mb-2 text-sm font-semibold text-white">Restrictions / Conditions</h4>
                {restrictionItems.length > 0 ? <div className="space-y-2">{restrictionItems.map((item, idx) => <div key={idx} className="rounded-md border border-slate-700 bg-slate-900 p-3 text-sm"><p className="font-semibold text-white">{item.name}</p><p className="mt-1 text-xs text-slate-400">{item.scopeLabel} · {item.sourceLabel}</p>{item.description && <p className="mt-1 text-xs leading-5 text-slate-300">{item.description}</p>}</div>)}</div> : <p className="text-sm text-slate-400">No restrictions or conditions have been recorded.</p>}
              </div>

              <div>
                <h4 className="mb-2 text-sm font-semibold text-white">Penalties / Fines</h4>
                {penaltyItems.length > 0 ? (
                  <div className="space-y-2">
                    {penaltyItems.map((item, idx) => <div key={idx} className="rounded-md border border-amber-900/70 bg-slate-900 p-3 text-sm"><p className="font-semibold text-white">{item.offense}</p><p className="mt-1 text-xs text-slate-400">{item.scopeLabel} · {item.sourceLabel}</p>{item.description && <p className="mt-1 text-xs leading-5 text-slate-300">{item.description}</p>}{item.amount !== undefined && <p className="mt-2 text-sm font-semibold text-amber-300">PHP {item.amount.toLocaleString()}</p>}</div>)}
                  </div>
                ) : <p className="text-sm text-slate-400">No penalties or fines have been recorded.</p>}
              </div>
              </>}
            </AccordionContent>
          </AccordionItem>
        )}
        {showEffectivenessSummary && <AccordionItem value="effectiveness" className="border-slate-700"><AccordionTrigger className="text-slate-100 hover:text-white hover:no-underline">Management Effectiveness</AccordionTrigger><AccordionContent><PublicMeatEffectivenessSummary effectiveness={publicEffectiveness} /></AccordionContent></AccordionItem>}
      </Accordion>
    </div>
  );
}

export default function PublicMapViewer() {
  const visualViewportStyle = usePublicMapVisualViewport();
  const { isAuthenticated, user, logout } = useAuth();
  const { settings, loading: publicSettingsLoading, error: publicSettingsError } = usePublicSystemSettings();
  const navigate = useNavigate();
  const [selectedMpa, setSelectedMpa] = useState<MPA | null>(null);
  const [selectedComponentId, setSelectedComponentId] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [mapOptionsOpen, setMapOptionsOpen] = useState(false);
  const [contactCardOpen, setContactCardOpen] = useState(false);
  const [publicBasemapOverride, setPublicBasemapOverride] = useState<"street" | "satellite">();
  const [searchOpen, setSearchOpen] = useState(false);
  const [showEffectiveness, setShowEffectiveness] = useState(false);
  const [showIncidents, setShowIncidents] = useState(false);
  const [detailsScrollRequest, setDetailsScrollRequest] = useState<{ target: 'permitted' | 'prohibited'; nonce: number } | null>(null);
  const [query, setQuery] = useState('');
  const [fitAllRequest, setFitAllRequest] = useState(0);
  const [focusMpaId, setFocusMpaId] = useState<string | null>(null);
  const [focusComponentRequest, setFocusComponentRequest] = useState<{ mpaId: string; componentId: string; nonce: number } | null>(null);
  const [selectionPulseToken, setSelectionPulseToken] = useState(0);
  const ordinances: Ordinance[] = [];
  const relationships: OrdinanceRelationship[] = [];
  const { mpas: publishedMpas, error: publicMpaError } = usePublicMpas();

  const matches = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return normalized ? publishedMpas.filter((mpa) => `${mpa.name} ${mpa.barangay}`.toLowerCase().includes(normalized)) : publishedMpas;
  }, [publishedMpas, query]);

  const selectMpa = (mpa: MPA) => {
    setMapOptionsOpen(false);
    setSelectedMpa(mpa);
    setSelectedComponentId(null);
    setFocusComponentRequest(null);
    setFocusMpaId(mpa.id);
    setSearchOpen(false);
  };
  const selectComponent = (mpa: MPA, componentId: string) => {
    setMapOptionsOpen(false);
    setSelectedMpa(mpa);
    setSelectedComponentId(componentId);
    setFocusMpaId(null);
    setFocusComponentRequest((previous) => ({
      mpaId: mpa.id,
      componentId,
      nonce: (previous?.nonce || 0) + 1,
    }));
    setSelectionPulseToken((token) => token + 1);
    setSearchOpen(false);
    setDetailsOpen(true);
  };
  const jumpToOrdinanceSection = (target: 'permitted' | 'prohibited') => {
    setDetailsOpen(true);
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
      toast.error("You were signed out on this device, but the server could not confirm session revocation.");
    } finally {
      navigate('/login', { replace: true });
    }
  };

  const getInitials = (name: string) => {
    return name
      .split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
  };

  const getRoleBadge = (role: string) => {
    const badges: Record<string, { label: string; className: string }> = {
      admin: { label: 'Admin', className: 'bg-purple-100 text-purple-800' },
      staff: { label: 'Staff', className: 'bg-blue-100 text-blue-800' },
    };
    return badges[role] || { label: 'Staff', className: 'bg-blue-100 text-blue-800' }; 
  };

  return (
    <div className="guest-map-shell public-map-visual-viewport flex h-dvh w-screen flex-col overflow-hidden" style={visualViewportStyle}>
      {/* Fixed Top Navigation Bar */}
      <header className="guest-map-header z-30 border-b shadow-sm">
        <div className="flex h-14 items-center justify-between gap-2 px-3 md:h-16 md:px-6">
          {/* Left Side - Logo and Title */}
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-gradient-to-br from-blue-600 to-teal-600 p-2">
              <Waves className="h-5 w-5 text-white md:h-6 md:w-6" />
            </div>
            <div className="public-map-desktop-identity hidden min-w-0 lg:block">
              <h1 className="text-sm font-bold text-gray-900 md:text-base">
                {settings.systemInformation.name}
              </h1>
              <p className="truncate text-xs text-gray-600">{settings.systemInformation.organization}</p>
            </div>
            <div className="public-map-compact-identity min-w-0 lg:hidden">
              <h1 className="max-w-[52vw] truncate text-sm font-bold text-gray-900 md:max-w-[60vw]" title={settings.systemInformation.name}>
                {settings.systemInformation.name}
              </h1>
            </div>
          </div>

          {/* Right Side */}
          <div className="flex items-center gap-2 md:gap-3">
            <div className="public-map-header-reporting relative hidden lg:block">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="public-map-utility gap-2"
                aria-expanded={contactCardOpen}
                onClick={() => setContactCardOpen((open) => !open)}
              >
                <Phone className="h-4 w-4" />
                Reporting Info
              </Button>
            </div>
            {/* Return to the public landing page */}
            <Button
              onClick={() => navigate('/')}
              variant="outline"
              size="sm"
              className="public-map-utility gap-1 md:gap-2"
              aria-label="Back to Home"
              title="Back to Home"
            >
              <ArrowLeft className="h-4 w-4" />
              <span className="hidden sm:inline">Back to Home</span>
              <span className="sm:hidden">Back</span>
            </Button>

            {/* User Profile (Authenticated) */}
            {isAuthenticated && user && (
              <div className="flex items-center gap-2 md:gap-3">
                {/* Role Badge */}
                <Badge className={`hidden md:inline-flex ${getRoleBadge(user.role).className}`}>
                  {getRoleBadge(user.role).label}
                </Badge>

                {/* Profile Dropdown */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button className="flex items-center gap-2 rounded-lg p-1 text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-3)] md:gap-3 md:p-2">
                      <div className="hidden text-right md:block">
                        <p className="text-sm font-medium text-gray-900">{user.name}</p>
                        <p className="text-xs text-gray-600">{getRoleBadge(user.role).label}</p>
                      </div>
                      <Avatar className="h-8 w-8 border-2 border-gray-200 md:h-10 md:w-10">
                        <AvatarImage src={user.avatar} alt={user.name} />
                        <AvatarFallback className="bg-gradient-to-br from-blue-600 to-teal-600 text-white">
                          {getInitials(user.name)}
                        </AvatarFallback>
                      </Avatar>
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="map-ui-panel w-56">
                    <DropdownMenuLabel>My Account</DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => navigate('/dashboard')}>
                      <LayoutDashboard className="mr-2 h-4 w-4" />
                      Dashboard
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => navigate('/dashboard/profile')}>
                      <UserIcon className="mr-2 h-4 w-4" />
                      Profile
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={handleLogout} className="text-red-600">
                      <LogOut className="mr-2 h-4 w-4" />
                      Sign Out
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Full-screen Map Below Header */}
      <div className="public-map-responsive-stage relative flex-1">
        <SimpleMapView
          mpas={publishedMpas}
          onMpaSelect={selectMpa}
          onComponentSelect={selectComponent}
          selectedMpaId={selectedMpa?.id}
          selectedComponentId={selectedComponentId}
          selectionPulseToken={selectionPulseToken}
          focusMpaId={focusMpaId}
          focusComponentRequest={focusComponentRequest}
          fitAllRequest={fitAllRequest}
          hideLegend={Boolean(selectedMpa) || showEffectiveness || showIncidents}
          showEffectivenessOverlay={showEffectiveness}
          showIncidentOverlay={showIncidents}
          publicSettings
          responsivePublicControls
          hideZoomControl
          baseMapStyle={publicBasemapOverride}
          onBaseMapStyleChange={setPublicBasemapOverride}
          darkControls
        />

        {publicMpaError && (
          <div className="map-ui-panel absolute left-1/2 top-20 z-20 max-w-[calc(100%-1.5rem)] -translate-x-1/2 rounded-lg px-4 py-3 text-sm text-[var(--text-primary)] shadow-lg" role="alert">
            Public MPA data is unavailable: {publicMpaError}
          </div>
        )}

        <div className="public-map-toolbar absolute z-20 flex items-start">
          {searchOpen && (
            <div className="guest-map-search map-ui-panel absolute left-0 right-0 top-full mt-2 rounded-lg p-2 shadow-xl sm:right-auto sm:w-80">
              <div className="flex items-center gap-2">
                <Search className="ml-2 h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                <Input
                  autoFocus
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search public MPAs..."
                  aria-label="Search public MPAs"
                  className="border-0 bg-transparent text-[var(--text-primary)] shadow-none placeholder:text-[var(--text-muted)] focus-visible:ring-0"
                />
                <Button type="button" size="icon" variant="ghost" onClick={() => { setSearchOpen(false); setQuery(''); }} aria-label="Close search">
                  <X className="h-4 w-4" />
                </Button>
              </div>
              <div className="max-h-64 overflow-y-auto">
                {matches.map((mpa) => (
                  <button type="button" key={mpa.id} onClick={() => selectMpa(mpa)} className="block w-full rounded-md px-3 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--surface-3)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-hover)]">
                    <span className="block text-sm font-medium">{mpa.name}</span>
                    <span className="text-xs text-[var(--text-muted)]">{mpa.barangay} &bull; {Number.isFinite(mpa.area) ? `${mpa.area.toFixed(2)} ha` : "Calculated area unavailable"}</span>
                  </button>
                ))}
                {matches.length === 0 && <p className="p-3 text-sm text-[var(--text-secondary)]">No public MPAs match that search.</p>}
              </div>
            </div>
          )}
          <Button
            type="button"
            variant="outline"
            aria-label="Search public MPAs"
            aria-expanded={searchOpen}
            onClick={() => setSearchOpen((open) => !open)}
            className="guest-map-search-trigger public-map-action map-ui-control h-11 min-w-0 flex-1 gap-2 px-2 text-xs shadow-lg sm:flex-none sm:px-3 sm:text-sm lg:h-11"
          >
            <Search className="h-4 w-4" />
            <span>Search</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            aria-label="Fit all public MPAs"
            onClick={() => setFitAllRequest((value) => value + 1)}
            className="guest-map-fit-all public-map-action map-ui-control h-11 min-w-0 flex-1 gap-2 px-2 text-xs shadow-lg sm:flex-none sm:px-3 sm:text-sm"
          >
            <LocateFixed className="h-4 w-4" />
            <span>Fit</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            aria-label="Map Options"
            onClick={() => { setDetailsOpen(false); setMapOptionsOpen(true); }}
            className="public-map-options-trigger public-map-action map-ui-control h-11 min-w-0 flex-1 gap-2 px-2 text-xs shadow-lg sm:flex-none sm:px-3 sm:text-sm lg:hidden"
          >
            <Map className="h-4 w-4" />
            <span className="hidden min-[400px]:inline">Map Options</span>
            <span className="min-[400px]:hidden">Options</span>
          </Button>
          <div className="public-map-desktop-actions hidden items-start gap-2 lg:flex">
            <Button
              type="button"
              variant={showEffectiveness ? "default" : "outline"}
              onClick={() => setShowEffectiveness((value) => !value)}
              className={`public-map-action h-11 gap-2 shadow-lg transition-colors ${showEffectiveness ? "bg-teal-700 font-semibold text-white ring-2 ring-teal-400 hover:bg-teal-800" : "map-ui-control font-medium"}`}
              aria-pressed={showEffectiveness}
            >
              <Activity className="h-4 w-4" />
              Effectiveness
            </Button>
            <Button
              type="button"
              variant={showIncidents ? "default" : "outline"}
              onClick={() => setShowIncidents((value) => !value)}
              className={`public-map-action h-11 gap-2 shadow-lg transition-colors ${showIncidents ? "bg-red-700 font-semibold text-white ring-2 ring-red-400 hover:bg-red-800" : "map-ui-control font-medium"}`}
              aria-pressed={showIncidents}
            >
              <ShieldAlert className="h-4 w-4" />
              Approved Incidents
            </Button>
          </div>
        </div>

        {showEffectiveness && (
          <div className={`public-map-effectiveness-legend map-ui-panel absolute z-20 rounded-lg p-3 text-xs shadow-lg backdrop-blur-sm transition-all ${
            selectedMpa ? 'bottom-28 left-3 md:bottom-6 md:left-6' : 'bottom-3 left-3 md:bottom-6 md:left-6'
          }`}>
            <p className="font-semibold">MPA Effectiveness</p>
            <p className="mt-1 text-[var(--text-muted)]">Latest Reviewed MEAT assessment</p>
            <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1">
              <span className="font-medium text-slate-600">● Under Establishment</span>
              <span className="font-medium text-sky-600">● Established</span>
              <span className="font-medium text-teal-600">● Strengthened</span>
              <span className="font-medium text-green-600">● Sustained</span>
              <span className="font-medium text-green-800">● Institutionalized</span>
              <span className="font-medium text-slate-400">● No Reviewed Assessment</span>
            </div>
          </div>
        )}

        {selectedMpa && settings.publicMap.showMpaInformation && <div className="public-map-selection-panel absolute bottom-3 left-auto right-3 z-20 flex w-[min(20rem,calc(100%-4rem))] flex-col items-end gap-2 md:bottom-6 md:right-6 md:w-80 lg:bottom-6">{!detailsOpen && <div className="map-ui-panel flex items-center gap-2 rounded-full px-2 py-1.5 shadow-lg backdrop-blur-sm" role="group" aria-label="Ordinance quick actions for selected MPA"><button type="button" onClick={() => jumpToOrdinanceSection('permitted')} className="flex items-center gap-1.5 rounded-full bg-teal-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500" aria-label={`View allowed activities for ${selectedMpa.name}`}><CheckCircle2 className="h-4 w-4" />Do's</button><button type="button" onClick={() => jumpToOrdinanceSection('prohibited')} className="flex items-center gap-1.5 rounded-full bg-red-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500" aria-label={`View prohibited activities for ${selectedMpa.name}`}><XCircle className="h-4 w-4" />Don'ts</button></div>}<div className="guest-map-selected-card map-ui-panel w-full rounded-xl p-4 shadow-xl"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><Badge className="mb-2 bg-sky-100 text-sky-800 hover:bg-sky-100">{typeLabel(selectedMpa.type)}</Badge><h2 className="break-words text-base font-bold leading-tight">{selectedMpa.name}</h2><p className="mt-1 text-sm text-muted-foreground">{selectedMpa.barangay} &bull; {Number.isFinite(selectedMpa.area) ? `${selectedMpa.area.toFixed(2)} ha` : "Calculated area unavailable"}</p></div><Button type="button" variant="ghost" size="icon" className="shrink-0" onClick={() => { setSelectedMpa(null); setSelectedComponentId(null); setFocusMpaId(null); setFocusComponentRequest(null); }} aria-label="Dismiss selected MPA"><X className="h-4 w-4" /></Button></div>{settings.publicMap.showOrdinanceInformation && <p className="mt-2 text-xs text-muted-foreground">{selectedOrdinanceNumber}</p>}<div className="mt-3 flex gap-2"><Button type="button" className="min-w-0 flex-1" onClick={() => { setMapOptionsOpen(false); setDetailsOpen(true); }}>View MPA Details</Button><Button type="button" variant="outline" size="icon" className="shrink-0" onClick={() => { if (selectedComponentId) selectComponent(selectedMpa, selectedComponentId); else setFocusMpaId(selectedMpa.id); }} aria-label={selectedComponentId ? "Zoom to selected boundary component" : "Zoom to selected MPA"}><LocateFixed className="h-4 w-4" /></Button></div></div></div>}
      </div>

      <Sheet open={mapOptionsOpen} onOpenChange={setMapOptionsOpen}>
        <SheetContent
          side="bottom"
          className="guest-map-options-sheet guest-map-options-sheet--tablet-dialog guest-map-options-sheet--phone-sheet max-h-[82dvh] w-full overflow-hidden rounded-t-2xl border-[var(--border)] bg-[var(--surface-1)] p-0 text-[var(--text-primary)] sm:px-2"
          style={visualViewportStyle}
        >
          <SheetHeader className="public-map-options-header border-b border-[var(--border)] bg-[var(--surface-2)] text-left">
            <SheetTitle className="text-[var(--text-primary)]">Map Options</SheetTitle>
            <SheetDescription className="text-[var(--text-secondary)]">
              Manage map display options and find public reporting contacts.
            </SheetDescription>
          </SheetHeader>
          <div className="public-map-options-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
            <div className="public-map-options-grid grid gap-4 md:grid-cols-2">
              <section className="rounded-xl border border-[var(--border)] p-4">
                <h3 className="font-semibold">Map Layers</h3>
                <div className="mt-3 grid gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="map-ui-control min-h-11 justify-start gap-2"
                    aria-pressed={showEffectiveness}
                    onClick={() => setShowEffectiveness((value) => !value)}
                  >
                    <Activity className="h-4 w-4" />
                    Management Effectiveness
                    <span className="ml-auto text-xs">{showEffectiveness ? "On" : "Off"}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="map-ui-control min-h-11 justify-start gap-2"
                    aria-pressed={showIncidents}
                    onClick={() => setShowIncidents((value) => !value)}
                  >
                    <ShieldAlert className="h-4 w-4" />
                    Approved Incidents
                    <span className="ml-auto text-xs">{showIncidents ? "On" : "Off"}</span>
                  </Button>
                </div>
              </section>
              <section className="rounded-xl border border-[var(--border)] p-4">
                <h3 className="mb-3 font-semibold">MPA Types</h3>
                <PublicMpaTypeLegend />
              </section>
              <section className="rounded-xl border border-[var(--border)] p-4">
                <h3 className="font-semibold">Basemap</h3>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  {(["street", "satellite"] as const).map((style) => (
                    <Button
                      key={style}
                      type="button"
                      variant="outline"
                      className="map-ui-control min-h-11"
                      aria-pressed={(publicBasemapOverride ?? settings.publicMap.defaultBasemap) === style}
                      onClick={() => setPublicBasemapOverride(style)}
                    >
                      {style === "street" ? "Street" : "Satellite"}
                    </Button>
                  ))}
                </div>
              </section>
              <section className="rounded-xl border border-[var(--border)] p-4">
                <h3 className="mb-3 font-semibold">Reporting Info</h3>
                <PublicIncidentContact
                  settings={settings}
                  loading={publicSettingsLoading}
                  error={publicSettingsError}
                />
              </section>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <Sheet
        open={contactCardOpen}
        onOpenChange={setContactCardOpen}
      >
        <SheetContent side="right" className="guest-map-reporting-sheet w-full gap-0 border-[var(--border)] bg-[var(--surface-1)] p-0 text-[var(--text-primary)] sm:max-w-md" style={visualViewportStyle}>
          <SheetHeader className="border-b border-[var(--border)] bg-[var(--surface-2)] text-left">
            <SheetTitle className="text-[var(--text-primary)]">Reporting Info</SheetTitle>
            <SheetDescription className="text-[var(--text-secondary)]">
              Contact the responsible office directly to report an incident.
            </SheetDescription>
          </SheetHeader>
          <div className="p-4">
            <PublicIncidentContact
              settings={settings}
              loading={publicSettingsLoading}
              error={publicSettingsError}
            />
          </div>
        </SheetContent>
      </Sheet>

      <Sheet open={detailsOpen} onOpenChange={setDetailsOpen}>
        <SheetContent side="right" className="guest-map-details-panel max-sm:inset-x-0 max-sm:inset-y-auto max-sm:bottom-0 max-sm:h-[82vh] max-sm:w-full max-sm:max-w-none max-sm:border-l-0 max-sm:border-t sm:w-3/4 sm:max-w-lg gap-0 border-[var(--border)] bg-[var(--surface-1)] p-0 text-[var(--text-primary)]">
          {selectedMpa && selectedResolution && <><SheetHeader className="border-b border-[var(--border)] bg-[var(--surface-2)] pr-12 text-left"><Badge className="w-fit border-blue-700 bg-blue-950 text-blue-200 hover:bg-blue-950">{typeLabel(selectedMpa.type)}</Badge><SheetTitle className="text-xl leading-tight text-[var(--text-primary)]">{selectedMpa.name}</SheetTitle><SheetDescription className="flex items-center gap-1 text-[var(--text-secondary)]"><MapPin className="h-3.5 w-3.5" />{selectedMpa.barangay}, Puerto Princesa City</SheetDescription></SheetHeader><PublicMpaDetails mpa={selectedMpa} resolution={selectedResolution} showEcosystem={settings.publicMap.showEcosystemLayer} showOrdinance={settings.publicMap.showOrdinanceInformation} scrollRequest={detailsScrollRequest} ordinances={ordinances} selectedComponentId={selectedComponentId} onComponentSelect={(componentId) => selectComponent(selectedMpa, componentId)} /></>}
        </SheetContent>
      </Sheet>

    </div>
  );
}
