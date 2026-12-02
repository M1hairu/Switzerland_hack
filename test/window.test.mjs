import { test } from "node:test";
import assert from "node:assert/strict";
import { challengeOpen } from "../src/window.mjs";

// Close height is submittedHeight + windowBlocks. Open strictly before it; closed on it and after.
test("one block before the close height the window is open", () => {
  assert.equal(challengeOpen({ submittedHeight: 100n, nowHeight: 109n, windowBlocks: 10n }), true);
  assert.equal(challengeOpen({ submittedHeight: 7n, nowHeight: 7n, windowBlocks: 1n }), true);
});

test("equal heights are closed: nowHeight === submittedHeight + windowBlocks", () => {
  assert.equal(challengeOpen({ submittedHeight: 100n, nowHeight: 110n, windowBlocks: 10n }), false);
  assert.equal(challengeOpen({ submittedHeight: 7n, nowHeight: 8n, windowBlocks: 1n }), false);
});

test("past the close height the window stays closed", () => {
  assert.equal(challengeOpen({ submittedHeight: 100n, nowHeight: 111n, windowBlocks: 10n }), false);
  assert.equal(challengeOpen({ submittedHeight: 0n, nowHeight: 10n ** 18n, windowBlocks: 3n }), false);
});

test("windowBlocks of 0 or less throws", () => {
  assert.throws(() => challengeOpen({ submittedHeight: 1n, nowHeight: 1n, windowBlocks: 0n }), /windowBlocks/);
  assert.throws(() => challengeOpen({ submittedHeight: 1n, nowHeight: 2n, windowBlocks: -1n }), /windowBlocks/);
});

test("submittedHeight, nowHeight and windowBlocks must be bigint", () => {
  assert.throws(() => challengeOpen({ submittedHeight: 1, nowHeight: 1n, windowBlocks: 1n }));
  assert.throws(() => challengeOpen({ submittedHeight: 1n, nowHeight: 1, windowBlocks: 1n }));
  assert.throws(() => challengeOpen({ submittedHeight: 1n, nowHeight: 1n, windowBlocks: 1 }));
});
