import type { MpaCoordinateSource } from "../data/mockData";
import { hasDisplayableSpatialSource } from "../lib/spatialSourceDisplay";

export { hasDisplayableSpatialSource };

interface UnresolvedSpatialSourceProps {
  source?: MpaCoordinateSource | null;
  /** Whether the boundary version has a usable polygon. Drives the explanatory sentence only. */
  hasGeometry?: boolean;
}

/**
 * Read-only presentation of the original spatial source preserved on a boundary version
 * (`coordinate_source`). It never converts the text into geometry.
 */
export function UnresolvedSpatialSource({ source, hasGeometry = false }: UnresolvedSpatialSourceProps) {
  if (!source || !hasDisplayableSpatialSource(source)) return null;
  const unresolved = source.coordinateSourceType === "textual-boundary"
    || source.verification === "unresolved"
    || source.crsVerification === "unresolved";
  const title = unresolved ? "Unresolved Spatial Source" : "Recorded Spatial Source";
  const notes: Array<[string, string | undefined]> = [
    ["Datum", source.datum],
    ["Projection / bearing reference", source.projection],
    ["Grid / zone", source.gridZone],
  ];
  return (
    <section
      aria-label={title}
      data-testid="unresolved-spatial-source"
      className="space-y-1.5 rounded-md border border-line-strong bg-surface p-2.5 text-xs text-fg-secondary"
    >
      <h6 className="text-xs font-semibold text-fg">{title}</h6>
      <p>
        Source type: {source.coordinateSourceType}
        {unresolved && !hasGeometry
          ? " · Preserved as written. It has not been converted to geographic coordinates and is not on the map."
          : ""}
      </p>
      {source.rawCoordinateText?.trim() && (
        <div>
          <p className="font-medium text-fg">Raw spatial description / coordinate text</p>
          <p className="mt-0.5 whitespace-pre-wrap break-words font-mono text-fg" data-testid="raw-spatial-description">
            {source.rawCoordinateText}
          </p>
        </div>
      )}
      {notes.map(([label, value]) => value?.trim() ? (
        <p key={label} className="break-words"><span className="font-medium text-fg">{label}:</span> {value}</p>
      ) : null)}
    </section>
  );
}
