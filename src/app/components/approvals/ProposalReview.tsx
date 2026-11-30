import type { MpaCoordinateSource } from "../../data/mockData";
import { spatialComponentTypeLabel } from "../../lib/spatialComponentTypes";
import { UnresolvedSpatialSource } from "../UnresolvedSpatialSource";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import L from "leaflet";
import type { GeoJsonObject } from "geojson";
import "leaflet/dist/leaflet.css";
import type { ApprovalRequestDetail } from "../../api/approvals.ts";
import { getOrdinance, type OrdinanceDetail } from "../../api/ordinances.ts";
import {
  expectedLegalOutcome,
  isLegalLifecycleAction,
  legalLifecycleNoun,
  reviewLegalLayer,
  type LegalLifecycleAction,
} from "../../lib/ordinanceLegalLifecycle.ts";
import { legalEffectLines, mpaStandingLabel, mpaStandingSummary, scheduledEffectLines } from "../../lib/ordinanceLegalEffect.ts";
import { LegalEffectBadge } from "../OrdinanceLegalStandingPanel";
import { getCurrentBoundary, listMpaComponents } from "../../api/spatial.ts";
import { useMpa } from "../../contexts/MpaContext";
import {
  asRecord,
  formatValue,
  mayHideFromPublicMap,
  reviewComponentCreate,
  reviewComponentUpdate,
  reviewMpaCreate,
  reviewMpaUpdate,
  reviewOrdinanceCorrection,
  reviewOrdinanceCreate,
  type DeclaredAreaSource,
  type FieldChange,
  type ItemChange,
} from "../../lib/approvalReview.ts";
import { ActivityIconReference } from "../ActivityIconLabel";
import { InlineAlert } from "../ds/InlineAlert";
import { Badge } from "../ui/badge";

// --- Shared pieces ---------------------------------------------------------------------------------------------------

export function ReviewSection({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="space-y-2 rounded-md border border-line p-3" aria-label={title}>
      <h4 className="text-sm font-semibold text-fg">{title}</h4>
      {description && <p className="text-xs text-fg-secondary">{description}</p>}
      {children}
    </section>
  );
}

