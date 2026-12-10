// Ported unchanged from the Replit app's server/key-match.test.ts (node:test → vitest; imports point at server/protrack/).
import assert from "node:assert/strict";
import { test } from 'vitest';
import { matchKey } from '../../../server/protrack/key-match';

test("current key is accepted", () => {
  assert.equal(matchKey("alpha-key", "alpha-key", "beta-key"), "current");
  assert.equal(matchKey("alpha-key", "alpha-key", undefined), "current");
});

test("next key is accepted", () => {
  assert.equal(matchKey("beta-key", "alpha-key", "beta-key"), "next");
  assert.equal(matchKey("beta-key", undefined, "beta-key"), "next");
});

test("wrong key is rejected", () => {
  assert.equal(matchKey("wrong", "alpha-key", "beta-key"), "none");
  assert.equal(matchKey("alpha-ke", "alpha-key", "beta-key"), "none");
  assert.equal(matchKey(["alpha-key"], "alpha-key", "beta-key"), "none");
  assert.equal(matchKey(undefined, "alpha-key", "beta-key"), "none");
});

test("empty key never matches, even against empty configuration", () => {
  assert.equal(matchKey("", "alpha-key", "beta-key"), "none");
  assert.equal(matchKey("", "", ""), "none");
  assert.equal(matchKey("", "", "beta-key"), "none");
});

test("no configured key rejects everything", () => {
  assert.equal(matchKey("anything", undefined, undefined), "none");
  assert.equal(matchKey("anything", "", ""), "none");
  assert.equal(matchKey(undefined, undefined, undefined), "none");
});
