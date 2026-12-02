import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * Admin (Management Overview) and Staff (Staff Overview) share one stat-strip pattern: the same Stat component (primary
 * label, tone-coloured figure, muted supporting line) and the same semantic tones. Nothing is left on a muted
 * "disabled" label style, and no card-per-KPI markup comes back.
 */
const dashboard = readFileSync(new URL("./Dashboard.tsx", import.meta.url), "utf8");
const stat = readFileSync(new URL("../components/ds/Stat.tsx", import.meta.url), "utf8");

test("both roles render their KPIs through the same StatStrip/Stat components", () => {
  assert.equal((dashboard.match(/<StatStrip label="Key figures" embedded>/g) ?? []).length, 2, "one strip per role, inside the page header");
  assert.equal((dashboard.match(/summary=\{\(\s*<StatStrip /g) ?? []).length, 2, "both strips are the header's summary");
  assert.equal((dashboard.match(/<Stat key=\{kpi\.label\}/g) ?? []).length, 2);
  assert.equal(/<Card\b|CardDescription|border-t-4/.test(dashboard), false, "no card-per-KPI markup");
});

test("every page's top-level number strip is its page header's summary (one container), never a separate box", () => {
  const pages = ["AdminApprovals", "BackendOrdinances", "Dashboard", "FieldIncidentManagement", "Reports", "UserManagement"];
  for (const name of pages) {
    const source = readFileSync(new URL(`./${name}.tsx`, import.meta.url), "utf8");
    const strips = source.match(/<StatStrip\b[^>]*>/g) ?? [];
    assert.ok(strips.length > 0, `${name} has a number strip`);
    for (const strip of strips) assert.match(strip, /\bembedded\b/, `${name}: ${strip} is embedded`);
    assert.equal((source.match(/summary=\{\(\s*<StatStrip /g) ?? []).length, strips.length, `${name}: each strip is the header's summary`);
  }
});

test("equivalent KPIs keep the same semantic tone in both roles", () => {
  const blocks = [...dashboard.matchAll(/const kpis: [^=]+= \[([\s\S]*?)\n {4}\];/g)].map((match) => match[1]);
  assert.equal(blocks.length, 2, "one KPI list per role");
  const [admin, staff] = blocks.map((block) => Object.fromEntries([...block.matchAll(/label: "([^"]+)", value: .*tone: "(\w+)" \}/g)].map((match) => [match[1], match[2]])));
  assert.deepEqual(admin, { "Active MPAs": "info", "Pending Approvals": "warning", "Open Incidents": "danger", "Reviewed MEAT Assessments": "success" });
  assert.deepEqual(staff, { "Active MPAs": "info", "My Pending Work": "warning", "Open Incidents": "danger", Assessments: "success" });
  assert.equal(admin["Active MPAs"], staff["Active MPAs"]);
  assert.equal(admin["Open Incidents"], staff["Open Incidents"]);
});

test("Stat uses the secondary label hierarchy, tabular numerals and semantic tokens only", () => {
  assert.match(stat, /text-fg-secondary/);
  assert.match(stat, /tabular-nums/);
  assert.equal(/\b(?:bg|text|border)-(?:slate|gray|red|green|blue|amber|white|black)\b/.test(stat), false);
});