/** Current-versus-proposed rows as cards (no wide table, so phones never scroll sideways). Changed rows are marked in text and colour. */
export function ChangeList({ rows, emptyText = "No field changes were proposed." }: { rows: FieldChange[]; emptyText?: string }) {
  if (rows.length === 0) return <p className="text-sm text-fg-secondary">{emptyText}</p>;
  const changed = rows.filter((row) => row.changed).length;
  return (
    <>
      <p className="text-xs text-fg-secondary">{changed} of {rows.length} proposed field{rows.length === 1 ? "" : "s"} differ from the current record.</p>
      <ul className="space-y-2" aria-label="Proposed field changes">
        {rows.map((row) => (
          <li
            key={row.field}
            data-changed={row.changed ? "true" : "false"}
            // Changed rows get a thick accent edge and a text badge (not a tinted background, which would lower text contrast).
            className={`rounded-md border p-2 text-sm ${row.changed ? "border-warning-line border-l-4" : "border-line"}`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-fg">{row.label}</span>
              {row.changed ? <Badge variant="warning">Changed</Badge> : <Badge variant="muted">Unchanged</Badge>}
            </div>
            <dl className="mt-1 grid gap-2 sm:grid-cols-2">
              <div className="min-w-0"><dt className="text-xs text-fg-secondary">Current</dt><dd className="whitespace-pre-wrap break-words text-fg-secondary">{row.icon ? <ActivityIconReference iconKey={row.icon.current} /> : row.current}</dd></div>
              <div className="min-w-0"><dt className="text-xs text-fg-secondary">Proposed</dt><dd className="whitespace-pre-wrap break-words font-medium text-fg">{row.icon ? <ActivityIconReference iconKey={row.icon.proposed} /> : row.proposed}</dd></div>
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

function ItemChanges({ items, label }: { items: ItemChange[]; label: string }) {
  if (items.length === 0) return null;
  return (
    <ReviewSection title={label}>
      {items.map((item) => (
        <div key={item.key} className="space-y-1">
          <p className="text-sm font-medium text-fg">{item.title}</p>
          {item.missing && <InlineAlert tone="warning"><p>This item is not in the current record; the backend will refuse the correction.</p></InlineAlert>}
          <ChangeList rows={item.changes} />
        </div>
      ))}
    </ReviewSection>
  );
}

function KeyValues({ rows }: { rows: Array<{ label: string; value: string }> }) {
  return (
    <dl className="grid gap-2 text-sm sm:grid-cols-2">
      {rows.map((row) => (
        <div key={row.label} className="min-w-0"><dt className="text-xs text-fg-muted">{row.label}</dt><dd className="whitespace-pre-wrap break-words text-fg">{row.value}</dd></div>
      ))}
    </dl>
  );
}

function AreaSource({ source }: { source: DeclaredAreaSource }) {
  return (
    <ReviewSection title="Declared legal area source" description="Required because the proposal changes the declared legal area. The backend re-checks a linked ordinance at approval.">
      <KeyValues rows={[{ label: "Justification", value: formatValue(source.justification) }]} />
      {source.sourceOrdinanceId && <p className="text-sm text-fg">Linked source ordinance: <span className="break-all">{source.sourceOrdinanceId}</span></p>}
      {source.sourceReference && (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2"><span className="text-sm text-fg">Written reference</span><Badge variant="warning">Unverified</Badge></div>
          <p className="whitespace-pre-wrap break-words text-sm text-fg-secondary">{source.sourceReference}</p>
          <p className="text-xs text-fg-muted">Approval records this citation as unverified provenance; it does not verify it.</p>
        </div>
      )}
    </ReviewSection>
  );
}

// --- Boundary comparison map ----------------------------------------------------------------------------------------

export interface BoundaryLayer {
  key: string;
  label: string;
  geometry: unknown;
  /** current: published geometry; proposed: unpublished; context: e.g. the new parent's boundary. */
  variant: "current" | "proposed" | "context";
}

const LAYER_STYLE: Record<BoundaryLayer["variant"], { token: string; dashArray?: string; fillOpacity: number; weight: number }> = {
  current: { token: "--info", fillOpacity: 0.12, weight: 2 },
  proposed: { token: "--warning", dashArray: "7 5", fillOpacity: 0.22, weight: 3 },
  context: { token: "--brand-text", dashArray: "2 6", fillOpacity: 0.05, weight: 2 },
};

function renderable(geometry: unknown): boolean {
  const record = asRecord(geometry);
  return (record.type === "MultiPolygon" || record.type === "Polygon") && Array.isArray(record.coordinates) && record.coordinates.length > 0;
}

export function BoundaryComparisonMap({ title, layers, note, loading = false }: { title: string; layers: BoundaryLayer[]; note?: string; loading?: boolean }) {
  const mapElement = useRef<HTMLDivElement>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  // Key on the layer content, not the array identity, so the map is rebuilt only when the geometry actually changes.
  const layerKey = JSON.stringify(layers.map((layer) => [layer.key, layer.variant, renderable(layer.geometry) ? layer.geometry : null]));
  const drawable = useMemo(() => layers.filter((layer) => renderable(layer.geometry)), [layerKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // The container is always mounted, so geometry that arrives later (current boundaries load asynchronously) still renders.
    if (!mapElement.current) return;
    if (drawable.length === 0) {
      setMapError(loading ? null : "No boundary geometry is available to preview.");
      return;
    }
    setMapError(null);
    const map = L.map(mapElement.current, {
      attributionControl: false, zoomControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false,
    });
    const styles = getComputedStyle(document.documentElement);
    let bounds: L.LatLngBounds | null = null;
    try {
      for (const layer of drawable) {
        const spec = LAYER_STYLE[layer.variant];
        // Leaflet writes colours into SVG attributes, where var() does not resolve, so read the semantic token's value.
        const color = styles.getPropertyValue(spec.token).trim() || "currentColor";
        const shape = L.geoJSON(layer.geometry as GeoJsonObject, {
          style: { color, fillColor: color, fillOpacity: spec.fillOpacity, weight: spec.weight, dashArray: spec.dashArray },
        }).addTo(map);
        const layerBounds = shape.getBounds();
        if (layerBounds.isValid()) bounds = bounds ? bounds.extend(layerBounds) : layerBounds;
      }
    } catch {
      map.remove();
      setMapError("The boundary geometry could not be previewed.");
      return;
    }
    if (!bounds?.isValid()) {
      map.remove();
      setMapError("The boundary has no renderable polygon coordinates.");
      return;
    }
    const finalBounds = bounds;
    const frame = window.requestAnimationFrame(() => {
      map.invalidateSize();
      map.fitBounds(finalBounds.pad(0.15));
    });
    setMapError(null);
    return () => {
      window.cancelAnimationFrame(frame);
      map.remove();
    };
  }, [drawable, loading]);

  const showMap = drawable.length > 0 && !mapError;
  return (
    <section className="space-y-2" aria-label={title}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-semibold text-fg">{title}</h4>
        <span className="text-xs text-fg-muted">Read-only review preview</span>
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-secondary" aria-label="Map legend">
        {layers.map((layer) => (
          <li key={layer.key} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-0 w-5 border-t-2"
              style={{ borderColor: `var(${LAYER_STYLE[layer.variant].token})`, borderTopStyle: layer.variant === "current" ? "solid" : layer.variant === "proposed" ? "dashed" : "dotted" }}
            />
            {layer.label}{renderable(layer.geometry) ? "" : " (not available)"}
          </li>
        ))}
      </ul>
      {note && <p className="text-xs text-fg-secondary">{note}</p>}
      {loading && drawable.length === 0 && <p className="text-xs text-fg-secondary" role="status">Loading boundaries…</p>}
      {mapError && <InlineAlert tone="warning" role="status"><p>{mapError}</p></InlineAlert>}
      <div
        ref={mapElement}
        data-testid="boundary-comparison-map"
        hidden={!showMap}
        className="h-56 w-full rounded-md border border-line bg-surface-raised"
      />
    </section>
  );
}

/** Current boundaries for the given components (missing ones resolve to null; 404 means no current boundary). */
function useCurrentBoundaries(componentIds: Array<string | null | undefined>) {
  const key = [...new Set(componentIds.filter((id): id is string => Boolean(id)))].join("|");
  const ids = useMemo(() => (key ? key.split("|") : []), [key]);
  const [geometries, setGeometries] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (ids.length === 0) return;
    const controller = new AbortController();
    setLoading(true);
    void Promise.all(ids.map(async (id) => {
      try {
        const boundary = await getCurrentBoundary(id, controller.signal);
        return [id, boundary.geometry] as const;
      } catch {
        return [id, null] as const;
      }
    })).then((entries) => {
      if (!controller.signal.aborted) {
        setGeometries(Object.fromEntries(entries));
        setLoading(false);
      }
    });
    return () => controller.abort();
  }, [ids]);
  return { geometries, loading };
}

function useComponentNames(mpaId: string | null) {
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!mpaId) return;
    const controller = new AbortController();
    void listMpaComponents(mpaId, { signal: controller.signal })
      .then((rows) => { if (!controller.signal.aborted) setNames(Object.fromEntries(rows.map((row) => [row.component_id, row.name]))); })
      .catch(() => { /* names fall back to IDs */ });
    return () => controller.abort();
  }, [mpaId]);
  return (id: string) => names[id];
}

function useMpaNames() {
  const { allMpas } = useMpa();
  return useMemo(() => {
    const names = new Map(allMpas.map((mpa) => [mpa.id, mpa.name]));
    return (id: string) => names.get(id);
  }, [allMpas]);
}

// --- Visibility advisory ---------------------------------------------------------------------------------------------

function VisibilityAdvisory({ request }: { request: ApprovalRequestDetail }) {
  if (request.status !== "pending" || !mayHideFromPublicMap(request)) return null;
  return (
    <InlineAlert tone="warning" role="status">
      <p className="font-semibold">Public map impact</p>
      <p>
        {request.action === "retire"
          ? <>Approving this may remove {request.targetMpaName || "the MPA"} from the public map if this is its last active top-level component, because the MPA would no longer have an active top-level component with a published boundary.</>
          : <>Approving this may remove {request.targetMpaName || "the MPA"} from the public map until the affected component has a published boundary.</>}
        {" "}The backend checks this at approval; if it applies, you will be asked to confirm that MPA explicitly.
      </p>
    </InlineAlert>
  );
}

// --- Operation reviews -------------------------------------------------------------------------------------------------

function MpaUpdateReviewPanel({ request }: { request: ApprovalRequestDetail }) {
  const review = reviewMpaUpdate(request.previousSnapshot, request.proposedPayload);
  return (
    <>
      <ReviewSection title="MPA details: current versus proposed"><ChangeList rows={review.changes} /></ReviewSection>
      {review.areaSource && <AreaSource source={review.areaSource} />}
    </>
  );
}

function ComponentCreateReviewPanel({ request }: { request: ApprovalRequestDetail }) {
  const names = useComponentNames(request.targetMpaId);
  const review = reviewComponentCreate(request.previousSnapshot, request.proposedPayload, names);
  const parentId = typeof asRecord(request.proposedPayload).parent_component_id === "string" ? String(asRecord(request.proposedPayload).parent_component_id) : null;
  const { geometries, loading } = useCurrentBoundaries([parentId]);
  return (
    <>
      <VisibilityAdvisory request={request} />
      <ReviewSection title="Proposed component" description={`New component in ${request.targetMpaName || "the MPA"}. Its geometry is added later as a boundary draft.`}>
        <KeyValues rows={review.rows} />
        {review.parentStatus && <p className="text-xs text-fg-secondary">Parent status at submission: {review.parentStatus}</p>}
      </ReviewSection>
      {parentId && (
        <BoundaryComparisonMap
          title="Parent component boundary"
          layers={[{ key: "parent", label: "Parent's current boundary", geometry: geometries[parentId] ?? null, variant: "context" }]}
          loading={loading}
          note="The new component has no geometry yet; a later boundary draft must lie within this boundary."
        />
      )}
    </>
  );
}

function ComponentUpdateReviewPanel({ request }: { request: ApprovalRequestDetail }) {
  const names = useComponentNames(request.targetMpaId);
  const review = reviewComponentUpdate(request.previousSnapshot, request.proposedPayload, names);
  const newParent = asRecord(request.proposedPayload).parent_component_id;
  const newParentId = review.parentChanged && typeof newParent === "string" ? newParent : null;
  const { geometries, loading } = useCurrentBoundaries([request.targetSpatialComponentId, newParentId]);
  return (
    <>
      <VisibilityAdvisory request={request} />
      <ReviewSection title="Component: current versus proposed" description={`Component status at submission: ${review.status}.`}>
        <ChangeList rows={review.changes} />
      </ReviewSection>
      {review.parentChanged && request.targetSpatialComponentId && (
        <BoundaryComparisonMap
          title="Parent change: spatial context"
          layers={[
            { key: "component", label: "Component's current boundary", geometry: geometries[request.targetSpatialComponentId] ?? null, variant: "current" },
            ...(newParentId ? [{ key: "parent", label: "New parent's current boundary", geometry: geometries[newParentId] ?? null, variant: "context" as const }] : []),
          ]}
          note="The backend re-checks that the component lies within its new parent at approval when both boundaries exist."
          loading={loading}
        />
      )}
    </>
  );
}

function MpaCreateReviewPanel({ request }: { request: ApprovalRequestDetail }) {
  const review = reviewMpaCreate(request.proposedPayload);
  const layers: BoundaryLayer[] = review.components.map((component) => ({
    key: component.key,
    label: `${component.name} (proposed draft)`,
    geometry: component.geometry,
    variant: "proposed",
  }));
  return (
    <>
      <ReviewSection title="Proposed MPA">
        <KeyValues rows={review.mpa} />
        {review.distinctMpaConfirmed && <p className="text-xs text-warning">The requester confirmed this is distinct from an existing MPA with the same name.</p>}
      </ReviewSection>
      <ReviewSection
        title={review.ordinance.mode === "existing" ? "Ordinance: link existing record" : "Ordinance: create new record"}
        description={review.ordinance.mode === "existing"
          ? `Links existing ordinance ${review.ordinance.existingOrdinanceId}; the backend re-checks it is still eligible.`
          : "Creates a new ordinance and makes it the MPA's primary ordinance."}
      >
        <KeyValues rows={review.ordinance.rows} />
        {review.ordinance.distinctInstrumentConfirmed && <p className="text-xs text-warning">The requester confirmed a legally distinct instrument with a reused number.</p>}
        {review.dates.length > 0 && <p className="text-sm text-fg-secondary">{review.dates.join(" · ")}</p>}
        {review.rules.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm text-fg">{review.rules.map((rule, index) => <li key={`${index}-${rule}`}>{rule}{review.ruleIcons[index] && <> · <ActivityIconReference iconKey={review.ruleIcons[index]} /></>}</li>)}</ul>}
      </ReviewSection>
      <ReviewSection title="Component hierarchy" description="Proposed geometry becomes unpublished boundary drafts owned by the requester; publishing needs a separate boundary approval.">
        <ul className="space-y-1 text-sm" aria-label="Proposed components">
          {review.components.map((component) => (
            <li key={component.key} style={{ paddingInlineStart: `${component.depth * 1.25}rem` }} className="text-fg">
              {component.depth > 0 && <span aria-hidden="true" className="text-fg-muted">↳ </span>}
              {component.name} <span className="text-fg-secondary">({spatialComponentTypeLabel(component.type)}{component.declaredAreaHa ? `, declared ${component.declaredAreaHa} ha` : ""})</span>
              {component.geometry ? <Badge variant="warning" className="ml-2">Draft geometry</Badge> : <Badge variant="muted" className="ml-2">No geometry</Badge>}
              {component.coordinateSource && (
                <div className="mt-1.5 max-w-prose"><UnresolvedSpatialSource source={component.coordinateSource as unknown as MpaCoordinateSource} hasGeometry={Boolean(component.geometry)} /></div>
              )}
            </li>
          ))}
        </ul>
      </ReviewSection>
      {layers.some((layer) => renderable(layer.geometry)) && (
        <BoundaryComparisonMap
          title="Proposed component geometry"
          layers={layers}
          note="Unpublished: approval saves these as drafts, not as current or verified boundaries."
        />
      )}
      <ReviewSection title="Baseline ecosystems" description="Saved as unverified baseline records.">
        {review.ecosystems.length > 0
          ? <ul className="list-disc space-y-1 pl-5 text-sm text-fg">{review.ecosystems.map((row) => <li key={row}>{row}</li>)}</ul>
          : <p className="text-sm text-fg-secondary">None proposed.</p>}
      </ReviewSection>
    </>
  );
}

function OrdinanceCreateReviewPanel({ request }: { request: ApprovalRequestDetail }) {
  const mpaNames = useMpaNames();
  const review = reviewOrdinanceCreate(request.proposedPayload, mpaNames);
  return (
    <>
      <ReviewSection title="Proposed ordinance">
        <KeyValues rows={review.metadata} />
        {review.distinctInstrumentConfirmed && <p className="text-xs text-warning">The requester confirmed a legally distinct instrument that reuses an active ordinance number.</p>}
        {review.dates.length > 0 && <p className="text-sm text-fg-secondary">{review.dates.join(" · ")}</p>}
      </ReviewSection>
      <ReviewSection title="MPA associations">
        {review.associations.length > 0
          ? <ul className="list-disc space-y-1 pl-5 text-sm text-fg">{review.associations.map((row) => <li key={row}>{row}</li>)}</ul>
          : <p className="text-sm text-fg-secondary">No MPA associations proposed.</p>}
      </ReviewSection>
      {review.sections.length > 0 && (
        <ReviewSection title="Sections">
          <ul className="space-y-2 text-sm">
            {review.sections.map((section) => (
              <li key={section.key}><p className="font-medium text-fg">{section.label}{section.title ? `: ${section.title}` : ""}</p><p className="whitespace-pre-wrap break-words text-fg-secondary">{section.content}</p></li>
            ))}
          </ul>
        </ReviewSection>
      )}
      {review.rules.length > 0 && (
        <ReviewSection title="Rules">
          <ul className="space-y-2 text-sm">
            {review.rules.map((rule) => (
              <li key={rule.key}><p className="font-medium text-fg">{rule.label} <Badge variant="neutral">{rule.type}</Badge></p><p className="text-fg-secondary">{rule.description} · {rule.scope}{rule.section ? ` · section ${rule.section}` : ""}</p>{rule.iconKey && <p className="mt-1 text-fg-secondary"><ActivityIconReference iconKey={rule.iconKey} /></p>}</li>
            ))}
          </ul>
        </ReviewSection>
      )}
    </>
  );
}

function OrdinanceCorrectionReviewPanel({ request }: { request: ApprovalRequestDetail }) {
  const mpaNames = useMpaNames();
  const review = reviewOrdinanceCorrection(request.previousSnapshot, request.proposedPayload, mpaNames);
  return (
    <>
      <ReviewSection title="Correction justification and source">
        <KeyValues rows={[{ label: "Correction reason", value: formatValue(review.reason) }]} />
        {review.sourceDocument && (
          <p className="text-sm text-fg">Source document: {review.sourceDocument.label} <Badge variant={review.sourceDocument.verification === "verified" ? "success" : "warning"}>{review.sourceDocument.verification}</Badge></p>
        )}
        {review.sourceReference && (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2"><span className="text-sm text-fg">Written source reference</span><Badge variant="warning">Unverified</Badge></div>
            <p className="whitespace-pre-wrap break-words text-sm text-fg-secondary">{review.sourceReference}</p>
          </div>
        )}
      </ReviewSection>
      {review.metadata.length > 0 && <ReviewSection title="Ordinance details: current versus proposed"><ChangeList rows={review.metadata} /></ReviewSection>}
      <ItemChanges items={review.rules} label="Rule corrections" />
      <ItemChanges items={review.sections} label="Section corrections" />
      {review.associations.length > 0 && (
        <ReviewSection title="MPA association changes" description={`Currently linked: ${review.currentLinks.join("; ") || "none"}.`}>
          <ul className="list-disc space-y-1 pl-5 text-sm text-fg">{review.associations.map((item) => <li key={item.key}>{item.summary}</li>)}</ul>
        </ReviewSection>
      )}
      {review.relationships.length > 0 && (
        <ReviewSection title="Existing legal relationships" description="Shown for context; a correction does not change them.">
          <ul className="list-disc space-y-1 pl-5 text-sm text-fg">{review.relationships.map((row) => <li key={row}>{row}</li>)}</ul>
        </ReviewSection>
      )}
    </>
  );
}

// --- Ordinance legal lifecycle (amend / replace / repeal) ------------------------------------------------------------------

type LiveTarget = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; detail: OrdinanceDetail };

function useLiveTargetOrdinance(ordinanceId: string | null): LiveTarget {
  const [live, setLive] = useState<LiveTarget>({ status: "loading" });
  useEffect(() => {
    if (!ordinanceId) { setLive({ status: "error", message: "The proposal has no target ordinance." }); return undefined; }
    const controller = new AbortController();
    setLive({ status: "loading" });
    getOrdinance(ordinanceId, controller.signal)
      .then((detail) => { if (!controller.signal.aborted) setLive({ status: "ready", detail }); })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLive({ status: "error", message: error instanceof Error ? error.message : "The current record could not be loaded." });
      });
    return () => controller.abort();
  }, [ordinanceId]);
  return live;
}

