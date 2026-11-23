import { COMPONENT_GLYPH_PATHS, componentGlyphShape, type PlacedLabel } from "../../lib/mapLabels";
import type { PickCandidate } from "../../lib/mapSelection";

/**
 * DOM builders for the map's name labels, hover tooltips and the "several boundaries overlap here" chooser. They are plain DOM (not React)
 * because Leaflet owns the map layers; everything user-visible is set through `textContent`, never HTML, so a name can never inject markup.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

export function buildGlyph(type: string | undefined): SVGSVGElement {
  const shape = componentGlyphShape(type);
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 10 10");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", `spatial-name-label__glyph spatial-name-label__glyph--${shape}`);
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", COMPONENT_GLYPH_PATHS[shape]);
  svg.appendChild(path);
  return svg;
}

/** One placed label. Positions are in map-pane (layer) pixels; the element never takes pointer events, so it cannot swallow a click meant for the boundary below. */
export function buildNameLabel(label: PlacedLabel, options: { type?: string; selected: boolean; left: number; top: number }): HTMLElement {
  const element = document.createElement("div");
  element.className = `spatial-name-label spatial-name-label--${label.kind}${options.selected ? " spatial-name-label--selected" : ""}`;
  element.style.left = `${Math.round(options.left)}px`;
  element.style.top = `${Math.round(options.top)}px`;
  element.dataset.labelId = label.id;
  element.dataset.placement = label.placement;
  if (label.kind === "component") element.appendChild(buildGlyph(options.type));
  const text = document.createElement("span");
  text.className = "spatial-name-label__text";
  text.textContent = label.text;
  element.appendChild(text);
  return element;
}

/**
 * The thin leader line of an exterior component label: a 1.5px rule from the anchor INSIDE the component (with a small end dot, drawn by CSS) out
 * to the label's edge. Positions are layer pixels, so it moves with the map exactly like the name labels. Decorative: non-interactive, hidden from
 * assistive technology with the rest of the label pane.
 */
export function buildLeaderLine(line: { x1: number; y1: number; x2: number; y2: number }, componentId?: string): HTMLElement {
  const element = document.createElement("div");
  element.className = "spatial-name-leader";
  if (componentId) element.dataset.for = componentId;
  const dot = document.createElement("i");
  dot.className = "spatial-name-leader__dot";
  element.appendChild(dot);
  // anchored at the component end; extends toward the label
  const dx = line.x1 - line.x2;
  const dy = line.y1 - line.y2;
  element.style.left = `${Math.round(line.x2 * 10) / 10}px`;
  element.style.top = `${Math.round(line.y2 * 10) / 10}px`;
  element.style.width = `${Math.round(Math.hypot(dx, dy) * 10) / 10}px`;
  element.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
  return element;
}

/** A small, keyboard-reachable list for overlapping boundaries that cannot be told apart reliably. */
export function buildChooser(options: PickCandidate[], mpaName: (candidate: PickCandidate) => string, onPick: (candidate: PickCandidate) => void): HTMLElement {
  const root = document.createElement("div");
  root.className = "spatial-pick";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "Choose a boundary");
  const heading = document.createElement("p");
  heading.className = "spatial-pick__heading";
  heading.textContent = "Several boundaries overlap here. Choose one:";
  root.appendChild(heading);
  const list = document.createElement("ul");
  list.className = "spatial-pick__list";
  for (const option of options) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "spatial-pick__button";
    const name = document.createElement("span");
    name.className = "spatial-pick__name";
    name.textContent = option.name;
    button.appendChild(name);
    const owner = mpaName(option);
    const detail = [option.typeLabel, owner && owner !== option.name ? owner : undefined].filter(Boolean).join(" · ");
    if (detail) {
      const small = document.createElement("span");
      small.className = "spatial-pick__detail";
      small.textContent = detail;
      button.appendChild(small);
    }
    button.addEventListener("click", () => onPick(option));
    item.appendChild(button);
    list.appendChild(item);
  }
  root.appendChild(list);
  return root;
}
