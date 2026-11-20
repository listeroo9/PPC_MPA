import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ESRI_IMAGERY_ATTRIBUTION, OSM_ATTRIBUTION, OSM_TILE_URL } from "./mapTiles.ts";

/** Phase 2D-E: every map that shows OpenStreetMap tiles shows the required credit, and tile URLs live in one place. */

const appDir = fileURLToPath(new URL("..", import.meta.url));
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test-utils" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

test("tile sources and attribution follow the providers' requirements", () => {
  assert.equal(OSM_TILE_URL, "https://tile.openstreetmap.org/{z}/{x}/{y}.png", "current OSM tile host, no legacy {s}. subdomains");
  assert.match(OSM_ATTRIBUTION, /&copy; <a href="https:\/\/www\.openstreetmap\.org\/copyright">OpenStreetMap<\/a> contributors/);
  assert.equal(ESRI_IMAGERY_ATTRIBUTION, "Tiles &copy; Esri");
});

test("no component hard-codes a tile host; every OSM map keeps attribution on and passes the OSM credit", () => {
  const usingOsm: string[] = [];
  for (const file of sourceFiles(appDir)) {
    const name = relative(appDir, file).replace(/\\/g, "/");
    if (name === "lib/mapTiles.ts") continue;
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, /tile\.openstreetmap\.org|arcgisonline\.com/, `${name}: tile URLs come from lib/mapTiles.ts`);
    if (!source.includes("OSM_TILE_URL")) continue;
    usingOsm.push(name);
    assert.doesNotMatch(source, /attributionControl:\s*false/, `${name}: a map showing OSM tiles must not hide attribution`);
    assert.match(source, /attribution:\s*OSM_ATTRIBUTION/, `${name}: OSM tile layer carries the OSM credit`);
  }
  assert.deepEqual(usingOsm.sort(), ["components/MapView.tsx", "components/MpaPolygonPreview.tsx", "components/SimpleMapView.tsx"]);
});
