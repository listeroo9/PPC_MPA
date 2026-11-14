import { Outlet, useMatches } from "react-router";

import { RouteStage, RouteTransition } from "../components/ds/RouteTransition";
import type { PageMotion } from "../lib/pageTransition";

/**
 * One page surface shared by every public, auth and Researcher route, so Landing, Login, the Researcher Portal and the public map all
 * close and open with the same transition. A route can declare `handle: { pageMotion: "fade" }` (Landing: media background; public
 * map: Leaflet) to open and close with opacity only.
 */
export function PublicRouteLayout() {
  const matches = useMatches();
  const leaf = matches[matches.length - 1];
  const motion = ((leaf?.handle as { pageMotion?: PageMotion } | undefined)?.pageMotion) ?? "enter";
  return (
    <RouteStage>
      <RouteTransition motion={motion}>
        <Outlet />
      </RouteTransition>
    </RouteStage>
  );
}
