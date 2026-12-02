// #202: check:live must not accept NOT CHECKED (3) while the chain answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { liveRowOk } from "../src/check-status.mjs";

test("chain up: only the wanted exit passes", () => {
  assert.equal(liveRowOk({ status: 0, want: 0, chainUp: true }), true);
  assert.equal(liveRowOk({ status: 2, want: 2, chainUp: true }), true);
  assert.equal(liveRowOk({ status: 3, want: 2, chainUp: true }), false);
  assert.equal(liveRowOk({ status: 3, want: 0, chainUp: true }), false);
  assert.equal(liveRowOk({ status: 2, want: 0, chainUp: true }), false);
});

test("chain down: only NOT CHECKED (3) passes, unless the row is refused before any request", () => {
  assert.equal(liveRowOk({ status: 3, want: 2, chainUp: false }), true);
  assert.equal(liveRowOk({ status: 0, want: 0, chainUp: false }), false);
  assert.equal(liveRowOk({ status: 2, want: 2, chainUp: false }), false);
  assert.equal(liveRowOk({ status: 2, want: 2, chainUp: false, offline: 2 }), true);
  assert.equal(liveRowOk({ status: 3, want: 2, chainUp: false, offline: 2 }), false);
});
