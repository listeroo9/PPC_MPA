import assert from "node:assert/strict";
import test from "node:test";
import type { MPA } from "../data/mockData.ts";
import { buildMpaPopupHtml } from "./mpaPopupHtml.ts";

const makeMpa = (changes: Partial<MPA> = {}): MPA => ({
  id: "mpa-popup",
  name: "Popup MPA",
  type: "core",
  ordinanceNumber: "Ordinance No. 345",
  dateEstablished: "2020-01-01",
  area: 12.5,
  coordinates: [[9, 118], [9, 119], [10, 118]],
  barangay: "Test",
  status: "active",
  ecosystems: { mangrove: 0, seagrass: 0, coralReef: 0 },
  ...changes,
});

test("popup labels calculated area separately from declared area", () => {
  const html = buildMpaPopupHtml(makeMpa({ declaredAreaHa: 11.25 }));
  assert.match(html, /Calculated area:<\/strong> 12\.500 hectares/);
  assert.match(html, /Declared area:<\/strong> 11\.250 hectares/);
  assert.doesNotMatch(html, /Declared area:<\/strong> 12\.500 hectares/);
});

test("popup shows only the area values that are actually available", () => {
  const calculatedOnly = buildMpaPopupHtml(makeMpa());
  assert.match(calculatedOnly, /Calculated area:<\/strong> 12\.500 hectares/);
  assert.doesNotMatch(calculatedOnly, /Declared area:/);

  const declaredOnly = buildMpaPopupHtml(makeMpa({ area: Number.NaN, declaredAreaHa: 11.25 }));
  assert.doesNotMatch(declaredOnly, /Calculated area:/);
  assert.match(declaredOnly, /Declared area:<\/strong> 11\.250 hectares/);
});

test("popup does not present the legacy single ordinance number as governing legal basis", () => {
  const html = buildMpaPopupHtml(makeMpa({
    ordinanceNumber: "Ordinance No. 345",
    ordinanceDetails: {
      ordinanceNumber: "Ordinance No. 345",
      relatedLegalBasis: "Earlier Ordinance No. 300",
      permittedActivities: [],
      prohibitedActivities: [],
      restrictions: [],
      penalties: [],
    } as MPA["ordinanceDetails"],
  }));
  assert.doesNotMatch(html, /Ordinance No\. 345/);
  assert.doesNotMatch(html, /<strong>Ordinance:<\/strong>/);
  assert.match(html, /Legal records are available in MPA details/);
  assert.match(html, /Review linked legal records in MPA details/);
});
