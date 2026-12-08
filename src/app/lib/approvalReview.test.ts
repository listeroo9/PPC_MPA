import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../api/errors.ts";
import {
  classifyDecisionError,
  componentHierarchy,
  declaredAreaSource,
  mayHideFromPublicMap,
  operationLabel,
  requestReasonFor,
  requestTitle,
  reviewComponentCreate,
  reviewComponentUpdate,
  reviewMpaCreate,
  reviewMpaUpdate,
  reviewOrdinanceCorrection,
  reviewOrdinanceCreate,
} from "./approvalReview.ts";
import { canDecideApprovalRequest, isDecidableApprovalOperation } from "./approvalSelectors.ts";

test("every Phase 2B operation has a label and is decidable by Admins only", () => {
  const supported = [
    ["mpa", "create", "New MPA"],
    ["mpa", "update", "MPA details update"],
    ["mpa_component", "create", "New component"],
    ["mpa_component", "update", "Component update"],
    ["ordinance", "create", "New ordinance"],
    ["ordinance", "update", "Ordinance correction"],
    ["ordinance", "amend", "Ordinance amendment"],
    ["ordinance", "replace", "Ordinance replacement"],
    ["ordinance", "repeal", "Ordinance repeal"],
    ["mpa_boundary", "update", "Boundary revision"],
    ["mpa", "archive", "MPA archive"],
    ["mpa_component", "retire", "Component retirement"],
  ] as const;
  for (const [requestType, action, label] of supported) {
    assert.equal(operationLabel(requestType, action), label);
    assert.equal(isDecidableApprovalOperation(requestType, action), true);
    assert.equal(canDecideApprovalRequest({ requestType, action, status: "pending" }, true), true);
    assert.equal(canDecideApprovalRequest({ requestType, action, status: "pending" }, false), false);
    assert.equal(canDecideApprovalRequest({ requestType, action, status: "approved" }, true), false);
  }
  assert.equal(isDecidableApprovalOperation("ordinance", "delete"), false);
  assert.equal(isDecidableApprovalOperation("mpa", "delete"), false);
  assert.match(operationLabel("ordinance", "delete"), /unsupported/);
});

test("titles use backend labels for create proposals and ordinance numbers for corrections", () => {
  const base = { targetComponentName: null, targetMpaName: null, targetOrdinanceId: "ord-1", targetOrdinanceNumber: null, proposalLabel: null };
  assert.equal(requestTitle({ ...base, requestType: "mpa", action: "create", proposalLabel: "Lacson Reef (new MPA)" }), "Lacson Reef (new MPA)");
  assert.equal(requestTitle({ ...base, requestType: "ordinance", action: "update", targetOrdinanceNumber: "345" }), "Ordinance 345");
  assert.equal(requestTitle({ ...base, requestType: "ordinance", action: "create", targetOrdinanceId: null }), "New ordinance");
  assert.equal(requestTitle({ ...base, requestType: "mpa_component", action: "create", targetMpaName: "Reef MPA" }), "New component in Reef MPA");
});

test("MPA update comparison marks only real changes and reports the declared-area source", () => {
  const review = reviewMpaUpdate(
    { name: "Reef MPA", declared_area_ha: "10.2500", location_description: "Old" },
    {
      name: "Reef MPA",
      declared_area_ha: "12.5",
      location_description: "New",
      declared_area_source: { justification: "Survey revision", source_reference: "Report 2026 p.4" },
    },
  );
  const byField = Object.fromEntries(review.changes.map((row) => [row.field, row]));
  assert.equal(byField.name.changed, false);
  assert.equal(byField.declared_area_ha.changed, true);
  assert.equal(byField.declared_area_ha.current, "10.2500");
  assert.equal(byField.location_description.proposed, "New");
  assert.equal("declared_area_source" in byField, false, "the provenance envelope is not shown as a field");
  assert.deepEqual(review.areaSource, {
    justification: "Survey revision",
    sourceOrdinanceId: null,
    sourceReference: "Report 2026 p.4",
    referenceUnverified: true,
  });
  assert.equal(declaredAreaSource({ name: "x" }), null);
  assert.equal(declaredAreaSource({ declared_area_source: { justification: "j", source_ordinance_id: "o-1" } })?.referenceUnverified, false);
});

