import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (name: string) => readFileSync(new URL(`../../styles/${name}`, import.meta.url), "utf8");
const css = read("theme.css");
const motion = read("motion.css");
const veil = read("veil.css");
const boot = read("boot.css");
const lightBlock = css.slice(css.indexOf(':root[data-theme="light"]'));
const value = (source: string, name: string) => source.match(new RegExp(`${name}:\s*(#[0-9a-fA-F]{6})`))?.[1]?.toLowerCase();
const ms = (name: string) => Number(new RegExp(name + String.raw`:\s*(\d+)ms`).exec(css)?.[1]);
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "");

test("the theme-change veil's constants are exactly each theme's canvas and primary text, so the layer is the theme it is leaving / entering", () => {
  assert.equal(value(css, "--veil-dark-bg"), value(css, "--bg-canvas"), "dark canvas");
  assert.equal(value(css, "--veil-dark-fg"), value(css, "--text-primary"), "dark text");
  assert.equal(value(css, "--veil-light-bg"), value(lightBlock, "--bg-canvas"), "light canvas");
  assert.equal(value(css, "--veil-light-fg"), value(lightBlock, "--text-primary"), "light text");
});

test("the theme transition is exactly 2,000ms: A 0-500 fade in, B 500-1500 one coordinated transformation, C 1500-2000 fade out", () => {
  assert.equal(ms("--motion-veil-in"), 500, "phase A");
  assert.equal(ms("--motion-veil-icon-delay"), 500, "phase B starts when A ends");
  assert.equal(ms("--motion-veil-icon"), 1000, "phase B: the icon");
  assert.equal(ms("--motion-veil-label"), 1000, "phase B: the labels share the icon's clock");
  assert.equal(ms("--motion-veil-hold"), 1500, "phase C starts when B ends");
  assert.equal(ms("--motion-veil-out"), 500, "phase C");
  assert.equal(ms("--motion-veil-hold") + ms("--motion-veil-out"), 2000, "total");
  // icon, labels and the colour tone are ONE gesture: same delay, same duration, same easing
  const rule = (name: string) => new RegExp(String.raw`\.` + name + String.raw`\s*\{([^}]*)\}`).exec(veil)?.[1]?.trim();
  assert.match(rule("theme-veil-icon-out") ?? "", /var\(--motion-veil-icon\) var\(--motion-ease-linear\) var\(--motion-veil-icon-delay\)/);
  assert.match(rule("theme-veil-label-out") ?? "", /var\(--motion-veil-label\) var\(--motion-ease-linear\) var\(--motion-veil-in\)/);
  assert.match(veil, /theme-veil-tone var\(--motion-veil-icon\) var\(--motion-ease-linear\) var\(--motion-veil-in\)/);
});

test("the startup scene is exactly 4,000ms in four one-second phases: background, logo, identity + quote (done by 3s), everything out together", () => {
  assert.equal(ms("--motion-boot-bg"), 1000, "phase 1: the background");
  assert.equal(ms("--motion-boot-logo-at"), 1000, "phase 2 starts when 1 ends");
  assert.equal(ms("--motion-boot-logo-at") + ms("--motion-boot-logo"), 2000, "the logo is in by 2s");
  assert.equal(ms("--motion-boot-name-at"), 2000, "phase 3 starts when 2 ends");
  assert.ok(ms("--motion-boot-name-at") + ms("--motion-boot-name") <= 3000, "the identity is in by 3s");
  assert.ok(ms("--motion-boot-quote-at") >= ms("--motion-boot-name-at") && ms("--motion-boot-quote-at") + ms("--motion-boot-quote") <= 3000, "the quote follows the identity and is in by 3s");
  assert.equal(ms("--motion-boot-exit-at"), 3000, "phase 4 starts when 3 ends");
  assert.equal(ms("--motion-boot-exit-at") + ms("--motion-boot-exit"), 4000, "total");
  assert.ok(ms("--motion-boot-dismiss") <= 300, "early dismissal is quick");
  // the root owns phases 1 and 4; the children own 2 and 3; every delay and duration is a token
  assert.match(boot, /boot-in var\(--motion-boot-bg\)[^,]*both,\s*\n\s*boot-out var\(--motion-boot-exit\)[^;]* var\(--motion-boot-exit-at\) forwards/);
  assert.match(boot, /\.boot-logo \{ animation: boot-logo var\(--motion-boot-logo\) [^;]* var\(--motion-boot-logo-at\) backwards/);
  assert.match(boot, /\.boot-identity \{ animation: boot-rise var\(--motion-boot-name\) [^;]* var\(--motion-boot-name-at\) backwards/);
  assert.match(boot, /\.boot-quote \{ animation: boot-rise var\(--motion-boot-quote\) [^;]* var\(--motion-boot-quote-at\) backwards/);
});

test("the old three-timeline welcome is gone: no second definition of the welcome in tokens or motion.css", () => {
  assert.ok(!/--motion-welcome-|--motion-boot-delay/.test(css), "no old welcome tokens");
  assert.ok(!/motion-welcome|motion-boot/.test(motion), "no old welcome keyframes or utilities in route motion");
});

test("the veil and the startup scene add no blur, glow or bounce, no literal durations, and have a reduced-motion opt-out; rotation stays out of route motion", () => {
  for (const [name, source] of [["veil.css", veil], ["boot.css", boot]] as const) {
    const body = stripComments(source);
    assert.ok(!/backdrop-filter|blur\(|box-shadow|drop-shadow|cubic-bezier\([^)]*-/.test(body), `${name}: no blur, glow or bounce`);
    assert.ok(!/[^-\w]\d+m?s(?![\w-])/.test(body), `${name}: no literal durations`);
  }
  assert.ok(/prefers-reduced-motion: reduce/.test(boot), "boot.css opts out of animation under reduced motion");
  assert.ok(!/rotate/.test(motion), "rotation lives only in veil.css, never in route motion");
});

test("every veil and startup-scene animation is LINEAR: an ease or S curve hides most of a fade (a 1s fade was perceptible for ~450ms), linear shows ~80% of it", () => {
  assert.match(css, /--motion-ease-linear:\s*linear/);
  for (const [name, source] of [["veil.css", veil], ["boot.css", boot]] as const) {
    const body = stripComments(source);
    const timing = [...body.matchAll(/animation:\s*([^;]*);/g)].map((match) => match[1]!).join(" ");
    assert.ok(/var\(--motion-ease-linear\)/.test(timing), `${name}: uses the linear token`);
    assert.ok(!/var\(--motion-ease-(?:out|in|standard)\)|cubic-bezier|\bease\b|ease-in|ease-out/.test(timing.split("var(--motion-ease-linear)").join("")), `${name}: no ease, S or ease-out curve on any animation`);
  }
});

test("the animated theme switch never injects the global zero-duration guard (it would put every playing veil animation at its END state for one painted frame: a full-screen flash)", () => {
  const theme = readFileSync(new URL("../lib/theme.tsx", import.meta.url), "utf8");
  assert.match(theme, /options\.guard === false\) \{ root\.setAttribute\("data-theme", theme\); return; \}/, "apply() can skip the guard");
  assert.match(theme, /commit\(veil\.to, false\)/, "the veil path applies the theme WITHOUT the guard");
  assert.match(theme, /setTheme = useCallback\(\(next: Theme\) => commit\(next, true\)/, "every immediate path (reduced motion, storage sync, tests) keeps the guard");
});
