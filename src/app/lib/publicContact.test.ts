import assert from "node:assert/strict";
import test from "node:test";
import { getPublicContactLinks } from "./publicContact.ts";

test("public contact actions are generated only for configured valid values", () => {
  assert.deepEqual(
    getPublicContactLinks("+63 (48) 434-1234", "office@example.org"),
    {
      phoneHref: "tel:+63484341234",
      emailHref: "mailto:office@example.org",
    },
  );
  assert.deepEqual(getPublicContactLinks("", ""), {});
  assert.deepEqual(getPublicContactLinks("call soon", "not-an-email"), {});
});
