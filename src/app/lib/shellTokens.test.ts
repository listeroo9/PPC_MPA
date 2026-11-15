import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/** D5 refinement: contrast of the text and icons that sit ON the marine sidebar gradient, against every opaque stop (axe cannot judge gradients). */
const css = readFileSync(new URL("../../styles/theme.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");

function block(startMarker: string): string {
  const start = css.indexOf(startMarker);
  assert.ok(start >= 0, `${startMarker} exists`);
  return css.slice(start, css.indexOf("\n}\n", start));
}
const dark = block(":root,\n[data-theme=\"dark\"] {");
const light = block(":root[data-theme=\"light\"],");

const token = (source: string, name: string): string => {
  const match = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(source);
  assert.ok(match, `${name} is a hex colour`);
  return match[1];
};
const luminance = (hex: string): number => {
  const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255).map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
};
const ratio = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

for (const [name, source] of [["Dark", dark], ["Light", light]] as const) {
  test(`marine sidebar (${name}): group labels, footer and nav text stay readable on every gradient stop`, () => {
    const stops = ["--shell-side-top", "--shell-side-mid", "--shell-side-bot"].map((key) => token(source, key));
    const label = token(source, "--shell-side-label");
    const text = token(source, "--text-secondary");
    const primary = token(source, "--text-primary");
    for (const stop of stops) {
      assert.ok(ratio(label, stop) >= 4.5, `${name}: label ${label} on ${stop} = ${ratio(label, stop).toFixed(2)}:1`);
      assert.ok(ratio(text, stop) >= 4.5, `${name}: nav text ${text} on ${stop} = ${ratio(text, stop).toFixed(2)}:1`);
      assert.ok(ratio(primary, stop) >= 7, `${name}: selected text ${primary} on ${stop} = ${ratio(primary, stop).toFixed(2)}:1`);
    }
  });
}

test("the marine gradients are pale-to-deeper in Light and deep-navy-to-ocean in Dark, and the opaque stops are what reduced transparency uses", () => {
  assert.ok(luminance(token(light, "--shell-side-top")) > luminance(token(light, "--shell-side-bot")), "Light: top is the palest stop");
  assert.ok(luminance(token(dark, "--shell-side-top")) < luminance(token(dark, "--shell-side-bot")), "Dark: bottom is the lightest ocean stop");
  const rules = readFileSync(new URL("../../styles/light.css", import.meta.url), "utf8");
  assert.match(rules, /prefers-reduced-transparency: reduce[^{]*\{[^}]*\.shell-marine[^}]*var\(--shell-side-top\)/s, "the fallback uses the opaque stops");
});
