import type { ReactNode } from "react";

import type { MPA } from "../../data/mockData";
import { formatArea } from "../../lib/formatArea";
import { mpaClassificationDisplayLabel } from "../../lib/mpaClassificationStyle.ts";
import { Badge } from "../ui/badge";

/** "Barangay, Puerto Princesa City", or the recorded location description, or an explicit "not recorded". */
export function mpaLocationLabel(mpa: Pick<MPA, "barangay" | "locationDescription">): string {
  if (mpa.barangay?.trim()) return `${mpa.barangay.trim()}, Puerto Princesa City`;
  return mpa.locationDescription?.trim() || "Location not recorded";
}

/**
 * The top of the selected-MPA information on every map (POL-02 shared map interface; the public map's design): the whole-MPA
 * classification badge, the name and locality, optional role-specific badges and actions, then the two areas, which are always separate,
 * differently labelled values (the calculated GIS area never replaces the declared legal area).
 *
 * The badge always shows the WHOLE-MPA classification (an earlier value is marked as such); individual components show their own type in
 * the component list, so one component's type is never presented as the classification of the whole MPA.
 */
export function SelectedMpaHeader({ mpa, actions, badges, calculatedAreaHa, calculatedAreaLabel = "Calculated GIS area", calculatedAreaNote, declaredArea = "when-recorded", children }: {
  mpa: MPA;
  /** Zoom / dismiss and similar small controls, top right. */
  actions?: ReactNode;
  /** Role-specific status badges (lifecycle, boundary state), under the name. */
  badges?: ReactNode;
  /** Defaults to the MPA's calculated area. */
  calculatedAreaHa?: number;
  calculatedAreaLabel?: string;
  calculatedAreaNote?: string;
  /** `always`: an unrecorded declared area is stated as "Not recorded" (operational maps); `when-recorded`: shown only when present. */
  declaredArea?: "always" | "when-recorded";
  children?: ReactNode;
}) {
  const area = calculatedAreaHa ?? (Number.isFinite(mpa.area) ? mpa.area : undefined);
  const hasDeclared = mpa.declaredAreaHa !== undefined && mpa.declaredAreaHa !== null;
  return (
    <div className="space-y-3 p-4" data-selected-mpa-header="">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Badge variant="outline" className="mb-2 max-w-full whitespace-normal text-left" data-mpa-classification={mpa.type}>
            <span className="sr-only">Whole-MPA classification: </span>{mpaClassificationDisplayLabel(mpa.type)}
          </Badge>
          <p className="break-words text-base font-semibold leading-snug text-fg">{mpa.name}</p>
          <p className="mt-1 text-sm text-fg-secondary">{mpaLocationLabel(mpa)}</p>
          {badges && <div className="flex flex-wrap items-center gap-1.5 pt-2">{badges}</div>}
        </div>
        {actions && <div className="flex shrink-0 gap-1">{actions}</div>}
      </div>
      <dl className="grid gap-3 text-sm">
        <div>
          <dt className="text-xs font-medium text-fg-secondary">{calculatedAreaLabel}</dt>
          <dd className="font-medium text-fg">
            {area === undefined ? "Not available" : `${formatArea(area)} ha`}
            {calculatedAreaNote && <span className="block text-xs font-normal text-fg-muted">{calculatedAreaNote}</span>}
          </dd>
        </div>
        {(hasDeclared || declaredArea === "always") && (
          <div>
            <dt className="text-xs font-medium text-fg-secondary">Declared legal area</dt>
            <dd className="font-medium text-fg">
              {hasDeclared ? `${formatArea(Number(mpa.declaredAreaHa))} ha` : "Not recorded"}
              <span className="block text-xs font-normal text-fg-muted">Stated in the ordinance; not derived from the map.</span>
            </dd>
          </div>
        )}
      </dl>
      {children}
    </div>
  );
}