const localToday = () => new Date().toLocaleDateString("en-CA");

function LegalLayerReviewPanel({ request }: { request: ApprovalRequestDetail }) {
  const action = request.action as LegalLifecycleAction;
  const mpaNames = useMpaNames();
  const review = reviewLegalLayer(action, request.previousSnapshot, request.proposedPayload, mpaNames);
  const live = useLiveTargetOrdinance(request.targetOrdinanceId);
  const noun = legalLifecycleNoun(action);
  const targetNumber = review.target.find((row) => row.label === "Ordinance number")?.value ?? request.targetOrdinanceNumber ?? "the target";
  const newNumber = review.instrument.find((row) => row.label === "Ordinance number")?.value ?? "the new instrument";
  const outcome = live.status === "ready"
    ? expectedLegalOutcome({
      action,
      effectiveDate: review.effectiveDate,
      today: localToday(),
      targetNumber,
      newNumber,
      standing: live.detail.mpaLegalStanding,
      newMpaIds: review.associations.map((row) => row.id),
      legalEffect: live.detail.legalEffect,
    })
    : null;
  const pending = request.status === "pending";
  const scheduled = outcome?.scheduled ?? false;
  return (
    <>
      <ReviewSection title={`Operation: ${noun}`} description="A Staff proposal. Nothing is official until an Admin approves it, and the backend re-checks every rule at approval.">
        <p className="flex flex-wrap items-center gap-2 text-sm text-fg" data-testid="legal-operation">
          <Badge variant={action === "repeal" ? "danger" : action === "replace" ? "muted" : "warning"}>{noun[0].toUpperCase()}{noun.slice(1)}</Badge>
          <span>Ordinance <span className="font-medium">{targetNumber}</span> would be {action === "amend" ? "amended" : action === "replace" ? "replaced" : "repealed"} by the new instrument <span className="font-medium">{newNumber}</span>.</span>
        </p>
        <KeyValues rows={[
          { label: "Legal relationship effective date", value: formatValue(review.effectiveDate) },
          ...(review.relationshipNote ? [{ label: "Relationship note", value: review.relationshipNote }] : []),
        ]} />
        {scheduled && <p data-testid="legal-scheduled"><Badge variant="info">Scheduled</Badge> <span className="text-sm text-fg-secondary">Takes effect on {review.effectiveDate}; until then nothing changes in the legal standing.</span></p>}
      </ReviewSection>

      <ReviewSection title="Supporting citation supplied by Staff" description="Written reference only. It is not independently verified legal evidence.">
        {review.citation ? (
          <div className="space-y-1" data-testid="legal-evidence">
            <div className="flex flex-wrap items-center gap-2"><span className="text-sm text-fg">Written legal citation</span><Badge variant="warning">Unverified</Badge></div>
            <p className="whitespace-pre-wrap break-words text-sm text-fg-secondary">{review.citation}</p>
          </div>
        ) : <InlineAlert tone="warning"><p>This proposal carries no written citation; the backend will refuse it.</p></InlineAlert>}
        <p className="text-xs text-fg-muted" data-testid="legal-no-verification-note">
          Approval records this citation on the legal relationship as unverified. It does not verify the citation, any supporting document, or the legal relationship; verification is a separate step.
        </p>
      </ReviewSection>

      <ReviewSection title="Target ordinance" description="As recorded when the proposal was submitted.">
        <KeyValues rows={review.target} />
      </ReviewSection>

      <ReviewSection title="Current legal standing" description="Read now from the official record; it may differ from the submission snapshot.">
        {live.status === "loading" && <p className="text-sm text-fg-secondary" role="status">Loading the current legal standing…</p>}
        {live.status === "error" && <InlineAlert tone="warning" role="alert"><p>The current legal standing could not be loaded: {live.message}. The backend still re-checks the proposal at approval.</p></InlineAlert>}
        {live.status === "ready" && (
          <div className="space-y-2" data-testid="legal-current-standing">
            {live.detail.legalEffect && (
              <div className="space-y-1">
                <LegalEffectBadge effect={live.detail.legalEffect} />
                <ul className="list-inside list-disc text-sm text-fg-secondary">{legalEffectLines(live.detail.legalEffect).map((line) => <li key={line}>{line}</li>)}</ul>
                {scheduledEffectLines(live.detail.legalEffect).length > 0 && (
                  <ul className="list-inside list-disc text-sm text-fg-secondary">{scheduledEffectLines(live.detail.legalEffect).map((line) => <li key={line}>{line}</li>)}</ul>
                )}
              </div>
            )}
            {live.detail.mpaLegalStanding.length > 0 ? (
              <ul className="space-y-1 text-sm">
                {live.detail.mpaLegalStanding.map((row) => (
                  <li key={row.mpaId} className="text-fg-secondary"><span className="font-medium text-fg">{row.mpaName}</span> · {mpaStandingLabel(row.state)}<span className="block">{mpaStandingSummary(row)}</span></li>
                ))}
              </ul>
            ) : <p className="text-sm text-fg-secondary">No MPA is linked to this ordinance, so it has no MPA standing.</p>}
          </div>
        )}
      </ReviewSection>

      <ReviewSection title="Proposed new legal instrument">
        <KeyValues rows={review.instrument} />
        {review.confirmDistinct && <p className="text-xs text-warning">The requester confirmed a legally distinct instrument that reuses an active ordinance number.</p>}
        {review.dates.length > 0 && <p className="text-sm text-fg-secondary">{review.dates.join(" · ")}</p>}
        <h5 className="text-xs font-semibold text-fg-secondary">MPA associations</h5>
        {review.associations.length > 0
          ? <ul className="list-disc space-y-1 pl-5 text-sm text-fg" data-testid="legal-proposed-mpas">{review.associations.map((row) => <li key={row.id}>{row.label}</li>)}</ul>
          : <p className="text-sm text-fg-secondary">No MPA associations proposed.</p>}
        {review.sections.length > 0 && <ul className="space-y-1 text-sm">{review.sections.map((section) => <li key={section.key}><span className="font-medium text-fg">{section.label}</span> <span className="text-fg-secondary">{section.content}</span></li>)}</ul>}
        {review.rules.length > 0 && <ul className="space-y-1 text-sm">{review.rules.map((rule) => <li key={rule.key}><span className="font-medium text-fg">{rule.label}</span> <Badge variant="neutral">{rule.type}</Badge> <span className="text-fg-secondary">{rule.description}</span>{rule.iconKey && <> <ActivityIconReference iconKey={rule.iconKey} /></>}</li>)}</ul>}
      </ReviewSection>

      {pending && outcome && (
        <ReviewSection title="Expected result if approved" description="A projection from the current record, shown MPA by MPA. The backend also refuses outcomes that would leave the legal state ambiguous.">
          <p className="text-sm text-fg" data-testid="legal-expected-summary">{outcome.summary}</p>
          <p className="text-sm text-fg-secondary" data-testid="legal-scope-summary">
            Affected MPAs: <span className="font-medium text-fg">{outcome.affectedMpas.length > 0 ? outcome.affectedMpas.join(", ") : "none"}</span>.
            {outcome.unaffectedMpas.length > 0 && <> Linked to the target but not to the new instrument (their legal standing does not change): <span className="font-medium text-fg">{outcome.unaffectedMpas.join(", ")}</span>.</>}
          </p>
          {outcome.perMpa.length > 0 && (
            <ul className="space-y-2" aria-label="Expected result by MPA" data-testid="legal-expected-mpas">
              {outcome.perMpa.map((row) => (
                <li key={row.mpaId} data-applies={row.applies ? "true" : "false"} className="rounded-md border border-line p-2 text-sm">
                  <p className="font-medium text-fg">{row.mpaName} <span className="font-normal text-fg-secondary">· now: {mpaStandingLabel(row.current)}</span></p>
                  <p className="text-fg-secondary">{row.expected}</p>
                </li>
              ))}
            </ul>
          )}
          {outcome.warnings.length > 0 && (
            <InlineAlert tone="warning" data-testid="legal-warnings"><ul className="list-disc space-y-1 pl-5">{outcome.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></InlineAlert>
          )}
        </ReviewSection>
      )}
      {pending && (
        <InlineAlert tone="info" data-testid="legal-approval-effect">
          <p>Approving creates the new ordinance and the legal relationship exactly as proposed. It does not change the recorded legal status of any ordinance and does not verify the citation or any document.</p>
        </InlineAlert>
      )}
    </>
  );
}

function BoundaryRevisionReviewPanel({ request }: { request: ApprovalRequestDetail }) {
  const { geometries, loading } = useCurrentBoundaries([request.targetSpatialComponentId]);
  if (!request.targetBoundary?.geometry) return null;
  const current = request.targetSpatialComponentId ? geometries[request.targetSpatialComponentId] ?? null : null;
  return (
    <BoundaryComparisonMap
      title="Submitted boundary"
      layers={[
        ...(current || loading ? [{ key: "current", label: loading && !current ? "Current published boundary (loading)" : "Current published boundary", geometry: current, variant: "current" as const }] : []),
        { key: "proposed", label: `Submitted boundary (${request.status === "pending" ? "pending, unpublished" : request.targetBoundary.status})`, geometry: request.targetBoundary.geometry, variant: "proposed" },
      ]}
    />
  );
}

/** Operation-specific review content for an approval request (rendered inside the detail dialog). */
export function ProposalReview({ request }: { request: ApprovalRequestDetail }) {
  const key = `${request.requestType}:${request.action}`;
  switch (key) {
    case "mpa:create": return <MpaCreateReviewPanel request={request} />;
    case "mpa:update": return <MpaUpdateReviewPanel request={request} />;
    case "mpa_component:create": return <ComponentCreateReviewPanel request={request} />;
    case "mpa_component:update": return <ComponentUpdateReviewPanel request={request} />;
    case "mpa_component:retire":
    case "mpa_component:reactivate": return <VisibilityAdvisory request={request} />;
    case "ordinance:create": return <OrdinanceCreateReviewPanel request={request} />;
    case "ordinance:update": return <OrdinanceCorrectionReviewPanel request={request} />;
    case "ordinance:amend":
    case "ordinance:replace":
    case "ordinance:repeal": return isLegalLifecycleAction(request.action) ? <LegalLayerReviewPanel request={request} /> : null;
    case "mpa_boundary:update": return <BoundaryRevisionReviewPanel request={request} />;
    default: return null;
  }
}

