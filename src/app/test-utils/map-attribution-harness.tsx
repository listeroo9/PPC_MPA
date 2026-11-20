import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "../../styles/index.css";
import { MpaPolygonPreview } from "../components/MpaPolygonPreview";
import type { MPA } from "../data/mockData";

/**
 * Test-only page (never part of the product build): mounts MpaPolygonPreview at the sizes its callers use (220px and 240px) so a
 * browser test can check that the OpenStreetMap credit is visible and not covered (Phase 2D-E). The polygon is a small square near
 * Puerto Princesa; only `name` and `coordinates` are read by the preview.
 */
const square = [
  [9.74, 118.73],
  [9.74, 118.75],
  [9.76, 118.75],
  [9.76, 118.73],
] as [number, number][];
const mpa = { id: "harness-mpa", name: "Harness MPA", coordinates: square } as unknown as MPA;

function Harness() {
  return (
    <main style={{ display: "grid", gap: 16, padding: 16, maxWidth: 420 }}>
      <section data-preview="220"><MpaPolygonPreview mpa={mpa} height={220} /></section>
      <section data-preview="240"><MpaPolygonPreview mpa={mpa} height={240} /></section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><Harness /></StrictMode>);
