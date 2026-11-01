import { useEffect, useMemo, useState } from "react";
import type { CSSProperties } from "react";

export interface PublicMapViewportMetrics {
  height: number;
  offsetTop: number;
  bottomGap: number;
  layoutHeight: number;
}

interface VisualViewportMeasurement {
  height: number;
  offsetTop: number;
}

interface ResizeScrollEventTarget {
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
}

export interface PublicMapViewportWindow extends ResizeScrollEventTarget {
  innerHeight: number;
  visualViewport?: VisualViewportMeasurement & ResizeScrollEventTarget | null;
}

export type PublicMapViewportStyle = CSSProperties & {
  "--public-map-visible-height": string;
  "--public-map-visible-top": string;
  "--public-map-visible-bottom-gap": string;
  "--public-map-layout-height": string;
};

export function measurePublicMapViewport(
  layoutHeight: number,
  visualViewport?: VisualViewportMeasurement | null,
): PublicMapViewportMetrics {
  const safeLayoutHeight = Number.isFinite(layoutHeight) ? Math.max(0, layoutHeight) : 0;
  const reportedHeight = visualViewport?.height;
  const height = reportedHeight !== undefined && Number.isFinite(reportedHeight) && reportedHeight > 0
    ? reportedHeight
    : safeLayoutHeight;
  const reportedOffset = visualViewport?.offsetTop;
  const offsetTop = reportedOffset !== undefined && Number.isFinite(reportedOffset)
    ? Math.max(0, reportedOffset)
    : 0;

  return {
    height,
    offsetTop,
    bottomGap: Math.max(0, safeLayoutHeight - offsetTop - height),
    layoutHeight: safeLayoutHeight,
  };
}

export function getPublicMapViewportStyle(metrics: PublicMapViewportMetrics): PublicMapViewportStyle {
  return {
    "--public-map-visible-height": `${metrics.height}px`,
    "--public-map-visible-top": `${metrics.offsetTop}px`,
    "--public-map-visible-bottom-gap": `${metrics.bottomGap}px`,
    "--public-map-layout-height": `${metrics.layoutHeight}px`,
  };
}

export function subscribeToPublicMapViewport(
  source: PublicMapViewportWindow,
  listener: EventListener,
): () => void {
  source.addEventListener("resize", listener);
  source.visualViewport?.addEventListener("resize", listener);
  source.visualViewport?.addEventListener("scroll", listener);

  return () => {
    source.removeEventListener("resize", listener);
    source.visualViewport?.removeEventListener("resize", listener);
    source.visualViewport?.removeEventListener("scroll", listener);
  };
}

function readCurrentViewport(): PublicMapViewportMetrics {
  if (typeof window === "undefined") return measurePublicMapViewport(0);
  return measurePublicMapViewport(window.innerHeight, window.visualViewport);
}

export function usePublicMapVisualViewport(): PublicMapViewportStyle {
  const [metrics, setMetrics] = useState(readCurrentViewport);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const update: EventListener = () => {
      const next = readCurrentViewport();
      setMetrics((current) => (
        current.height === next.height
        && current.offsetTop === next.offsetTop
        && current.bottomGap === next.bottomGap
        && current.layoutHeight === next.layoutHeight
          ? current
          : next
      ));
    };

    return subscribeToPublicMapViewport(window, update);
  }, []);

  return useMemo(() => getPublicMapViewportStyle(metrics), [metrics]);
}