test("component reviews resolve parent names and flag moves to top level", () => {
  const names = (id: string) => ({ "p-1": "Parent Reserve", "p-2": "Other Zone" } as Record<string, string>)[id];
  const update = reviewComponentUpdate(
    { component: { name: "Child", parent_component_id: "p-1", status: "active" } },
    { parent_component_id: null, name: "Child" },
    names,
  );
  const parent = update.changes.find((row) => row.field === "parent_component_id")!;
  assert.equal(parent.current, "Parent Reserve");
  assert.equal(parent.proposed, "None (top level)");
  assert.equal(update.parentChanged, true);
  assert.equal(update.movesToTopLevel, true);
  assert.equal(update.status, "active");

  const create = reviewComponentCreate({ parent: { status: "active" } }, { name: "Buffer", component_type: "buffer", parent_component_id: "p-2", display_order: 3 }, names);
  assert.equal(create.topLevel, false);
  assert.equal(create.rows.find((row) => row.label === "Parent component")?.value, "Other Zone");
  assert.equal(create.parentStatus, "active");
  assert.equal(reviewComponentCreate({}, { name: "Top", component_type: "zone", display_order: 0 }).topLevel, true);
});

test("ordinance correction compares metadata, rules, sections and association actions with the stored aggregate", () => {
  const previous = {
    ordinance: { ordinance_id: "o-1", title: "Sanctuary Act", ordinance_number: "100" },
    rules: [{ rule_id: "r-1", rule_label: "Snorkeling", description: "Daylight" }],
    sections: [{ section_id: "s-1", section_label: "Sec 1", content: "Text" }],
    mpa_links: [{ mpa_id: "m-1", relationship_scope: "primary", is_primary: true }],
    relationships: [{ relationship_type: "amends", source_ordinance_id: "o-2", target_ordinance_id: "o-1", effective_date: null }],
    source_documents: [{ source_document_id: "d-1", file_name: "ord-100.pdf", verification_status: "verified" }],
  };
  const review = reviewOrdinanceCorrection(previous, {
    correction_reason: "Typo",
    source_document_id: "d-1",
    metadata: { title: "Sanctuary Act (Corrected)" },
    rules: [{ rule_id: "r-1", description: "6am to 6pm" }, { rule_id: "r-missing", description: "x" }],
    sections: [{ section_id: "s-1", content: "Corrected" }],
    mpa_associations: [{ action: "add", mpa_id: "m-2", relationship_scope: "applicable" }, { action: "remove", mpa_id: "m-1" }],
  }, (id) => ({ "m-1": "Reef MPA", "m-2": "Bay MPA" } as Record<string, string>)[id]);
  assert.equal(review.reason, "Typo");
  assert.deepEqual(review.sourceDocument, { id: "d-1", label: "ord-100.pdf", verification: "verified" });
  assert.deepEqual(review.metadata.map((row) => [row.field, row.current, row.proposed, row.changed]), [["title", "Sanctuary Act", "Sanctuary Act (Corrected)", true]]);
  assert.equal(review.rules[0].title, "Snorkeling");
  assert.equal(review.rules[0].changes[0].current, "Daylight");
  assert.equal(review.rules[1].missing, true);
  assert.equal(review.sections[0].changes[0].proposed, "Corrected");
  assert.deepEqual(review.associations.map((item) => item.summary), ["Add link to Bay MPA (applicable)", "Remove link to Reef MPA"]);
  assert.deepEqual(review.currentLinks, ["Reef MPA (primary, primary)"]);
  assert.deepEqual(review.relationships, ["amends: other → this ordinance"]);
});

