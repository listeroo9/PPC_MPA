/**
 * Base-map tile sources and their required attribution (Phase 2D-E). One place, so every map uses the current tile URLs and shows the
 * credit each provider requires.
 *
 * - OpenStreetMap: https://tile.openstreetmap.org (the {s}. subdomains are legacy). The tile usage policy and the ODbL require a visible
 *   "© OpenStreetMap contributors" credit linking to https://www.openstreetmap.org/copyright wherever OSM tiles are shown, so a map that
 *   loads OSM tiles must keep Leaflet's attribution control on.
 * - Esri World Imagery: credited "Tiles © Esri" (unchanged).
 *
 * Tiles are always fetched live: nothing here prefetches, bulk-downloads or caches tiles (the service worker never stores them).
 */
export const OSM_TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
export const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
/** OSM's standard tile server serves zoom levels up to 19. */
export const OSM_MAX_ZOOM = 19;

export const ESRI_IMAGERY_TILE_URL = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
export const ESRI_IMAGERY_ATTRIBUTION = "Tiles &copy; Esri";
