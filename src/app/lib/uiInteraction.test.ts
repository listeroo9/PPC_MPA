import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/** Phase U (UX laws): source-level guards for the interaction decisions that are not worth a full browser flow each. */
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("destructive emphasis lives on the CONFIRMATION, not on the action that only opens it", () => {
  const approvals = read("pages/AdminApprovals.tsx");
  assert.match(approvals, /variant="secondary" onClick=\{\(\) => openDecision\("reject"\)\}/, "the Reject that opens the decision dialog is an attention-level secondary action");
  assert.match(approvals, /variant=\{decisionDialog === "reject" \? "destructive" : "default"\}/, "the confirmation of a rejection is the destructive button");
  assert.equal(/label: "Reject"[^}]*destructive: true/.test(approvals), false, "the row-menu Reject only opens the dialog too");
  const icons = read("components/OrdinanceIconLibraryManager.tsx");
  assert.equal(/<Button[^>]*text-danger/.test(icons), false, "no ad-hoc red ghost delete buttons: they use the shared variants");
  assert.match(icons, /aria-label=\{`Delete icon \$\{icon\.name\}`\}/, "the per-icon delete has an accessible name that says which icon");
  assert.match(icons, /<Trash2 aria-hidden="true" \/>Delete/, "a trash icon and the verb: meaning is not colour alone");
});

test("read-only dialogs have no footer that only repeats Close (the X, Escape and the backdrop already do it)", () => {
  for (const file of ["pages/FieldIncidentManagement.tsx", "pages/ResearchApiAccess.tsx", "pages/ManagementEffectiveness.tsx", "components/MeatAssessmentForm.tsx"]) {
    assert.equal(/>Close<\/Button>/.test(read(file)), false, `${file}: no Close-only footer button`);
  }
  // a Close that sits beside real workflow actions is kept
  assert.match(read("pages/ResearchDataRequests.tsx"), /onClick=\{closeDetail\}>Close<\/Button>/, "Close beside Re-issue / Approve / Reject stays");
});

test("immediate feedback and input tolerance: Mark all read shows its pending state; the login email is trimmed and the password never is", () => {
  assert.match(read("pages/StaffNotifications.tsx"), /loading=\{markingAllRead\}/);
  const login = read("pages/Login.tsx");
  assert.match(login, /login\(email\.trim\(\), password\)/);
  assert.equal(/password\.trim\(\)/.test(login), false, "passwords are never altered");
});

test("touch targets: the shared primitives that were measured below 44px now carry a coarse-pointer size", () => {
  assert.match(read("components/ui/button.tsx"), /sm: "[^"]*pointer-coarse:min-w-11/, "compact buttons: 44px wide on touch even with a short label");
  assert.match(read("components/ui/tabs.tsx"), /pointer-coarse:h-11/, "tab triggers");
  assert.match(read("components/ui/switch.tsx"), /pointer-coarse:after:-inset-y-3\.5/, "switches get a hit-area");
  assert.match(read("components/PasswordInput.tsx"), /pointer-coarse:size-11/, "the show/hide password toggle");
  assert.match(read("layouts/shell/AccountMenu.tsx"), /pointer-coarse:min-w-11/, "the account button");
  assert.match(read("../styles/buttons.css"), /label:has\(> input\[type="checkbox"\]/, "checkbox rows");
});
