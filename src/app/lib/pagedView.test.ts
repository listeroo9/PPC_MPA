import assert from "node:assert/strict";
import test from "node:test";

import { slideBetween } from "./usePagedList.ts";

test("paper direction: a higher page is Next, a lower page is Previous, and only within the same query", () => {
  const at = (key: string, page: number | null) => ({ key, page });
  assert.equal(slideBetween(at("q", 1), at("q", 2)), "next");
  assert.equal(slideBetween(at("q", 3), at("q", 2)), "previous");
  assert.equal(slideBetween(at("q", 1), at("q", 3)), "next", "a jump forward is still forward");
  assert.equal(slideBetween(null, at("q", 1)), "none", "the first rows do not slide");
  assert.equal(slideBetween(at("q", null), at("q", 1)), "none", "rows arriving after a clear do not slide");
  assert.equal(slideBetween(at("q", 2), at("q", 2)), "none", "a reload of the same page does not slide");
  assert.equal(slideBetween(at("a", 2), at("b", 1)), "none", "a filter change swaps the rows without a slide");
  assert.equal(slideBetween(at("a", 1), at("b", 3)), "none");
});
