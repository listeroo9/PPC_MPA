import assert from "node:assert/strict";
import test from "node:test";

import {
  ESTABLISHMENT_DATE_FUTURE_MESSAGE,
  ESTABLISHMENT_DATE_INVALID_MESSAGE,
  establishmentDateError,
  ESTABLISHMENT_DATE_TIME_ZONE,
  manilaTodayIso,
} from "./establishmentDate.ts";

const TODAY = "2026-12-08";

test("past, today and missing establishment dates are valid", () => {
  assert.equal(establishmentDateError("2012-05-14", undefined, TODAY), "");
  assert.equal(establishmentDateError(TODAY, undefined, TODAY), "");
  assert.equal(establishmentDateError("", undefined, TODAY), "");
  assert.equal(establishmentDateError("   ", "2012-05-14", TODAY), "", "clearing a recorded date stays possible");
});

test("a new or changed future date is refused", () => {
  assert.equal(establishmentDateError("2026-12-09", undefined, TODAY), ESTABLISHMENT_DATE_FUTURE_MESSAGE);
  assert.equal(establishmentDateError("2027-01-01", "2012-05-14", TODAY), ESTABLISHMENT_DATE_FUTURE_MESSAGE);
});

test("a later date the record already holds is kept, not invalidated", () => {
  assert.equal(establishmentDateError("2027-03-01", "2027-03-01", TODAY), "");
  assert.equal(establishmentDateError("2027-03-02", "2027-03-01", TODAY), ESTABLISHMENT_DATE_FUTURE_MESSAGE);
});

test("malformed or impossible dates are invalid, distinct from future dates", () => {
  for (const value of ["2026-02-30", "2026-13-01", "12/05/2012", "2012-5-14"]) {
    assert.equal(establishmentDateError(value, undefined, TODAY), ESTABLISHMENT_DATE_INVALID_MESSAGE, value);
  }
});

test("a partly typed date is invalid, not missing", () => {
  assert.equal(establishmentDateError("", undefined, TODAY, true), ESTABLISHMENT_DATE_INVALID_MESSAGE);
  assert.equal(establishmentDateError("", undefined, TODAY, false), "");
});

test("today is the Asia/Manila calendar date (UTC+8, no daylight saving), rolling over at Manila midnight", () => {
  assert.equal(ESTABLISHMENT_DATE_TIME_ZONE, "Asia/Manila");
  // 15:59:59.999 UTC is 23:59:59.999 in Manila; 16:00 UTC is Manila midnight.
  assert.equal(manilaTodayIso(new Date("2026-12-08T15:59:59.999Z")), "2026-12-08");
  assert.equal(manilaTodayIso(new Date("2026-12-08T16:00:00.000Z")), "2026-12-09");
  assert.equal(manilaTodayIso(new Date("2026-12-31T16:00:00.000Z")), "2027-01-01", "year rollover");
  assert.equal(manilaTodayIso(new Date("2028-02-28T16:00:00.000Z")), "2028-02-29", "leap day");
  assert.equal(manilaTodayIso(new Date("2026-12-07T16:00:00.000Z")), "2026-12-08");
});

test("around Manila midnight, today is accepted and the next Manila day is refused, as on the backend", () => {
  const justBefore = manilaTodayIso(new Date("2026-12-08T15:59:00Z"));
  const justAfter = manilaTodayIso(new Date("2026-12-08T16:01:00Z"));
  assert.equal(establishmentDateError("2026-12-08", undefined, justBefore), "");
  assert.equal(establishmentDateError("2026-12-09", undefined, justBefore), ESTABLISHMENT_DATE_FUTURE_MESSAGE);
  assert.equal(establishmentDateError("2026-12-09", undefined, justAfter), "", "the new Manila day is today");
  assert.equal(establishmentDateError("", undefined, justAfter), "", "missing stays valid");
  assert.equal(establishmentDateError("2027-03-01", "2027-03-01", justAfter), "", "a held later date stays valid");
});

test("the result does not depend on the process (browser) time zone", () => {
  // This file is run under several TZ values; the instant alone decides the Manila date.
  const processZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.equal(manilaTodayIso(new Date("2026-12-08T17:30:00Z")), "2026-12-09", `in ${processZone}`);
  assert.equal(manilaTodayIso(new Date("2026-12-08T02:00:00Z")), "2026-12-08", `in ${processZone}`);
});
