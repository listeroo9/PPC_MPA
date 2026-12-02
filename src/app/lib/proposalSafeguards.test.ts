import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../api/errors.ts";
import {
  applySafeguardAnswer,
  changedFields,
  describeProposalError,
  promptForSafeguard,
  proposalRefused,
  runWithSafeguards,
  safeguardIssue,
  SafeguardCancelled,
  type SafeguardExtras,
  type SafeguardPrompt,
} from "./proposalSafeguards.ts";

const issueError = (code: string, context: Record<string, unknown> = {}, status = 409) =>
  new ApiError("detail", { status, details: { code: "x", detail: "detail", issues: [{ code, detail: `${code} detail`, context }] } });

test("safeguard issues map to the prompt the server asked for", () => {
  assert.equal(safeguardIssue(new Error("plain")), null);
  assert.equal(safeguardIssue(new ApiError("no issues", { status: 400, details: { detail: "x" } })), null);
  const visibility = promptForSafeguard(safeguardIssue(issueError("unacknowledged_public_visibility_conflict", { mpa_id: "m-1", mpa_name: "Reef MPA" }))!);
  assert.deepEqual(visibility, { kind: "visibility", mpaId: "m-1", mpaName: "Reef MPA", message: "unacknowledged_public_visibility_conflict detail" });
  assert.equal(promptForSafeguard(safeguardIssue(issueError("declared_area_source_required", {}, 400))!, { mpaId: "m-1" })?.kind, "areaSource");
  assert.equal(promptForSafeguard(safeguardIssue(issueError("mpa_identity_confirmation_required", {}, 400))!)?.kind, "confirm");
  assert.equal(promptForSafeguard(safeguardIssue(issueError("ordinance_number_confirmation_required", {}, 400))!)?.kind, "confirm");
  assert.equal(promptForSafeguard(safeguardIssue(issueError("stale_proposal"))!), null);
});

test("writes retry only with what the user explicitly provided, and cancellation saves nothing", async () => {
  const seen: SafeguardExtras[] = [];
  const asked: SafeguardPrompt[] = [];
  const result = await runWithSafeguards(async (extras) => {
    seen.push(extras);
    if (!extras.acknowledgement) throw issueError("unacknowledged_public_visibility_conflict", { mpa_id: "m-1", mpa_name: "Reef MPA" });
    if (!extras.areaSource) throw issueError("declared_area_source_required", {}, 400);
    return "saved";
  }, async (prompt) => {
    asked.push(prompt);
    return prompt.kind === "areaSource" ? { justification: "Survey", sourceReference: "Report p.4" } : true;
  }, { mpaId: "m-1" });
  assert.equal(result, "saved");
  assert.deepEqual(asked.map((prompt) => prompt.kind), ["visibility", "areaSource"]);
  assert.deepEqual(seen, [
    {},
    { acknowledgement: { mpaId: "m-1" } },
    { acknowledgement: { mpaId: "m-1" }, areaSource: { justification: "Survey", sourceReference: "Report p.4" } },
  ]);

  let attempts = 0;
  await assert.rejects(
    runWithSafeguards(async () => { attempts += 1; throw issueError("mpa_identity_confirmation_required", {}, 400); }, async () => false),
    SafeguardCancelled,
  );
  assert.equal(attempts, 1, "a cancelled prompt does not retry");

  // A safeguard already answered is not answered again automatically (state changed: surface the error).
  await assert.rejects(
    runWithSafeguards(async () => { throw issueError("unacknowledged_public_visibility_conflict", { mpa_id: "m-2" }); }, async () => true),
    (error: unknown) => error instanceof ApiError && !(error instanceof SafeguardCancelled),
  );
  // Other errors pass through untouched.
  const stale = issueError("stale_proposal");
  await assert.rejects(runWithSafeguards(async () => { throw stale; }, async () => true), (error) => error === stale);
});

test("only changed metadata fields are proposed, comparing numbers and blanks sensibly", () => {
  assert.deepEqual(
    changedFields(
      { name: "Reef MPA", declared_area_ha: "10.2500", sitio: null, location_description: "Old" },
      { name: "Reef MPA", declared_area_ha: 10.25, sitio: "", location_description: "New", barangay: null },
    ),
    { location_description: "New" },
  );
  assert.deepEqual(changedFields({ declared_area_ha: "10.2500" }, { declared_area_ha: 12.5 }), { declared_area_ha: 12.5 });
});

test("refused proposals keep the server's field-level reasons in a displayable ApiError", () => {
  const invalid = new ApiError("The proposed payload is invalid.", {
    status: 400,
    details: { issues: [{ code: "approval_payload_invalid", detail: "The proposed payload is invalid.", context: { errors: { metadata: { title: ["This field is required."] } } } }] },
  });
  assert.equal(describeProposalError(invalid), "The proposed payload is invalid. metadata.title: This field is required..");
  const refused = proposalRefused(invalid);
  assert.ok(refused instanceof ApiError);
  assert.equal(refused.status, 400);
  assert.match(refused.message, /metadata\.title/);
  const cancelled = new SafeguardCancelled();
  assert.equal(proposalRefused(cancelled), cancelled);
  assert.ok(cancelled instanceof ApiError, "cancellation displays through ApiError-aware forms");
  assert.equal(proposalRefused(new Error("network down")).message, "network down");
});

test("UX-11B: a legal-impact confirmation prompt lists the server's summaries and answers with its exact fingerprint", () => {
  const issue = {
    code: "legal_impact_confirmation_required",
    detail: "This correction changes calculated legal standing.",
    context: { confirmation: "fp-123", impacts: [{ summary: "MPA A as of 2026-12-02: current → amended." }, { kind: "public_effectivity" }] },
  };
  const prompt = promptForSafeguard(issue);
  assert.equal(prompt?.kind, "confirm");
  assert.deepEqual(prompt && prompt.kind === "confirm" ? prompt.details : null, ["MPA A as of 2026-12-02: current → amended."]);
  assert.deepEqual(applySafeguardAnswer({}, prompt!, issue, true), { legalImpactConfirmation: "fp-123" });
  assert.equal(promptForSafeguard({ code: "legal_date_correction_conflict", detail: "Inconsistent.", context: {} }), null, "an invalid correction is never confirmable");
  assert.equal(promptForSafeguard({ code: "legal_impact_confirmation_required", detail: "x", context: {} }), null, "no fingerprint, no confirmation");
});
