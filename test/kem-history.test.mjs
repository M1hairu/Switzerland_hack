import { test } from "node:test";
import assert from "node:assert/strict";
import { keyAt, status } from "../src/kem-history.mjs";

// Z current from height 0, A from 10, B from 30.
const rotations = [
  { fingerprint: "Z", fromHeight: 0 },
  { fingerprint: "A", fromHeight: 10 },
  { fingerprint: "B", fromHeight: 30 },
];

test("keyAt is the last rotation with fromHeight <= height", () => {
  assert.equal(keyAt(0, rotations), "Z");
  assert.equal(keyAt(9, rotations), "Z");
  assert.equal(keyAt(10, rotations), "A");
  assert.equal(keyAt(20, rotations), "A");
  assert.equal(keyAt(29, rotations), "A");
  assert.equal(keyAt(30, rotations), "B");
  assert.equal(keyAt(31, rotations), "B");
});

test("a post between two rotations sealed to the retired key is stale", () => {
  // The T8 hole: B does not exist yet, and Z was already retired at height 10.
  assert.equal(status({ fingerprint: "A", height: 20 }, rotations), "current");
  assert.equal(status({ fingerprint: "Z", height: 20 }, rotations), "stale");
  assert.equal(status({ fingerprint: "B", height: 30 }, rotations), "current");
});

test("status is current only for the key at that height, unknown otherwise", () => {
  assert.equal(status({ fingerprint: "Z", height: 0 }, rotations), "current");
  assert.equal(status({ fingerprint: "A", height: 10 }, rotations), "current");
  assert.equal(status({ fingerprint: "Z", height: 10 }, rotations), "stale");
  assert.equal(status({ fingerprint: "Z", height: 9 }, rotations), "current");
  assert.equal(status({ fingerprint: "A", height: 9 }, rotations), "unknown");
  assert.equal(status({ fingerprint: "B", height: 20 }, rotations), "unknown");
  assert.equal(status({ fingerprint: "no-such-key", height: 20 }, rotations), "unknown");
  assert.equal(status({ fingerprint: "Z", height: 30 }, rotations), "stale");
  assert.equal(status({ fingerprint: "A", height: 30 }, rotations), "stale");
});
