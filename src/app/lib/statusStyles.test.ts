import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { STATUS_STYLES, statusKey, statusStyle, type StatusVariant } from "./statusStyles.ts";

const VARIANTS: StatusVariant[] = ["neutral", "info", "success", "warning", "danger", "muted"];
const ENUMS = readFileSync(new URL("../../../backend/apps/domain/models/enums.py", import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** Backend enum classes whose values are rendered as workflow status in the UI. */
const STATUS_ENUMS = [
  "UserStatus", "MpaStatus", "GeometryLifecycleStatus", "VerificationStatus", "BoundaryVersionStatus", "SpatialComponentStatus",
  "OrdinanceLegalStatus", "OrdinanceLifecycleStatus", "SpatialPointStatus", "AssessmentStatus", "IncidentReviewStatus",
  "IncidentOperationalStatus", "IncidentSeverity", "IncidentPriority", "ApprovalStatus",
];

function enumValues(name: string): string[] {
  const start = ENUMS.indexOf(`class ${name}(models.TextChoices):`);
  assert.ok(start >= 0, `${name} exists in enums.py`);
  const next = ENUMS.indexOf("\nclass ", start + 1);
  const body = ENUMS.slice(start, next === -1 ? undefined : next);
  return [...body.matchAll(/=\s*"([^"]+)",\s*"/g)].map((match) => match[1]);
}

test("every backend workflow status has an explicit semantic style (no screen needs its own colour)", () => {
  const missing: string[] = [];
  for (const name of STATUS_ENUMS) {
    const values = enumValues(name);
    assert.ok(values.length > 0, `${name} has values`);
    for (const value of values) if (!(statusKey(value) in STATUS_STYLES)) missing.push(`${name}.${value}`);
  }
  assert.deepEqual(missing, [], "statuses without an entry in STATUS_STYLES");
});

test("Research request / credential / claim states are covered", () => {
  for (const value of ["pending", "approved", "rejected", "active", "revoked", "expired", "unclaimed", "claimed", "invalidated"]) {
    assert.ok(statusKey(value) in STATUS_STYLES, value);
  }
});

test("each style has a valid variant, a non-empty visible label and an icon (colour is never the only signal)", () => {
  for (const [key, style] of Object.entries(STATUS_STYLES)) {
    assert.ok(VARIANTS.includes(style.variant), `${key}: variant`);
    assert.ok(style.label.trim().length > 0, `${key}: label`);
    assert.ok(["circle", "clock", "check", "alert", "x", "archive"].includes(style.icon), `${key}: icon`);
  }
});

test("semantic grouping: neutral/draft, info/pending, success/verified, warning/returned, danger/rejected, muted/archived", () => {
  const variant = (value: string) => statusStyle(value).variant;
  assert.deepEqual(["draft", "unreviewed"].map(variant), ["neutral", "neutral"]);
  assert.deepEqual(["pending", "pending_review", "submitted", "Investigating"].map(variant), ["info", "info", "info", "info"]);
  assert.deepEqual(["verified", "approved", "Resolved", "active", "reviewed"].map(variant), ["success", "success", "success", "success", "success"]);
  assert.deepEqual(["returned", "unresolved", "High"].map(variant), ["warning", "warning", "warning"]);
  assert.deepEqual(["rejected", "Critical", "revoked", "repealed"].map(variant), ["danger", "danger", "danger", "danger"]);
  assert.deepEqual(["archived", "retired", "historical", "inactive"].map(variant), ["muted", "muted", "muted", "muted"]);
});

test("backend casing and spacing variants resolve to the same style; unknown values stay readable", () => {
  assert.equal(statusKey("Pending review"), "pending_review");
  assert.equal(statusKey(" PENDING-REVIEW "), "pending_review");
  assert.equal(statusStyle("Pending review"), statusStyle("pending_review"));
  assert.equal(statusStyle("Open").label, "Open");
  const unknown = statusStyle("awaiting_site_visit");
  assert.deepEqual([unknown.variant, unknown.label], ["neutral", "Awaiting site visit"]);
  assert.equal(statusStyle(null).label, "Unknown");
  assert.equal(statusStyle("  ").label, "Unknown");
});

test("StatusBadge always renders the text label, marks its icon decorative, and uses only semantic variants", () => {
  const source = readFileSync(new URL("../components/ds/StatusBadge.tsx", import.meta.url), "utf8");
  assert.match(source, /\{label \?\? style\.label\}/);
  assert.match(source, /aria-hidden="true"/);
  assert.match(source, /variant=\{style\.variant\}/);
  assert.equal(/\b(?:bg|text|border)-(?:slate|gray|red|green|blue|amber|white)\b/.test(source), false, "no palette classes");
});