test("ordinance create and new-MPA summaries cover every proposed part", () => {
  const ordinance = reviewOrdinanceCreate({
    metadata: { ordinance_number: "200", title: "Reef Act", issuing_body: "Council" },
    mpa_associations: [{ mpa_id: "m-1", relationship_scope: "primary", is_primary: true }],
    sections: [{ client_key: "a", section_label: "Sec 1", sequence_number: 1, content: "Body" }],
    rules: [{ rule_type: "prohibited", rule_label: "No anchoring", description: "No.", scope_type: "entire_mpa", section_key: "a" }],
    confirm_distinct_instrument: true,
  }, () => "Reef MPA");
  assert.deepEqual(ordinance.metadata.map((row) => row.value), ["200", "Reef Act", "Council"]);
  assert.deepEqual(ordinance.associations, ["Reef MPA (primary, primary)"]);
  assert.equal(ordinance.rules[0].scope, "Entire MPA");
  assert.equal(ordinance.rules[0].section, "a");
  assert.equal(ordinance.distinctInstrumentConfirmed, true);

  const created = reviewMpaCreate({
    mpa: { name: "Lacson Reef", barangay: "Tanabag", declared_area_ha: "500.0000" },
    ordinance: { ordinance_number: "500", title: "Shared", issuing_body: "Council", existing_ordinance_id: "o-9" },
    adoption_date: "2007-04-16",
    components: [
      { client_key: "reef", parent_client_key: "main", name: "Reef I", component_type: "reef", display_order: 1, geometry: { type: "MultiPolygon", coordinates: [] } },
      { client_key: "main", name: "Main", component_type: "sanctuary", display_order: 0, declared_area_ha: "400.0000" },
    ],
    ecosystems: [{ ecosystem_type: "coral-reef", area_value: "120.0000", area_unit: "hectares" }],
    rules: [],
  });
  assert.equal(created.ordinance.mode, "existing");
  assert.equal(created.ordinance.existingOrdinanceId, "o-9");
  assert.deepEqual(created.components.map((row) => [row.key, row.depth]), [["main", 0], ["reef", 1]]);
  assert.equal(created.components[0].declaredAreaHa, "400.0000");
  assert.deepEqual(created.ecosystems, ["coral-reef · 120.0000 hectares"]);
  assert.deepEqual(created.dates, ["Adoption: 2007-04-16"]);
  assert.equal(created.distinctMpaConfirmed, false);
  // the establishment date is shown in the proposal review, or "Not recorded" when the proposal leaves it blank
  const dated = reviewMpaCreate({ mpa: { name: "Dated", date_established: "2004-06-15" }, ordinance: {}, components: [], ecosystems: [], rules: [] });
  assert.deepEqual(dated.mpa.find((row) => row.label === "Date established"), { label: "Date established", value: "2004-06-15" });
  // UX-11B: the proposed new ordinance's enacted and effectivity dates are reviewed with its other details
  const ordinanceDates = reviewMpaCreate({ mpa: { name: "Dated" }, ordinance: { ordinance_number: "9", date_enacted: "2009-02-02", effectivity_date: null }, components: [], ecosystems: [], rules: [] });
  assert.deepEqual(ordinanceDates.ordinance.rows.filter((row) => /Enacted|Effectivity/.test(row.label)), [
    { label: "Enacted date", value: "2009-02-02" },
    { label: "Effectivity date", value: "Not recorded" },
  ]);
  const undated = reviewMpaCreate({ mpa: { name: "Undated", date_established: null }, ordinance: {}, components: [], ecosystems: [], rules: [] });
  assert.deepEqual(undated.mpa.find((row) => row.label === "Date established"), { label: "Date established", value: "Not recorded" });
  assert.deepEqual(componentHierarchy([{ client_key: "x", parent_client_key: "missing", name: "Orphan" }]).map((row) => row.depth), [0]);
});

test("public-map impact preview covers new top-level components, moves to top level and reactivation only", () => {
  const preview = (requestType: "mpa_component" | "mpa", action: "create" | "update" | "reactivate" | "retire", proposedPayload: unknown, previousSnapshot: unknown = {}) =>
    mayHideFromPublicMap({ requestType, action, proposedPayload, previousSnapshot });
  assert.equal(preview("mpa_component", "create", { name: "Top" }), true);
  assert.equal(preview("mpa_component", "create", { name: "Nested", parent_component_id: "p-1" }), false);
  assert.equal(preview("mpa_component", "update", { parent_component_id: null }, { component: { parent_component_id: "p-1" } }), true);
  assert.equal(preview("mpa_component", "update", { name: "Renamed" }, { component: { parent_component_id: "p-1" } }), false);
  assert.equal(preview("mpa_component", "reactivate", {}, { parent_component_id: null }), true);
  assert.equal(preview("mpa_component", "retire", {}, { parent_component_id: null }), true, "retiring a top-level component (Phase 2E-H)");
  assert.equal(preview("mpa_component", "retire", {}, { parent_component_id: "p-1" }), false, "retiring a nested component cannot hide the MPA");
  assert.equal(preview("mpa", "update", { name: "x" }), false);
});

test("decision errors are classified from the backend issue codes", () => {
  const conflict = (code: string, context: unknown = {}, status = 409, bodyCode = "approval_request_conflict") =>
    new ApiError("detail", { status, details: { code: bodyCode, detail: "detail", issues: [{ code, detail: `${code} detail`, context }] } });

  const visibility = classifyDecisionError(conflict("unacknowledged_public_visibility_conflict", { mpa_id: "m-1", mpa_name: "Reef MPA" }));
  assert.deepEqual(visibility, { kind: "visibility", mpaId: "m-1", mpaName: "Reef MPA", message: "unacknowledged_public_visibility_conflict detail" });
  assert.equal(classifyDecisionError(conflict("public_visibility_acknowledgement_unexpected", {}, 400)).kind, "acknowledgementUnexpected");
  const stale = classifyDecisionError(conflict("stale_proposal", { changed_fields: ["rules", "ordinance"] }));
  assert.equal(stale.kind, "stale");
  assert.deepEqual(stale.kind === "stale" && stale.changedFields, ["rules", "ordinance"]);
  const revalidation = classifyDecisionError(conflict("proposal_revalidation_conflict", { issues: [{ code: "approval_payload_invalid", detail: "Name required" }] }));
  assert.equal(revalidation.kind, "revalidation");
  assert.ok(revalidation.kind === "revalidation" && revalidation.issues.includes("Name required"));
  assert.equal(classifyDecisionError(new ApiError("done", { status: 409, details: { code: "approval_request_finalized", detail: "done" } })).kind, "finalized");
  assert.equal(classifyDecisionError(new ApiError("no", { status: 403 })).kind, "forbidden");
  assert.equal(classifyDecisionError(new ApiError("gone", { status: 404 })).kind, "notFound");
  const invalid = classifyDecisionError(conflict("child_outside_parent", {}, 400, "spatial_validation_error"));
  assert.equal(invalid.kind, "invalid");
  assert.equal(classifyDecisionError(new Error("network")).kind, "other");
});

