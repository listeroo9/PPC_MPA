import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import type { MPA } from "../data/mockData.ts";
import { buildManualMpaEntryPayload } from "../api/manualMpaEntries.ts";
import { declaredAreaSourcePayload, mapMpaMetadataInput } from "../api/mpas.ts";
import { aggregatePayload, correctionPayload } from "../api/ordinances.ts";
import { mapSpatialComponentInput } from "../api/spatial.ts";
import { changedFields } from "./proposalSafeguards.ts";

/**
 * Frontend/backend contract for Phase 2B proposals: the payloads the Staff UI builds with the real API builders are written to a shared
 * fixture, which the backend end-to-end test (apps/api/test_phase2b_staff_admin_flow.py) submits as Staff and approves as Admin.
 * Run with UPDATE_PROPOSAL_FIXTURE=1 to regenerate after an intentional builder change.
 */
const FIXTURE = resolve(process.cwd(), "src/app/test-fixtures/phase2bProposalPayloads.json");

function buildPayloads() {
  const newMpa: MPA = {
    id: "client-mpa",
    name: "B6 Flow New Sanctuary",
    type: "marine sanctuary",
    ordinanceNumber: "B6-345",
    dateEstablished: "",
    area: Number.NaN,
    coordinates: [],
    barangay: "Tagburos",
    status: "pending",
    ecosystems: { mangrove: Number.NaN, seagrass: Number.NaN, coralReef: 20 },
    ecosystemsProtected: ["Coral reef"],
    sitio: "Sitio Uno",
    municipality: "Puerto Princesa City",
    province: "Palawan",
    declaredAreaHa: 400,
    spatialComponents: [
      {
        id: "main",
        mpaId: "client-mpa",
        name: "B6 Main Sanctuary",
        componentType: "sanctuary",
        displayOrder: 0,
        geometry: { type: "MultiPolygon", polygons: [{ exterior: [[118, 9], [118.02, 9], [118.02, 9.02], [118, 9.02], [118, 9]] }] },
      },
      {
        id: "reef",
        mpaId: "client-mpa",
        parentComponentId: "main",
        name: "B6 Reef Zone",
        componentType: "reef",
        displayOrder: 1,
        geometry: { type: "MultiPolygon", polygons: [{ exterior: [[118.005, 9.005], [118.01, 9.005], [118.01, 9.01], [118.005, 9.01], [118.005, 9.005]] }] },
      },
    ],
    ordinanceDetails: {
      ordinanceNumber: "B6-345",
      title: "B6 Flow Sanctuary Ordinance",
      issuingBody: "City Council",
      relatedLegalBasis: "Ordinance B6-345",
      adoptionDate: "2026-01-05",
      permittedActivities: [{ id: "permitted-1", name: "Subsistence fishing", description: "As provided by law." }],
      prohibitedActivities: [],
      restrictions: [],
      penalties: [],
    },
  } as MPA;

  const currentMpa = { name: "B6 Flow MPA", mpa_type: "marine sanctuary", declared_area_ha: "10.2500", location_description: "Old cove" };
  const proposedMetadata = mapMpaMetadataInput({
    name: "B6 Flow MPA",
    mpaType: "marine sanctuary",
    declaredAreaHa: 12.5,
    locationDescription: "North cove",
  }, false);

  return {
    mpaCreate: buildManualMpaEntryPayload(newMpa),
    mpaUpdate: {
      ...changedFields(currentMpa, proposedMetadata),
      declared_area_source: declaredAreaSourcePayload({ justification: "Survey revision", sourceReference: "Field survey report 2026, p. 4" }),
    },
    componentCreate: mapSpatialComponentInput({ name: "B6 Inner Buffer", componentType: "buffer", parentComponentId: "{{PARENT_ID}}", displayOrder: 3 }),
    componentUpdate: mapSpatialComponentInput({ name: "B6 Parent Reserve (Revised)" }),
    ordinanceCreate: aggregatePayload({
      metadata: { number: "B6-200", title: "B6 Reef Protection Act", issuingBody: "City Council", summary: null, dateEnacted: null, effectivityDate: null, sourceReference: "Gazette B6-200" },
      dateRoles: [{ role: "adoption", value: "2026-02-01" }],
      mpaAssociations: [{ mpaId: "{{SECOND_MPA_ID}}", relationshipScope: "primary", isPrimary: true }],
      rules: [{ type: "prohibited", label: "No anchoring", description: "Anchoring is prohibited.", scopeType: "entire_mpa", scope: null, spatialComponentId: null, iconKey: null, penaltyAmount: null, penaltyCurrency: null }],
    }),
    ordinanceCorrection: correctionPayload({
      correctionReason: "Title typo in the encoded record.",
      sourceReference: "",
      sourceDocumentId: "{{DOC_ID}}",
      metadata: { title: "B6 Flow Ordinance (Corrected)" },
      rules: [{ ruleId: "{{RULE_ID}}", description: "Allowed from 6am to 6pm." }],
    }),
  };
}

test("Staff proposal payloads built by the UI match the shared backend contract fixture", () => {
  const payloads = JSON.parse(JSON.stringify(buildPayloads()));
  if (process.env.UPDATE_PROPOSAL_FIXTURE === "1" || !existsSync(FIXTURE)) {
    mkdirSync(dirname(FIXTURE), { recursive: true });
    writeFileSync(FIXTURE, `${JSON.stringify(payloads, null, 2)}\n`);
  }
  assert.deepEqual(payloads, JSON.parse(readFileSync(FIXTURE, "utf8")));
  // Proposals never carry a publication bypass, and only changed MPA fields are proposed.
  for (const component of payloads.mpaCreate.components) assert.equal(component.apply_immediately, false);
  assert.deepEqual(Object.keys(payloads.mpaUpdate).sort(), ["declared_area_ha", "declared_area_source", "location_description"]);
});
