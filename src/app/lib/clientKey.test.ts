import assert from "node:assert/strict";
import test from "node:test";
import { createClientKey } from "./clientKey.ts";

test("client keys use randomUUID when the secure-context API is available", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { randomUUID: () => "test-uuid" },
  });

  try {
    assert.equal(createClientKey("rule"), "rule-test-uuid");
  } finally {
    if (original) Object.defineProperty(globalThis, "crypto", original);
    else Reflect.deleteProperty(globalThis, "crypto");
  }
});

test("client keys remain unique without randomUUID in a non-secure context", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: {},
  });

  try {
    const first = createClientKey("draft");
    const second = createClientKey("draft");
    assert.match(first, /^draft-[a-z0-9]+-[a-z0-9]+-[a-z0-9]+$/);
    assert.notEqual(first, second);
  } finally {
    if (original) Object.defineProperty(globalThis, "crypto", original);
    else Reflect.deleteProperty(globalThis, "crypto");
  }
});
