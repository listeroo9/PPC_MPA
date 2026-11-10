import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * Admin (Management Overview) and Staff (Staff Overview) KPI strips must use the same text hierarchy: primary text for
 * the card label and the supporting line. A card label left on the default muted CardDescription style reads as disabled.
 */
const source = readFileSync(new URL("./Dashboard.tsx", import.meta.url), "utf8");

const PRIMARY = /\b(?:text-fg|text-slate-800)\b/;

test("Admin and Staff KPI strips both use primary text for the card label and the supporting line", () => {
  const labels = [...source.matchAll(/<CardDescription([^>]*)>\{label\}<\/CardDescription>/g)];
  assert.equal(labels.length, 2, "one KPI strip per role");
  for (const [, attributes] of labels) assert.match(attributes, PRIMARY, "KPI label is not left on the muted default");

  const supporting = [...source.matchAll(/<p className="text-sm ([^"]+)">\{description\}<\/p>/g)];
  assert.equal(supporting.length, 2, "one supporting line per role");
  for (const [, classes] of supporting) assert.match(classes, PRIMARY, "KPI supporting text is primary, not a disabled-looking gray");
});

test("the headline value keeps its semantic status colour in both strips", () => {
  const values = [...source.matchAll(/<CardTitle className=\{`text-3xl \$\{color\}`\}>\{value\}<\/CardTitle>/g)];
  assert.equal(values.length, 2);
});
