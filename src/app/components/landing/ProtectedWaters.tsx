import { Link } from "react-router";
import { Map } from "lucide-react";

import { Button } from "../ui/button";
import { Reveal } from "../ds/Reveal";
import { BoundaryArt, ZoneDiagram, type Shape } from "./art";

/**
 * "Understand protected waters": the five concepts, deliberately not five equal cards. A feature with a boundary drawing, an asymmetric
 * text/diagram pair, a pictogram strip, and two compact text blocks. Each composition is ONE reveal unit. Then the full-width map moment.
 */

// The project's own ordinance pictograms (the ones public ordinance rules are shown with). Small files first: the strip is below the fold.
const PICTOGRAMS = import.meta.glob("../../../assets/threats/*.png", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
const STRIP = [
  ["no_fishing", "No fishing"],
  ["no_electric_fishing", "No electric fishing"],
  ["no_dynamite_fishing", "No dynamite fishing"],
  ["no_destroying_coral", "No destroying coral"],
  ["no_cutting_mangrove", "No cutting mangrove"],
  ["restricted_boat_passage", "Restricted boat passage"],
] as const;
const pictogramUrl = (key: string) => Object.entries(PICTOGRAMS).find(([path]) => path.endsWith(`/${key}.png`))?.[1];

const eyebrow = "text-sm font-medium uppercase tracking-[0.18em] text-fg-secondary";
const h3 = "mt-3 font-display text-2xl font-semibold leading-tight tracking-tight text-fg sm:text-3xl";
const body = "mt-4 text-base leading-7 text-fg-secondary";

export function ProtectedWaters({ feature }: { feature: Shape[] }) {
  return (
    <section aria-labelledby="understand-title" className="border-b border-line">
      <div className="mx-auto max-w-7xl px-4 pt-16 sm:px-6 sm:pt-24 lg:px-8 lg:pt-28">
        <h2 id="understand-title" className="font-display text-3xl font-semibold leading-[1.12] tracking-tight text-fg sm:text-4xl lg:text-5xl">Understand protected waters</h2>
      </div>

      {/* 1. MPA information: a large feature, the drawing on the left */}
      <Reveal className="mx-auto max-w-7xl px-4 pt-10 sm:px-6 lg:px-8 lg:pt-14">
        <div className="grid items-center gap-8 lg:grid-cols-12 lg:gap-16">
          <div className="overflow-hidden rounded-lg border border-line lg:col-span-7">
            <BoundaryArt shapes={feature} label="A drawing of a marine protected area's boundary and the zones inside it, taken from the published public map." className="aspect-[4/3] w-full" />
          </div>
          <div className="lg:col-span-5">
            <p className={eyebrow}>MPA information</p>
            <h3 className={h3}>Where each protected area is, and what it covers</h3>
            <p className={body}>Explore protected area locations, boundaries, zone types, and public descriptions on the public map.</p>
          </div>
        </div>
      </Reveal>

      {/* 2. Management zones: text left, diagram right */}
      <Reveal className="mx-auto max-w-7xl px-4 pt-16 sm:px-6 lg:px-8 lg:pt-28">
        <div className="grid items-center gap-8 lg:grid-cols-12 lg:gap-16">
          <div className="lg:col-span-5">
            <p className={eyebrow}>Management zones</p>
            <h3 className={h3}>One area, organised into zones</h3>
            <p className={body}>Understand how protected areas are organized into different conservation and use zones.</p>
            <p className="mt-3 text-sm text-fg-muted">Schematic, not to scale.</p>
          </div>
          <div className="overflow-hidden rounded-lg border border-line lg:col-span-7">
            <ZoneDiagram className="aspect-[640/440] w-full" />
          </div>
        </div>
      </Reveal>

      {/* 3. Legal basis: a pictogram strip */}
      <Reveal className="mx-auto max-w-7xl px-4 pt-16 sm:px-6 lg:px-8 lg:pt-28">
        <div className="border-y border-line py-10 lg:py-14">
          <div className="grid gap-6 lg:grid-cols-12 lg:gap-16">
            <div className="lg:col-span-4">
              <p className={eyebrow}>Legal basis</p>
              <h3 className={h3}>The rules that apply</h3>
              <p className={body}>View public ordinance and legal-basis information when it is available for an MPA. The rules in an ordinance appear as pictograms.</p>
            </div>
            <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:col-span-8">
              {STRIP.map(([key, label]) => (
                <li key={key} className="flex items-center gap-3">
                  <span className="grid size-16 shrink-0 place-items-center rounded-md bg-pictogram p-1.5">
                    <img src={pictogramUrl(key)} alt="" width="52" height="52" loading="lazy" decoding="async" className="size-full object-contain" />
                  </span>
                  <span className="text-sm font-medium leading-5 text-fg">{label}</span>
                </li>
              ))}
            </ul>
          </div>
          <p className="mt-6 text-sm text-fg-muted">Examples of the pictograms the public map uses for ordinance rules.</p>
        </div>
      </Reveal>

      {/* 4. Ecosystems and conservation guidance: two compact text blocks */}
      <Reveal className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8 lg:py-28">
        <div className="grid gap-12 lg:grid-cols-12 lg:gap-16">
          <div className="lg:col-span-6">
            <p className={eyebrow}>Marine ecosystems</p>
            <h3 className={h3}>Mangrove, seagrass and coral reef</h3>
            <p className={body}>Learn about mangrove, seagrass, and coral reef coverage where information is available.</p>
            <p className="mt-3 text-sm text-fg-muted">Ecosystem layers appear on the public map only for areas that have data.</p>
          </div>
          <div className="border-t border-line pt-10 lg:col-span-6 lg:border-l lg:border-t-0 lg:pl-16 lg:pt-0">
            <p className={eyebrow}>Conservation guidance</p>
            <h3 className={h3}>Responsible activity in and around protected areas</h3>
            <p className={body}>Review practical guidance for responsible activity in and around protected areas.</p>
            {/* content slot: office-approved conservation guidance text can be added here */}
          </div>
        </div>
      </Reveal>
    </section>
  );
}

/** The full-width map moment: the published boundaries as a non-interactive drawing (no second live map), one clear way into the real one. */
export function MapMoment({ shapes, published }: { shapes: Shape[]; published: boolean }) {
  return (
    // opacity only: the drawing is large and a rise would move a lot of area
    <Reveal as="section" aria-labelledby="map-title" className="border-b border-line bg-surface [--reveal-distance:0px]">
      <div className="mx-auto grid max-w-7xl gap-8 px-4 py-16 sm:px-6 sm:py-24 lg:grid-cols-12 lg:items-end lg:gap-16 lg:px-8">
        <div className="lg:col-span-7">
          <p className={eyebrow}>The public map</p>
          <h2 id="map-title" className="mt-3 font-display text-3xl font-semibold leading-[1.12] tracking-tight text-fg sm:text-4xl lg:text-5xl">See the boundaries for yourself</h2>
        </div>
        <div className="lg:col-span-5">
          <p className="text-base leading-7 text-fg-secondary">Open the interactive map to move around Puerto Princesa&apos;s protected waters, switch the base map and select an area to read about it.</p>
          <Button asChild size="lg" className="mt-6 h-12 px-6 text-base pointer-coarse:h-12">
            <Link to="/view-map"><Map aria-hidden="true" />Open the Public Map</Link>
          </Button>
        </div>
      </div>
      <div className="mx-auto max-w-7xl px-4 pb-16 sm:px-6 sm:pb-24 lg:px-8">
        <figure>
          <div className="overflow-hidden rounded-lg border border-line">
            <BoundaryArt shapes={shapes} width={1600} height={640} label="A non-interactive drawing of the published marine protected area boundaries. Use the Open the Public Map button for the interactive map." className="aspect-[3/2] w-full bg-surface sm:aspect-[1600/640]" />
          </div>
          <figcaption className="mt-3 text-sm text-fg-muted">{published ? "Published boundaries from the public map. This is a picture; the interactive map is on its own page." : "A schematic of the public map. The published boundaries are on the interactive map."}</figcaption>
        </figure>
      </div>
    </Reveal>
  );
}
