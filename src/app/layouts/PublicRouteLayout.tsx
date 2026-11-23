import { Suspense, useEffect } from "react";
import { Outlet, useLocation, useMatches } from "react-router";

import { ChunkErrorBoundary } from "../components/ChunkErrorBoundary";
import { RouteFallback } from "../components/ds/RouteFallback";
import { RouteStage, RouteTransition } from "../components/ds/RouteTransition";
import { preloadWhenIdleFor } from "../lib/routeChunks";
import type { PageMotion } from "../lib/pageTransition";

/**
 * One page surface shared by every public, auth and Researcher route, so Landing, Login, the Researcher Portal and the public map all
 * close and open with the same transition. A route can declare `handle: { pageMotion: "fade" }` (Landing: media background; public
 * map: Leaflet) to open and close with opacity only.
 */
export function PublicRouteLayout() {
  const matches = useMatches();
  const { pathname } = useLocation();
  // Warm the pages this one leads to (Landing -> Researcher portal, Login -> dashboard shell, Researcher pages -> each other) when idle.
  useEffect(() => preloadWhenIdleFor(pathname), [pathname]);
  const leaf = matches[matches.length - 1];
  const motion = ((leaf?.handle as { pageMotion?: PageMotion } | undefined)?.pageMotion) ?? "enter";
  return (
    <RouteStage>
      <RouteTransition motion={motion}>
        <ChunkErrorBoundary resetKey={pathname}>
          <Suspense fallback={<RouteFallback />}>
            <Outlet />
          </Suspense>
        </ChunkErrorBoundary>
      </RouteTransition>
    </RouteStage>
  );
}
