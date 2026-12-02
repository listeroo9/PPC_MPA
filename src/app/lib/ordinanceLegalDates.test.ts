import assert from "node:assert/strict";
import test from "node:test";

import { recordedLegalDates, recordedLegalDateText, singleRecordedDate } from "./ordinanceLegalDates.ts";

test("current role names read as the plain date", () => {
  const rows = [{ role: "adoption", value: "2007-04-16" }, { role: "approval", value: "2007-05-21" }];
  const adoption = recordedLegalDates(rows, "adoption");
  assert.deepEqual(adoption, [{ value: "2007-04-16", roles: ["adoption"] }]);
  assert.equal(singleRecordedDate(adoption), "2007-04-16");
  assert.equal(recordedLegalDateText(adoption, "adoption"), "2007-04-16");
  assert.equal(recordedLegalDateText(recordedLegalDates(rows, "approval"), "approval"), "2007-05-21");
});

test("historical role names are recognised and named, never renamed", () => {
  const rows = [{ role: "adopted", value: "2004-01-05" }, { role: "mayor_approved", value: "2004-01-20" }, { role: "Approved", value: "2004-01-20" }];
  const adoption = recordedLegalDates(rows, "adoption");
  assert.deepEqual(adoption, [{ value: "2004-01-05", roles: ["adopted"] }]);
  assert.equal(recordedLegalDateText(adoption, "adoption"), "2004-01-05 (recorded as “adopted”)");
  const approval = recordedLegalDates(rows, "approval");
  assert.deepEqual(approval, [{ value: "2004-01-20", roles: ["mayor_approved", "Approved"] }], "same value, both stored role names kept");
  assert.equal(singleRecordedDate(approval), "2004-01-20");
  assert.equal(recordedLegalDateText(approval, "approval"), "2004-01-20 (recorded as “mayor_approved”, “Approved”)");
  assert.equal(recordedLegalDateText(recordedLegalDates([{ role: "adoption", value: "2004-01-05" }, { role: "adopted", value: "2004-01-05" }], "adoption"), "adoption"),
    "2004-01-05 (also recorded as “adopted”)");
});

test("conflicting recorded dates are all shown and no single date is chosen", () => {
  const rows = [{ role: "adopted", value: "2004-02-01" }, { role: "adoption", value: "2004-01-05" }];
  const adoption = recordedLegalDates(rows, "adoption");
  assert.equal(singleRecordedDate(adoption), "", "a conflict is not resolved by picking one");
  assert.equal(recordedLegalDateText(adoption, "adoption"), "2004-01-05; 2004-02-01 (recorded as “adopted”) — the recorded dates differ");
});

test("nothing recorded, other roles and blank values are not dates", () => {
  assert.deepEqual(recordedLegalDates(undefined, "adoption"), []);
  assert.equal(recordedLegalDateText([], "adoption"), undefined);
  const rows = [{ role: "effective", value: "2004-03-01" }, { role: "session", value: "2004-01-01" }, { role: "adoption", value: " " }];
  assert.deepEqual(recordedLegalDates(rows, "adoption"), [], "no other legal date stands in for adoption");
  assert.deepEqual(recordedLegalDates(rows, "approval"), []);
});