test("MPA update comparison labels short name, municipality and province and flags only real changes", () => {
  const review = reviewMpaUpdate(
    { name: "Reef MPA", short_name: null, municipality: "Old City", province: "Palawan" },
    { short_name: "Reef", municipality: "Puerto Princesa City", province: "Palawan" },
  );
  const rows = Object.fromEntries(review.changes.map((row) => [row.label, row]));
  // POL-03: the review uses the record form's terms (labels only; the compared fields and values are unchanged).
  assert.deepEqual(review.changes.map((row) => row.label), ["Short Name", "Municipality / City", "Province"]);
  assert.deepEqual([rows["Short Name"].current, rows["Short Name"].proposed, rows["Short Name"].changed], ["Not recorded", "Reef", true]);
  assert.deepEqual([rows["Municipality / City"].current, rows["Municipality / City"].proposed, rows["Municipality / City"].changed], ["Old City", "Puerto Princesa City", true]);
  assert.equal(rows.Province.changed, false, "an unchanged value is shown but not flagged");
  // Clearing a field is a change too.
  const cleared = reviewMpaUpdate({ short_name: "Reef" }, { short_name: null });
  assert.deepEqual([cleared.changes[0].current, cleared.changes[0].proposed, cleared.changes[0].changed], ["Reef", "Not recorded", true]);
});

test("POL-03: the review shows readable classification labels for the previous and proposed values", () => {
  const review = reviewMpaUpdate({ mpa_type: "locally-managed" }, { mpa_type: "marine sanctuary" });
  assert.deepEqual(review.changes, [{
    field: "mpa_type", label: "MPA Classification", current: "Locally Managed MPA", proposed: "Marine Sanctuary (earlier classification)", changed: true,
  }]);
  // POL-01: a correction from an earlier value to an adopted one is readable on both sides
  assert.deepEqual(
    reviewMpaUpdate({ mpa_type: "marine reserve" }, { mpa_type: "nipas-seascape" }).changes[0],
    { field: "mpa_type", label: "MPA Classification", current: "Marine Reserve (earlier classification)", proposed: "NIPAS Protected Seascape", changed: true },
  );
  // the stored identifiers still decide whether it changed; an unknown or legacy value stays distinguishable
  assert.equal(reviewMpaUpdate({ mpa_type: "nipas-seascape" }, { mpa_type: "nipas-seascape" }).changes[0].changed, false);
  assert.equal(reviewMpaUpdate({ mpa_type: "lagoon" }, { mpa_type: "marine reserve" }).changes[0].current, "lagoon (unrecognized classification)");
  assert.equal(reviewMpaUpdate({ mpa_type: "core" }, { mpa_type: "marine reserve" }).changes[0].current, "Core Protection (earlier classification)");
  assert.equal(reviewMpaUpdate({ mpa_type: null }, { mpa_type: "marine reserve" }).changes[0].current, "Not recorded");
  const created = reviewMpaCreate({ mpa: { name: "Reef", mpa_type: "nipas-seascape" }, ordinance: {}, components: [], ecosystems: [], rules: [] });
  assert.deepEqual(created.mpa.find((row) => row.label === "MPA Classification"), { label: "MPA Classification", value: "NIPAS Protected Seascape" });
});

test("requestReasonFor shows the correction reason when the request carries no reason, and never overrides a request reason", () => {
  assert.deepEqual(requestReasonFor(null, { correction_reason: "  testing  " }), { text: "testing", source: "correction" });
  assert.deepEqual(requestReasonFor("", { correction_reason: "testing" }), { text: "testing", source: "correction" });
  assert.deepEqual(requestReasonFor("Merged.", { correction_reason: "testing" }), { text: "Merged.", source: "request" });
  assert.equal(requestReasonFor(null, {}), null);
  assert.equal(requestReasonFor(undefined, null), null);
  assert.equal(requestReasonFor(null, { correction_reason: "   " }), null);
  // Only the correction justification is considered: other payload text is not mistaken for a reason.
  assert.equal(requestReasonFor(null, { reason: "x", note: "y" }), null);
});
