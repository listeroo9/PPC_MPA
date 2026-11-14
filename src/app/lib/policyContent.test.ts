import assert from "node:assert/strict";
import test from "node:test";

import { contactLine, DATA_PRIVACY_ACT, privacySections, termsSections, type PolicyContact, type PolicySection } from "./policyContent.ts";

const configured: PolicyContact = { systemName: "Puerto Princesa MPA Management System", organization: "City Environment Office", email: "mpa@example.test", phone: "+63 48 000 0000" };
const bare: PolicyContact = { systemName: "Puerto Princesa MPA Management System", organization: "", email: "", phone: "" };
const text = (sections: PolicySection[]) => sections.flatMap((section) => [section.title, ...(section.paragraphs ?? []), ...(section.items ?? []), section.closing ?? ""]).join("\n");

test("Terms: the required sections are present, in order, with real content", () => {
  const sections = termsSections(configured);
  assert.deepEqual(sections.map((section) => section.title), [
    "Purpose and acceptance", "Authorized access", "Account responsibility", "Appropriate use", "Accuracy of records and submissions",
    "Audit and accountability", "Roles and approvals", "System availability", "Privacy", "Changes to these Terms",
  ]);
  for (const section of sections) assert.ok((section.paragraphs?.length ?? 0) + (section.items?.length ?? 0) > 0, `${section.title} has content`);
  const body = text(sections);
  assert.match(body, /Privacy Policy/, "the Terms refer to the Privacy Policy");
  const use = text(sections.filter((section) => section.id === "use"));
  for (const prohibited of ["not authorized to use", "misuse the privileges", "alter, delete or destroy", "bypass security", "approval controls", "unlawful"]) assert.ok(use.includes(prohibited), `appropriate use covers: ${prohibited}`);
});

test("Privacy: the required sections are present and the Data Privacy Act is cited by its exact name", () => {
  const sections = privacySections(configured);
  assert.deepEqual(sections.map((section) => section.title), [
    "Scope", "Information processed", "Purpose of processing", "Privacy framework", "Access and disclosure", "Security", "Retention", "Your rights", "Contact", "Changes to this policy",
  ]);
  const body = text(sections);
  assert.equal(DATA_PRIVACY_ACT, "Republic Act No. 10173, also known as the Data Privacy Act of 2012");
  assert.ok(body.includes("Republic Act No. 10173"), "RA 10173 is referenced");
  assert.ok(body.includes("Data Privacy Act of 2012"), "by its correct name");
});

test("nothing is invented: no retention period, no compliance claim, no fabricated contact or data categories", () => {
  for (const contact of [configured, bare]) {
    const body = text([...termsSections(contact), ...privacySections(contact)]);
    assert.equal(/\b\d+\s*(days?|weeks?|months?|years?)\b/i.test(body), false, "no retention duration");
    assert.equal(/fully compliant|in compliance with all|guarantee[sd]? compliance|100%|uptime/i.test(body), false, "no compliance or uptime claim");
    assert.equal(/privacy@|dpo@|data protection officer|phone number|home address|date of birth|financial/i.test(body), false, "no invented contact or data categories");
    assert.equal(/effective (date|as of)|last updated/i.test(body), false, "no invented effective date");
  }
});

test("contact details come only from the configured settings and are omitted when absent", () => {
  assert.equal(contactLine(configured), "mpa@example.test · +63 48 000 0000");
  assert.equal(contactLine({ ...configured, phone: "" }), "mpa@example.test");
  assert.equal(contactLine(bare), null);
  assert.ok(text(privacySections(configured)).includes("mpa@example.test"));
  assert.ok(text(termsSections(configured)).includes("mpa@example.test"));
  const without = text([...termsSections(bare), ...privacySections(bare)]);
  assert.equal(/@/.test(without), false, "no address is printed when none is configured");
  assert.ok(without.includes("system administrators"), "the generic route remains");
});
