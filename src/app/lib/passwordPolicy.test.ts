import assert from "node:assert/strict";
import test from "node:test";
import { PASSWORD_HINT, PASSWORD_MESSAGES, passwordProblems } from "./passwordPolicy.ts";

test("length boundaries: 7 is too short, 8 and 64 are accepted, 65 is too long", () => {
  assert.deepEqual(passwordProblems("abcde1!"), [PASSWORD_MESSAGES.tooShort]);
  assert.deepEqual(passwordProblems("abcdef1!"), []);
  assert.deepEqual(passwordProblems(`a1!${"x".repeat(61)}`), []);
  assert.deepEqual(passwordProblems(`a1!${"x".repeat(62)}`), [PASSWORD_MESSAGES.tooLong]);
});

test("a number and a special character are required, but no upper/lower-case mix", () => {
  assert.deepEqual(passwordProblems("abcdefg!"), [PASSWORD_MESSAGES.noNumber]);
  assert.deepEqual(passwordProblems("abcdefg1"), [PASSWORD_MESSAGES.noSpecial]);
  assert.deepEqual(passwordProblems("abcdefgh"), [PASSWORD_MESSAGES.noNumber, PASSWORD_MESSAGES.noSpecial]);
  assert.deepEqual(passwordProblems("alllowercase1!"), [], "no mixed case needed");
  assert.deepEqual(passwordProblems("ALLUPPERCASE1!"), [], "no mixed case needed");
});

test("spaces are not special characters, but a passphrase with a symbol is fine; non-ASCII letters are not specials", () => {
  assert.deepEqual(passwordProblems("my pass phrase 7"), [PASSWORD_MESSAGES.noSpecial]);
  assert.deepEqual(passwordProblems("my pass phrase 7!"), []);
  assert.deepEqual(passwordProblems("ünïcödé-9x"), []);
  assert.deepEqual(passwordProblems("ünïcödé9xé"), [PASSWORD_MESSAGES.noSpecial]);
});

test("length counts characters, not UTF-16 units (emoji are one character each)", () => {
  assert.deepEqual(passwordProblems("😀😀😀😀😀😀1"), [PASSWORD_MESSAGES.tooShort], "7 characters (all emoji count as specials)");
  assert.deepEqual(passwordProblems("😀😀😀😀😀😀😀1"), []);
});

test("the hint states every rule shown to the user", () => {
  for (const phrase of ["8 to 64 characters", "one number", "one special character", "common"]) assert.ok(PASSWORD_HINT.includes(phrase), phrase);
});
