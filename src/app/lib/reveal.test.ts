import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { MOTION_OWNERS } from "./motionOwnership.ts";
import { isAboveTheFold } from "./reveal.ts";

const MOTION_CSS = readFileSync(new URL("../../styles/motion.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const THEME = readFileSync(new URL("../../styles/theme.css", import.meta.url), "utf8");
const css = MOTION_CSS.replace(/\/\*[\s\S]*?\*\//g, "");

test("above the fold: a section whose top is already on screen (minus a 10% margin) is not a reveal candidate; one further down is", () => {
  const viewport = { top: 0, bottom: 800 };
  assert.equal(isAboveTheFold({ top: 100, bottom: 400 }, viewport), true, "well inside the viewport");
  assert.equal(isAboveTheFold({ top: 700, bottom: 900 }, viewport), true, "inside the 10% margin: the page entry still owns it");
  assert.equal(isAboveTheFold({ top: 721, bottom: 900 }, viewport), false, "just below the margin: it reveals");
  assert.equal(isAboveTheFold({ top: 1400, bottom: 1700 }, viewport), false, "far below the fold");
  assert.equal(isAboveTheFold({ top: -900, bottom: -300 }, viewport), true, "already scrolled past (a restored scroll position or a hash): never hidden");
  // a container that scrolls inside the page (authenticated main): the same rule against ITS bounds
  assert.equal(isAboveTheFold({ top: 300, bottom: 500 }, { top: 120, bottom: 720 }), true);
  assert.equal(isAboveTheFold({ top: 700, bottom: 900 }, { top: 120, bottom: 720 }), false);
});

test("the CSS contract: visible by default, hidden only when the script marks it, never at print or reduced motion, opacity + translate only", () => {
  const utility = /@utility motion-reveal\s*\{([\s\S]*?)\n\}/.exec(css)![1];
  const rest = utility.replace(/&\[data-reveal="pending"\]\s*\{[^}]*\}/, "").replace(/&\[data-reveal="done"\]\s*\{[^}]*\}/, "");
  assert.equal(/opacity|transform/.test(rest), false, "only the pending state hides anything: the bare class changes nothing");
  assert.match(utility, /\[data-reveal="pending"\]\s*\{[^}]*opacity:\s*0[^}]*transform:\s*translateY\(var\(--reveal-distance, 14px\)\)/, "pending: transparent and 14px low");
  assert.match(utility, /\[data-reveal="done"\]\s*\{[^}]*transition:\s*opacity var\(--motion-scroll\)[^}]*transform var\(--motion-scroll\)/, "the transition is on the revealed state and uses the token");
  // nothing outside the pending selector sets opacity 0 on .motion-reveal
  assert.equal(/\.motion-reveal(?!\[data-reveal\])[^{]*\{[^}]*opacity:\s*0/.test(css), false, "there is no CSS that hides a reveal element by default");
  assert.equal(/scale|filter|blur|will-change|bounce|spring/.test(utility), false, "no scale, filter or will-change");
  assert.match(css, /@media print\s*\{\s*\.motion-reveal\[data-reveal\]\s*\{[^}]*opacity:\s*1 !important[^}]*transform:\s*none !important/, "print shows everything");
  assert.match(css, /prefers-reduced-motion: reduce\)\s*\{\s*\.motion-reveal\[data-reveal\]\s*\{[^}]*opacity:\s*1[^}]*transform:\s*none[^}]*transition:\s*none/, "reduced motion shows everything at once");
  assert.match(css, /html\[data-reveal-all\] \.motion-reveal\[data-reveal\]\s*\{[^}]*opacity:\s*1/, "the test/axe hook");
  const token = /--motion-scroll:\s*(\d+)ms/.exec(THEME);
  assert.ok(token && Number(token[1]) >= 340 && Number(token[1]) <= 380, `--motion-scroll is ${token?.[1]}ms (340-380ms)`);
});

test("the script never hides without an observer, reduced motion or an off-screen position, and one observer serves a whole scroll root", () => {
  const source = readFileSync(new URL("./reveal.ts", import.meta.url), "utf8");
  assert.match(source, /typeof IntersectionObserver !== "undefined" && !reducedMotion\(\)/, "fail-safe: no observer or reduced motion means visible");
  assert.match(source, /isAboveTheFold\(element\.getBoundingClientRect\(\), bounds\)/, "above-the-fold content is left to the page entry");
  assert.match(source, /containsHashTarget\(element\)/, "the hash target is never hidden");
  assert.match(source, /addEventListener\("focusin", handler\)/, "focus shows a pending section at once");
  assert.equal(/addEventListener\("scroll"|requestAnimationFrame|setInterval|setTimeout/.test(source), false, "no scroll listeners, polling or timers");
  assert.equal(/localStorage|sessionStorage|document\.cookie/.test(source), false, "no state is persisted: a page visit is the unit");
  assert.match(source, /"\[data-scroll-root\]"/, "the scroll root is the nearest data-scroll-root, else the viewport");
  assert.match(readFileSync(new URL("../layouts/RootLayout.tsx", import.meta.url), "utf8"), /id="app-main"[^>]*data-scroll-root=""/, "the authenticated app's scroller is declared as the root");
});

test("Reveal is section-level and sparing: it is not used in dense or interactive components, and at most six units per file", () => {
  const roots = [new URL("../pages/", import.meta.url), new URL("../components/", import.meta.url)];
  const users: Record<string, number> = {};
  const walk = (dir: URL) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
      if (entry.isDirectory()) walk(child);
      else if (/\.tsx$/.test(entry.name) && entry.name !== "Reveal.tsx") {
        const count = (readFileSync(child, "utf8").match(/<Reveal\b/g) ?? []).length;
        if (count) users[entry.name] = count;
      }
    }
  };
  roots.forEach(walk);
  assert.deepEqual(Object.keys(users).sort(), ["AboutSection.tsx", "ProgramSections.tsx", "ProtectedWaters.tsx", "ResearcherPortal.tsx", "SystemSettings.tsx"], "only the chosen sections use it (no tables, forms, dialogs, maps, alerts, Login, Welcome, MEAT)");
  for (const [file, count] of Object.entries(users)) assert.ok(count <= 6, `${file}: ${count} reveal units`);
  // The editorial Landing is the one intentional exception to "a handful of units per page": each section or editorial composition is ONE unit
  // (About, four compositions in Understand protected waters, the map, effectiveness, researchers, where to start), never a paragraph, icon or pictogram.
  const landing = (users["AboutSection.tsx"] ?? 0) + (users["ProtectedWaters.tsx"] ?? 0) + (users["ProgramSections.tsx"] ?? 0);
  assert.ok(landing <= 10, `Landing: ${landing} reveal units (at most 10, one per editorial composition)`);
});

test("motion ownership is written down and every owner exists", () => {
  assert.deepEqual(Object.keys(MOTION_OWNERS), ["route", "scroll-reveal", "load-reveal", "pagination", "stage", "dialog", "control"]);
  for (const [name, owner] of Object.entries(MOTION_OWNERS)) {
    assert.ok(owner.owns.length > 10, `${name} says what it owns`);
    for (const file of owner.files) assert.ok(existsSync(new URL(`../${file.startsWith("styles/") ? `../${file}` : file}`, import.meta.url)), `${name}: ${file} exists`);
  }
});
