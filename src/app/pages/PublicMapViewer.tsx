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
import { MpaListPanel } from '../components/spatial/MpaListPanel';
import { MapSearchField } from '../components/spatial/MapSearchField';
import { SelectedMpaHeader, mpaLocationLabel } from '../components/spatial/SelectedMpaHeader';
import { ComponentTypeMarker } from '../components/spatial/ComponentTypeMarker';
import type { MapColorMode } from '../components/spatial/MapColorModeSelector';
import { EMPTY_MAP_LEGEND_DATA, type MapLegendData } from '../lib/mapLegendData';
import { mpaClassificationDisplayLabel } from '../lib/mpaClassificationStyle';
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
import type { MPA } from '../data/mockData';
import { cleanPenaltyText } from '../lib/ordinanceImport';
import { listPublicLatestMeatAssessments, type PublicMeatAssessmentProjection } from '../api/meat';
import { getPublicMpaIncidentSummary, type PublicIncidentSummary } from '../api/incidents';
import { getPublicMeatEffectivenessFromProjections } from '../lib/publicMeatEffectiveness';
import { usePublicOrdinance, type PublicLegal } from '../hooks/usePublicOrdinance';
import { PublicLegalBasis, PublicOrdinanceRules, publicOrdinanceLabel } from '../components/public/PublicOrdinancePanel';
import { formatArea } from '../lib/formatArea';
import { resolveDisplayedArea } from '../lib/displayedArea';
import { PublicMeatEffectivenessSummary } from '../components/PublicMeatEffectivenessSummary';
import { MpaBoundaryComponentsSection } from '../components/MpaBoundaryComponentsSection';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../components/ui/sheet';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../components/ui/accordion';
import { LogOut, LayoutDashboard, User as UserIcon, LocateFixed, X, ShieldAlert, CheckCircle2, XCircle, Mail, Phone } from 'lucide-react';
import { toast } from "sonner";
import { getPublicContactLinks } from '../lib/publicContact';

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
  legal,
  showEcosystem,
  showOrdinance,
  showEffectivenessSummary = true,
  scrollRequest,
  selectedComponentId,
  selectionRevealRequest = 0,
  onComponentSelect,
  authenticatedDetails = false,
  colorMode,
}: {
  mpa: MPA;
  /** Public legal information. Only the public map passes it; the two legal sections need both this and `showOrdinance`. */
  legal?: PublicLegal;
  showEcosystem: boolean;
  showOrdinance: boolean;
  showEffectivenessSummary?: boolean;
  scrollRequest?: { target: 'permitted' | 'prohibited'; nonce: number } | null;
  selectedComponentId?: string | null;
  /** Bumped on every boundary click/tap on the map; re-opens and re-reveals the selected component's card. */
  selectionRevealRequest?: number;
  onComponentSelect?: (componentId: string) => void;
  authenticatedDetails?: boolean;
  /** The map's active colouring, so a component card's colour swatch appears only when it matches the polygons. */
  colorMode?: MapColorMode;
}) {
  const [meatAssessments, setMeatAssessments] = useState<PublicMeatAssessmentProjection[]>([]);
  const [incidentSummary, setIncidentSummary] = useState<PublicIncidentSummary | null>(null);
  const [incidentSummaryError, setIncidentSummaryError] = useState<string | null>(null);
  const [meatError, setMeatError] = useState<string | null>(null);
  useEffect(() => {
    if (!showEffectivenessSummary) return; // the projection feeds only the summary; callers that hide it (the authenticated map) load it once themselves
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
  }, [showEffectivenessSummary]);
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

  const displayLocation = mpa.barangay ? `${mpa.barangay}, Puerto Princesa` : "Puerto Princesa";
  const declaredAreaText = mpa.declaredAreaHa !== undefined ? `${formatArea(mpa.declaredAreaHa)} ha` : undefined;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-surface px-4 pb-8 text-fg">
      <Accordion type="multiple" value={accordionValue} onValueChange={setAccordionValue} className="w-full">
        <MpaBoundaryComponentsSection
          mpa={mpa}
          ordinances={[]}
          selectedComponentId={selectedComponentId}
          revealRequest={selectionRevealRequest}
          onComponentSelect={onComponentSelect}
          authenticatedDetails={authenticatedDetails}
          colorMode={colorMode}
        />
        <AccordionItem value="overview" className="border-line-strong">
          <AccordionTrigger className="text-fg hover:text-fg hover:no-underline">Overview</AccordionTrigger>
          <AccordionContent>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="rounded-md border border-line-strong bg-surface p-3"><span className="text-fg-muted">Location</span><p className="mt-1 font-medium text-fg">{displayLocation}</p></div>
              <div className="rounded-md border border-line-strong bg-surface p-3"><span className="text-fg-muted">{declaredAreaText ? "Declared legal area" : "Calculated map area"}</span><p className="mt-1 font-medium text-fg">{declaredAreaText || (Number.isFinite(mpa.area) ? `${formatArea(mpa.area)} ha` : "Unavailable")}</p>{declaredAreaText && <p className="mt-1 text-xs text-fg-muted">Calculated map area: {Number.isFinite(mpa.area) ? `${formatArea(mpa.area)} ha` : "Unavailable"}</p>}</div>
              <div className="rounded-md border border-line-strong bg-surface p-3"><span className="text-fg-muted">Whole-MPA classification</span><p className="mt-1 font-medium text-fg">{mpaClassificationDisplayLabel(mpa.type)}</p></div>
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
            return ecosystemRows.length > 0 ? <div className="grid grid-cols-3 gap-2 text-center text-xs">{ecosystemRows.map(([label, , value]) => <div key={label} className="rounded-md border border-line-strong bg-surface p-3"><b className="block text-base text-fg">{formatArea(value)} ha</b><span className="mt-1 block text-fg-muted">{label}</span></div>)}</div> : <p className="text-sm text-fg-muted">{authenticatedDetails ? "No ecosystem coverage data has been recorded." : "Ecosystem coverage is not published on this map."}</p>;
          })()}</AccordionContent>
        </AccordionItem>}
        {showOrdinance && legal && <AccordionItem value="legal" className="border-line-strong">
          <AccordionTrigger className="text-fg hover:text-fg hover:no-underline">Legal Basis</AccordionTrigger>
          <AccordionContent><PublicLegalBasis legal={legal} /></AccordionContent>
        </AccordionItem>}
        {showOrdinance && legal && (
          <AccordionItem value="activities-penalties" className="border-line-strong">
            <AccordionTrigger className="text-fg hover:text-fg hover:no-underline">Activities, Restrictions & Penalties</AccordionTrigger>
            <AccordionContent>
              <PublicOrdinanceRules legal={legal} selectedComponentId={selectedComponentId} permittedRef={permittedRef} prohibitedRef={prohibitedRef} />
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
  const [legendData, setLegendData] = useState<MapLegendData>(EMPTY_MAP_LEGEND_DATA);
  const [detailsScrollRequest, setDetailsScrollRequest] = useState<{ target: 'permitted' | 'prohibited'; nonce: number } | null>(null);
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
  // MOBILE-01 (D): a SHORT portrait phone screen, measured in the page's own rem (so the visitor's text size counts): under 34rem of height there
  // is no room for the full controls strip, the map with its controls and credit, and a useful half sheet. Then the strip condenses to one row
  // and the sheet puts the selected component's figures first. Normal phone sizes and text are unaffected (390x844 at 100% is 52rem).
  const [shortScreen, setShortScreen] = useState(false);
  useEffect(() => {
    if (!phone) { setShortScreen(false); return; }
    const update = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      // the layout viewport: an on-screen keyboard shrinks only the visual viewport, so typing a search never switches the layout
      const height = window.innerHeight;
      setShortScreen(height >= window.innerWidth && height < 34 * rem);
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [phone]);
  // The Legend's open state lives here so it survives the map's switch between its stacked and one-row control layouts. On a very short map
  // (one-row controls) opening it folds the half sheet away so the entries fit between the controls and the map credit; closing it brings the
  // sheet back to where it was.
  const [legendOpen, setLegendOpen] = useState(false);
  const [legendFoldedSheet, setLegendFoldedSheet] = useState(false);
  // The open Legend needs room for at least one entry (2rem) between its button and the map credit; the one-row layout always folds the sheet.
  const legendNeedsRoom = () => {
    if (document.querySelector('[data-map-tight]')) return true;
    const frame = document.querySelector<HTMLElement>('[data-map-frame]');
    const sheetRect = document.querySelector('[data-phone-sheet]')?.getBoundingClientRect();
    if (!frame || !sheetRect) return false;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const credit = parseFloat(getComputedStyle(frame).getPropertyValue('--spatial-attr-h')) || 0;
    // stacked: Fit all (0.75 + 2.75rem) + 0.75rem gap + the Legend button (2.75rem) + the clearance above the sheet (as in SpatialWorkspace)
    const room = sheetRect.top - frame.getBoundingClientRect().top - 7 * rem - Math.max(1.25 * rem, credit + 0.25 * rem);
    return room < 2 * rem;
  };
  const onLegendOpenChange = (open: boolean) => {
    setLegendOpen(open);
    if (!phone) return;
    if (open && sheet.position !== 'collapsed' && legendNeedsRoom()) {
      setLegendFoldedSheet(true);
      sheet.setPosition('collapsed');
    } else if (!open && legendFoldedSheet) {
      setLegendFoldedSheet(false);
      if (sheet.position === 'collapsed') sheet.setPosition('half');
    }
  };
  // the visitor reopening the sheet themselves (or leaving the phone layout) ends the fold: closing the Legend later leaves the sheet alone
  useEffect(() => { if (legendFoldedSheet && (sheet.position !== 'collapsed' || !phone)) setLegendFoldedSheet(false); }, [legendFoldedSheet, sheet.position, phone]);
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
  const showLegal = settings.publicMap.showMpaInformation && settings.publicMap.showOrdinanceInformation;
  const legal = usePublicOrdinance(showLegal && selectedMpa ? selectedMpa.id : null);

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

  // MOBILE-01: a component chosen on the map (or in the list) brings its row into view inside the summary, only if it is not already visible.
  // On a short screen its figures are drawn first instead (the lead): a row the visitor can already see stays put; otherwise the summary returns
  // to its top, where the lead is. Only the sheet's own body scrolls, never the page.
  useEffect(() => {
    if (!phone || !selectedComponentId) return;
    const frame = window.requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-phone-component-row="${CSS.escape(selectedComponentId)}"]`);
      if (!shortScreen) { row?.scrollIntoView({ block: 'nearest' }); return; }
      const body = document.querySelector<HTMLElement>('[data-phone-sheet] [data-phone-lead]')?.parentElement;
      if (!body) return;
      const box = body.getBoundingClientRect();
      const rowBox = row?.getBoundingClientRect();
      if (!rowBox || rowBox.top < box.top - 1 || rowBox.bottom > box.bottom + 1) body.scrollTop = 0;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [phone, shortScreen, selectedComponentId, selectionPulseToken]);

  // The letters on the map (a component whose name has no room keeps its letter) are explained right here, at the same zoom: letter, full official
  // name, tap to select and frame that component. Same letters as the details list.
  const phoneComponents = selectedMpa
    ? getMpaSpatialComponents(selectedMpa).filter((component) => !component.compatibility && component.status !== "retired")
    : [];
  // MOBILE-01: each component's OWN figures, as on the desktop cards: the server's PostGIS value for exactly the geometry drawn (never an
  // estimate, never the whole-MPA total) and its recorded declared value, omitted when none is recorded.
  const componentAreaText = (component: (typeof phoneComponents)[number]) => {
    const displayed = resolveDisplayedArea(component.geometry, component.gisArea, "saved");
    const calculated = displayed.kind === "calculated" ? `Calculated ${formatArea(displayed.areaHa)} ha` : "Calculated area not available";
    return component.declaredAreaHa !== undefined ? `${calculated} · Declared ${formatArea(component.declaredAreaHa)} ha` : calculated;
  };
  const componentTitle = (component: (typeof phoneComponents)[number]) =>
    component.name?.trim() || (component.componentType ? spatialComponentTypeLabel(component.componentType) : "") || "Unnamed boundary area";
  const selectedPhoneComponent = phoneComponents.find((component) => component.id === selectedComponentId);
  // MOBILE-01 (D): short screen only. The selected component's name and its OWN figures (same text as its row), above the action buttons.
  const phoneSummaryLead = shortScreen && selectedMpa && selectedPhoneComponent ? (
    <section aria-label="Selected component" data-phone-lead="" className="mx-3 mt-1 rounded-md border border-brand bg-selected px-2 py-1 text-sm">
      <p className="break-words text-fg"><span className="text-xs font-medium text-fg-secondary">Selected component: </span>{componentTitle(selectedPhoneComponent)}</p>
      <p className="break-words text-xs text-fg-secondary" data-phone-component-area="">{componentAreaText(selectedPhoneComponent)}</p>
    </section>
  ) : undefined;
  const phoneSummary = selectedMpa ? (
    <div className="space-y-2 p-3 text-sm">
      <p className="break-words text-base font-semibold leading-snug text-fg">{selectedMpa.name}</p>
      {selectedComponentName && !phoneSummaryLead && <p className="break-words text-fg"><span className="text-xs font-medium text-fg-secondary">Selected component: </span>{selectedComponentName}</p>}
      {phoneComponents.length >= 2 && (
        <div>
          <h3 className="mb-1 mt-1 text-xs font-medium text-fg-secondary">Boundary components ({phoneComponents.length}) · each component&apos;s own area</h3>
          <ul aria-label="Boundary components" className="divide-y divide-line rounded-md border border-line">
            {phoneComponents.map((component) => {
              const letter = componentLabelFromDisplayOrder(component.displayOrder);
              const name = componentTitle(component);
              const selected = selectedComponentId === component.id;
              return (
                <li key={component.id}>
                  <button
                    type="button"
                    aria-pressed={selected}
                    data-phone-component-row={component.id}
                    onClick={() => selectComponent(selectedMpa, component.id)}
                    className={`flex min-h-11 w-full items-start gap-2 px-2 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand ${selected ? 'bg-selected' : 'hover:bg-hover'}`}
                  >
                    <span aria-hidden="true" className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface-raised text-xs font-semibold text-fg">{letter}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm text-fg">{letter && <span className="sr-only">{`Component ${letter}: `}</span>}{name}</span>
                      <span className="block break-words text-xs text-fg-secondary" data-phone-component-area="">{componentAreaText(component)}</span>
                    </span>
                    <ComponentTypeMarker componentType={component.componentType} showSwatch={effectiveMode === 'component-type'} className="mt-1" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {phoneComponents.length === 1 && (
        <section aria-label="Boundary component" className="rounded-md border border-line px-2 py-1.5">
          <h3 className="text-xs font-medium text-fg-secondary">Boundary component</h3>
          <p className="flex items-start gap-2 text-fg">
            <span className="min-w-0 flex-1 break-words">{componentTitle(phoneComponents[0])}</span>
            <ComponentTypeMarker componentType={phoneComponents[0].componentType} showSwatch={effectiveMode === 'component-type'} className="mt-1" />
          </p>
          <p className="break-words text-xs text-fg-secondary" data-phone-component-area="">{componentAreaText(phoneComponents[0])}</p>
        </section>
      )}
      {/* MOBILE-01: the whole-MPA figures follow the components, in their own labelled block with the whole-MPA classification and location */}
      <section aria-label="Whole-MPA areas" data-phone-mpa-areas="" className="space-y-1 rounded-md border border-line px-2 py-1.5">
        <h3 className="text-xs font-medium text-fg-secondary">Whole MPA</h3>
        <p className="text-fg"><span className="text-xs font-medium text-fg-secondary">Calculated GIS area: </span>{Number.isFinite(selectedMpa.area) ? `${formatArea(selectedMpa.area)} ha` : "Not available"}</p>
        {selectedMpa.declaredAreaHa !== undefined && <p className="text-fg"><span className="text-xs font-medium text-fg-secondary">Declared legal area: </span>{formatArea(selectedMpa.declaredAreaHa)} ha</p>}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <Badge variant="outline" className="max-w-full whitespace-normal text-left" data-mpa-classification={selectedMpa.type}><span className="sr-only">Whole-MPA classification: </span>{mpaClassificationDisplayLabel(selectedMpa.type)}</Badge>
          <span className="text-fg-secondary">{mpaLocationLabel(selectedMpa)}</span>
        </div>
      </section>
      {/* large text: the label wraps instead of running past the sheet's edge */}
      <Button type="button" variant="secondary" size="sm" className="h-auto min-h-11 max-w-full whitespace-normal py-2 text-left leading-tight" onClick={refocusSelection}>
        <LocateFixed aria-hidden="true" />{selectedComponentId ? "Zoom to component" : "Zoom to MPA"}
      </Button>
    </div>
  ) : null;

  // The list is drawn in up to two places on tablets (the peek panel and the hidden wide-screen aside), so each copy's search field gets its own id.
  const renderMpaList = (placement: "panel" | "aside" | "sheet") => {
    const searchId = placement === "panel" ? "public-map-search-panel" : "public-map-search";
    return (
  <div>
    {!phone && <MapSearchField id={searchId} label="Search public MPAs" value={query} onChange={setQuery} />}
    <MpaListPanel
      mpas={matches}
      selectedId={selectedMpa?.id ?? null}
      loading={publicMpasLoading}
      loadingLabel="Loading public MPAs…"
      emptyMessage={query.trim() ? "No public MPAs match that search." : "No active MPAs are published on the map yet."}
      onSelect={phone ? selectPhoneMpaFromList : selectMpa}
      colorMode={effectiveMode}
      effectivenessFor={effectivenessFor}
    />
  </div>
    );
  };

  const detailPanel = selectedMpa && settings.publicMap.showMpaInformation ? (
    <div className="divide-y divide-line">
      <SelectedMpaHeader
        mpa={selectedMpa}
        // On the phone this panel sits in the full-details dialog, which already has its own close X and hides the map: a "zoom" here would
        // move the map behind the dialog (it looked like it did nothing) and a second X would clear the selection. The phone summary has Zoom
        // to MPA and Exit selection instead.
        actions={phone ? undefined : (
          <>
            <Button type="button" variant="secondary" size="icon" onClick={refocusSelection} aria-label={selectedComponentId ? "Zoom to selected boundary component" : "Zoom to selected MPA"}><LocateFixed aria-hidden="true" /></Button>
            <Button type="button" variant="ghost" size="icon" onClick={dismissSelection} aria-label="Dismiss selected MPA"><X aria-hidden="true" /></Button>
          </>
        )}
      >
        {settings.publicMap.showOrdinanceInformation && <p className="text-xs text-fg-secondary">Ordinance: {publicOrdinanceLabel(legal)}</p>}
        {settings.publicMap.showOrdinanceInformation && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Ordinance quick actions for selected MPA">
            <Button type="button" variant="secondary" size="sm" className="min-h-9 pointer-coarse:min-h-11" onClick={() => jumpToOrdinanceSection('permitted')} aria-label={`Do's: view allowed activities for ${selectedMpa.name}`}><CheckCircle2 className="text-success" aria-hidden="true" />Do&apos;s</Button>
            <Button type="button" variant="secondary" size="sm" className="min-h-9 pointer-coarse:min-h-11" onClick={() => jumpToOrdinanceSection('prohibited')} aria-label={`Don'ts: view prohibited activities for ${selectedMpa.name}`}><XCircle className="text-danger" aria-hidden="true" />Don&apos;ts</Button>
          </div>
        )}
      </SelectedMpaHeader>
      <PublicMpaDetails
        mpa={selectedMpa}
        legal={legal}
        showEcosystem={settings.publicMap.showEcosystemLayer}
        showOrdinance={settings.publicMap.showOrdinanceInformation}
        scrollRequest={detailsScrollRequest}
        selectedComponentId={selectedComponentId}
        selectionRevealRequest={mapSelectionRequest}
        onComponentSelect={(componentId) => selectComponent(selectedMpa, componentId)}
        colorMode={effectiveMode}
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
        // MOBILE-01 D: on a constrained phone screen the header scrolls away with the page (Public Map only; every other page keeps it pinned)
        sticky={!shortScreen}
        signedIn={isAuthenticated}
        trailing={(
          <>
            <Button type="button" variant="secondary" size="sm" className="gap-2 pointer-coarse:min-h-11 pointer-coarse:min-w-11" aria-expanded={contactOpen} onClick={() => setContactOpen(true)}>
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
              condensed={shortScreen}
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
            <Button type="button" variant="secondary" aria-label="Fit all public MPAs" disabled={publishedMpas.length === 0} data-glass-map-control={phone ? "" : undefined} className={phone ? "min-h-11 min-w-11 text-fg shadow-none" : "shadow-[var(--shadow-2)]"} onClick={requestFitAll}>
              <LocateFixed aria-hidden="true" /><span className="in-data-[map-tight]:sr-only">Fit all</span>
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
                  Management effectiveness results unavailable: {effectiveness.error}. The map keeps its previous colours; choose Management Effectiveness again to retry.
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
              attributionPrefix={!shortScreen}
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
              colorMode={effectiveMode}
              onLegendDataChange={setLegendData}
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
            <MapLegend showRecorded={false} showClassification colorMode={effectiveMode} showComponentTypes legendData={legendData} glassWhenClosed={phone} open={legendOpen} onOpenChange={onLegendOpenChange} className={phone ? 'max-w-[min(15rem,calc(100vw-2.75rem))]' : undefined} />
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
              summaryLead={phoneSummaryLead}
              summaryKey={selectedMpa?.id}
              details={detailPanel}
              detailsTitle="Selected MPA"
            />
          ) : undefined}
          holdTightMapControls={phone && legendOpen && legendFoldedSheet}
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
